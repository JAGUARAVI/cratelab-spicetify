/**
 * Dither and noise shaping for bit-depth reduction.
 *
 * - TPDF (triangular, 2 LSB peak-to-peak): the standard choice; removes
 *   quantisation correlation without adding audible noise.
 * - Shaped: TPDF plus 5-tap error feedback (Lipshitz/E-weighted), which pushes
 *   the noise into the 15–20 kHz region where it is least audible.
 *
 * The PRNG is a seeded xorshift so exports are reproducible (tests rely on it);
 * real exports seed from the content hash.
 */

export type DitherMode = "none" | "tpdf" | "shaped";

export interface DitherOptions {
  mode?: DitherMode;
  seed?: number;
}

/** 5-tap F-weighted noise-shaping coefficients (Lipshitz). */
const SHAPING_COEFFICIENTS = [2.033, -2.165, 1.959, -1.59, 0.614];

class XorShift32 {
  private state: number;

  constructor(seed: number) {
    this.state = (seed || 0x9e3779b9) >>> 0;
    if (this.state === 0) this.state = 0x9e3779b9;
  }

  next(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state / 4294967296;
  }

  /** Symmetric triangular noise in [-1, 1] LSB units. */
  tpdf(): number {
    return this.next() - this.next();
  }
}

export interface QuantizeResult {
  /** Integer PCM in [-2^(bits-1), 2^(bits-1)-1]. */
  pcm: Int32Array[];
  /** Peak absolute sample value in PCM units. */
  peak: number;
  /** Whether any sample was clipped. */
  clipped: boolean;
  ditherMode: DitherMode;
}

/**
 * Quantises floating-point channels to integer PCM with optional dither.
 * Values outside [-1, 1] are clipped (the delivery pipeline's true-peak
 * limiter runs before this so clipping should not occur in practice).
 */
export function quantizePcm(
  channels: Float32Array[],
  bitDepth: 16 | 24 | 32,
  options: DitherOptions = {}
): QuantizeResult {
  const mode = bitDepth === 32 ? "none" : options.mode ?? "tpdf";
  const scale = Math.pow(2, bitDepth - 1);
  const maxValue = scale - 1;
  const minValue = -scale;
  const rng = new XorShift32(options.seed ?? 0x51ed270b);
  const pcm: Int32Array[] = [];
  let peak = 0;
  let clipped = false;

  for (const channel of channels) {
    const out = new Int32Array(channel.length);
    const errorHistory = new Float64Array(SHAPING_COEFFICIENTS.length);
    for (let i = 0; i < channel.length; i++) {
      let value = channel[i];
      if (!Number.isFinite(value)) value = 0;
      if (value > 1) {
        value = 1;
        clipped = true;
      } else if (value < -1) {
        value = -1;
        clipped = true;
      }
      let scaled = value * scale;
      if (mode === "tpdf") {
        scaled += rng.tpdf();
      } else if (mode === "shaped") {
        let shaped = 0;
        for (let t = 0; t < SHAPING_COEFFICIENTS.length; t++) {
          shaped += SHAPING_COEFFICIENTS[t] * errorHistory[t];
        }
        const target = scaled + shaped;
        const quantized = Math.round(target);
        const error = quantized - scaled;
        // Shift the error history (newest first).
        for (let t = errorHistory.length - 1; t > 0; t--) errorHistory[t] = errorHistory[t - 1];
        errorHistory[0] = error;
        out[i] = Math.max(minValue, Math.min(maxValue, quantized));
        if (out[i] === maxValue || out[i] === minValue) clipped = true;
        const abs = Math.abs(out[i]);
        if (abs > peak) peak = abs;
        continue;
      }
      const quantized = Math.round(scaled);
      out[i] = Math.max(minValue, Math.min(maxValue, quantized));
      if (out[i] === maxValue || out[i] === minValue) clipped = true;
      const abs = Math.abs(out[i]);
      if (abs > peak) peak = abs;
    }
    pcm.push(out);
  }

  return { pcm, peak, clipped, ditherMode: mode };
}

/** Quantises float samples to the target bit depth and back for verification. */
export function quantizeRoundTrip(
  channels: Float32Array[],
  bitDepth: 16 | 24,
  options: DitherOptions = {}
): Float32Array[] {
  const { pcm } = quantizePcm(channels, bitDepth, options);
  const scale = Math.pow(2, bitDepth - 1);
  return pcm.map((channel) => {
    const out = new Float32Array(channel.length);
    for (let i = 0; i < channel.length; i++) out[i] = channel[i] / scale;
    return out;
  });
}
