import { instrumentContent } from "../content";
import { InstrumentError } from "../errors";
import { dbToGain, semitonesToRatio, clamp } from "../music";
import { nextRoundRobin, selectZone, roundRobinGroupKey } from "../mapping";
import type {
  InstrumentNote,
  InstrumentVoiceControl,
  ResolvedInstrument,
  SampledInstrumentContent,
} from "../types";
import {
  applyStaticMods,
  createLfo,
  createVoiceControl,
  paramNumber,
  safeFilterFrequency,
  scheduleAmpEnvelope,
  scheduleFilterEnvelope,
  voiceGain,
} from "./shared";

const reverseCache = new WeakMap<AudioBuffer, AudioBuffer>();

export function reversedBuffer(ctx: BaseAudioContext, buffer: AudioBuffer): AudioBuffer {
  const cached = reverseCache.get(buffer);
  if (cached) return cached;
  const out = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const src = buffer.getChannelData(ch);
    const dst = out.getChannelData(ch);
    for (let i = 0; i < src.length; i++) dst[i] = src[src.length - 1 - i];
  }
  reverseCache.set(buffer, out);
  return out;
}

export interface SampledVoice {
  endTime: number;
  zoneAssetId: string;
  roundRobin: number;
  playbackRate: number;
  control: InstrumentVoiceControl;
}

/**
 * Plays one note from the real multi-sample content. Throws a typed
 * `content-not-loaded` error when the caller failed to preload the instrument;
 * it never substitutes a different sample or falls back to a synth.
 */
export function triggerSampledVoice(
  ctx: BaseAudioContext,
  dest: AudioNode,
  resolved: ResolvedInstrument,
  content: SampledInstrumentContent,
  note: InstrumentNote
): SampledVoice {
  if (content.zones.length === 0) {
    throw new InstrumentError("invalid-zone", "Instrument has no sample zones", {
      instrumentId: resolved.definition.id,
    });
  }
  const midi = clamp(note.midi, 0, 127);
  const velocity127 = clamp(Math.round(note.velocity * 127), 1, 127);
  const first = selectZone(content, midi, velocity127, 0);
  const scope = `${note.trackKey || "preview"}:${resolved.definition.id}:${roundRobinGroupKey(first.zone)}`;
  const rr = first.roundRobinGroup.length > 1
    ? nextRoundRobin(scope, first.roundRobinGroup.length)
    : 0;
  const match = selectZone(content, midi, velocity127, rr);
  const zone = match.zone;
  const buffer = instrumentContent.get(zone.assetId);
  if (!buffer) {
    throw new InstrumentError(
      "content-not-loaded",
      `Sample "${zone.assetId}" is not decoded yet — preload the instrument before playback`,
      { instrumentId: resolved.definition.id, assetId: zone.assetId }
    );
  }

  const mods = applyStaticMods(resolved.params, resolved, note);
  const params = mods.params;
  const isOffline =
    typeof OfflineAudioContext !== "undefined" && ctx instanceof OfflineAudioContext;
  const t = Math.max(0, note.startTime);
  const gainPeak = voiceGain(params, note.velocity, 0.55) * dbToGain(zone.gainDb);
  const attack = paramNumber(params, "ampAttack", 0.004);
  const decay = paramNumber(params, "ampDecay", 0.3);
  const sustain = paramNumber(params, "ampSustain", 1);
  const release = paramNumber(params, "ampRelease", 0.36);
  const releaseEnd = Math.max(t + note.durationSec, t + 0.02) + release + 0.03;

  const voiceControl = createVoiceControl(ctx, dest, release);
  const gainNode = voiceControl.output;
  const panner = ctx.createStereoPanner();
  panner.pan.value = clamp(paramNumber(params, "pan", 0) + zone.pan, -1, 1);
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.Q.value = clamp(paramNumber(params, "filterRes", 0.7), 0.1, 20);
  const keyTrack = clamp(paramNumber(params, "keyTrack", 0), 0, 2);
  const baseCutoff =
    paramNumber(params, "filterCutoff", 18000) * Math.pow(2, ((midi - 60) / 12) * keyTrack);
  const envAmount = paramNumber(params, "filterEnvAmount", 0);
  scheduleFilterEnvelope(
    ctx,
    filter,
    t,
    note.durationSec,
    safeFilterFrequency(ctx, baseCutoff),
    envAmount,
    paramNumber(params, "filterAttack", 0.002),
    paramNumber(params, "filterDecay", 0.2),
    paramNumber(params, "filterSustain", 0),
    paramNumber(params, "filterRelease", 0.2)
  );

  const source = ctx.createBufferSource();
  const reverse = params.reverse === true;
  source.buffer = reverse ? reversedBuffer(ctx, buffer) : buffer;
  const sourceTune = (zone.sourceTuneCents || 0) + zone.tuneCents + mods.detuneCents;
  const rate = semitonesToRatio(midi - zone.rootNote + sourceTune / 100);
  source.playbackRate.value = rate;
  source.detune.value = 0;
  let startOffset = clamp(
    paramNumber(params, "startOffsetSec", 0),
    0,
    Math.max(0, buffer.duration - 0.005)
  );
  if (!reverse && zone.loopStartSec !== undefined && zone.loopEndSec !== undefined) {
    source.loop = true;
    source.loopStart = Math.min(zone.loopStartSec, Math.max(0, buffer.duration - 0.02));
    source.loopEnd = Math.min(buffer.duration, Math.max(source.loopStart + 0.01, zone.loopEndSec));
    if (startOffset >= source.loopEnd) startOffset = Math.max(0, source.loopEnd - 0.02);
  }

  const amp = ctx.createGain();
  scheduleAmpEnvelope(
    ctx,
    amp.gain,
    t,
    note.durationSec,
    attack,
    decay,
    sustain,
    release,
    Math.max(1e-5, gainPeak)
  );
  source.connect(filter).connect(amp).connect(panner).connect(gainNode);
  voiceControl.detune.connect(source.detune);
  voiceControl.timbre.connect(filter.frequency);

  // LFO destinations. Filter/pitch/amp/pan are the classic hard-wired routings.
  const lfoDepth = clamp(paramNumber(params, "lfoDepth", 0), 0, 1);
  const lfoRate = paramNumber(params, "lfoRate", 0);
  const lfoTarget = String(params.lfoTarget || "filter");
  if (lfoDepth > 0.002) {
    if (lfoTarget === "pitch") {
      createLfo(ctx, t, releaseEnd, lfoRate, lfoDepth, "pitch", source.detune);
    } else if (lfoTarget === "filter") {
      createLfo(ctx, t, releaseEnd, lfoRate, lfoDepth, "filter", filter.frequency);
    } else if (lfoTarget === "pan") {
      createLfo(ctx, t, releaseEnd, lfoRate, lfoDepth, "pan", panner.pan);
    } else {
      createLfo(ctx, t, releaseEnd, lfoRate, lfoDepth, "amp", amp.gain, gainPeak);
    }
  }

  source.start(t, startOffset);
  source.stop(releaseEnd);
  if (!isOffline) {
    source.onended = () => {
      try {
        gainNode.disconnect();
      } catch {}
    };
  }
  return {
    endTime: releaseEnd,
    zoneAssetId: zone.assetId,
    roundRobin: match.rrIndex,
    playbackRate: rate,
    control: voiceControl.control,
  };
}

/** Preloads every zone of a sampled instrument (and pins it in the cache). */
export async function preloadSampledInstrument(
  ctx: BaseAudioContext,
  content: SampledInstrumentContent,
  pin = true
): Promise<void> {
  const keys = Array.from(new Set(content.zones.map((zone) => zone.assetId)));
  if (pin) instrumentContent.setPinnedKeys(keys);
  await instrumentContent.ensureLoaded(ctx, keys);
}


