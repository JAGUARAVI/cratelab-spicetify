/**
 * Studio (offline) Auto-Tune using TD-PSOLA.
 *
 * The module is deliberately free of Web Audio and React: it takes mono or
 * multi-channel `Float32Array` PCM and returns corrected channels of exactly
 * the same length. That makes the DSP deterministic and testable in plain Node,
 * while `studio.ts` owns the AudioBuffer/project plumbing.
 *
 * Pipeline
 * 1. Downsample a mono analysis copy and run YIN at a 5 ms hop. The decimation
 *    keeps the difference function cheap without losing the 55–1400 Hz band a
 *    monophonic vocal/instrument lives in.
 * 2. Clean the pitch track: octave-jump repair, median smoothing, voiced/
 *    unvoiced segmentation and short-gap interpolation.
 * 3. Build a target pitch curve from key/scale/chromatic params, then apply
 *    retune smoothing, note-transition glides, humanize and vibrato handling.
 * 4. Detect pitch marks in the source with normalized cross-correlation
 *    refinement around the expected period.
 * 5. Overlap-add two-period Hann grains at the corrected spacing. Grain copying
 *    does not resample, so formants are preserved by default. A deliberate
 *    formant shift resamples each grain about its mark.
 */

import {
  AutotuneParams,
  autotuneTargetMidi,
  midiToFrequency,
} from "./types";
import { detectPitchYin } from "./pitch";

/** Analysis hop. 5 ms is the documented Auto-Tune analysis budget. */
export const PSOLA_HOP_SECONDS = 0.005;
const ANALYSIS_TARGET_RATE = 8000;
const MIN_ANALYSIS_HZ = 55;
const MAX_ANALYSIS_HZ = 1400;
const MARK_TEMPLATE_MAX = 256;
const MARK_SEARCH_FRACTION = 0.28;
const FADE_SECONDS = 0.01;

export interface PsolaFrame {
  /** Frame centre in seconds. */
  timeSec: number;
  /** Detected MIDI note (smoothed). NaN while unvoiced. */
  midi: number;
  confidence: number;
  voiced: boolean;
  /** Scale/chromatic target before smoothing. NaN while unvoiced. */
  targetMidi: number;
  /** Final corrected pitch actually used by the synthesiser. */
  correctedMidi: number;
  /** Detected source period in seconds. */
  periodSec: number;
}

export interface PsolaAnalysis {
  sampleRate: number;
  durationSec: number;
  hopSec: number;
  frames: PsolaFrame[];
  voicedRatio: number;
  /** Median detected pitch across voiced frames (NaN when none). */
  medianMidi: number;
  minMidi: number;
  maxMidi: number;
  /** True when there is enough pitched material to correct. */
  monophonic: boolean;
  warnings: string[];
}

export interface PsolaRegion {
  startSec: number;
  endSec: number;
}

export interface PsolaOptions {
  /** Correct only inside this region; everything outside passes through dry. */
  region?: PsolaRegion;
  onProgress?: (fraction: number) => void;
}

export interface PsolaResult {
  channels: Float32Array[];
  sampleRate: number;
  length: number;
  analysis: PsolaAnalysis;
  warnings: string[];
}

interface RawFrame {
  center: number;
  midi: number;
  confidence: number;
  period: number;
  voiced: boolean;
}

interface PitchMark {
  index: number;
  period: number;
}

interface Segment {
  startSample: number;
  endSample: number;
  marks: PitchMark[];
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clampInt(value: number, min: number, max: number): number {
  return Math.round(clamp(value, min, max));
}

function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function mixToMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return channels[0];
  const frames = channels[0].length;
  const out = new Float32Array(frames);
  const scale = 1 / channels.length;
  for (let ch = 0; ch < channels.length; ch++) {
    const data = channels[ch];
    for (let i = 0; i < frames; i++) out[i] += (data[i] || 0) * scale;
  }
  return out;
}

/**
 * Cheap anti-aliased decimation for pitch analysis only. A box average over the
 * decimation factor is enough for the low band YIN needs and does not touch the
 * audio that is ultimately synthesised.
 */
function decimateForAnalysis(
  input: Float32Array,
  sampleRate: number
): { data: Float32Array; rate: number; factor: number } {
  const factor = Math.max(1, Math.round(sampleRate / ANALYSIS_TARGET_RATE));
  const rate = sampleRate / factor;
  if (factor === 1) return { data: input, rate, factor };
  const frames = Math.floor(input.length / factor);
  const out = new Float32Array(frames);
  const inv = 1 / factor;
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    const base = i * factor;
    for (let k = 0; k < factor; k++) sum += input[base + k] || 0;
    out[i] = sum * inv;
  }
  return { data: out, rate, factor };
}

function normalizeConfidence(raw: number): number {
  return clamp(raw, 0, 1);
}

/** Frame-wise YIN on the decimated mono copy. */
function detectRawFrames(mono: Float32Array, sampleRate: number): RawFrame[] {
  const { data, rate, factor } = decimateForAnalysis(mono, sampleRate);
  if (data.length < 128) return [];
  const hop = Math.max(1, Math.round(sampleRate * PSOLA_HOP_SECONDS));
  const windowOriginal = Math.max(1024, Math.round(sampleRate * 0.06));
  const windowSize = Math.max(
    256,
    Math.round(windowOriginal / factor),
    Math.ceil((rate / MIN_ANALYSIS_HZ) * 2.4)
  );
  const half = Math.floor(windowSize / 2);
  const frames: RawFrame[] = [];
  // Keep the analysis window fully inside the signal: the first/last ~30 ms
  // stay dry, which also protects onsets and release tails from grain smearing.
  for (let center = half * factor; center <= mono.length - half * factor; center += hop) {
    const dsCenter = Math.round(center / factor);
    const start = dsCenter - half;
    const window = new Float32Array(windowSize);
    for (let i = 0; i < windowSize; i++) {
      const src = start + i;
      if (src >= 0 && src < data.length) window[i] = data[src];
    }
    const estimate = detectPitchAt(window, rate, windowSize);
    frames.push({
      center,
      midi: estimate ? estimate.midi : Number.NaN,
      confidence: estimate ? estimate.confidence : 0,
      period: estimate ? estimate.period / rate : Number.NaN,
      voiced: false,
    });
  }
  return frames;
}

/**
 * Thin wrapper around the shared YIN detector. Kept local so this module does
 * not import a second copy of the detector state and so the analysis window can
 * be trimmed to exactly the frame we want (the shared detector analyses the tail
 * of its input).
 */
function detectPitchAt(
  window: Float32Array,
  sampleRate: number,
  windowSize: number
): { midi: number; confidence: number; period: number; frequencyHz: number } | null {
  // Imported lazily at module load (static import would be fine, but keeping
  // the call here documents that the shared detector owns the maths).
  const estimate = detectPitchYin(window, sampleRate, {
    minFrequency: MIN_ANALYSIS_HZ,
    maxFrequency: Math.min(MAX_ANALYSIS_HZ, sampleRate * 0.45),
    windowSize,
    threshold: 0.14,
  });
  if (!estimate) return null;
  return {
    midi: estimate.midi,
    confidence: normalizeConfidence(estimate.confidence),
    period: estimate.period,
    frequencyHz: estimate.frequency,
  };
}

/** Repairs isolated octave errors using neighbouring voiced frames. */
function repairOctaveJumps(frames: RawFrame[]): void {
  const mids = frames.map((f) => f.midi);
  for (let i = 0; i < frames.length; i++) {
    if (!Number.isFinite(mids[i])) continue;
    const neighbours: number[] = [];
    for (let k = i - 2; k <= i + 2; k++) {
      if (k === i || k < 0 || k >= frames.length) continue;
      if (Number.isFinite(mids[k]) && frames[k].confidence > 0.25) neighbours.push(mids[k]);
    }
    if (neighbours.length < 2) continue;
    const center = median(neighbours);
    if (!Number.isFinite(center)) continue;
    const delta = mids[i] - center;
    if (Math.abs(Math.abs(delta) - 12) <= 2.2 && frames[i].confidence < 0.92) {
      mids[i] += delta > 0 ? -12 : 12;
    } else if (Math.abs(Math.abs(delta) - 19) <= 1.6 && frames[i].confidence < 0.8) {
      // A twelfth error is rare but YIN occasionally reports it on bright
      // signals; bring it back to the octave nearest the neighbours.
      mids[i] += delta > 0 ? -19 : 19;
    }
  }
  for (let i = 0; i < frames.length; i++) frames[i].midi = mids[i];
}

/** 5-point median smoothing over voiced frames (unvoiced stay NaN). */
function smoothPitchTrack(frames: RawFrame[]): void {
  const mids = frames.map((f) => f.midi);
  for (let i = 0; i < frames.length; i++) {
    if (!Number.isFinite(mids[i])) continue;
    const values: number[] = [];
    for (let k = i - 2; k <= i + 2; k++) {
      if (k < 0 || k >= frames.length) continue;
      if (Number.isFinite(mids[k])) values.push(mids[k]);
    }
    if (values.length >= 3) frames[i].midi = median(values);
  }
}

function voicedThreshold(tracking: number): number {
  // 0 => strict (0.68), 1 => permissive (0.18).
  return clamp(0.68 - 0.5 * clamp(tracking, 0, 1), 0.18, 0.75);
}

function markVoicedRuns(frames: RawFrame[], threshold: number): void {
  for (const frame of frames) frame.voiced = frame.confidence >= threshold && Number.isFinite(frame.midi);

  // Drop voiced runs shorter than 4 frames (~20 ms): those are detector noise
  // around consonants rather than a note.
  let i = 0;
  while (i < frames.length) {
    if (!frames[i].voiced) {
      i++;
      continue;
    }
    let j = i;
    while (j < frames.length && frames[j].voiced) j++;
    if (j - i < 4) for (let k = i; k < j; k++) frames[k].voiced = false;
    i = j;
  }

  // Interpolate one/two-frame dropouts inside a sustained note.
  for (let i = 1; i < frames.length - 1; i++) {
    if (frames[i].voiced) continue;
    let left = i - 1;
    while (left >= 0 && !frames[left].voiced) left--;
    let right = i + 1;
    while (right < frames.length && !frames[right].voiced) right++;
    if (left < 0 || right >= frames.length) continue;
    const gap = right - left - 1;
    if (gap > 2) continue;
    for (let k = left + 1; k < right; k++) {
      const t = (k - left) / (right - left);
      frames[k].midi = frames[left].midi + (frames[right].midi - frames[left].midi) * t;
      frames[k].confidence = Math.max(frames[k].confidence, Math.min(frames[left].confidence, frames[right].confidence));
      const periodLeft = frames[left].period;
      const periodRight = frames[right].period;
      frames[k].period = periodLeft + (periodRight - periodLeft) * t;
      frames[k].voiced = true;
    }
  }
}

function movingPitchTrend(frames: RawFrame[], radius = 40): Float32Array {
  const trend = new Float32Array(frames.length).fill(Number.NaN);
  for (let i = 0; i < frames.length; i++) {
    if (!Number.isFinite(frames[i].midi)) continue;
    let sum = 0;
    let weight = 0;
    for (let k = i - radius; k <= i + radius; k++) {
      if (k < 0 || k >= frames.length) continue;
      const f = frames[k];
      if (!f.voiced || !Number.isFinite(f.midi)) continue;
      const w = 1 - Math.abs(k - i) / (radius + 1);
      sum += f.midi * w;
      weight += w;
    }
    if (weight > 0) trend[i] = sum / weight;
  }
  return trend;
}

/**
 * Applies the shared target contract and smoothing to every voiced frame. The
 * resulting `PsolaFrame[]` is what both the synthesiser and the UI graph use.
 */
function buildCorrectedTrack(
  frames: RawFrame[],
  params: AutotuneParams,
  hopSec: number,
  sampleRate: number
): PsolaFrame[] {
  const trend = movingPitchTrend(frames);
  const out: PsolaFrame[] = frames.map((f) => ({
    timeSec: f.center / Math.max(1, sampleRate),
    midi: Number.NaN,
    confidence: f.confidence,
    voiced: f.voiced,
    targetMidi: Number.NaN,
    correctedMidi: Number.NaN,
    periodSec: f.period,
  }));

  const retuneFactor =
    params.retuneMs <= 0 ? 1 : 1 - Math.pow(0.5, (hopSec * 1000) / Math.max(1, params.retuneMs));
  const transitionFactor =
    params.transitionMs <= 0
      ? 1
      : 1 - Math.pow(0.5, (hopSec * 1000) / Math.max(1, params.transitionMs));

  let i = 0;
  while (i < frames.length) {
    if (!frames[i].voiced || !Number.isFinite(frames[i].midi)) {
      i++;
      continue;
    }
    let end = i;
    while (end + 1 < frames.length && frames[end + 1].voiced && Number.isFinite(frames[end + 1].midi)) end++;

    let glide = frames[i].midi;
    let smoothed = frames[i].midi;
    let stableFrames = 0;

    for (let k = i; k <= end; k++) {
      const frame = frames[k];
      const rawTarget = autotuneTargetMidi(frame.midi, params, frame.confidence);
      const target = rawTarget === null ? frame.midi : rawTarget;
      out[k].midi = frame.midi;
      out[k].targetMidi = target;

      glide += (target - glide) * transitionFactor;
      smoothed += (glide - smoothed) * retuneFactor;

      // Vibrato preservation is a high-pass residual around the local pitch
      // trend. Clamp and gate it so note transitions do not turn into pitch
      // overshoots: only rapid oscillation gets preserved.
      const trendValue = Number.isFinite(trend[k]) ? trend[k] : frame.midi;
      const residual = clamp(frame.midi - trendValue, -1.2, 1.2);
      const before = k > i ? frames[k - 1].midi : frame.midi;
      const after = k < end ? frames[k + 1].midi : frame.midi;
      const slope = Math.abs(after - before) * 0.5;
      const gate = clamp(1 - slope / 0.9, 0, 1);
      let corrected = smoothed + params.vibrato * residual * gate;

      // Humanize relaxes long sustained notes: the performer's intonation is
      // blended back in proportionally to how long the note has been held.
      const stable = Math.abs(residual) < 0.35;
      stableFrames = stable ? stableFrames + 1 : 0;
      const sustained = clamp(stableFrames / 24, 0, 1);
      if (params.humanize > 0 && sustained > 0) {
        corrected += (frame.midi - corrected) * 0.35 * params.humanize * sustained;
      }

      out[k].correctedMidi = corrected;
    }
    i = end + 1;
  }

  return out;
}

function correctedMidiAtSample(
  frames: PsolaFrame[],
  hopSamples: number,
  sample: number
): number {
  const position = sample / hopSamples;
  const index = Math.floor(position);
  const frac = position - index;
  const a = frames[index];
  const b = frames[Math.min(frames.length - 1, index + 1)];
  const aOk = a && a.voiced && Number.isFinite(a.correctedMidi);
  const bOk = b && b.voiced && Number.isFinite(b.correctedMidi);
  if (aOk && bOk) return a.correctedMidi + (b.correctedMidi - a.correctedMidi) * frac;
  if (aOk) return a.correctedMidi;
  if (bOk) return b.correctedMidi;
  // Nearest voiced frame within a short window (handles boundary samples).
  for (let offset = 1; offset <= 3; offset++) {
    const left = frames[index - offset];
    if (left && left.voiced && Number.isFinite(left.correctedMidi)) return left.correctedMidi;
    const right = frames[index + offset];
    if (right && right.voiced && Number.isFinite(right.correctedMidi)) return right.correctedMidi;
  }
  return Number.NaN;
}

function periodAtSample(frames: RawFrame[], hopSamples: number, sample: number): number {
  const index = clampInt(sample / hopSamples, 0, frames.length - 1);
  for (let offset = 0; offset <= 3; offset++) {
    const candidates = [index - offset, index + offset];
    for (const k of candidates) {
      if (k < 0 || k >= frames.length) continue;
      const f = frames[k];
      if (f.voiced && Number.isFinite(f.period) && f.period > 0) return f.period;
    }
  }
  return Number.NaN;
}

function findFirstPeak(
  signal: Float32Array,
  start: number,
  end: number
): number {
  const from = Math.max(0, Math.floor(start));
  const to = Math.min(signal.length - 1, Math.ceil(end));
  let best = from;
  let bestValue = -1;
  for (let i = from; i <= to; i++) {
    const v = Math.abs(signal[i] || 0);
    if (v > bestValue) {
      bestValue = v;
      best = i;
    }
  }
  return best;
}

/**
 * Refines the next pitch mark around the expected period with normalized
 * cross-correlation. The template is capped so long low notes stay cheap.
 */
function refineMark(
  signal: Float32Array,
  previous: number,
  expected: number,
  periodSamples: number
): number {
  const radius = Math.max(1, Math.round(periodSamples * MARK_SEARCH_FRACTION));
  const template = Math.max(8, Math.min(MARK_TEMPLATE_MAX, Math.round(periodSamples * 0.5)));
  const from = Math.max(template, Math.round(expected) - radius);
  const to = Math.min(signal.length - template - 1, Math.round(expected) + radius);
  if (to < from) return clampInt(expected, 0, signal.length - 1);

  let prevEnergy = 0;
  for (let k = -template; k <= template; k++) {
    const v = signal[previous + k] || 0;
    prevEnergy += v * v;
  }
  if (prevEnergy < 1e-10) return clampInt(expected, 0, signal.length - 1);

  let best = clampInt(expected, 0, signal.length - 1);
  let bestScore = -Infinity;
  for (let candidate = from; candidate <= to; candidate++) {
    let dot = 0;
    let energy = 0;
    for (let k = -template; k <= template; k++) {
      const value = signal[candidate + k] || 0;
      dot += (signal[previous + k] || 0) * value;
      energy += value * value;
    }
    if (energy < 1e-10) continue;
    // Favour the expected position when correlations are effectively tied.
    const distance = Math.abs(candidate - expected) / (radius + 1);
    const score = dot / Math.sqrt(prevEnergy * energy) - distance * 1e-4;
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

function buildSegmentMarks(
  signal: Float32Array,
  rawFrames: RawFrame[],
  analysis: PsolaAnalysis,
  hopSamples: number,
  firstFrame: number,
  lastFrame: number,
  regionStart: number,
  regionEnd: number
): Segment | null {
  const firstPeriod = rawFrames[firstFrame].period * analysis.sampleRate;
  const lastPeriod = rawFrames[lastFrame].period * analysis.sampleRate;
  if (!Number.isFinite(firstPeriod) || !Number.isFinite(lastPeriod)) return null;

  const startSample = Math.max(
    regionStart,
    Math.round(analysis.frames[firstFrame].timeSec * analysis.sampleRate - firstPeriod * 0.5)
  );
  const endSample = Math.min(
    regionEnd,
    Math.round(analysis.frames[lastFrame].timeSec * analysis.sampleRate + lastPeriod * 0.5)
  );
  if (endSample - startSample < firstPeriod * 1.5) return null;

  const first = findFirstPeak(signal, startSample, Math.min(endSample, startSample + firstPeriod));
  const marks: PitchMark[] = [];
  let mark = first;
  let guard = 0;
  const maxMarks = Math.ceil((endSample - startSample) / Math.max(1, firstPeriod * 0.5)) + 8;
  const periodSamplesAt = (sample: number): number => {
    const seconds = periodAtSample(rawFrames, hopSamples, sample);
    return Number.isFinite(seconds) && seconds > 0 ? seconds * analysis.sampleRate : firstPeriod;
  };
  marks.push({ index: mark, period: periodSamplesAt(mark) });

  while (guard++ < maxMarks) {
    const period = periodSamplesAt(mark);
    const expected = mark + period;
    if (!Number.isFinite(period) || expected >= endSample - period * 0.35) break;
    const next = refineMark(signal, mark, expected, period);
    if (next <= mark + 1 || next >= signal.length - 2) break;
    marks.push({ index: next, period: periodSamplesAt(next) });
    mark = next;
  }

  if (marks.length < 2) return null;
  return { startSample, endSample, marks };
}

interface SynthesisStats {
  wet: Float32Array[];
  mask: Float32Array;
  dryRms: number;
  wetRms: number;
  levelGain: number;
}

function synthesize(
  channels: Float32Array[],
  mono: Float32Array,
  rawFrames: RawFrame[],
  analysis: PsolaAnalysis,
  frames: PsolaFrame[],
  params: AutotuneParams,
  sampleRate: number,
  regionStart: number,
  regionEnd: number,
  onProgress?: (fraction: number) => void
): SynthesisStats {
  const length = mono.length;
  const hopSamples = Math.max(1, Math.round(sampleRate * analysis.hopSec));
  const wet = channels.map(() => new Float32Array(length));
  const wsum = new Float32Array(length);
  const mask = new Float32Array(length);
  const fadeSamples = Math.max(1, Math.round(sampleRate * FADE_SECONDS));

  // Collect voiced segments first so progress reflects the expensive pass.
  const segments: Array<{ first: number; last: number }> = [];
  let i = 0;
  while (i < frames.length) {
    if (!frames[i].voiced || !Number.isFinite(frames[i].correctedMidi)) {
      i++;
      continue;
    }
    let last = i;
    while (
      last + 1 < frames.length &&
      frames[last + 1].voiced &&
      Number.isFinite(frames[last + 1].correctedMidi)
    ) {
      last++;
    }
    segments.push({ first: i, last });
    i = last + 1;
  }

  const formantFactor = Math.pow(2, clamp(params.formantSemitones, -12, 12) / 12);
  const shiftsFormants = Math.abs(formantFactor - 1) > 1e-4;

  let drySum = 0;
  let dryCount = 0;

  segments.forEach((segment, segmentIndex) => {
    const built = buildSegmentMarks(
      mono,
      rawFrames,
      analysis,
      hopSamples,
      segment.first,
      segment.last,
      regionStart,
      regionEnd
    );
    if (!built) return;
    const marks = built.marks;
    if (marks.length < 2) return;

    const firstMark = marks[0];
    const lastMark = marks[marks.length - 1];
    const renderStart = Math.max(regionStart, firstMark.index - Math.round(firstMark.period));
    const renderEnd = Math.min(regionEnd, lastMark.index + Math.round(lastMark.period * 2));
    if (renderEnd <= renderStart) return;

    let outPos = Math.max(0, firstMark.index);
    let guard = 0;
    const maxGrains = Math.ceil((regionEnd - regionStart) / 8) + 16;
    let nearest = 0;

    while (outPos < renderEnd && guard++ < maxGrains) {
      while (
        nearest + 1 < marks.length &&
        Math.abs(marks[nearest + 1].index - outPos) <= Math.abs(marks[nearest].index - outPos)
      ) {
        nearest++;
      }
      while (nearest > 0 && Math.abs(marks[nearest - 1].index - outPos) < Math.abs(marks[nearest].index - outPos)) {
        nearest--;
      }
      const targetMidi = correctedMidiAtSample(frames, hopSamples, outPos);
      if (!Number.isFinite(targetMidi)) {
        outPos += Math.max(8, Math.round(sampleRate / 200));
        continue;
      }
      const targetPeriod = sampleRate / midiToFrequency(targetMidi);
      if (!(targetPeriod > 1)) {
        outPos += Math.max(8, Math.round(sampleRate / 200));
        continue;
      }
      const mark = marks[nearest];
      const synthesisPeriod = targetPeriod;
      // Copy-PSOLA is phase-locked when the synthesis period is an exact
      // integer multiple of the source period (most audibly at one octave
      // down): every grain is identical and the requested subharmonic never
      // appears. For that degenerate case, stretch each grain so its internal
      // period matches the synthesis period; the pitch is correct and the
      // resulting formant shift is the honest trade-off of the fallback.
      const periodRatio = synthesisPeriod / Math.max(1, mark.period);
      const nearestMultiple = Math.round(periodRatio);
      const grainStretch =
        nearestMultiple >= 2 && Math.abs(periodRatio - nearestMultiple) < 0.004
          ? periodRatio
          : 1;
      const half = Math.max(2, Math.round(Math.max(mark.period, synthesisPeriod) * 1.01));
      const sourceMin = Math.max(0, built.startSample);
      const sourceMax = Math.min(channels[0].length - 1, built.endSample);
      const outputStart = Math.round(outPos);

      for (let j = -half; j <= half; j++) {
        const outIndex = outputStart + j;
        if (outIndex < regionStart || outIndex >= regionEnd || outIndex < 0 || outIndex >= length) continue;
        const sourceOffset = shiftsFormants
          ? (j * formantFactor) / grainStretch
          : j / grainStretch;
        let sourceIndex = Math.round(mark.index + sourceOffset);
        if (sourceIndex < sourceMin) sourceIndex = sourceMin;
        else if (sourceIndex > sourceMax) sourceIndex = sourceMax;
        const window = 0.5 + 0.5 * Math.cos((Math.PI * j) / half);
        if (window <= 0) continue;
        for (let ch = 0; ch < channels.length; ch++) {
          wet[ch][outIndex] += (channels[ch][sourceIndex] || 0) * window;
        }
        wsum[outIndex] += window;
      }

      outPos += synthesisPeriod;
    }

    // Raised-cosine in/out at segment edges so unvoiced consonants and silence
    // pass through without a click where the wet signal starts or stops.
    const maskStart = Math.max(regionStart, Math.round(firstMark.index));
    const maskEnd = Math.min(regionEnd, Math.round(lastMark.index + lastMark.period));
    for (let s = maskStart; s < maskEnd; s++) {
      const inFade = Math.min(1, (s - maskStart + 1) / fadeSamples);
      const outFade = Math.min(1, (maskEnd - s) / fadeSamples);
      const value = Math.min(inFade, outFade);
      if (value > mask[s]) mask[s] = value;
    }

    if (onProgress) onProgress(0.55 + (0.35 * (segmentIndex + 1)) / Math.max(1, segments.length));
  });

  // Normalise the overlap-add so changing grain spacing never changes level.
  for (let s = 0; s < length; s++) {
    const sum = wsum[s];
    if (sum > 1e-3) {
      const inv = 1 / sum;
      for (let ch = 0; ch < wet.length; ch++) wet[ch][s] *= inv;
    }
  }

  // Match the corrected RMS to the dry RMS inside the corrected region. This
  // also compensates for the slight energy loss of averaging phase-shifted
  // grains, keeping the slice at its original level.
  for (let s = 0; s < length; s++) {
    if (mask[s] < 0.5) continue;
    const dry = mono[s] || 0;
    drySum += dry * dry;
    dryCount++;
  }
  let wetSum = 0;
  let wetCount = 0;
  for (let s = 0; s < length; s++) {
    if (mask[s] < 0.5) continue;
    let value = 0;
    for (let ch = 0; ch < wet.length; ch++) value += wet[ch][s];
    value /= Math.max(1, wet.length);
    wetSum += value * value;
    wetCount++;
  }
  const dryRms = dryCount > 0 ? Math.sqrt(drySum / dryCount) : 0;
  const wetRms = wetCount > 0 ? Math.sqrt(wetSum / wetCount) : 0;
  const levelGain = dryRms > 1e-6 && wetRms > 1e-6 ? clamp(dryRms / wetRms, 0.25, 4) : 1;

  if (onProgress) onProgress(0.95);
  return { wet, mask, dryRms, wetRms, levelGain };
}

/** Analysis-only entry point (no synthesis) for UI graphs and quick checks. */
export function analyzePsolaPitch(
  inputChannels: Float32Array[],
  sampleRate: number,
  params: AutotuneParams,
  options: Pick<PsolaOptions, "region" | "onProgress"> = {}
): PsolaAnalysis {
  return prepareAnalysis(inputChannels, sampleRate, params, options).analysis;
}

interface PreparedAnalysis {
  mono: Float32Array;
  rawFrames: RawFrame[];
  analysis: PsolaAnalysis;
  regionStart: number;
  regionEnd: number;
  length: number;
}

function prepareAnalysis(
  inputChannels: Float32Array[],
  sampleRate: number,
  params: AutotuneParams,
  options: Pick<PsolaOptions, "region" | "onProgress"> = {}
): PreparedAnalysis {
  const length = inputChannels[0]?.length ?? 0;
  const duration = length / Math.max(1, sampleRate);
  const regionStart = clampInt(
    (options.region?.startSec ?? 0) * sampleRate,
    0,
    Math.max(0, length - 1)
  );
  const regionEnd = clampInt(
    (options.region?.endSec ?? duration) * sampleRate,
    regionStart + 1,
    Math.max(regionStart + 1, length)
  );
  const mono = mixToMono(inputChannels);
  options.onProgress?.(0.05);
  const rawFrames = detectRawFrames(mono, sampleRate);
  options.onProgress?.(0.7);
  repairOctaveJumps(rawFrames);
  smoothPitchTrack(rawFrames);
  markVoicedRuns(rawFrames, voicedThreshold(params.tracking));
  const hopSamples = Math.max(1, Math.round(sampleRate * PSOLA_HOP_SECONDS));
  const analysis = buildAnalysis(
    sampleRate,
    duration,
    rawFrames,
    params,
    hopSamples,
    regionStart,
    regionEnd
  );
  options.onProgress?.(1);
  return { mono, rawFrames, analysis, regionStart, regionEnd, length };
}

/** Runs analysis + correction over PCM channels. */
export function psolaPitchCorrect(
  inputChannels: Float32Array[],
  sampleRate: number,
  params: AutotuneParams,
  options: PsolaOptions = {}
): PsolaResult {
  const channels = inputChannels.map((channel) => channel.slice());
  if (channels.length === 0 || channels[0].length === 0 || !(sampleRate > 0)) {
    return {
      channels: inputChannels.map((channel) => new Float32Array(channel)),
      sampleRate,
      length: channels[0]?.length ?? 0,
      analysis: emptyAnalysis(sampleRate, channels[0]?.length ?? 0),
      warnings: ["No audio to correct."],
    };
  }
  const length = channels[0].length;
  const prepared = prepareAnalysis(channels, sampleRate, params, options);
  const { mono, rawFrames, analysis, regionStart, regionEnd } = prepared;
  const frames = analysis.frames;

  const warnings = analysis.warnings.slice();
  if (!analysis.monophonic) {
    return {
      channels,
      sampleRate,
      length,
      analysis,
      warnings,
    };
  }

  const stats = synthesize(
    channels,
    mono,
    rawFrames,
    analysis,
    frames,
    params,
    sampleRate,
    regionStart,
    regionEnd,
    options.onProgress
  );

  // Mix and final safety limit.
  const mix = clamp(params.mix, 0, 1);
  const out: Float32Array[] = channels.map(() => new Float32Array(length));
  let dryPeak = 0;
  let mixedPeak = 0;
  for (let ch = 0; ch < channels.length; ch++) {
    const dry = channels[ch];
    const wet = stats.wet[ch];
    const target = out[ch];
    for (let s = 0; s < length; s++) {
      const wetGain = mix * stats.mask[s];
      const value = dry[s] * (1 - wetGain) + wet[s] * stats.levelGain * wetGain;
      target[s] = value;
      const av = Math.abs(dry[s]);
      if (av > dryPeak) dryPeak = av;
      const mv = Math.abs(value);
      if (mv > mixedPeak) mixedPeak = mv;
    }
  }
  const limit = Math.max(0.999, dryPeak);
  if (mixedPeak > limit + 1e-6) {
    const scale = limit / mixedPeak;
    // Only the corrected region may be scaled. Scaling the whole buffer would
    // alter samples outside a selected slice, which must pass through dry.
    for (const channel of out) {
      for (let s = 0; s < channel.length; s++) {
        if (stats.mask[s] > 0) channel[s] *= scale;
      }
    }
  }

  if (analysis.voicedRatio > 0 && analysis.voicedRatio < 0.25) {
    warnings.push(
      "Only a small part of the selection is pitched; unpitched material passes through unchanged."
    );
  }
  options.onProgress?.(1);
  return { channels: out, sampleRate, length, analysis, warnings };
}

function emptyAnalysis(sampleRate: number, length: number): PsolaAnalysis {
  return {
    sampleRate,
    durationSec: length / Math.max(1, sampleRate),
    hopSec: PSOLA_HOP_SECONDS,
    frames: [],
    voicedRatio: 0,
    medianMidi: Number.NaN,
    minMidi: Number.NaN,
    maxMidi: Number.NaN,
    monophonic: false,
    warnings: ["No pitched content detected."],
  };
}

function buildAnalysis(
  sampleRate: number,
  durationSec: number,
  rawFrames: RawFrame[],
  params: AutotuneParams,
  hopSamples: number,
  regionStart: number,
  regionEnd: number
): PsolaAnalysis {
  const frames = buildCorrectedTrack(rawFrames, params, PSOLA_HOP_SECONDS, sampleRate);

  const inRegion = (frame: RawFrame) =>
    frame.center >= regionStart - hopSamples && frame.center <= regionEnd + hopSamples;
  let regionFrames = 0;
  let voicedFrames = 0;
  const voicedMids: number[] = [];
  const confidences: number[] = [];
  for (let k = 0; k < frames.length; k++) {
    if (!inRegion(rawFrames[k])) continue;
    regionFrames++;
    if (frames[k].voiced && Number.isFinite(frames[k].midi)) {
      voicedFrames++;
      voicedMids.push(frames[k].midi);
      confidences.push(frames[k].confidence);
    }
  }
  const voicedRatio = regionFrames > 0 ? voicedFrames / regionFrames : 0;
  const medianMidi = voicedMids.length > 0 ? median(voicedMids) : Number.NaN;
  const minMidi = voicedMids.length > 0 ? Math.min(...voicedMids) : Number.NaN;
  const maxMidi = voicedMids.length > 0 ? Math.max(...voicedMids) : Number.NaN;
  const medianConfidence = confidences.length > 0 ? median(confidences) : 0;
  const monophonic =
    voicedMids.length >= 4 &&
    voicedRatio >= 0.1 &&
    Number.isFinite(medianMidi) &&
    medianConfidence >= 0.18 &&
    durationSec > 0.03;

  const warnings: string[] = [];
  if (!monophonic) {
    warnings.push(
      "Auto-Tune Studio is monophonic: no reliable single pitch was found. Percussion, noise and chords pass through untouched."
    );
  } else if (medianConfidence < 0.35) {
    warnings.push("Low pitch confidence — correction may be partial on this source.");
  }
  if (durationSec < 0.12) {
    warnings.push("Selection is very short; corrections under ~120 ms are unreliable.");
  }
  if (params.retuneMs <= 0 && params.humanize > 0.6) {
    warnings.push("Instant retune with heavy humanize is contradictory; the result stays close to the source.");
  }

  return {
    sampleRate,
    durationSec,
    hopSec: PSOLA_HOP_SECONDS,
    frames,
    voicedRatio,
    medianMidi,
    minMidi,
    maxMidi,
    monophonic,
    warnings,
  };
}

/** Median detected MIDI for a frame range (used by UI readouts/tests). */
export function medianMidiInRegion(
  analysis: PsolaAnalysis,
  startSec = 0,
  endSec = analysis.durationSec
): number {
  const values: number[] = [];
  for (const frame of analysis.frames) {
    if (frame.timeSec < startSec || frame.timeSec > endSec) continue;
    if (frame.voiced && Number.isFinite(frame.midi)) values.push(frame.midi);
  }
  return values.length > 0 ? median(values) : Number.NaN;
}

/** Median corrected MIDI in a region. */
export function medianCorrectedMidiInRegion(
  analysis: PsolaAnalysis,
  startSec = 0,
  endSec = analysis.durationSec
): number {
  const values: number[] = [];
  for (const frame of analysis.frames) {
    if (frame.timeSec < startSec || frame.timeSec > endSec) continue;
    if (frame.voiced && Number.isFinite(frame.correctedMidi)) values.push(frame.correctedMidi);
  }
  return values.length > 0 ? median(values) : Number.NaN;
}
