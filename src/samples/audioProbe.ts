/**
 * Small spectral probe used by the in-app multi-sample self-test.
 * Goertzel keeps it dependency-free and fast for a handful of frequencies.
 */

export function goertzelPower(
  samples: Float32Array,
  sampleRate: number,
  frequency: number
): number {
  const n = samples.length;
  if (n === 0 || sampleRate <= 0 || frequency <= 0) return 0;
  const k = Math.round((n * frequency) / sampleRate) % n;
  const w = (2 * Math.PI * k) / n;
  const coeff = 2 * Math.cos(w);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    s0 = samples[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

/** Average Goertzel power across all channels of a rendered buffer. */
export function bufferTonePower(buffer: AudioBuffer, frequency: number): number {
  if (!buffer || buffer.numberOfChannels === 0) return 0;
  let total = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    total += goertzelPower(buffer.getChannelData(ch), buffer.sampleRate, frequency);
  }
  return total / buffer.numberOfChannels;
}

export function powerRatio(a: number, b: number): number {
  return a / Math.max(1e-9, b);
}

export function rmsOfBuffer(buffer: AudioBuffer): number {
  if (!buffer || buffer.numberOfChannels === 0 || buffer.length === 0) return 0;
  let sum = 0;
  let count = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i += 4) {
      sum += data[i] * data[i];
      count++;
    }
  }
  return Math.sqrt(sum / Math.max(1, count));
}
