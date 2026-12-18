import { getFft } from "./fft";
import { windowFunction, type WindowType } from "./audio";

/**
 * Short-time Fourier transform with reusable buffers and a hard frame budget.
 *
 * The analyser only needs magnitude data, so frames are stored as Float32
 * magnitude spectra (bins = fftSize/2 + 1) and the real/imaginary work buffers
 * are recycled per frame.
 */
export interface Spectrogram {
  sampleRate: number;
  fftSize: number;
  hopSize: number;
  frameCount: number;
  bins: number;
  /** Magnitude per frame (length = bins). */
  frames: Float32Array[];
  /** Frame start time in seconds. */
  times: Float32Array;
}

export interface SpectrogramOptions {
  fftSize?: number;
  hopSize?: number;
  window?: WindowType;
  /** Upper bound on stored frames; the hop grows to cover the full signal. */
  maxFrames?: number;
}

export function computeSpectrogram(
  signal: Float32Array,
  sampleRate: number,
  options: SpectrogramOptions = {}
): Spectrogram {
  const fftSize = options.fftSize ?? 2048;
  let hopSize = options.hopSize ?? Math.max(1, Math.round(fftSize / 4));
  const windowType = options.window ?? "hann";
  const maxFrames = options.maxFrames ?? 8192;

  const estimate = Math.max(1, Math.floor((signal.length - fftSize) / hopSize) + 1);
  if (estimate > maxFrames) {
    hopSize = Math.ceil((signal.length - fftSize) / maxFrames);
  }

  const fft = getFft(fftSize);
  const window = windowFunction(windowType, fftSize);
  const windowed = new Float64Array(fftSize);
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);
  const bins = (fftSize >> 1) + 1;
  const mag = new Float64Array(bins);

  const frameCount =
    signal.length >= fftSize ? Math.floor((signal.length - fftSize) / hopSize) + 1 : signal.length > 0 ? 1 : 0;
  const frames: Float32Array[] = new Array(frameCount);
  const times = new Float32Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSize;
    const available = Math.min(fftSize, signal.length - start);
    for (let i = 0; i < available; i++) windowed[i] = signal[start + i] * window[i];
    for (let i = available; i < fftSize; i++) windowed[i] = 0;
    fft.magnitudes(windowed, mag, re, im);
    const frame = new Float32Array(bins);
    for (let b = 0; b < bins; b++) frame[b] = mag[b];
    frames[f] = frame;
    times[f] = start / sampleRate;
  }

  return { sampleRate, fftSize, hopSize, frameCount, bins, frames, times };
}

export interface FrequencyBand {
  /** Human label, e.g. "low". */
  id: string;
  minHz: number;
  maxHz: number;
}

export const DEFAULT_BANDS: FrequencyBand[] = [
  { id: "sub", minHz: 20, maxHz: 80 },
  { id: "low", minHz: 80, maxHz: 250 },
  { id: "lowMid", minHz: 250, maxHz: 800 },
  { id: "mid", minHz: 800, maxHz: 2500 },
  { id: "highMid", minHz: 2500, maxHz: 6000 },
  { id: "high", minHz: 6000, maxHz: 12000 },
];

export function hzToBin(hz: number, fftSize: number, sampleRate: number): number {
  return (hz / sampleRate) * fftSize;
}

/** Sums (or averages) magnitude energy inside a band for one frame. */
export function bandEnergy(
  frame: Float32Array,
  band: FrequencyBand,
  fftSize: number,
  sampleRate: number,
  mode: "sum" | "mean" = "sum"
): number {
  const bins = frame.length;
  const from = Math.max(1, Math.floor(hzToBin(band.minHz, fftSize, sampleRate)));
  const to = Math.min(bins - 1, Math.ceil(hzToBin(band.maxHz, fftSize, sampleRate)));
  if (to < from) return 0;
  let acc = 0;
  for (let b = from; b <= to; b++) acc += frame[b];
  return mode === "mean" ? acc / (to - from + 1) : acc;
}

export function spectralCentroid(
  frame: Float32Array,
  fftSize: number,
  sampleRate: number,
  minHz = 30,
  maxHz = 16000
): number {
  const from = Math.max(1, Math.floor(hzToBin(minHz, fftSize, sampleRate)));
  const to = Math.min(frame.length - 1, Math.ceil(hzToBin(maxHz, fftSize, sampleRate)));
  let weighted = 0;
  let total = 0;
  const binHz = sampleRate / fftSize;
  for (let b = from; b <= to; b++) {
    weighted += b * binHz * frame[b];
    total += frame[b];
  }
  return total > 1e-12 ? weighted / total : 0;
}

/** Spectral flatness (0 = tonal, 1 = noise-like). */
export function spectralFlatness(frame: Float32Array, fftSize: number, sampleRate: number): number {
  const from = Math.max(1, Math.floor(hzToBin(60, fftSize, sampleRate)));
  const to = Math.min(frame.length - 1, Math.ceil(hzToBin(10000, fftSize, sampleRate)));
  const count = to - from + 1;
  if (count <= 1) return 0;
  let logSum = 0;
  let sum = 0;
  for (let b = from; b <= to; b++) {
    const v = frame[b] + 1e-9;
    logSum += Math.log(v);
    sum += v;
  }
  const geometric = Math.exp(logSum / count);
  const arithmetic = sum / count;
  return arithmetic > 1e-9 ? Math.min(1, geometric / arithmetic) : 0;
}
