/**
 * Pure per-zone playback math.
 *
 * Resolves a selected zone + trigger into the exact source window, playback
 * rate, loop points, filter/LFO and amplitude parameters a voice needs. Live
 * playback, offline bounces and stem renders all call this same function.
 */

import type {
  SamplerFilterSettings,
  SamplerGranularSettings,
  SamplerLfoSettings,
  SamplerZone,
  Slice,
} from "../types";
import { clamp } from "../samples/clipModel";
import { DEFAULT_GRANULAR_SETTINGS } from "./mappingModel";
import { granularNaturalDuration } from "./granular";

export interface ZonePlayContext {
  key: number;
  velocity: number;
  /** Song varispeed multiplier (0.25..4). */
  playbackSpeed?: number;
  /** Decoded asset duration, seconds. */
  assetDurationSec: number;
  /** Chop-bank slice when the zone references one. */
  slice?: Slice | null;
  /** Gate length from a sequenced event, seconds. */
  gateSec?: number;
}

export interface ResolvedZonePlay {
  zoneId: string;
  name: string;
  key: number;
  velocity: number;
  startSec: number;
  endSec: number;
  /** Source seconds consumed per sounding second (includes pitch + varispeed). */
  playbackRate: number;
  gain: number;
  pan: number;
  triggerMode: SamplerZone["triggerMode"];
  chokeGroup: number;
  loopEnabled: boolean;
  loopStartSec: number;
  loopEndSec: number;
  crossfadeSec: number;
  crossfadeCurve: SamplerZone["loop"]["crossfadeCurve"];
  filter: SamplerFilterSettings;
  /** Resolved base cutoff after key/velocity tracking, Hz. */
  filterCutoffHz: number;
  /** Real granular mode; `enabled: false` keeps the normal one-shot/loop voice. */
  granular: SamplerGranularSettings;
  lfo: SamplerLfoSettings;
  ampAttackSec: number;
  ampDecaySec: number;
  ampSustain: number;
  ampReleaseSec: number;
  /** Natural sounding length before an external gate, seconds. */
  naturalSec: number;
  /** Effective sounding length after a sequencer gate, seconds. */
  durationSec: number;
  gateLimited: boolean;
}

function resolveBaseWindow(zone: SamplerZone, ctx: ZonePlayContext): { start: number; end: number } {
  const slice = ctx.slice || null;
  const sliceStart = slice ? Math.max(0, slice.start) : 0;
  const sliceEnd = slice ? Math.max(sliceStart + 0.005, slice.end) : ctx.assetDurationSec;
  const baseStart = zone.sourceStartSec !== undefined ? zone.sourceStartSec : sliceStart;
  const baseEnd = zone.sourceEndSec !== undefined ? zone.sourceEndSec : sliceEnd;
  return {
    start: clamp(baseStart, 0, Math.max(0, ctx.assetDurationSec - 0.002)),
    end: clamp(Math.max(baseStart + 0.004, baseEnd), 0.004, ctx.assetDurationSec),
  };
}

/**
 * Applies sample start/end modulation: velocity and key displace the read
 * window, which is the sampler behaviour behind "start offset mod".
 */
export function modulateWindow(
  zone: SamplerZone,
  context: Pick<ZonePlayContext, "key" | "velocity" | "assetDurationSec" | "slice">
): { startSec: number; endSec: number } {
  const { start, end } = resolveBaseWindow(zone, {
    key: context.key,
    velocity: context.velocity,
    assetDurationSec: context.assetDurationSec,
    slice: context.slice,
  });
  const keyDelta = context.key - zone.rootKey;
  const startMod =
    context.velocity * zone.startMod.startVelSec + keyDelta * zone.startMod.startKeySecPerSemi;
  const endMod =
    context.velocity * zone.startMod.endVelSec + keyDelta * zone.startMod.endKeySecPerSemi;
  const duration = context.assetDurationSec;
  const maxStart = Math.max(0, duration - 0.004);
  let startSec = clamp(start + startMod, 0, maxStart);
  let endSec = clamp(end + endMod, Math.min(duration, startSec + 0.004), duration);
  if (endSec - startSec <= 0.001) {
    startSec = Math.max(0, Math.min(maxStart, endSec - 0.004));
    endSec = clamp(endSec, startSec + 0.001, duration);
  }
  return { startSec, endSec };
}

export function resolveZonePlay(zone: SamplerZone, ctx: ZonePlayContext): ResolvedZonePlay | null {
  const duration = Number(ctx.assetDurationSec);
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const key = Math.round(clamp(ctx.key, 0, 127));
  const velocity = clamp(ctx.velocity, 0, 1);
  const { startSec, endSec } = modulateWindow(zone, { ...ctx, key, velocity });
  if (endSec - startSec <= 0.001) return null;

  const speed = clamp(ctx.playbackSpeed ?? 1, 0.25, 4);
  const keyDelta = key - zone.rootKey;
  const semis = keyDelta + zone.tuningSemitones + zone.tuningCents / 100;
  const playbackRate = Math.pow(2, semis / 12) * speed;

  const regionLen = endSec - startSec;
  const granular = zone.granular ?? DEFAULT_GRANULAR_SETTINGS;
  const naturalSec = granular.enabled
    ? granularNaturalDuration(granular, regionLen)
    : regionLen / Math.max(0.01, Math.abs(playbackRate));

  let loopEnabled = zone.loop.enabled || zone.triggerMode === "loop";
  let loopStartSec = zone.loop.startSec ?? startSec;
  let loopEndSec = zone.loop.endSec ?? endSec;
  loopStartSec = clamp(loopStartSec, startSec, endSec - 0.002);
  loopEndSec = clamp(loopEndSec, loopStartSec + 0.004, endSec);
  if (!loopEnabled || loopEndSec - loopStartSec <= 0.005) {
    loopEnabled = false;
    loopStartSec = startSec;
    loopEndSec = endSec;
  }
  const loopLen = loopEndSec - loopStartSec;
  const crossfadeSec = loopEnabled
    ? clamp(zone.loop.crossfadeSec, 0, Math.max(0, Math.min(1, loopLen - 0.002)))
    : 0;

  const filter = zone.filter;
  const cutoff = clamp(
    filter.cutoffHz *
      Math.pow(2, (filter.keyTrack * keyDelta) / 12) *
      Math.pow(2, filter.velocityAmount * (velocity - 0.5) * 6),
    20,
    20000
  );

  const gateSec = ctx.gateSec;
  const gateLimited = gateSec !== undefined && Number.isFinite(gateSec) && gateSec > 0;
  const durationSec = gateLimited
    ? Math.max(0.01, gateSec)
    : loopEnabled
      ? Math.max(naturalSec, 30)
      : naturalSec;

  return {
    zoneId: zone.id,
    name: zone.name,
    key,
    velocity,
    startSec,
    endSec,
    playbackRate,
    gain: clamp(zone.gain, 0, 4) * velocity,
    pan: clamp(zone.pan, -1, 1),
    triggerMode: zone.triggerMode,
    chokeGroup: zone.chokeGroup,
    loopEnabled,
    loopStartSec,
    loopEndSec,
    crossfadeSec,
    crossfadeCurve: zone.loop.crossfadeCurve,
    filter,
    filterCutoffHz: cutoff,
    granular,
    lfo: zone.lfo,
    ampAttackSec: Math.max(0.0005, zone.amp.attackSec),
    ampDecaySec: Math.max(0.001, zone.amp.decaySec),
    ampSustain: clamp(zone.amp.sustain, 0, 1),
    ampReleaseSec: Math.max(0.001, zone.amp.releaseSec),
    naturalSec,
    durationSec,
    gateLimited,
  };
}

/** Filter envelope cutoff points for one voice (Hz over local seconds). */
export function filterEnvelopePoints(play: ResolvedZonePlay): Array<{ t: number; hz: number }> {
  const f = play.filter;
  if (!f.enabled || Math.abs(f.envAmount) < 0.01) {
    return [
      { t: 0, hz: play.filterCutoffHz },
      { t: Math.max(0.001, play.durationSec), hz: play.filterCutoffHz },
    ];
  }
  const peak = clamp(play.filterCutoffHz + f.envAmount, 20, 20000);
  const sustain = clamp(play.filterCutoffHz + f.envAmount * f.sustain, 20, 20000);
  const dur = Math.max(0.002, play.durationSec);
  const attack = Math.min(f.attackSec, dur * 0.9);
  const decayEnd = Math.min(dur, attack + f.decaySec);
  const release = Math.min(f.releaseSec, Math.max(0, dur - decayEnd));
  const points = [
    { t: 0, hz: play.filterCutoffHz },
    { t: attack, hz: peak },
    { t: decayEnd, hz: sustain },
  ];
  if (release > 0.001) points.push({ t: dur, hz: Math.max(20, sustain * 0.85) });
  return points;
}

/** Amplitude envelope points for one voice (gain multiplier over local seconds). */
export function ampEnvelopePoints(play: ResolvedZonePlay): Array<{ t: number; gain: number }> {
  const dur = Math.max(0.002, play.durationSec);
  const attack = Math.min(play.ampAttackSec, dur * 0.95);
  const decayEnd = Math.min(dur, attack + play.ampDecaySec);
  const sustain = play.ampSustain;
  const release = Math.min(play.ampReleaseSec, Math.max(0, dur - decayEnd));
  const releaseStart = Math.max(decayEnd, dur - release);
  return [
    { t: 0, gain: 0.0001 },
    { t: attack, gain: 1 },
    { t: Math.max(attack + 0.0005, decayEnd), gain: sustain },
    { t: releaseStart, gain: sustain },
    { t: dur, gain: 0.0001 },
  ];
}

/** LFO target value range used by the Web Audio graph and tests. */
export function lfoTargetRange(
  lfo: SamplerLfoSettings,
  play: ResolvedZonePlay
): { min: number; max: number; unit: "hz" | "cents" | "gain" | "pan" } {
  const depth = clamp(lfo.depth, 0, 1);
  switch (lfo.target) {
    case "pitch":
      return { min: -1200 * depth, max: 1200 * depth, unit: "cents" };
    case "amp":
      return { min: 0, max: depth, unit: "gain" };
    case "pan":
      return { min: -depth, max: depth, unit: "pan" };
    case "filterCutoff":
    default:
      return {
        min: Math.max(20, play.filterCutoffHz * Math.pow(2, -5 * depth)),
        max: Math.min(20000, play.filterCutoffHz * Math.pow(2, 5 * depth)),
        unit: "hz",
      };
  }
}

/** Backwards-compatible helper for callers that only need the source window. */
export function zoneSourceWindow(
  zone: SamplerZone,
  slice: Slice | null,
  assetDurationSec: number
): { startSec: number; endSec: number } {
  const window = resolveBaseWindow(zone, {
    key: zone.rootKey,
    velocity: 1,
    assetDurationSec,
    slice,
  });
  return { startSec: window.start, endSec: window.end };
}
