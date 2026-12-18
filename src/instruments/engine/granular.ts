import { instrumentContent } from "../content";
import { InstrumentError } from "../errors";
import { clamp, clamp01, makeRng, semitonesToRatio } from "../music";
import type {
  GranularContent,
  InstrumentNote,
  InstrumentVoiceControl,
  ResolvedInstrument,
} from "../types";
import { reversedBuffer } from "./sampled";
import {
  applyStaticMods,
  createLfo,
  createVoiceControl,
  paramNumber,
  paramString,
  safeFilterFrequency,
  scheduleAmpEnvelope,
  scheduleFilterEnvelope,
  voiceGain,
} from "./shared";

export type GrainWindow = "hann" | "triangle" | "soft";

export interface GrainSpec {
  timeSec: number;
  offsetSec: number;
  durationSec: number;
  rate: number;
  gain: number;
  pan: number;
  reverse: boolean;
}

export interface GrainScheduleOptions {
  sourceDurationSec: number;
  noteDurationSec: number;
  position: number;
  scan: number;
  sizeMs: number;
  density: number;
  sprayMs: number;
  pitchSemis: number;
  pitchJitter: number;
  reverseProbability: number;
  spread: number;
  maxGrains: number;
  seed: number;
  window?: GrainWindow;
  positionLfo?: { rate: number; depth: number; phase?: number } | null;
}

export interface GrainSchedule {
  grains: GrainSpec[];
  capped: boolean;
  overlap: number;
  window: GrainWindow;
}

const MAX_SCHEDULE_SECONDS = 12;

/**
 * Deterministic granular event schedule. Both live playback and offline bounce
 * call this, so a bounce matches the performance grain-for-grain.
 */
export function buildGrainSchedule(options: GrainScheduleOptions): GrainSchedule {
  const sourceDuration = Math.max(0.02, options.sourceDurationSec);
  const duration = clamp(options.noteDurationSec, 0.02, MAX_SCHEDULE_SECONDS);
  const sizeMs = clamp(options.sizeMs, 5, 800);
  const sizeSec = sizeMs / 1000;
  const density = clamp(options.density, 0.5, 160);
  const spraySec = clamp(options.sprayMs, 0, 1000) / 1000;
  const maxGrains = Math.max(1, Math.min(2000, Math.round(options.maxGrains)));
  const rng = makeRng(options.seed || 1);
  const grains: GrainSpec[] = [];
  const interval = 1 / density;
  const count = Math.max(1, Math.ceil(duration * density));
  const pitchBase = options.pitchSemis;
  const pitchJitter = clamp(options.pitchJitter, 0, 1) * 2; // ±2 semitones at max
  const scan = clamp(options.scan, -1, 1);
  const basePosition = clamp01(options.position);
  const window = options.window || "hann";
  let capped = false;

  for (let i = 0; i < count; i++) {
    if (grains.length >= maxGrains) {
      capped = true;
      break;
    }
    const time = i * interval + (rng() - 0.5) * interval * 0.35;
    if (time < 0 || time > duration) continue;
    const progress = duration > 0 ? time / duration : 0;
    let position = basePosition + scan * progress;
    if (options.positionLfo && options.positionLfo.depth > 0) {
      position +=
        options.positionLfo.depth *
        0.35 *
        Math.sin(Math.PI * 2 * options.positionLfo.rate * time + (options.positionLfo.phase || 0));
    }
    position = clamp01(position);
    const spray = (rng() * 2 - 1) * spraySec;
    let offset = position * sourceDuration + spray;
    const pitch = pitchBase + (rng() * 2 - 1) * pitchJitter;
    const rate = semitonesToRatio(pitch) * (1 + (rng() * 2 - 1) * 0.003);
    const grainPlaySec = sizeSec;
    const maxOffset = Math.max(0, sourceDuration - Math.min(sourceDuration, grainPlaySec * rate));
    offset = ((offset % Math.max(0.001, sourceDuration)) + sourceDuration) % Math.max(0.001, sourceDuration);
    offset = clamp(offset, 0, maxOffset);
    grains.push({
      timeSec: Math.max(0, time),
      offsetSec: offset,
      durationSec: grainPlaySec,
      rate,
      gain: 1,
      pan: (rng() * 2 - 1) * clamp(options.spread, 0, 1),
      reverse: rng() < clamp01(options.reverseProbability),
    });
  }

  // Grain gain compensates for overlap density so dense clouds don't clip.
  const overlap = Math.max(0.2, Math.min(8, density * sizeSec));
  for (const grain of grains) grain.gain = 1 / Math.sqrt(overlap);
  return { grains, capped, overlap, window };
}

export function grainWindowCurve(window: GrainWindow, points = 64): Float32Array {
  const n = Math.max(4, Math.round(points));
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    if (window === "triangle") curve[i] = 1 - Math.abs(2 * u - 1);
    else if (window === "soft") curve[i] = Math.sin(Math.PI * u) ** 0.6;
    else curve[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
  }
  curve[0] = 0;
  curve[n - 1] = 0;
  return curve;
}

export interface GranularVoice {
  endTime: number;
  grains: number;
  capped: boolean;
  sourceAssetId: string;
  control: InstrumentVoiceControl;
}

/**
 * Real granular voice: every grain is a scheduled slice of a recorded source
 * with its own Hann/triangle window, pan, pitch and playback direction.
 */
export function triggerGranularVoice(
  ctx: BaseAudioContext,
  dest: AudioNode,
  resolved: ResolvedInstrument,
  content: GranularContent,
  note: InstrumentNote
): GranularVoice {
  const mods = applyStaticMods(resolved.params, resolved, note);
  const params = mods.params;
  const sourceKey = paramString(params, "grainSource", content.sourceAssetId);
  const buffer = instrumentContent.get(sourceKey);
  if (!buffer) {
    throw new InstrumentError(
      "content-not-loaded",
      `Granular source "${sourceKey}" is not decoded yet — preload the instrument`,
      { instrumentId: resolved.definition.id, assetId: sourceKey }
    );
  }
  const t = Math.max(0, note.startTime);
  const release = clamp(paramNumber(params, "ampRelease", 0.6), 0.02, 8);
  const end = t + Math.max(0.02, note.durationSec) + release + 0.05;
  const position = clamp01(paramNumber(params, "grainPosition", 0.35));
  const density = clamp(paramNumber(params, "grainDensity", 24), 0.5, 160);
  const sizeMs = clamp(paramNumber(params, "grainSizeMs", 90), 5, 800);
  const pitch = paramNumber(params, "grainPitchSemis", 0) + (clamp(note.midi, 0, 127) - 60) * (paramNumber(params, "keyTrack", 1) || 0);
  const seedBase = note.trackKey
    ? Array.from(note.trackKey).reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7)
    : 7;
  const lfoRoute = resolved.modMatrix.find(
    (route) => route.target === "grainPosition" && (route.source === "lfo1" || route.source === "lfo2")
  );
  const schedule = buildGrainSchedule({
    sourceDurationSec: buffer.duration,
    noteDurationSec: note.durationSec,
    position,
    scan: paramNumber(params, "grainScan", 0.15),
    sizeMs,
    density,
    sprayMs: clamp(paramNumber(params, "grainSprayMs", 30), 0, 1000),
    pitchSemis: pitch,
    pitchJitter: clamp(paramNumber(params, "grainPitchJitter", 0.08), 0, 1),
    reverseProbability: clamp(paramNumber(params, "grainReverse", 0.1), 0, 1),
    spread: paramNumber(params, "grainSpread", 0.45),
    maxGrains: paramNumber(params, "grainMax", 480),
    seed: (seedBase + Math.round(note.midi) * 131) | 0,
    window: paramString(params, "grainWindow", "hann") as GrainWindow,
    positionLfo: lfoRoute
      ? {
          rate: paramNumber(params, "lfoRate", 3),
          depth: Math.abs(lfoRoute.amount),
          phase: lfoRoute.source === "lfo2" ? Math.PI / 2 : 0,
        }
      : null,
  });

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.Q.value = clamp(paramNumber(params, "filterRes", 1), 0.1, 20);
  scheduleFilterEnvelope(
    ctx,
    filter,
    t,
    note.durationSec,
    safeFilterFrequency(ctx, paramNumber(params, "filterCutoff", 9000)),
    paramNumber(params, "filterEnvAmount", 0),
    paramNumber(params, "filterAttack", 0.01),
    paramNumber(params, "filterDecay", 0.3),
    paramNumber(params, "filterSustain", 0),
    paramNumber(params, "filterRelease", 0.3)
  );
  const amp = ctx.createGain();
  const peak = voiceGain(params, note.velocity, 0.8);
  scheduleAmpEnvelope(
    ctx,
    amp.gain,
    t,
    note.durationSec,
    paramNumber(params, "ampAttack", 0.02),
    paramNumber(params, "ampDecay", 0.3),
    paramNumber(params, "ampSustain", 0.9),
    release,
    Math.max(1e-5, peak)
  );
  const voiceControl = createVoiceControl(ctx, dest, release);
  const panner = ctx.createStereoPanner();
  panner.pan.value = clamp(paramNumber(params, "pan", 0), -1, 1);
  const input = ctx.createGain();
  input.gain.value = 1;
  input.connect(filter).connect(amp).connect(panner).connect(voiceControl.output);
  voiceControl.timbre.connect(filter.frequency);

  const curve = grainWindowCurve(schedule.window, 64);
  const reversed = new WeakMap<AudioBuffer, AudioBuffer>();
  const grainSources: AudioBufferSourceNode[] = [];
  for (const grain of schedule.grains) {
    const grainStart = t + grain.timeSec;
    if (grainStart >= end) continue;
    const source = ctx.createBufferSource();
    let grainBuffer = buffer;
    let offset = grain.offsetSec;
    if (grain.reverse) {
      let rev = reversed.get(buffer);
      if (!rev) {
        rev = reversedBuffer(ctx, buffer);
        reversed.set(buffer, rev);
      }
      grainBuffer = rev;
      offset = Math.max(0, buffer.duration - offset - grain.durationSec);
    }
    source.buffer = grainBuffer;
    source.playbackRate.value = grain.rate;
    const grainGain = ctx.createGain();
    grainGain.gain.setValueAtTime(0, grainStart);
    try {
      grainGain.gain.setValueCurveAtTime(curve, grainStart, Math.max(0.005, grain.durationSec));
    } catch {
      grainGain.gain.linearRampToValueAtTime(1, grainStart + grain.durationSec / 2);
      grainGain.gain.linearRampToValueAtTime(0, grainStart + grain.durationSec);
    }
    const grainPan = ctx.createStereoPanner();
    grainPan.pan.value = clamp(grain.pan, -1, 1);
    const scalar = ctx.createGain();
    scalar.gain.value = grain.gain;
    voiceControl.detune.connect(source.detune);
    source.connect(grainGain).connect(grainPan).connect(scalar).connect(input);
    source.start(grainStart, offset, Math.min(grain.durationSec, Math.max(0.005, buffer.duration - offset)));
    source.stop(grainStart + grain.durationSec + 0.02);
    grainSources.push(source);
  }

  const lfoDepth = clamp01(paramNumber(params, "lfoDepth", 0));
  const lfoTarget = paramString(params, "lfoTarget", "pan");
  if (lfoDepth > 0.002 && !lfoRoute) {
    if (lfoTarget === "filter") {
      createLfo(ctx, t, end, paramNumber(params, "lfoRate", 3), lfoDepth, "filter", filter.frequency);
    } else if (lfoTarget === "pitch") {
      // Grain playback rate is fixed at scheduling time, but every grain source
      // exposes a detune AudioParam, so a real vibrato LFO is still possible.
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(clamp(paramNumber(params, "lfoRate", 3), 0.02, 30), t);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(lfoDepth * 35, t);
      osc.connect(gain);
      for (const source of grainSources) gain.connect(source.detune);
      osc.start(t);
      osc.stop(end);
    } else if (lfoTarget === "pan") {
      createLfo(ctx, t, end, paramNumber(params, "lfoRate", 3), lfoDepth, "pan", panner.pan);
    } else {
      createLfo(ctx, t, end, paramNumber(params, "lfoRate", 3), lfoDepth, "amp", amp.gain, peak);
    }
  }

  const isOffline =
    typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext;
  if (!isOffline) {
    // No persistent source to attach cleanup to; drop the output after the tail.
    const timer = setTimeout(() => {
      try {
        voiceControl.output.disconnect();
      } catch {}
    }, Math.max(50, (end - ctx.currentTime) * 1000 + 120)) as unknown as { unref?: () => void };
    if (typeof timer.unref === "function") timer.unref();
  }

  return {
    endTime: end,
    grains: schedule.grains.length,
    capped: schedule.capped,
    sourceAssetId: sourceKey,
    control: voiceControl.control,
  };
}
