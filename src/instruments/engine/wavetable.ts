import { WAVETABLE_TABLES } from "../definitions";
import { InstrumentError } from "../errors";
import { clamp, clamp01, crossfadeGains } from "../music";
import type {
  InstrumentNote,
  InstrumentVoiceControl,
  ResolvedInstrument,
  WavetableContent,
} from "../types";
import {
  applyStaticMods,
  createLfo,
  createVoiceControl,
  noiseBuffer,
  paramNumber,
  paramString,
  safeFilterFrequency,
  scheduleAmpEnvelope,
  scheduleFilterEnvelope,
  voiceGain,
} from "./shared";

const waveCache = new WeakMap<BaseAudioContext, Map<string, PeriodicWave>>();

export function periodicWaveFor(
  ctx: BaseAudioContext,
  table: WavetableContent,
  frameIndex: number
): PeriodicWave {
  let cache = waveCache.get(ctx);
  if (!cache) {
    cache = new Map();
    waveCache.set(ctx, cache);
  }
  const key = `${table.tableId}:${frameIndex}`;
  const existing = cache.get(key);
  if (existing) return existing;
  const frame = table.frames[clamp(frameIndex, 0, table.frames.length - 1)];
  const harmonics = frame?.harmonics || [0, 1];
  const n = Math.max(2, Math.min(128, harmonics.length));
  const real = new Float32Array(n);
  const imag = new Float32Array(n);
  for (let i = 1; i < n; i++) imag[i] = harmonics[i] || 0;
  const wave = ctx.createPeriodicWave(real, imag, { disableNormalization: false });
  cache.set(key, wave);
  return wave;
}

export interface WavetableVoice {
  endTime: number;
  frames: [number, number];
  position: number;
  unison: number;
  control: InstrumentVoiceControl;
}

function lfoPositionRoute(
  resolved: ResolvedInstrument,
  basePosition: number
): { amount: number; rate: number; phase: number } | null {
  for (const route of resolved.modMatrix) {
    if (route.target !== "wtPosition") continue;
    if (route.source !== "lfo1" && route.source !== "lfo2") continue;
    return {
      amount: clamp(route.amount, -1, 1) * 0.5,
      rate: clamp(paramNumber(resolved.params, route.source === "lfo2" ? "lfo2Rate" : "lfoRate", 0.4), 0.02, 30),
      phase: route.source === "lfo2" ? Math.PI / 2 : 0,
    };
  }
  return null;
}

function scheduleMorph(
  gainA: AudioParam,
  gainB: AudioParam,
  basePosition: number,
  amount: number,
  rate: number,
  phase: number,
  t: number,
  end: number,
  scale: number
): void {
  const steps = Math.max(2, Math.min(96, Math.ceil((end - t) * 30)));
  const span = Math.max(0.02, end - t);
  for (let i = 0; i <= steps; i++) {
    const time = t + (span * i) / steps;
    const pos = clamp01(basePosition + amount * Math.sin((Math.PI * 2 * rate * (time - t)) + phase));
    const [a, b] = crossfadeGains(pos);
    if (i === 0) {
      gainA.setValueAtTime(a * scale, time);
      gainB.setValueAtTime(b * scale, time);
    } else {
      gainA.linearRampToValueAtTime(a * scale, time);
      gainB.linearRampToValueAtTime(b * scale, time);
    }
  }
}

/**
 * Wavetable voice: real band-limited `PeriodicWave` frames with equal-power
 * morphing, stereo unison, sub/noise layers and a resonant filter envelope.
 */
export function triggerWavetableVoice(
  ctx: BaseAudioContext,
  dest: AudioNode,
  resolved: ResolvedInstrument,
  content: WavetableContent,
  note: InstrumentNote
): WavetableVoice {
  const tableId = paramString(resolved.params, "wtTable", content.tableId);
  const table = WAVETABLE_TABLES[tableId];
  if (!table) {
    throw new InstrumentError("unsupported-engine", `Unknown wavetable "${tableId}"`, {
      instrumentId: resolved.definition.id,
    });
  }
  const mods = applyStaticMods(resolved.params, resolved, note);
  const params = mods.params;
  const t = Math.max(0, note.startTime);
  const release = clamp(paramNumber(params, "ampRelease", 0.5), 0.02, 6);
  const end = t + Math.max(0.02, note.durationSec) + release + 0.04;
  const position = clamp01(paramNumber(params, "wtPosition", 0.25));
  const framePos = position * (table.frames.length - 1);
  const frameA = Math.floor(framePos);
  const frameB = Math.min(table.frames.length - 1, frameA + 1);
  const morph = framePos - frameA;
  const [baseA, baseB] = crossfadeGains(morph);

  const unison = clamp(Math.round(paramNumber(params, "wtUnison", 3)), 1, 8);
  const detune = clamp(paramNumber(params, "wtDetune", 12), 0, 120);
  const spread = clamp01(paramNumber(params, "wtSpread", 0.7));
  const baseFreq = 440 * Math.pow(2, ((clamp(note.midi, 0, 127) - 69) / 12));
  const detuneCents = mods.detuneCents;
  const voiceScale = 0.68 / Math.sqrt(unison);

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.Q.value = clamp(paramNumber(params, "filterRes", 1.2), 0.1, 22);
  const keyTrack = clamp(paramNumber(params, "keyTrack", 0.3), 0, 2);
  scheduleFilterEnvelope(
    ctx,
    filter,
    t,
    note.durationSec,
    safeFilterFrequency(ctx, paramNumber(params, "filterCutoff", 4800) * Math.pow(2, ((note.midi - 60) / 12) * keyTrack)),
    paramNumber(params, "filterEnvAmount", 2200),
    paramNumber(params, "filterAttack", 0.02),
    paramNumber(params, "filterDecay", 0.5),
    paramNumber(params, "filterSustain", 0.35),
    paramNumber(params, "filterRelease", 0.4)
  );

  const amp = ctx.createGain();
  const peak = voiceGain(params, note.velocity, 0.28);
  scheduleAmpEnvelope(
    ctx,
    amp.gain,
    t,
    note.durationSec,
    paramNumber(params, "ampAttack", 0.02),
    paramNumber(params, "ampDecay", 0.4),
    paramNumber(params, "ampSustain", 0.8),
    release,
    Math.max(1e-5, peak)
  );

  const voiceControl = createVoiceControl(ctx, dest, release);
  const panner = ctx.createStereoPanner();
  panner.pan.value = clamp(paramNumber(params, "pan", 0), -1, 1);
  const sum = ctx.createGain();
  sum.gain.value = 1;
  filter.connect(amp).connect(panner).connect(voiceControl.output);
  voiceControl.timbre.connect(filter.frequency);

  const positionLfo = lfoPositionRoute(resolved, position);
  const oscillators: OscillatorNode[] = [];

  for (let i = 0; i < unison; i++) {
    const norm = unison === 1 ? 0 : (i / (unison - 1)) * 2 - 1;
    const oscA = ctx.createOscillator();
    const oscB = ctx.createOscillator();
    oscA.setPeriodicWave(periodicWaveFor(ctx, table, frameA));
    oscB.setPeriodicWave(periodicWaveFor(ctx, table, frameB));
    oscA.frequency.setValueAtTime(baseFreq, t);
    oscB.frequency.setValueAtTime(baseFreq, t);
    const cents = norm * detune * 0.5 + detuneCents;
    oscA.detune.setValueAtTime(cents + (i % 2 === 0 ? -1 : 1) * 0.7, t);
    oscB.detune.setValueAtTime(cents + (i % 2 === 0 ? -1 : 1) * 1.3, t);
    const gainA = ctx.createGain();
    const gainB = ctx.createGain();
    gainA.gain.value = baseA * voiceScale;
    gainB.gain.value = baseB * voiceScale;
    const voicePan = ctx.createStereoPanner();
    voicePan.pan.value = norm * spread;
    oscA.connect(gainA).connect(voicePan);
    oscB.connect(gainB).connect(voicePan);
    voicePan.connect(sum);
    if (positionLfo) {
      scheduleMorph(
        gainA.gain,
        gainB.gain,
        position,
        positionLfo.amount,
        positionLfo.rate,
        positionLfo.phase,
        t,
        end,
        voiceScale
      );
    }
    voiceControl.detune.connect(oscA.detune);
    voiceControl.detune.connect(oscB.detune);
    oscA.start(t);
    oscB.start(t);
    oscA.stop(end);
    oscB.stop(end);
    oscillators.push(oscA, oscB);
  }

  // Sub oscillator (-1 octave sine) and noise layer feed the same filter.
  const subLevel = clamp01(paramNumber(params, "subLevel", 0.12));
  if (subLevel > 0.001) {
    const sub = ctx.createOscillator();
    sub.type = "sine";
    sub.frequency.setValueAtTime(baseFreq / 2, t);
    sub.detune.setValueAtTime(detuneCents, t);
    const subGain = ctx.createGain();
    subGain.gain.value = subLevel * 0.6;
    sub.connect(subGain).connect(filter);
    voiceControl.detune.connect(sub.detune);
    sub.start(t);
    sub.stop(end);
    oscillators.push(sub);
  }
  const noiseLevel = clamp01(paramNumber(params, "noiseLevel", 0));
  if (noiseLevel > 0.001) {
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer(ctx);
    noise.loop = true;
    const noiseGain = ctx.createGain();
    noiseGain.gain.value = noiseLevel * 0.18;
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = "highpass";
    noiseFilter.frequency.value = 2500;
    noise.connect(noiseFilter).connect(noiseGain).connect(filter);
    noise.start(t);
    noise.stop(end);
  }

  sum.connect(filter);

  const lfoDepth = clamp01(paramNumber(params, "lfoDepth", 0));
  const lfoTarget = paramString(params, "lfoTarget", "filter");
  const lfoRate = paramNumber(params, "lfoRate", 4.5);
  if (lfoDepth > 0.002 && !positionLfo) {
    if (lfoTarget === "pitch") {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(clamp(lfoRate, 0.02, 30), t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(lfoDepth * 45, t);
      osc.connect(g);
      for (const o of oscillators) g.connect(o.detune);
      osc.start(t);
      osc.stop(end);
    } else if (lfoTarget === "filter") {
      createLfo(ctx, t, end, lfoRate, lfoDepth, "filter", filter.frequency);
    } else if (lfoTarget === "pan") {
      createLfo(ctx, t, end, lfoRate, lfoDepth, "pan", panner.pan);
    } else {
      createLfo(ctx, t, end, lfoRate, lfoDepth, "amp", amp.gain, peak);
    }
  }

  const isOffline =
    typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext;
  if (!isOffline) {
    const first = oscillators[0];
    if (first) {
      first.onended = () => {
        try {
          voiceControl.output.disconnect();
        } catch {}
      };
    }
  }

  return {
    endTime: end,
    frames: [frameA, frameB],
    position,
    unison,
    control: voiceControl.control,
  };
}
