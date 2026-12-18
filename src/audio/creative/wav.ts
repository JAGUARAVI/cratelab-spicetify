/**
 * Minimal, dependency-free RIFF/WAVE reader plus a windowed-sinc resampler.
 *
 * The impulse responses are inlined as base64 data URLs, so the engine never
 * needs `decodeAudioData()` (which is asynchronous and unavailable in offline
 * unit tests). Parsing PCM 16/24/32-bit and IEEE-float WAV keeps the real IR
 * samples bit-exact apart from the intentional sample-rate conversion.
 */

export interface DecodedWav {
  sampleRate: number;
  channels: Float32Array[];
  bitsPerSample: number;
  /** Raw WAV format tag (1 = PCM, 3 = float, 0xFFFE = extensible). */
  format: number;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i]);
  return out;
}

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>>
    0
  );
}

export function decodeBase64(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, "");
  const binary = globalThis.atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function decodeDataUrl(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) throw new Error("Invalid data URL: missing comma");
  if (!/;base64/i.test(dataUrl.slice(0, comma))) {
    throw new Error("Unsupported data URL encoding: expected base64");
  }
  return decodeBase64(dataUrl.slice(comma + 1));
}

const WAVE_FORMAT_PCM = 1;
const WAVE_FORMAT_IEEE_FLOAT = 3;
const WAVE_FORMAT_EXTENSIBLE = 0xfffe;

export function decodeWav(input: Uint8Array): DecodedWav {
  if (input.length < 12 || readAscii(input, 0, 4) !== "RIFF" || readAscii(input, 8, 4) !== "WAVE") {
    throw new Error("Invalid WAV file: missing RIFF/WAVE header");
  }

  let offset = 12;
  let format = 0;
  let channelCount = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let blockAlign = 0;
  let dataOffset = -1;
  let dataLength = 0;

  while (offset + 8 <= input.length) {
    const id = readAscii(input, offset, 4);
    const size = readU32(input, offset + 4);
    const body = offset + 8;
    if (body + size > input.length + 1) break;

    if (id === "fmt ") {
      format = readU16(input, body);
      channelCount = readU16(input, body + 2);
      sampleRate = readU32(input, body + 4);
      blockAlign = readU16(input, body + 12);
      bitsPerSample = readU16(input, body + 14);
      if (format === WAVE_FORMAT_EXTENSIBLE && size >= 40) {
        // The first two bytes of the SubFormat GUID carry the real format tag.
        format = readU16(input, body + 24);
      }
    } else if (id === "data") {
      dataOffset = body;
      dataLength = Math.min(size, input.length - body);
    }

    offset = body + size + (size & 1); // chunks are word-aligned
  }

  if (!sampleRate || !channelCount || dataOffset < 0) {
    throw new Error("Invalid WAV file: missing fmt/data chunk");
  }
  if (format !== WAVE_FORMAT_PCM && format !== WAVE_FORMAT_IEEE_FLOAT) {
    throw new Error(`Unsupported WAV format tag ${format}`);
  }

  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const bytesPerSample = Math.max(1, Math.floor(bitsPerSample / 8));
  const frameBytes = blockAlign || bytesPerSample * channelCount;
  const frames = Math.floor(dataLength / frameBytes);
  const channels: Float32Array[] = Array.from(
    { length: channelCount },
    () => new Float32Array(frames)
  );

  for (let frame = 0; frame < frames; frame++) {
    const base = dataOffset + frame * frameBytes;
    for (let ch = 0; ch < channelCount; ch++) {
      const p = base + ch * bytesPerSample;
      let value = 0;
      if (format === WAVE_FORMAT_IEEE_FLOAT && bitsPerSample === 32) {
        value = view.getFloat32(p, true);
      } else if (bitsPerSample === 16) {
        value = ((input[p] | (input[p + 1] << 8)) << 16) >> 16;
        value /= 32768;
      } else if (bitsPerSample === 24) {
        let v = input[p] | (input[p + 1] << 8) | (input[p + 2] << 16);
        if (v & 0x800000) v |= ~0xffffff;
        value = v / 8388608;
      } else if (bitsPerSample === 32) {
        value = (input[p] | (input[p + 1] << 8) | (input[p + 2] << 16) | (input[p + 3] << 24)) / 2147483648;
      } else {
        throw new Error(`Unsupported PCM bit depth ${bitsPerSample}`);
      }
      channels[ch][frame] = value;
    }
  }

  return { sampleRate, channels, bitsPerSample, format };
}

function sinc(x: number): number {
  if (Math.abs(x) < 1e-9) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const half = x / 2;
  for (let k = 1; k < 24; k++) {
    term *= (half / k) * (half / k);
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

/**
 * Windowed-sinc resampling with a Kaiser window. This is used only for IR
 * assets (once per sample rate) and for the resampling tests, never in the
 * real-time callback.
 */
export function resampleChannels(
  channels: Float32Array[],
  sourceRate: number,
  targetRate: number,
  taps = 24
): Float32Array[] {
  if (sourceRate === targetRate) return channels.map((c) => c.slice());
  const ratio = targetRate / sourceRate;
  const length = Math.max(1, Math.round(channels[0].length * ratio));
  const cutoff = Math.min(1, ratio) * 0.94; // anti-alias below Nyquist when downsampling
  const half = Math.max(2, Math.floor(taps / 2));
  const beta = 8.6;
  const i0Beta = besselI0(beta);

  const out = channels.map(() => new Float32Array(length));
  for (let ch = 0; ch < channels.length; ch++) {
    const src = channels[ch];
    const dst = out[ch];
    for (let i = 0; i < length; i++) {
      const center = i / ratio;
      const base = Math.floor(center) - half + 1;
      let sum = 0;
      let weightSum = 0;
      for (let k = 0; k < half * 2; k++) {
        const idx = base + k;
        if (idx < 0 || idx >= src.length) continue;
        const dist = center - idx;
        const windowPos = dist / half;
        if (Math.abs(windowPos) >= 1) continue;
        const window = besselI0(beta * Math.sqrt(1 - windowPos * windowPos)) / i0Beta;
        const weight = sinc(dist * cutoff) * cutoff * window;
        sum += src[idx] * weight;
        weightSum += weight;
      }
      dst[i] = weightSum > 1e-12 ? sum / weightSum : 0;
    }
  }
  return out;
}

/** Linear interpolation resampler used for tiny, local IR length changes. */
export function resampleChannelsLinear(
  channels: Float32Array[],
  sourceRate: number,
  targetRate: number
): Float32Array[] {
  if (sourceRate === targetRate) return channels.map((c) => c.slice());
  const ratio = targetRate / sourceRate;
  const length = Math.max(1, Math.round(channels[0].length * ratio));
  return channels.map((src) => {
    const dst = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const pos = i / ratio;
      const i0 = Math.floor(pos);
      const i1 = Math.min(src.length - 1, i0 + 1);
      const f = pos - i0;
      dst[i] = src[i0] * (1 - f) + src[i1] * f;
    }
    return dst;
  });
}
