import { getFft } from "./fft";
import { median, midiToNoteName } from "./audio";

/**
 * Monophonic pitch tracking (YIN with FFT-accelerated difference function).
 *
 * The difference function is evaluated via autocorrelation so a full note range
 * (55–1200 Hz) costs one FFT per frame instead of O(lags × window) multiply
 * adds. The cumulative-mean-normalised difference (CMND) gives the aperiodicity
 * used for voicing, and note segmentation is hysteresis-based so vibrato and
 * consonant transitions do not split notes.
 */

export interface PitchOptions {
  /** Analysis window in samples (default 1024). */
  windowSize?: number;
  /** Hop in samples (default 256). */
  hopSize?: number;
  minHz?: number;
  maxHz?: number;
  /** CMND threshold for a pitch candidate (default 0.15). */
  threshold?: number;
  /** Minimum RMS (linear) to consider a frame voiced (default 0.004). */
  silenceThreshold?: number;
}

export interface PitchFrame {
  timeSec: number;
  /** Fundamental in Hz, 0 when unvoiced. */
  frequency: number;
  /** MIDI note number as a float, NaN when unvoiced. */
  midi: number;
  /** 1 = perfectly periodic, 0 = aperiodic. */
  confidence: number;
  rms: number;
}

export interface PitchTrack {
  frames: PitchFrame[];
  hopSize: number;
  sampleRate: number;
  /** Fraction of frames that are voiced. */
  voicedRatio: number;
}

function nextPowerOfTwo(value: number): number {
  let n = 1;
  while (n < value) n <<= 1;
  return n;
}

/**
 * YIN pitch for one window; returns 0 when unvoiced.
 *
 * The difference function d(τ) = Σ_{j<W} (x[j] − x[j+τ])² is computed from the
 * *windowed* cross-correlation r(τ) = Σ_{j<W} x[j]x[j+τ] (via FFT) plus prefix
 * energies. Using the full-sequence autocorrelation here would fold in samples
 * after the reference window and bias the lag short.
 */
function yinFrame(
  signal: Float32Array,
  offset: number,
  windowSize: number,
  sampleRate: number,
  minHz: number,
  maxHz: number,
  threshold: number
): { frequency: number; confidence: number; rms: number } {
  const minTau = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxTau = Math.min(windowSize - 2, Math.ceil(sampleRate / minHz));
  let sumSq = 0;
  for (let i = 0; i < windowSize; i++) {
    const v = signal[offset + i] || 0;
    sumSq += v * v;
  }
  const rmsValue = Math.sqrt(sumSq / windowSize);
  if (maxTau <= minTau) return { frequency: 0, confidence: 0, rms: rmsValue };

  const lenB = windowSize + maxTau + 1;
  const fftSize = nextPowerOfTwo(windowSize + lenB + 1);
  const fft = getFft(fftSize);
  const aRe = new Float64Array(fftSize);
  const aIm = new Float64Array(fftSize);
  const bRe = new Float64Array(fftSize);
  const bIm = new Float64Array(fftSize);
  for (let i = 0; i < windowSize; i++) {
    const v = signal[offset + i];
    aRe[i] = Number.isFinite(v) ? v : 0;
  }
  for (let i = 0; i < lenB; i++) {
    const v = signal[offset + i];
    bRe[i] = Number.isFinite(v) ? v : 0;
  }
  fft.transform(aRe, aIm, false);
  fft.transform(bRe, bIm, false);
  // (conj(A) * B), then inverse -> N * cross-correlation.
  for (let i = 0; i < fftSize; i++) {
    const ar = aRe[i];
    const ai = -aIm[i];
    const br = bRe[i];
    const bi = bIm[i];
    aRe[i] = ar * br - ai * bi;
    aIm[i] = ar * bi + ai * br;
  }
  fft.transform(aRe, aIm, true);
  const scale = 1 / fftSize;

  const prefix = new Float64Array(lenB + 1);
  for (let i = 0; i < lenB; i++) {
    const v = signal[offset + i];
    const s = Number.isFinite(v) ? v : 0;
    prefix[i + 1] = prefix[i] + s * s;
  }
  const energy0 = prefix[windowSize];

  // CMND
  const diff = new Float64Array(maxTau + 1);
  for (let tau = 1; tau <= maxTau; tau++) {
    const energyShifted = prefix[tau + windowSize] - prefix[tau];
    const corr = aRe[tau] * scale;
    const d = energy0 + energyShifted - 2 * corr;
    diff[tau] = d > 0 ? d : 0;
  }
  let runningSum = 0;
  const cmnd = new Float64Array(maxTau + 1);
  cmnd[0] = 1;
  for (let tau = 1; tau <= maxTau; tau++) {
    runningSum += diff[tau];
    cmnd[tau] = runningSum > 1e-12 ? (diff[tau] * tau) / runningSum : 1;
  }

  // Pick the first dip under the threshold; if none, the global minimum.
  let tau = -1;
  for (let t = minTau; t <= maxTau; t++) {
    if (cmnd[t] < threshold) {
      // Walk to the local minimum of this dip.
      while (t + 1 <= maxTau && cmnd[t + 1] < cmnd[t]) t++;
      tau = t;
      break;
    }
  }
  if (tau < 0) {
    let best = minTau;
    for (let t = minTau + 1; t <= maxTau; t++) if (cmnd[t] < cmnd[best]) best = t;
    tau = best;
  }

  const confidence = Math.max(0, Math.min(1, 1 - cmnd[tau]));
  if (tau <= 0 || confidence <= 0.35) {
    return { frequency: 0, confidence, rms: rmsValue };
  }

  // Parabolic interpolation on the CMND dip for sub-sample period accuracy.
  let refined = tau;
  if (tau > minTau && tau < maxTau) {
    const y0 = cmnd[tau - 1];
    const y1 = cmnd[tau];
    const y2 = cmnd[tau + 1];
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-12) {
      const shift = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom));
      refined = tau + shift;
    }
  }
  return { frequency: sampleRate / refined, confidence, rms: rmsValue };
}

export function trackPitch(
  signal: Float32Array,
  sampleRate: number,
  options: PitchOptions = {}
): PitchTrack {
  const windowSize = options.windowSize ?? 1024;
  const hopSize = options.hopSize ?? Math.max(1, Math.floor(windowSize / 4));
  const minHz = options.minHz ?? 55;
  const maxHz = Math.min(options.maxHz ?? 1200, sampleRate * 0.45);
  const threshold = options.threshold ?? 0.15;
  const silenceThreshold = options.silenceThreshold ?? 0.004;

  const frames: PitchFrame[] = [];
  if (signal.length < windowSize) {
    return { frames, hopSize, sampleRate, voicedRatio: 0 };
  }
  let voiced = 0;
  for (let start = 0; start + windowSize < signal.length; start += hopSize) {
    const result = yinFrame(signal, start, windowSize, sampleRate, minHz, maxHz, threshold);
    const midi = result.frequency > 0 ? 69 + 12 * Math.log2(result.frequency / 440) : NaN;
    const isVoiced = result.frequency > 0 && result.rms >= silenceThreshold;
    if (isVoiced) voiced++;
    frames.push({
      timeSec: (start + windowSize / 2) / sampleRate,
      frequency: isVoiced ? result.frequency : 0,
      midi: isVoiced ? midi : NaN,
      confidence: result.confidence,
      rms: result.rms,
    });
  }
  return { frames, hopSize, sampleRate, voicedRatio: frames.length ? voiced / frames.length : 0 };
}

/** Median-smoothed MIDI values; unvoiced frames stay NaN. */
export function smoothPitch(track: PitchTrack, radius = 2): Float64Array {
  const values = new Float64Array(track.frames.length);
  for (let i = 0; i < track.frames.length; i++) values[i] = track.frames[i].midi;
  const out = new Float64Array(values.length);
  const buffer: number[] = [];
  for (let i = 0; i < values.length; i++) {
    buffer.length = 0;
    for (let d = -radius; d <= radius; d++) {
      const v = values[i + d];
      if (Number.isFinite(v)) buffer.push(v);
    }
    out[i] = buffer.length ? median(buffer) : NaN;
  }
  return out;
}

export interface DetectedNote {
  /** MIDI note (integer). */
  midi: number;
  /** Note name with octave, e.g. "F#3". */
  name: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  /** MIDI velocity 1..127 derived from frame RMS. */
  velocity: number;
  /** Mean pitch deviation from the quantised note, in cents. */
  centsOffset: number;
  confidence: number;
}

export interface NoteDetectionOptions {
  /** Median filter radius in frames (default 2). */
  smoothRadius?: number;
  /** Minimum note duration in seconds (default 0.055). */
  minDurationSec?: number;
  /** Maximum gap in seconds that still belongs to the same note (default 0.06). */
  maxGapSec?: number;
  /** Allowed pitch drift before a note split, in semitones (default 0.65). */
  splitSemitones?: number;
  /** Envelope of the analysed signal, used for velocity. */
  referenceRms?: number;
}

/**
 * Segments a pitch track into notes. Voices are grouped while the smoothed
 * pitch stays within `splitSemitones` and the gap stays under `maxGapSec`.
 */
export function detectNotes(track: PitchTrack, options: NoteDetectionOptions = {}): DetectedNote[] {
  const smoothRadius = options.smoothRadius ?? 2;
  const minDuration = options.minDurationSec ?? 0.055;
  const maxGap = options.maxGapSec ?? 0.06;
  const split = options.splitSemitones ?? 0.65;
  const smoothed = smoothPitch(track, smoothRadius);
  const hopSec = track.hopSize / track.sampleRate;

  let peakRms = 0;
  for (const frame of track.frames) if (frame.rms > peakRms) peakRms = frame.rms;
  const referenceRms = options.referenceRms ?? peakRms;

  type Cluster = { values: number[]; start: number; end: number; rms: number; conf: number };
  const clusters: Cluster[] = [];
  let current: Cluster | null = null;
  let lastVoicedTime = -Infinity;

  for (let i = 0; i < smoothed.length; i++) {
    const midi = smoothed[i];
    const frame = track.frames[i];
    if (!Number.isFinite(midi) || frame.confidence < 0.5) {
      if (current && frame.timeSec - lastVoicedTime > maxGap) {
        clusters.push(current);
        current = null;
      }
      continue;
    }
    if (current) {
      // Compare against the cluster median, not the previous frame: a legato
      // pitch change is a smooth ramp through the median filter, so frame-to-
      // frame differences stay small and would never trigger a split.
      const center = median(current.values);
      if (Math.abs(midi - center) <= split && frame.timeSec - lastVoicedTime <= maxGap) {
        current.values.push(midi);
        current.end = frame.timeSec + hopSec / 2;
        current.rms += frame.rms;
        current.conf += frame.confidence;
        lastVoicedTime = frame.timeSec;
        continue;
      }
      clusters.push(current);
    }
    current = {
      values: [midi],
      start: frame.timeSec - hopSec / 2,
      end: frame.timeSec + hopSec / 2,
      rms: frame.rms,
      conf: frame.confidence,
    };
    lastVoicedTime = frame.timeSec;
  }
  if (current) clusters.push(current);

  const notes: DetectedNote[] = [];
  for (const cluster of clusters) {
    const duration = cluster.end - cluster.start;
    if (duration < minDuration) continue;
    const meanMidi = cluster.values.reduce((a, b) => a + b, 0) / cluster.values.length;
    const rounded = Math.round(meanMidi);
    const cents = (meanMidi - rounded) * 100;
    const meanRms = cluster.rms / cluster.values.length;
    const velocity = Math.max(
      1,
      Math.min(127, Math.round(127 * Math.sqrt(Math.max(0, meanRms) / Math.max(1e-6, referenceRms))))
    );
    notes.push({
      midi: rounded,
      name: midiToNoteName(rounded, true),
      startSec: Math.max(0, cluster.start),
      endSec: cluster.end,
      durationSec: duration,
      velocity: Math.max(12, velocity),
      centsOffset: Math.round(cents * 10) / 10,
      confidence: cluster.conf / cluster.values.length,
    });
  }
  return notes;
}

/** Median pitch (Hz) over a time region, or 0 when the region is unvoiced. */
export function medianPitchInRange(
  track: PitchTrack,
  startSec: number,
  endSec: number
): { frequency: number; confidence: number } {
  const values: number[] = [];
  let confidence = 0;
  for (const frame of track.frames) {
    if (frame.timeSec < startSec || frame.timeSec > endSec) continue;
    if (frame.frequency > 0 && frame.confidence >= 0.45) {
      values.push(frame.frequency);
      confidence += frame.confidence;
    }
  }
  if (values.length === 0) return { frequency: 0, confidence: 0 };
  return {
    frequency: median(values),
    confidence: confidence / values.length,
  };
}
