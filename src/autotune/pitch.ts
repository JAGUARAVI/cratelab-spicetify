/**
 * YIN pitch detection for monophonic Auto-Tune.
 *
 * This is the classical de Cheveigné/Kawahara detector: squared-difference
 * function, cumulative-mean normalization, first dip under a threshold, and
 * parabolic interpolation. It is deterministic, dependency-free and suitable
 * for a 2–5 ms analysis hop in an AudioWorklet.
 */

export interface PitchEstimate {
  frequency: number;
  midi: number;
  confidence: number;
  period: number;
}

export interface YinOptions {
  minFrequency?: number;
  maxFrequency?: number;
  threshold?: number;
  /** Analysis window in samples. Defaults to the whole input (capped). */
  windowSize?: number;
  concertA?: number;
}

function midiFromHz(hz: number, concertA: number): number {
  return 69 + 12 * Math.log2(hz / Math.max(1, concertA));
}

/**
 * Reusable YIN detector with preallocated scratch buffers.
 *
 * `detectPitchYin` is the convenient one-shot API. Real-time processors should
 * own a `YinAnalyzer` instance and reuse the same `out` estimate so a 2–5 ms
 * analysis hop never allocates on the audio thread.
 */
export class YinAnalyzer {
  private samples = new Float32Array(0);
  private difference = new Float64Array(0);
  private cmndf = new Float64Array(0);

  private ensureCapacity(size: number, lagCount: number) {
    if (this.samples.length < size) this.samples = new Float32Array(size);
    if (this.difference.length < lagCount) this.difference = new Float64Array(lagCount);
    if (this.cmndf.length < lagCount) this.cmndf = new Float64Array(lagCount);
  }

  /**
   * Analyze the most recent `windowSize` samples (or the whole input). Returns
   * null for silence/unpitched windows. When `out` is supplied it is mutated and
   * returned, which lets callers keep the hot path allocation-free.
   */
  analyze(
    input: Float32Array | number[],
    sampleRate: number,
    options: YinOptions = {},
    out?: PitchEstimate
  ): PitchEstimate | null {
    if (!input || !(sampleRate > 0)) return null;
    const available = Math.max(0, Math.floor(input.length));
    if (available < 64) return null;
    const size = Math.min(
      available,
      Math.max(128, Math.floor(options.windowSize ?? Math.min(2048, available)))
    );
    const minFrequency = Math.max(30, options.minFrequency ?? 65);
    const maxFrequency = Math.min(sampleRate * 0.45, options.maxFrequency ?? 1200);
    const minLag = Math.max(2, Math.floor(sampleRate / maxFrequency));
    const maxLag = Math.min(size - 2, Math.ceil(sampleRate / minFrequency));
    if (maxLag <= minLag) return null;

    this.ensureCapacity(size, maxLag + 1);
    const samples = this.samples;
    const difference = this.difference;
    const cmndf = this.cmndf;

    const start = available - size;
    let mean = 0;
    for (let i = 0; i < size; i++) {
      const value = Number(input[start + i]) || 0;
      samples[i] = value;
      mean += value;
    }
    mean /= size;
    let energy = 0;
    for (let i = 0; i < size; i++) {
      samples[i] -= mean;
      energy += samples[i] * samples[i];
    }
    if (energy / size < 1e-9) return null;

    const threshold = Math.max(0.02, Math.min(0.95, options.threshold ?? 0.15));

    for (let lag = 1; lag <= maxLag; lag++) {
      let sum = 0;
      const limit = size - lag;
      for (let i = 0; i < limit; i++) {
        const delta = samples[i] - samples[i + lag];
        sum += delta * delta;
      }
      difference[lag] = sum;
    }

    cmndf[0] = 1;
    let running = 0;
    for (let lag = 1; lag <= maxLag; lag++) {
      running += difference[lag];
      cmndf[lag] = running > 1e-12 ? (difference[lag] * lag) / running : 1;
    }

    let chosen = -1;
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (cmndf[lag] < threshold) {
        while (lag + 1 <= maxLag && cmndf[lag + 1] < cmndf[lag]) lag++;
        chosen = lag;
        break;
      }
    }
    if (chosen < 0) {
      let best = minLag;
      for (let lag = minLag + 1; lag <= maxLag; lag++) {
        if (cmndf[lag] < cmndf[best]) best = lag;
      }
      chosen = best;
    }
    if (chosen < minLag || chosen > maxLag) return null;

    const confidence = Math.max(0, Math.min(1, 1 - cmndf[chosen]));
    if (confidence < 0.12) return null;

    // Parabolic interpolation around the CMNDF minimum.
    let refined = chosen;
    if (chosen > minLag && chosen < maxLag) {
      const a = cmndf[chosen - 1];
      const b = cmndf[chosen];
      const c = cmndf[chosen + 1];
      const denom = 2 * (2 * b - a - c);
      if (Math.abs(denom) > 1e-12) {
        refined = chosen + (c - a) / denom;
      }
    }
    refined = Math.max(minLag, Math.min(maxLag, refined));
    const frequency = sampleRate / refined;
    const concertA = options.concertA ?? 440;
    const target = out ?? { frequency: 0, midi: 0, confidence: 0, period: 0 };
    target.frequency = frequency;
    target.midi = midiFromHz(frequency, concertA);
    target.confidence = confidence;
    target.period = refined;
    return target;
  }
}

const oneShotAnalyzer = new YinAnalyzer();

/**
 * Returns null for silence/unpitched windows. `confidence` is 1 - CMNDF at the
 * chosen lag, so it is a useful voiced/unvoiced gate.
 */
export function detectPitchYin(
  input: Float32Array | number[],
  sampleRate: number,
  options: YinOptions = {}
): PitchEstimate | null {
  return oneShotAnalyzer.analyze(input, sampleRate, options);
}
