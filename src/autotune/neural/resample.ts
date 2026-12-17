/**
 * Band-limited windowed-sinc resampling for the neural path.
 *
 * SwiftF0 expects 16 kHz mono; the vocoder expects 44.1 kHz. The shipping DSP
 * path does not use this module. A 32-tap-per-side Hann-windowed sinc keeps the
 * voice band clean without pulling a native resampler into the browser bundle.
 */

export interface ResampleResult {
  data: Float32Array;
  sampleRate: number;
}

function sinc(x: number): number {
  if (Math.abs(x) < 1e-8) return 1;
  const pix = Math.PI * x;
  return Math.sin(pix) / pix;
}

/**
 * Resamples mono PCM with a windowed-sinc kernel. `radius` is in source
 * samples per side; 24 is a good quality/speed point for 44.1k -> 16k.
 */
export function resampleSinc(
  input: Float32Array,
  sourceRate: number,
  targetRate: number,
  radius = 24
): Float32Array {
  if (!(sourceRate > 0) || !(targetRate > 0)) return new Float32Array(0);
  if (sourceRate === targetRate) return input.slice();
  const length = input.length;
  if (length === 0) return new Float32Array(0);
  const ratio = targetRate / sourceRate;
  const outLength = Math.max(1, Math.round(length * ratio));
  const out = new Float32Array(outLength);
  const cutoff = Math.min(1, ratio) * 0.94;
  const step = sourceRate / targetRate;
  const taps = Math.max(8, Math.round(radius));

  for (let i = 0; i < outLength; i++) {
    const center = i * step;
    const start = Math.floor(center) - taps + 1;
    const end = Math.floor(center) + taps;
    let sum = 0;
    let weightSum = 0;
    for (let n = start; n <= end; n++) {
      if (n < 0 || n >= length) continue;
      const distance = center - n;
      const window = 0.5 + 0.5 * Math.cos((Math.PI * distance) / taps);
      const weight = cutoff * sinc(cutoff * distance) * window;
      sum += input[n] * weight;
      weightSum += weight;
    }
    out[i] = weightSum > 1e-12 ? sum / weightSum : 0;
  }
  return out;
}

/** Mono downmix with equal channel weights. */
export function mixToMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return channels[0].slice();
  const length = channels[0].length;
  const out = new Float32Array(length);
  const gain = 1 / channels.length;
  for (let ch = 0; ch < channels.length; ch++) {
    const data = channels[ch];
    const limit = Math.min(length, data.length);
    for (let i = 0; i < limit; i++) out[i] += data[i] * gain;
  }
  return out;
}

/** Peak-normalises a copy to `peak` (no-op when already quieter). */
export function scaleToPeak(input: Float32Array, peak: number): { data: Float32Array; gain: number } {
  let max = 0;
  for (let i = 0; i < input.length; i++) {
    const value = Math.abs(input[i]);
    if (value > max) max = value;
  }
  if (max <= 1e-12) return { data: input.slice(), gain: 1 };
  const gain = peak / max;
  if (gain >= 1) return { data: input.slice(), gain: 1 };
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) out[i] = input[i] * gain;
  return { data: out, gain };
}

/** RMS over a sample range (used for level parity metrics). */
export function rms(input: Float32Array, start = 0, end = input.length): number {
  const from = Math.max(0, Math.floor(start));
  const to = Math.min(input.length, Math.floor(end));
  if (to <= from) return 0;
  let sum = 0;
  for (let i = from; i < to; i++) sum += input[i] * input[i];
  return Math.sqrt(sum / (to - from));
}

export function rmsDb(value: number): number {
  return 20 * Math.log10(Math.max(1e-7, value));
}
