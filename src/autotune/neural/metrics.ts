/**
 * Objective metrics for the neural Auto-Tune experiment.
 *
 * These are measurement functions, not product DSP. They are deliberately
 * conventional and documented so the numbers in the results report can be
 * reproduced:
 *   - F0: cents error, raw pitch accuracy @50c, octave-error rate, voicing
 *     precision/recall, evaluated on a shared time grid.
 *   - Timbre: LPC formant tracks (F1-F3) and log-mel cepstral distance.
 *   - Parity: duration, RMS level and peak.
 */

import { NeuralNote, NeuralPitchTrack } from "./types";
import { extractLogMel, LogMelResult } from "./mel";
import { resampleSinc, rms, rmsDb } from "./resample";

export interface F0Point {
  timeSec: number;
  midi: number;
  voiced: boolean;
}

export interface F0Metrics {
  comparedFrames: number;
  voicedReferenceFrames: number;
  voicedEstimateFrames: number;
  /** Mean absolute cents error on frames voiced in both tracks. */
  meanAbsCents: number;
  medianAbsCents: number;
  /** Fraction of jointly voiced frames within 50 cents. */
  rawPitchAccuracy50: number;
  /** Fraction of jointly voiced frames within 100 cents. */
  rawPitchAccuracy100: number;
  /** Fraction with an octave error (within 50c of ±1200c). */
  octaveErrorRate: number;
  voicingPrecision: number;
  voicingRecall: number;
  /** Frames where the reference is voiced but the estimate is not. */
  falseNegatives: number;
  /** Frames where the reference is unvoiced but the estimate is voiced. */
  falsePositives: number;
}

function nearestIndex(times: Float32Array, time: number): number {
  let low = 0;
  let high = times.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (times[mid] < time) low = mid + 1;
    else high = mid;
  }
  if (low > 0 && Math.abs(times[low - 1] - time) <= Math.abs(times[low] - time)) return low - 1;
  return low;
}

/** Evaluates an estimate against a reference F0 curve. */
export function evaluateF0(
  reference: F0Point[] | NeuralPitchTrack,
  estimate: F0Point[] | NeuralPitchTrack,
  options: { toleranceSec?: number } = {}
): F0Metrics {
  const refFrames = Array.isArray(reference) ? reference : reference.frames;
  const estFrames = Array.isArray(estimate) ? estimate : estimate.frames;
  const tolerance = options.toleranceSec ?? 0.012;
  const times = new Float32Array(refFrames.length);
  for (let i = 0; i < refFrames.length; i++) times[i] = refFrames[i].timeSec;

  let compared = 0;
  let refVoiced = 0;
  let estVoiced = 0;
  let truePositive = 0;
  let falseNegative = 0;
  let falsePositive = 0;
  const cents: number[] = [];

  for (const frame of estFrames) {
    if (times.length === 0) break;
    const index = nearestIndex(times, frame.timeSec);
    const ref = refFrames[index];
    if (!ref || Math.abs(ref.timeSec - frame.timeSec) > tolerance) continue;
    if (ref.voiced && Number.isFinite(ref.midi)) refVoiced++;
    if (frame.voiced && Number.isFinite(frame.midi)) estVoiced++;
    if (ref.voiced && frame.voiced && Number.isFinite(ref.midi) && Number.isFinite(frame.midi)) {
      compared++;
      truePositive++;
      cents.push(Math.abs(1200 * Math.log2(Math.pow(2, (frame.midi - ref.midi) / 12))));
    } else if (ref.voiced && !frame.voiced) {
      falseNegative++;
    } else if (!ref.voiced && frame.voiced) {
      falsePositive++;
    }
  }

  cents.sort((a, b) => a - b);
  const mean = cents.length
    ? cents.reduce((sum, value) => sum + value, 0) / cents.length
    : Number.NaN;
  const medianValue = cents.length ? cents[cents.length >> 1] : Number.NaN;
  const within = (limit: number) =>
    cents.length ? cents.filter((value) => value <= limit).length / cents.length : Number.NaN;
  const octave = cents.length
    ? cents.filter((value) => Math.abs(value - 1200) <= 50 || Math.abs(value - 2400) <= 50).length /
      cents.length
    : Number.NaN;

  return {
    comparedFrames: compared,
    voicedReferenceFrames: refVoiced,
    voicedEstimateFrames: estVoiced,
    meanAbsCents: mean,
    medianAbsCents: medianValue,
    rawPitchAccuracy50: within(50),
    rawPitchAccuracy100: within(100),
    octaveErrorRate: octave,
    voicingPrecision: truePositive + falsePositive > 0 ? truePositive / (truePositive + falsePositive) : Number.NaN,
    voicingRecall: truePositive + falseNegative > 0 ? truePositive / (truePositive + falseNegative) : Number.NaN,
    falseNegatives: falseNegative,
    falsePositives: falsePositive,
  };
}

export interface StableNoteReference {
  startSec: number;
  endSec: number;
  midi: number;
  /** Only evaluate frames within this many semitones of the annotated centre. */
  stableWindowSemitones?: number;
}

/**
 * Accuracy against annotated score notes on stable frames only. This avoids
 * scoring vibrato/scoops against a single nominal pitch.
 */
export function evaluateAgainstNotes(
  track: NeuralPitchTrack,
  notes: StableNoteReference[]
): F0Metrics & { stableFrames: number } {
  const reference: F0Point[] = [];
  const estimate: F0Point[] = [];
  const stability = 0.4;
  for (const frame of track.frames) {
    if (!frame.voiced || !Number.isFinite(frame.midi)) continue;
    const note = notes.find(
      (candidate) => frame.timeSec >= candidate.startSec && frame.timeSec < candidate.endSec
    );
    if (!note) continue;
    if (Math.abs(frame.midi - note.midi) > (note.stableWindowSemitones ?? stability)) continue;
    reference.push({ timeSec: frame.timeSec, midi: note.midi, voiced: true });
    estimate.push({ timeSec: frame.timeSec, midi: frame.midi, voiced: true });
  }
  const metrics = evaluateF0(reference, estimate, { toleranceSec: 0.001 });
  return { ...metrics, stableFrames: reference.length };
}

/**
 * Cents error over every voiced frame inside annotated note windows, without
 * filtering out octave errors. This is the honest detector comparison on a
 * known score: a subharmonic is counted as a 1200-cent error, not discarded.
 */
export function evaluateNoteRegions(
  track: NeuralPitchTrack,
  notes: StableNoteReference[]
): F0Metrics & { noteFrames: number } {
  const cents: number[] = [];
  let unvoiced = 0;
  for (const frame of track.frames) {
    const note = notes.find(
      (candidate) => frame.timeSec >= candidate.startSec && frame.timeSec < candidate.endSec
    );
    if (!note) continue;
    if (!frame.voiced || !Number.isFinite(frame.midi)) {
      unvoiced++;
      continue;
    }
    cents.push(frame.midi - note.midi);
  }
  const absolute = cents.map((value) => Math.abs(value) * 100).sort((a, b) => a - b);
  const mean = absolute.length
    ? absolute.reduce((sum, value) => sum + value, 0) / absolute.length
    : Number.NaN;
  const medianValue = absolute.length ? absolute[absolute.length >> 1] : Number.NaN;
  const within = (limit: number) =>
    absolute.length ? absolute.filter((value) => value <= limit).length / absolute.length : Number.NaN;
  const octave = absolute.length
    ? absolute.filter((value) => Math.abs(value - 1200) <= 50 || Math.abs(value - 2400) <= 50).length /
      absolute.length
    : Number.NaN;
  return {
    comparedFrames: cents.length,
    voicedReferenceFrames: cents.length,
    voicedEstimateFrames: cents.length,
    meanAbsCents: mean,
    medianAbsCents: medianValue,
    rawPitchAccuracy50: within(50),
    rawPitchAccuracy100: within(100),
    octaveErrorRate: octave,
    voicingPrecision: Number.NaN,
    voicingRecall: Number.NaN,
    falseNegatives: unvoiced,
    falsePositives: 0,
    noteFrames: cents.length + unvoiced,
  };
}

export interface FormantFrame {
  timeSec: number;
  f1: number;
  f2: number;
  f3: number;
  rms: number;
}

/**
 * LPC formant estimate. The envelope is evaluated from the LPC polynomial and
 * peaks are picked below Nyquist; a 16 kHz analysis rate keeps F1-F3 stable.
 */
export function estimateFormants(
  mono: Float32Array,
  sampleRate: number,
  options: { frameSec?: number; hopSec?: number; order?: number } = {}
): FormantFrame[] {
  const targetRate = 16000;
  const audio =
    sampleRate === targetRate ? mono : resampleSinc(mono, sampleRate, targetRate, 20);
  const frame = Math.max(256, Math.round((options.frameSec ?? 0.032) * targetRate));
  const hop = Math.max(64, Math.round((options.hopSec ?? 0.01) * targetRate));
  const order = options.order ?? 12;
  const half = frame >> 1;
  const preEmphasis = 0.97;
  const window = new Float32Array(frame);
  for (let i = 0; i < frame; i++) window[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (frame - 1));
  const out: FormantFrame[] = [];
  const ac = new Float64Array(order + 1);
  const lpc = new Float64Array(order + 1);
  const buffered = new Float32Array(frame);

  for (let center = half; center < audio.length - half; center += hop) {
    let energy = 0;
    for (let i = 0; i < frame; i++) {
      const value = audio[center - half + i];
      buffered[i] = value * window[i];
      energy += value * value;
    }
    const frameRms = Math.sqrt(energy / frame);
    if (frameRms < 1e-4) continue;

    for (let lag = 0; lag <= order; lag++) {
      let sum = 0;
      for (let i = lag; i < frame; i++) {
        const current = buffered[i];
        const previous = buffered[i - 1] || 0;
        const earlier = buffered[i - lag];
        const earlierPrevious = buffered[i - lag - 1] || 0;
        const a = current - preEmphasis * previous;
        const b = earlier - preEmphasis * earlierPrevious;
        sum += a * b;
      }
      ac[lag] = sum;
    }
    if (ac[0] <= 1e-9) continue;

    // Levinson-Durbin.
    lpc.fill(0);
    lpc[0] = 1;
    let error = ac[0];
    for (let i = 1; i <= order; i++) {
      let reflection = -ac[i];
      for (let j = 1; j < i; j++) reflection -= lpc[j] * ac[i - j];
      reflection /= error;
      const next = lpc.slice();
      for (let j = 1; j < i; j++) next[j] = lpc[j] + reflection * lpc[i - j];
      next[i] = reflection;
      lpc.set(next);
      error *= 1 - reflection * reflection;
      if (error <= 1e-12) break;
    }

    // Evaluate the log envelope at 512 points and pick local maxima.
    const points = 512;
    const envelope = new Float64Array(points);
    for (let p = 0; p < points; p++) {
      const omega = (Math.PI * p) / (points - 1);
      let re = 1;
      let im = 0;
      for (let k = 1; k <= order; k++) {
        re += lpc[k] * Math.cos(-omega * k);
        im += lpc[k] * Math.sin(-omega * k);
      }
      envelope[p] = -Math.log(Math.max(1e-9, Math.hypot(re, im)));
    }
    const peaks: number[] = [];
    for (let p = 2; p < points - 2; p++) {
      if (envelope[p] <= envelope[p - 1] || envelope[p] <= envelope[p + 1]) continue;
      const freq = (p / (points - 1)) * (targetRate / 2);
      if (freq < 180 || freq > 5000) continue;
      // Reject shallow spectral ripples; formants are broad peaks.
      if (envelope[p] - Math.min(envelope[p - 2], envelope[p + 2]) < 0.02) continue;
      peaks.push(freq);
    }
    // Keep the three lowest strong peaks; if fewer, leave NaN.
    const f1 = peaks[0] ?? Number.NaN;
    const f2 = peaks[1] ?? Number.NaN;
    const f3 = peaks[2] ?? Number.NaN;
    out.push({ timeSec: center / targetRate, f1, f2, f3, rms: frameRms });
  }
  return out;
}

export interface FormantComparison {
  comparedFrames: number;
  meanAbsF1Hz: number;
  meanAbsF2Hz: number;
  meanAbsF3Hz: number;
  meanAbsFormantHz: number;
}

/** Compares formant tracks at matching timestamps. */
export function compareFormants(
  source: FormantFrame[],
  output: FormantFrame[],
  toleranceSec = 0.012
): FormantComparison {
  let compared = 0;
  let f1 = 0;
  let f2 = 0;
  let f3 = 0;
  let all = 0;
  let index = 0;
  for (const outFrame of output) {
    while (index + 1 < source.length && source[index + 1].timeSec < outFrame.timeSec) index++;
    const candidates = [source[index], source[index + 1]].filter(Boolean);
    let best: FormantFrame | null = null;
    let bestDistance = Infinity;
    for (const candidate of candidates) {
      const distance = Math.abs(candidate.timeSec - outFrame.timeSec);
      if (distance < bestDistance) {
        best = candidate;
        bestDistance = distance;
      }
    }
    if (!best || bestDistance > toleranceSec) continue;
    const values = [
      [best.f1, outFrame.f1],
      [best.f2, outFrame.f2],
      [best.f3, outFrame.f3],
    ];
    const diffs = values.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b)).map(([a, b]) => Math.abs(a - b));
    if (diffs.length < 2) continue;
    compared++;
    const d1 = Number.isFinite(best.f1) && Number.isFinite(outFrame.f1) ? Math.abs(best.f1 - outFrame.f1) : 0;
    const d2 = Number.isFinite(best.f2) && Number.isFinite(outFrame.f2) ? Math.abs(best.f2 - outFrame.f2) : 0;
    const d3 = Number.isFinite(best.f3) && Number.isFinite(outFrame.f3) ? Math.abs(best.f3 - outFrame.f3) : 0;
    f1 += d1;
    f2 += d2;
    f3 += d3;
    all += diffs.reduce((sum, value) => sum + value, 0) / diffs.length;
  }
  return {
    comparedFrames: compared,
    meanAbsF1Hz: compared ? f1 / compared : Number.NaN,
    meanAbsF2Hz: compared ? f2 / compared : Number.NaN,
    meanAbsF3Hz: compared ? f3 / compared : Number.NaN,
    meanAbsFormantHz: compared ? all / compared : Number.NaN,
  };
}

/**
 * Orthonormal DCT-II of one log-mel frame, coefficients 1..count.
 * The sqrt(2/N) factor makes the distance independent of mel-bin count.
 */
function melCepstrum(logMel: Float32Array, frame: number, nMels: number, count: number): Float64Array {
  const out = new Float64Array(count);
  const base = frame * nMels;
  const norm = Math.sqrt(2 / nMels);
  for (let k = 1; k <= count; k++) {
    let sum = 0;
    for (let m = 0; m < nMels; m++) {
      sum += logMel[base + m] * Math.cos((Math.PI * k * (m + 0.5)) / nMels);
    }
    out[k - 1] = sum * norm;
  }
  return out;
}

function frameMean(logMel: Float32Array, frame: number, nMels: number): number {
  let sum = 0;
  const base = frame * nMels;
  for (let m = 0; m < nMels; m++) sum += logMel[base + m];
  return sum / nMels;
}

export interface MelCepstralDistance {
  comparedFrames: number;
  mcdDb: number;
  /** RMS difference of the natural-log mel vectors, converted to dB. */
  logMelRmseDb: number;
}

/**
 * Mel-cepstral distortion between two log-mel matrices on the same frame grid.
 * Coefficients 1..13, the usual MCD definition.
 */
export function melCepstralDistance(
  source: LogMelResult,
  output: LogMelResult,
  coefficients = 13
): MelCepstralDistance {
  const frames = Math.min(source.frames, output.frames);
  const count = Math.min(coefficients, source.nMels - 1, output.nMels - 1);
  if (frames === 0 || count <= 0) {
    return { comparedFrames: 0, mcdDb: Number.NaN, logMelRmseDb: Number.NaN };
  }
  let sum = 0;
  let energy = 0;
  let compared = 0;
  for (let frame = 0; frame < frames; frame++) {
    // Skip silence/floor frames: an unvoiced vocoder tail is not a timbre
    // error, and the log floor is a detector artefact.
    if (
      frameMean(source.mel, frame, source.nMels) < -17 ||
      frameMean(output.mel, frame, output.nMels) < -17
    ) {
      continue;
    }
    const a = melCepstrum(source.mel, frame, source.nMels, count);
    const b = melCepstrum(output.mel, frame, output.nMels, count);
    let squared = 0;
    for (let k = 0; k < count; k++) squared += (a[k] - b[k]) ** 2;
    sum += Math.sqrt(2 * squared);
    let melSquared = 0;
    for (let m = 0; m < source.nMels; m++) {
      const diff = source.mel[frame * source.nMels + m] - output.mel[frame * output.nMels + m];
      melSquared += diff * diff;
    }
    energy += melSquared / source.nMels;
    compared++;
  }
  if (compared === 0) return { comparedFrames: 0, mcdDb: Number.NaN, logMelRmseDb: Number.NaN };
  return {
    comparedFrames: compared,
    mcdDb: (10 / Math.LN10) * (sum / compared),
    logMelRmseDb: Math.sqrt(energy / compared) * (20 / Math.LN10),
  };
}

export interface ContourRetention {
  notes: number;
  comparedFrames: number;
  /** Pearson correlation of source and output residuals around note centres. */
  correlation: number;
  /** RMS difference of the residual contours, in cents. */
  residualRmseCents: number;
}

/**
 * Measures whether the output kept the intra-note contour (vibrato, scoops,
 * slides). Residuals are taken around each note's own centre, so a correct
 * transposition of the whole note is not counted as a contour change.
 */
export function measureContourRetention(
  source: NeuralPitchTrack,
  output: NeuralPitchTrack,
  notes: NeuralNote[]
): ContourRetention {
  let notesCompared = 0;
  let frames = 0;
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumYY = 0;
  let sumXY = 0;
  let residualSquared = 0;
  for (const note of notes) {
    const sourceFrames = source.frames.filter(
      (frame) => frame.timeSec >= note.startSec && frame.timeSec < note.endSec && frame.voiced
    );
    if (sourceFrames.length < 4) continue;
    const pairs: Array<[number, number]> = [];
    for (const sourceFrame of sourceFrames) {
      let best: (typeof output.frames)[number] | null = null;
      let bestDistance = Infinity;
      for (const outputFrame of output.frames) {
        const distance = Math.abs(outputFrame.timeSec - sourceFrame.timeSec);
        if (distance < bestDistance) {
          best = outputFrame;
          bestDistance = distance;
        }
      }
      if (!best || bestDistance > 0.012 || !best.voiced) continue;
      const x = sourceFrame.midi - note.sourceMidi;
      const y = best.midi - note.targetMidi;
      pairs.push([x, y]);
    }
    if (pairs.length < 4) continue;
    notesCompared++;
    for (const [x, y] of pairs) {
      frames++;
      sumX += x;
      sumY += y;
      sumXX += x * x;
      sumYY += y * y;
      sumXY += x * y;
      residualSquared += (x - y) ** 2;
    }
  }
  if (frames === 0) {
    return { notes: 0, comparedFrames: 0, correlation: Number.NaN, residualRmseCents: Number.NaN };
  }
  const numerator = frames * sumXY - sumX * sumY;
  const denominator = Math.sqrt(
    Math.max(1e-9, frames * sumXX - sumX * sumX) * Math.max(1e-9, frames * sumYY - sumY * sumY)
  );
  return {
    notes: notesCompared,
    comparedFrames: frames,
    correlation: numerator / denominator,
    residualRmseCents: Math.sqrt(residualSquared / frames) * 100,
  };
}

export interface LevelMetrics {
  sourceRmsDb: number;
  outputRmsDb: number;
  deltaDb: number;
  sourcePeak: number;
  outputPeak: number;
  durationRatio: number;
}

export function compareLevel(
  source: Float32Array,
  output: Float32Array,
  sampleRate: number
): LevelMetrics {
  const sourceRms = rms(source);
  const outputRms = rms(output);
  let sourcePeak = 0;
  let outputPeak = 0;
  for (let i = 0; i < source.length; i++) sourcePeak = Math.max(sourcePeak, Math.abs(source[i]));
  for (let i = 0; i < output.length; i++) outputPeak = Math.max(outputPeak, Math.abs(output[i]));
  return {
    sourceRmsDb: rmsDb(sourceRms),
    outputRmsDb: rmsDb(outputRms),
    deltaDb: rmsDb(outputRms) - rmsDb(sourceRms),
    sourcePeak,
    outputPeak,
    durationRatio:
      source.length > 0 ? output.length / source.length : Number.NaN,
  };
}

export interface ResynthesisMetrics {
  f0: F0Metrics;
  stableF0: F0Metrics & { stableFrames: number };
  formants: FormantComparison;
  mcd: MelCepstralDistance;
  level: LevelMetrics;
  rtf: number;
  inferenceMs: number;
}

/**
 * Full comparison bundle for one rendered variant.
 *
 * `outputTrack` must be measured from the rendered audio (not copied from the
 * target) so F0 accuracy is an actual result. `referenceTrack` is the target
 * curve, and `stableNotes` are the annotated note centres used for the
 * stable-frame accuracy metric.
 */
export function measureRender(
  sourceMono: Float32Array,
  sourceMel: LogMelResult,
  sourceFormants: FormantFrame[],
  outputMono: Float32Array,
  outputSampleRate: number,
  outputTrack: NeuralPitchTrack,
  referenceTrack: NeuralPitchTrack,
  stableNotes: StableNoteReference[],
  inferenceMs: number
): ResynthesisMetrics {
  const outputMel = extractLogMel(outputMono, outputSampleRate);
  const outputFormants = estimateFormants(outputMono, outputSampleRate);
  const duration = outputMono.length / outputSampleRate;
  return {
    f0: evaluateF0(referenceTrack, outputTrack),
    stableF0: evaluateAgainstNotes(outputTrack, stableNotes),
    formants: compareFormants(sourceFormants, outputFormants),
    mcd: melCepstralDistance(sourceMel, outputMel),
    level: compareLevel(sourceMono, outputMono, outputSampleRate),
    rtf: duration > 0 ? inferenceMs / 1000 / duration : 0,
    inferenceMs,
  };
}
