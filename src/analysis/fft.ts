/**
 * Zero-dependency radix-2 FFT used by the sample-intelligence engine.
 *
 * The analyser runs on both the UI thread (short samples) and inside tests, so
 * the transform is allocation-free after construction: callers own the
 * real/imaginary buffers and reuse them across frames.
 */

export class FFT {
  readonly size: number;
  private readonly levels: number;
  private readonly cosTable: Float64Array;
  private readonly sinTable: Float64Array;
  private readonly reverse: Uint32Array;

  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) {
      throw new Error(`FFT size must be a power of two (received ${size}).`);
    }
    this.size = size;
    this.levels = Math.log2(size);
    const half = size >> 1;
    this.cosTable = new Float64Array(half);
    this.sinTable = new Float64Array(half);
    for (let i = 0; i < half; i++) {
      this.cosTable[i] = Math.cos((2 * Math.PI * i) / size);
      this.sinTable[i] = Math.sin((2 * Math.PI * i) / size);
    }
    this.reverse = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      this.reverse[i] = reverseBits(i, this.levels);
    }
  }

  /**
   * In-place complex FFT. `inverse` performs the unnormalised inverse transform
   * (callers scale by 1/size when they need exact reconstruction).
   */
  transform(re: Float64Array, im: Float64Array, inverse = false): void {
    const n = this.size;
    if (re.length < n || im.length < n) {
      throw new Error("FFT buffers are smaller than the transform size.");
    }
    const rev = this.reverse;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i];
        re[i] = re[j];
        re[j] = t;
        t = im[i];
        im[i] = im[j];
        im[j] = t;
      }
    }
    const sign = inverse ? 1 : -1;
    for (let span = 2; span <= n; span <<= 1) {
      const halfSize = span >> 1;
      const step = n / span;
      for (let start = 0; start < n; start += span) {
        for (let k = 0; k < halfSize; k++) {
          const tableIdx = k * step;
          const wr = this.cosTable[tableIdx];
          const wi = sign * this.sinTable[tableIdx];
          const a = start + k;
          const b = a + halfSize;
          const br = re[b];
          const bi = im[b];
          const tr = wr * br - wi * bi;
          const ti = wr * bi + wi * br;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  }

  /** Magnitude spectrum for a real signal. `out` must be at least size/2+1 long. */
  magnitudes(signal: Float64Array, out: Float64Array, re: Float64Array, im: Float64Array): void {
    const n = this.size;
    re.set(signal.subarray(0, n));
    im.fill(0, 0, n);
    this.transform(re, im, false);
    const bins = (n >> 1) + 1;
    for (let i = 0; i < bins; i++) {
      out[i] = Math.hypot(re[i], im[i]);
    }
  }
}

function reverseBits(value: number, bits: number): number {
  let reversed = 0;
  for (let i = 0; i < bits; i++) {
    reversed = (reversed << 1) | ((value >>> i) & 1);
  }
  return reversed >>> 0;
}

/** Convenience: power spectrum (magnitude squared) in place. */
export function toPower(magnitudes: Float64Array, bins: number): void {
  for (let i = 0; i < bins; i++) magnitudes[i] *= magnitudes[i];
}

const fftCache = new Map<number, FFT>();

/** Shared FFT instances keyed by size (analysis reuses a handful of sizes). */
export function getFft(size: number): FFT {
  let fft = fftCache.get(size);
  if (!fft) {
    fft = new FFT(size);
    if (fftCache.size > 16) fftCache.clear();
    fftCache.set(size, fft);
  }
  return fft;
}
