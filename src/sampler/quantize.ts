/**
 * PCM quantisation with deterministic TPDF dither and error-feedback shaping.
 *
 * Used by the sampler's resample/delivery commands. Dither is generated from a
 * seeded xorshift stream so a batch export is reproducible and tests can assert
 * the exact noise floor instead of relying on Math.random.
 */

export type DitherMode = "none" | "tpdf" | "tpdf-shaped";

export interface QuantizeOptions {
  bits?: 8 | 16 | 24 | 32;
  dither?: DitherMode;
  seed?: number;
}

export interface QuantizedPcm {
  /** Signed integer samples scaled to the requested bit depth. */
  data: Int32Array[];
  bits: number;
  dither: DitherMode;
  /** Full-scale positive value (2^(bits-1)-1). */
  fullScale: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(min, Math.min(max, value));
}

function createRandom(seed: number): () => number {
  let state = seed >>> 0 || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x100000000;
  };
}

/**
 * Quantises channels independently.
 *
 * TPDF dither adds the difference of two uniform random values (triangular
 * distribution, ±1 LSB) which removes correlation between quantisation error
 * and the signal. `tpdf-shaped` feeds the previous error back through a
 * first-order high-pass so the noise floor moves out of the sensitive band.
 */
export function quantizeChannels(
  channels: Float32Array[],
  options: QuantizeOptions = {}
): QuantizedPcm {
  const bits = options.bits ?? 24;
  const dither = options.dither ?? "none";
  const fullScale = Math.pow(2, bits - 1) - 1;
  const lsb = 1 / fullScale;
  const random = createRandom(options.seed ?? 0x9e3779b9);
  const data: Int32Array[] = [];

  for (const channel of channels) {
    const out = new Int32Array(channel.length);
    let previousError = 0;
    for (let i = 0; i < channel.length; i++) {
      let value = clamp(channel[i], -1, 1);
      if (dither === "tpdf" || dither === "tpdf-shaped") {
        const noise = (random() - random()) * lsb;
        value += noise;
      }
      if (dither === "tpdf-shaped") {
        // First-order error feedback: high-pass the quantisation error.
        value -= previousError * 0.65;
      }
      const quantized = Math.round(value * fullScale);
      const clamped = Math.max(-fullScale - 1, Math.min(fullScale, quantized));
      out[i] = clamped;
      if (dither === "tpdf-shaped") {
        previousError = clamped / fullScale - value;
      }
    }
    data.push(out);
  }

  return { data, bits, dither, fullScale };
}

/** Converts signed integer PCM to interleaved little-endian bytes. */
export function pcmToInterleavedBytes(pcm: QuantizedPcm): Uint8Array {
  const channels = pcm.data.length;
  if (channels === 0) return new Uint8Array(0);
  const frames = pcm.data[0].length;
  const bytesPerSample = Math.max(1, Math.ceil(pcm.bits / 8));
  const bytes = new Uint8Array(frames * channels * bytesPerSample);
  let offset = 0;
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      let value = pcm.data[channel][frame] | 0;
      // Two's-complement little-endian.
      const mask = bytesPerSample === 4 ? 0xffffffff : (1 << (bytesPerSample * 8)) - 1;
      value &= mask;
      for (let b = 0; b < bytesPerSample; b++) {
        bytes[offset++] = (value >>> (8 * b)) & 0xff;
      }
    }
  }
  return bytes;
}

/** Peak sample value of quantised data, in LSBs (tests / headroom readout). */
export function quantizedPeak(pcm: QuantizedPcm): number {
  let peak = 0;
  for (const channel of pcm.data) {
    for (let i = 0; i < channel.length; i++) {
      const value = Math.abs(channel[i]);
      if (value > peak) peak = value;
    }
  }
  return peak;
}
