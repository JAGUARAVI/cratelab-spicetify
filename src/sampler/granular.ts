/**
 * Granular playback scheduling.
 *
 * This module is deliberately free of Web Audio: it turns a source region and
 * `SamplerGranularSettings` into a deterministic list of grains (time, source
 * window, rate, pan, window). The live engine, the arrangement bounce and the
 * stem renderer all schedule the same grain list through `voiceGraph.ts`, so
 * what you hear live is what is bounced.
 *
 * Modes:
 * - `fixed` holds a read position with optional spray/random jitter.
 * - `scan` moves the read head through the region as the note plays. At
 *   `scanSpeed = 1` it traverses the region once over the note.
 * - `cloud` scatters grain positions across the region with spray, pitch
 *   spread and per-grain pan.
 *
 * Grain length is expressed in output seconds. Source length is scaled by the
 * grain playback rate so a pitched grain still occupies `grainMs` of output
 * time; that is what makes granular time manipulation independent of pitch.
 */

import type { GranularWindow, SamplerGranularSettings } from "../types";

export interface GranularGrain {
  /** Offset from the voice start, output seconds. */
  timeSec: number;
  /** Forward-buffer source offset, seconds. */
  sourceStartSec: number;
  /** Source length read by the grain, seconds. */
  sourceLenSec: number;
  /** Output length of the grain, seconds. */
  outputLenSec: number;
  /** Playback rate (pitch) applied to the grain. */
  rate: number;
  /** Linear amplitude after overlap normalisation. */
  gain: number;
  /** Per-grain stereo pan, -1..1. */
  pan: number;
  /** Read the reversed buffer at the matched source window. */
  reversed: boolean;
  /** Amplitude window shape. */
  window: GranularWindow;
}

export interface GranularScheduleInput {
  /** Sounding duration of the granular voice, seconds. */
  durationSec: number;
  /** Start of the source region, seconds. */
  regionStartSec: number;
  /** End of the source region, seconds. */
  regionEndSec: number;
  settings: SamplerGranularSettings;
  /** Deterministic seed; identical seeds produce identical schedules. */
  seed?: number;
  /**
   * Hard safety cap. Very small grains at high overlap on a long note can
   * otherwise schedule hundreds of thousands of Web Audio nodes. When the
   * natural count exceeds this, spacing is widened and `truncated` is true.
   */
  maxGrains?: number;
}

export interface GranularSchedule {
  grains: GranularGrain[];
  /** Effective spacing between grain starts, output seconds. */
  spacingSec: number;
  /** True when `maxGrains` widened the spacing. */
  truncated: boolean;
  /** Grain length used (after clamping), output seconds. */
  grainSec: number;
  regionStartSec: number;
  regionEndSec: number;
}

export const DEFAULT_MAX_GRAINS = 12000;
export const MIN_GRAIN_MS = 1;
export const MAX_GRAIN_MS = 500;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

/** Stable 32-bit hash so a zone/trigger produces a repeatable cloud. */
export function granularSeed(text: string): number {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash || 0x9e3779b9;
}

/** Deterministic xorshift32 stream shared by every render path. */
export function createGranularRandom(seed = 0x9e3779b9): () => number {
  let state = seed >>> 0 || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x100000000;
  };
}

/** Amplitude of one grain window at phase 0..1. */
export function granularWindowValue(shape: GranularWindow, phase: number): number {
  const p = clamp(phase, 0, 1);
  switch (shape) {
    case "hamming":
      return 0.54 - 0.46 * Math.cos(2 * Math.PI * p);
    case "triangle":
      return 1 - Math.abs(2 * p - 1);
    case "rect":
      return 1;
    case "tukey": {
      const alpha = 0.5;
      if (p < alpha / 2) return 0.5 * (1 + Math.cos(Math.PI * ((2 * p) / alpha - 1)));
      if (p > 1 - alpha / 2) {
        return 0.5 * (1 + Math.cos(Math.PI * ((2 * p - 2) / alpha + 1)));
      }
      return 1;
    }
    case "hann":
    default:
      return 0.5 - 0.5 * Math.cos(2 * Math.PI * p);
  }
}

/** Mean-square of a window, used to keep overlap-add level constant. */
function windowMeanSquare(shape: GranularWindow): number {
  const steps = 64;
  let sum = 0;
  for (let i = 0; i < steps; i++) {
    const value = granularWindowValue(shape, (i + 0.5) / steps);
    sum += value * value;
  }
  return Math.max(0.02, sum / steps);
}

/**
 * Grain amplitude curve for Web Audio `setValueCurveAtTime`.
 *
 * Rectangular grains get short de-click fades; the other windows already reach
 * (or nearly reach) zero at their edges.
 */
export function granularWindowCurve(
  shape: GranularWindow,
  outputLenSec: number,
  points = 24
): Float32Array {
  const count = Math.max(4, Math.round(points));
  const curve = new Float32Array(count);
  const deClick = Math.min(0.0015, Math.max(0.0002, outputLenSec * 0.08));
  for (let i = 0; i < count; i++) {
    const phase = i / (count - 1);
    let value = granularWindowValue(shape, phase);
    if (shape === "rect") {
      const sampleOffset = phase * outputLenSec;
      if (sampleOffset < deClick) value *= sampleOffset / deClick;
      else if (outputLenSec - sampleOffset < deClick) {
        value *= Math.max(0, (outputLenSec - sampleOffset) / deClick);
      }
    }
    curve[i] = Math.max(0, value);
  }
  // A first/last value of exactly zero is click-free for the zero-edged shapes.
  if (shape !== "hamming" && shape !== "rect") {
    curve[0] = 0;
    curve[count - 1] = 0;
  }
  return curve;
}

function wrapPosition(value: number, start: number, span: number): number {
  if (span <= 0) return start;
  let wrapped = (value - start) % span;
  if (wrapped < 0) wrapped += span;
  return start + wrapped;
}

/** Builds the exact grain list for one granular note. */
export function buildGranularSchedule(input: GranularScheduleInput): GranularSchedule {
  const settings = input.settings;
  const regionStart = Number.isFinite(input.regionStartSec) ? Math.max(0, input.regionStartSec) : 0;
  const regionEnd = Number.isFinite(input.regionEndSec)
    ? Math.max(regionStart + 0.001, input.regionEndSec)
    : regionStart + 0.001;
  const regionLen = Math.max(0.001, regionEnd - regionStart);
  const grainSec = clamp(settings.grainMs / 1000, MIN_GRAIN_MS / 1000, Math.min(MAX_GRAIN_MS / 1000, regionLen));
  const overlap = clamp(settings.overlap, 1, 8);
  const maxGrains = Math.max(1, Math.round(input.maxGrains ?? DEFAULT_MAX_GRAINS));
  const durationSec = Math.max(0.001, Number.isFinite(input.durationSec) ? input.durationSec : 0.001);

  let spacingSec = Math.max(0.0005, grainSec / overlap);
  let truncated = false;
  let count = Math.max(1, Math.ceil(durationSec / spacingSec));
  if (count > maxGrains) {
    spacingSec = durationSec / maxGrains;
    count = maxGrains;
    truncated = true;
  }

  const random = createGranularRandom(input.seed ?? 0x9e3779b9);
  const positionRatio = clamp(settings.position, 0, 1);
  const spray = clamp(settings.spraySec, 0, 2);
  const windowRms = windowMeanSquare(settings.window);
  // Incoherent grains add in power, so 1/sqrt(overlap * meanSquare) keeps RMS
  // stable. 0.9 leaves a little headroom before the voice amp envelope.
  const level = 0.9 / Math.sqrt(overlap * windowRms);
  const pitch = clamp(settings.pitchSemitones, -24, 24);
  const pitchSpread = clamp(settings.pitchSpraySemitones, 0, 12);
  const panSpread = clamp(settings.panSpread, 0, 1);
  const scanSpeed = clamp(settings.scanSpeed, 0.1, 8);

  const grains: GranularGrain[] = [];
  for (let i = 0; i < count; i++) {
    const timeSec = i * spacingSec;
    const semis = pitch + (pitchSpread > 0 ? (random() * 2 - 1) * pitchSpread : 0);
    const rate = Math.pow(2, semis / 12);
    const sourceLenSec = Math.min(regionLen, Math.max(0.001, grainSec * rate));
    const outputLenSec = sourceLenSec / rate;
    const maxStart = Math.max(0, regionLen - sourceLenSec);
    const baseOffset = positionRatio * maxStart;
    const jitter = spray > 0 ? (random() * 2 - 1) * spray : 0;
    let positionSec: number;
    if (settings.mode === "scan") {
      positionSec = baseOffset + timeSec * scanSpeed;
    } else {
      positionSec = baseOffset + jitter;
    }
    positionSec = wrapPosition(positionSec, 0, Math.max(0.001, maxStart));
    // Keep the read window inside the source region: grains must never read
    // past the region into audio the user did not choose.
    positionSec = clamp(positionSec, 0, maxStart);
    const pan = panSpread > 0 ? clamp((random() * 2 - 1) * panSpread, -1, 1) : 0;
    grains.push({
      timeSec,
      sourceStartSec: regionStart + positionSec,
      sourceLenSec,
      outputLenSec,
      rate,
      gain: level,
      pan,
      reversed: Boolean(settings.reverse),
      window: settings.window,
    });
  }

  return {
    grains,
    spacingSec,
    truncated,
    grainSec,
    regionStartSec: regionStart,
    regionEndSec: regionEnd,
  };
}

/** Convenience: sounding duration used when a granular voice has no gate. */
export function granularNaturalDuration(
  settings: SamplerGranularSettings,
  regionLenSec: number
): number {
  const region = Math.max(0.001, regionLenSec);
  const grain = clamp(settings.grainMs / 1000, MIN_GRAIN_MS / 1000, MAX_GRAIN_MS / 1000);
  if (settings.mode === "scan") {
    return Math.max(grain, region / clamp(settings.scanSpeed, 0.1, 8));
  }
  // Fixed/cloud play a full region-length cloud by default, but never less than
  // a few grains. Long sustains are limited by the voice duration elsewhere.
  return Math.max(grain * 4, region);
}
