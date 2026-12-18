/**
 * Minimal in-place radix-2 FFT used by the offline phase vocoder.
 *
 * The CrateLab audio engine has no native dependency. Time-stretch and formant
 * processing are offline sample-editing operations, so a small, deterministic
 * FFT in TypeScript is enough and keeps the browser bundle self-contained.
 */

export class Fft {
  readonly size: number;
  private readonly cosTable: Float64Array;
  private readonly sinTable: Float64Array;
  private readonly reversed: Uint32Array;

  constructor(size: number) {
    if (!(size >= 8) || (size & (size - 1)) !== 0) {
      throw new Error(`FFT size must be a power of two >= 8 (got ${size})`);
    }
    this.size = size;
    this.cosTable = new Float64Array(size / 2);
    this.sinTable = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      this.cosTable[i] = Math.cos((2 * Math.PI * i) / size);
      this.sinTable[i] = Math.sin((2 * Math.PI * i) / size);
    }
    this.reversed = new Uint32Array(size);
    const bits = Math.round(Math.log2(size));
    for (let i = 0; i < size; i++) {
      let value = i;
      let result = 0;
      for (let b = 0; b < bits; b++) {
        result = (result << 1) | (value & 1);
        value >>>= 1;
      }
      this.reversed[i] = result >>> 0;
    }
  }

  /** In-place forward FFT. */
  forward(re: Float32Array, im: Float32Array): void {
    this.transform(re, im, false);
  }

  /** In-place inverse FFT, scaled by 1/N. */
  inverse(re: Float32Array, im: Float32Array): void {
    this.transform(re, im, true);
    const scale = 1 / this.size;
    for (let i = 0; i < this.size; i++) {
      re[i] *= scale;
      im[i] *= scale;
    }
  }

  private transform(re: Float32Array, im: Float32Array, invert: boolean): void {
    const n = this.size;
    for (let i = 0; i < n; i++) {
      const j = this.reversed[i];
      if (j > i) {
        let tmp = re[i];
        re[i] = re[j];
        re[j] = tmp;
        tmp = im[i];
        im[i] = im[j];
        im[j] = tmp;
      }
    }

    const sign = invert ? 1 : -1;
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const tableStep = n / len;
      for (let start = 0; start < n; start += len) {
        for (let k = 0; k < half; k++) {
          const cos = this.cosTable[k * tableStep];
          const sin = sign * this.sinTable[k * tableStep];
          const a = start + k;
          const b = a + half;
          const tre = re[b] * cos - im[b] * sin;
          const tim = re[b] * sin + im[b] * cos;
          re[b] = re[a] - tre;
          im[b] = im[a] - tim;
          re[a] += tre;
          im[a] += tim;
        }
      }
    }
  }
}
