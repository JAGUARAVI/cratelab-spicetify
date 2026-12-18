import { computeSpectrogram, hzToBin } from "./stft";

/**
 * Onset detection: multi-band log-spectral flux.
 *
 * Splitting the flux into low/mid/high groups keeps kick-driven and
 * hat-driven material both represented, which is what tempo tracking and drum
 * classification need. The envelope is mean-removed and half-wave rectified so
 * sustained pads do not look like a stream of onsets.
 */
export interface OnsetEnvelope {
  /** Onset strength per frame, mean-removed and normalised to 0..1. */
  values: Float32Array;
  /**
   * Uncompressed, un-detrended flux normalised to 0..1. Accent/beat-strength
   * measurements use this: log compression flattens the loudness difference
   * between a kick and a hat, which is exactly the cue tempo tracking needs.
   */
  valuesRaw: Float32Array;
  /** Raw positive flux (before mean removal), useful for transient weighting. */
  flux: Float32Array;
  /** Low-band (<200 Hz) positive flux per frame (kick/808 emphasis). */
  lowFlux: Float32Array;
  /** High-band (>2 kHz) positive flux per frame (hat/snare emphasis). */
  highFlux: Float32Array;
  /** Low-band (<200 Hz) log energy per frame, used for downbeat accents. */
  lowEnergy: Float32Array;
  times: Float32Array;
  frameRate: number;
  hopSize: number;
  sampleRate: number;
  fftSize: number;
  /** Offset from frame start to the centre of the analysis window (seconds). */
  windowCenterSec: number;
  /**
   * Strength of a transient exactly at sample 0 (0..1). A loop/one-shot cut on
   * a hit has no prior frame for flux, so this is measured directly from the
   * signal's head RMS versus its loudest 30 ms window.
   */
  attackAtStart: number;
}

export interface OnsetOptions {
  fftSize?: number;
  /** Analysis hop in seconds; defaults to ~5.8 ms. */
  hopSeconds?: number;
  /** Frame count ceiling (long files grow the hop). */
  maxFrames?: number;
}

const LOG_COMPRESSION = 250;
/** Compression applied to the summed band flux (see computeOnsetEnvelope). */
const ONTO_ENVELOPE_COMPRESSION = 400;

export function computeOnsetEnvelope(
  signal: Float32Array,
  sampleRate: number,
  options: OnsetOptions = {}
): OnsetEnvelope {
  const fftSize = options.fftSize ?? 1024;
  const hopSeconds = options.hopSeconds ?? 0.0058;
  const hopSize = Math.max(1, Math.round(sampleRate * hopSeconds));
  const spec = computeSpectrogram(signal, sampleRate, {
    fftSize,
    hopSize,
    window: "hann",
    maxFrames: options.maxFrames ?? 12000,
  });

  const frames = spec.frameCount;
  const values = new Float32Array(frames);
  const flux = new Float32Array(frames);
  const valuesRaw = new Float32Array(frames);
  const lowFluxOut = new Float32Array(frames);
  const highFluxOut = new Float32Array(frames);
  const lowEnergy = new Float32Array(frames);
  const times = new Float32Array(frames);
  const bins = spec.bins;
  const binHz = sampleRate / fftSize;

  const lowTo = Math.min(bins - 1, Math.ceil(hzToBin(200, fftSize, sampleRate)));
  const midFrom = Math.max(1, Math.floor(hzToBin(200, fftSize, sampleRate)));
  const midTo = Math.min(bins - 1, Math.ceil(hzToBin(2000, fftSize, sampleRate)));
  const highFrom = Math.max(1, Math.floor(hzToBin(2000, fftSize, sampleRate)));
  const highTo = Math.min(bins - 1, Math.ceil(hzToBin(Math.min(12000, sampleRate * 0.45), fftSize, sampleRate)));

  const lowWeight = 1.0;
  const midWeight = 0.85;
  const highWeight = 0.7;
  const normLow = 1 / Math.max(1, lowTo);
  const normMid = 1 / Math.max(1, midTo - midFrom + 1);
  const normHigh = 1 / Math.max(1, highTo - highFrom + 1);

  let prev: Float32Array | null = null;
  const windowCenterSec = fftSize / (2 * sampleRate);
  for (let f = 0; f < frames; f++) {
    const frame = spec.frames[f];
    times[f] = spec.times[f] + windowCenterSec;
    let lowSum = 0;
    let lowFlux = 0;
    let midFlux = 0;
    let highFlux = 0;
    let allFlux = 0;
    for (let b = 1; b < bins; b++) {
      const mag = frame[b] / fftSize;
      const value = Math.log1p(LOG_COMPRESSION * mag);
      if (b <= lowTo) lowSum += mag;
      if (prev) {
        const delta = value - prev[b];
        if (delta > 0) {
          allFlux += delta;
          if (b <= lowTo) lowFlux += delta;
          else if (b <= midTo) midFlux += delta;
          else if (b >= highFrom && b <= highTo) highFlux += delta;
        }
      } else {
        // Frame zero has no predecessor. Its full-spectrum energy against
        // silence is much larger than a single-frame flux delta (it contains
        // every onset contribution at once), so it is excluded here and a
        // dedicated start-attack measurement is exposed separately.
      }
    }
    flux[f] = allFlux;
    lowFluxOut[f] = lowFlux * normLow;
    highFluxOut[f] = highFlux * normHigh;
    const weighted =
      lowFlux * normLow * lowWeight + midFlux * normMid * midWeight + highFlux * normHigh * highWeight;
    valuesRaw[f] = weighted;
    // Log compression: a kick's low-band flux is an order of magnitude larger
    // than a closed hat's high-band flux. Without compression quiet hats fall
    // under any usable onset threshold and the loop looks like four kicks.
    values[f] = Math.log1p(ONTO_ENVELOPE_COMPRESSION * weighted);
    lowEnergy[f] = lowSum;
    prev = frame;
    void binHz;
  }

  // Mean removal over a ~0.4 s window removes slow dynamics (crescendos, pads)
  // without erasing the periodicity tempo tracking relies on. A centred moving
  // average (prefix sums, clamped at the edges) is used so frame 0 is not
  // subtracted from itself — loops start on a transient and must keep it.
  const windowFrames = Math.max(3, Math.round(0.4 * (sampleRate / hopSize)));
  const half = windowFrames >> 1;
  const prefix = new Float64Array(frames + 1);
  for (let f = 0; f < frames; f++) prefix[f + 1] = prefix[f] + values[f];
  const detrended = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const from = Math.max(0, f - half);
    const to = Math.min(frames, f + half + 1);
    const mean = (prefix[to] - prefix[from]) / Math.max(1, to - from);
    const v = values[f] - mean;
    detrended[f] = v > 0 ? v : 0;
  }
  let max = 0;
  for (let f = 0; f < frames; f++) if (detrended[f] > max) max = detrended[f];
  if (max > 1e-9) {
    for (let f = 0; f < frames; f++) detrended[f] /= max;
  }

  // Accent view: max-filtered raw flux. Spectral flux peaks are only a frame
  // or two wide; without the max filter a grid-strength probe that lands a few
  // milliseconds off a transient would read zero.
  // (valuesRaw already holds the weighted band flux; max-filter it so a probe
  // a few milliseconds off a transient still reads the transient.)
  const accentRadius = Math.max(1, Math.round(0.02 * (sampleRate / hopSize)));
  const accent = new Float32Array(frames);
  let rawMax = 0;
  for (let f = 0; f < frames; f++) {
    let local = 0;
    const from = Math.max(0, f - accentRadius);
    const to = Math.min(frames - 1, f + accentRadius);
    for (let k = from; k <= to; k++) if (valuesRaw[k] > local) local = valuesRaw[k];
    accent[f] = local;
    if (local > rawMax) rawMax = local;
  }
  if (rawMax > 1e-12) {
    for (let f = 0; f < frames; f++) accent[f] /= rawMax;
  }

  // Direct start-attack measurement (see OnsetEnvelope.attackAtStart).
  const headLength = Math.min(signal.length, Math.max(1, Math.round(0.03 * sampleRate)));
  let headSum = 0;
  for (let i = 0; i < headLength; i++) headSum += signal[i] * signal[i];
  const headRms = Math.sqrt(headSum / headLength);
  const windowLen = Math.max(1, Math.round(0.03 * sampleRate));
  const stride = Math.max(1, Math.round(0.01 * sampleRate));
  let maxRms = 0;
  for (let start = 0; start + windowLen <= signal.length; start += stride) {
    let sum = 0;
    for (let i = 0; i < windowLen; i++) sum += signal[start + i] * signal[start + i];
    const value = Math.sqrt(sum / windowLen);
    if (value > maxRms) maxRms = value;
  }
  const attackAtStart = maxRms > 1e-6 ? Math.min(1, headRms / maxRms) : 0;

  return {
    values: detrended,
    valuesRaw: accent,
    flux,
    lowFlux: lowFluxOut,
    highFlux: highFluxOut,
    lowEnergy,
    times,
    frameRate: sampleRate / hopSize,
    hopSize,
    sampleRate,
    fftSize,
    windowCenterSec: fftSize / (2 * sampleRate),
    attackAtStart,
  };
}

export interface DetectedOnset {
  timeSec: number;
  strength: number;
  /** True when the peak is a local maximum after sub-frame interpolation. */
  frame: number;
}

export interface OnsetPeakOptions {
  /** Minimum spacing between accepted onsets (seconds). */
  minGapSec?: number;
  /** Peak must exceed median + delta * MAD. */
  delta?: number;
  /** Absolute floor in envelope units (0..1). */
  floor?: number;
  maxOnsets?: number;
}

/** Adaptive-threshold peak picker with parabolic sub-frame interpolation. */
export function detectOnsets(env: OnsetEnvelope, options: OnsetPeakOptions = {}): DetectedOnset[] {
  const minGap = Math.max(1, Math.round((options.minGapSec ?? 0.05) * env.frameRate));
  const delta = options.delta ?? 0.6;
  const floor = options.floor ?? 0.015;
  const maxOnsets = options.maxOnsets ?? 4096;
  const raw = env.values;
  if (raw.length < 3) return [];

  // Light 3-tap smoothing: a single transient can produce two flux lobes
  // (attack + body) that would otherwise register as separate onsets.
  const values = new Float32Array(raw.length);
  values[0] = raw[0];
  values[raw.length - 1] = raw[raw.length - 1];
  for (let i = 1; i < raw.length - 1; i++) {
    values[i] = raw[i - 1] * 0.25 + raw[i] * 0.5 + raw[i + 1] * 0.25;
  }

  // Robust threshold from the positive part of the envelope.
  const positives: number[] = [];
  for (let i = 0; i < values.length; i++) if (values[i] > floor) positives.push(values[i]);
  positives.sort((a, b) => a - b);
  const medianValue = positives.length ? positives[positives.length >> 1] : 0;
  const deviations = positives.map((v) => Math.abs(v - medianValue)).sort((a, b) => a - b);
  const mad = deviations.length ? deviations[deviations.length >> 1] : 0;
  const threshold = Math.max(floor, medianValue + delta * mad * 1.2);

  const peaks: DetectedOnset[] = [];
  let lastFrame = -minGap;
  for (let f = 1; f < values.length - 1; f++) {
    const v = values[f];
    if (v < threshold) continue;
    if (v < values[f - 1] || v < values[f + 1]) continue;
    if (f - lastFrame < minGap) {
      // Keep the stronger of two nearby peaks so dense hat rolls still register.
      if (peaks.length > 0 && v > peaks[peaks.length - 1].strength) {
        peaks.pop();
      } else {
        continue;
      }
    }
    // Parabolic interpolation around the peak for sub-frame timing accuracy.
    const y0 = Math.log(1e-6 + values[f - 1]);
    const y1 = Math.log(1e-6 + v);
    const y2 = Math.log(1e-6 + values[f + 1]);
    const denom = y0 - 2 * y1 + y2;
    const shift = Math.abs(denom) > 1e-9 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom)) : 0;
    peaks.push({
      // Frame `f` starts at f*hop; the analysis window is FFT-sized, so the
      // window centre is half an FFT later. Without this correction onsets
      // appear ~12 ms early at 44.1 kHz, which biases the beat phase.
      timeSec: (f + shift) * env.hopSize / env.sampleRate + env.windowCenterSec,
      strength: v,
      frame: f,
    });
    lastFrame = f;
    if (peaks.length >= maxOnsets) break;
  }

  return withStartOnset(env, peaks, minGap / env.frameRate);
}

/** Adds the sample-0 attack (if any) as an onset when it is not already there. */
function withStartOnset(env: OnsetEnvelope, peaks: DetectedOnset[], minGapSec: number): DetectedOnset[] {
  if (env.attackAtStart < 0.32) return peaks;
  const first = peaks[0];
  if (first && first.timeSec < minGapSec) {
    // The attack's flux peak lands a few ms after sample 0 (the window needs
    // energy to rise first); snap that peak to the true start of the hit.
    return [
      { ...first, timeSec: 0, strength: Math.max(first.strength, Math.min(1, env.attackAtStart * 0.9)) },
      ...peaks.slice(1),
    ];
  }
  return [{ timeSec: 0, strength: Math.min(1, env.attackAtStart * 0.9), frame: 0 }, ...peaks];
}

/** Samples any per-frame array on the envelope's time base. */
export function sampleEnvelopeArray(
  env: OnsetEnvelope,
  values: Float32Array,
  timeSec: number
): number {
  const len = values.length;
  if (len === 0) return 0;
  const pos = (timeSec - env.windowCenterSec) * env.frameRate;
  if (pos <= 0) return values[0];
  if (pos >= len - 1) return values[len - 1];
  const i0 = Math.floor(pos);
  const frac = pos - i0;
  return values[i0] * (1 - frac) + values[i0 + 1] * frac;
}

/** Onset strength sampled at an arbitrary time (linear interpolation). */
export function envelopeAt(env: OnsetEnvelope, timeSec: number): number {
  const len = env.values.length;
  if (len === 0) return 0;
  const pos = (timeSec - env.windowCenterSec) * env.frameRate;
  if (pos <= 0) return env.values[0];
  if (pos >= len - 1) return env.values[len - 1];
  const i0 = Math.floor(pos);
  const frac = pos - i0;
  return env.values[i0] * (1 - frac) + env.values[i0 + 1] * frac;
}
