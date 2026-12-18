/**
 * Audio primitives shared by the analysis engine, its tests and the browser UI.
 *
 * Everything here works on plain typed arrays rather than `AudioBuffer`, so the
 * same DSP runs in Node tests, in the Spotify renderer and inside Web Workers.
 */

export interface AudioData {
  sampleRate: number;
  /** One Float32Array per channel; all channels share the same length. */
  channels: Float32Array[];
}

export const NOTE_NAMES_SHARP = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
] as const;

/** Flats are preferred for the more common keys (Eb, Bb, Ab, Db). */
export const NOTE_NAMES_FLAT = [
  "C",
  "Db",
  "D",
  "Eb",
  "E",
  "F",
  "Gb",
  "G",
  "Ab",
  "A",
  "Bb",
  "B",
] as const;

const FLAT_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);

export function midiToNoteName(midi: number, preferFlats = false): string {
  const rounded = Math.round(midi);
  const pc = ((rounded % 12) + 12) % 12;
  const octave = Math.floor(rounded / 12) - 1;
  const flats = preferFlats || FLAT_PITCH_CLASSES.has(pc);
  const names = flats ? NOTE_NAMES_FLAT : NOTE_NAMES_SHARP;
  return `${names[pc]}${octave}`;
}

export function frequencyToMidi(freq: number): number {
  return 69 + 12 * Math.log2(Math.max(1e-6, freq) / 440);
}

export function midiToFrequency(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function pitchClassName(pc: number, preferFlats = false): string {
  const idx = ((Math.round(pc) % 12) + 12) % 12;
  const flats = preferFlats || FLAT_PITCH_CLASSES.has(idx);
  return (flats ? NOTE_NAMES_FLAT : NOTE_NAMES_SHARP)[idx];
}

/** Converts a decoded `AudioBuffer` (browser) into the analyser's plain form. */
export function audioDataFromBuffer(buffer: AudioBuffer): AudioData {
  const channels: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }
  return { sampleRate: buffer.sampleRate, channels };
}

/** Mono mixdown. Stereo/multichannel input is averaged, never truncated. */
export function toMono(data: AudioData): Float32Array {
  if (data.channels.length === 1) return data.channels[0];
  const length = data.channels[0]?.length ?? 0;
  const out = new Float32Array(length);
  const scale = 1 / Math.max(1, data.channels.length);
  for (const channel of data.channels) {
    for (let i = 0; i < length; i++) out[i] += channel[i] * scale;
  }
  return out;
}

export function peakAmplitude(signal: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < signal.length; i++) {
    const v = Math.abs(signal[i]);
    if (v > peak) peak = v;
  }
  return peak;
}

export function rms(signal: Float32Array, start = 0, end = signal.length): number {
  const from = Math.max(0, start);
  const to = Math.min(signal.length, end);
  if (to <= from) return 0;
  let sum = 0;
  for (let i = from; i < to; i++) sum += signal[i] * signal[i];
  return Math.sqrt(sum / (to - from));
}

export function dbFromAmplitude(amplitude: number): number {
  return amplitude > 1e-9 ? 20 * Math.log10(amplitude) : -96;
}

/** Stereo width 0 (mono) .. 1 (fully decorrelated) from mid/side energy. */
export function stereoWidth(data: AudioData): number {
  if (data.channels.length < 2) return 0;
  const left = data.channels[0];
  const right = data.channels[1];
  let mid = 0;
  let side = 0;
  for (let i = 0; i < left.length; i++) {
    const m = (left[i] + right[i]) * 0.5;
    const s = (left[i] - right[i]) * 0.5;
    mid += m * m;
    side += s * s;
  }
  const total = mid + side;
  return total > 1e-12 ? Math.min(1, Math.sqrt(side) / Math.sqrt(total)) : 0;
}

export type WindowType = "hann" | "hamming" | "blackman" | "blackmanHarris" | "rect";

const windowCache = new Map<string, Float64Array>();

export function windowFunction(type: WindowType, size: number): Float64Array {
  const key = `${type}:${size}`;
  const cached = windowCache.get(key);
  if (cached) return cached;
  const w = new Float64Array(size);
  switch (type) {
    case "hann":
      for (let i = 0; i < size; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size);
      break;
    case "hamming":
      for (let i = 0; i < size; i++) w[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / size);
      break;
    case "blackman": {
      const d = (2 * Math.PI) / size;
      for (let i = 0; i < size; i++) {
        w[i] = 0.42 - 0.5 * Math.cos(d * i) + 0.08 * Math.cos(2 * d * i);
      }
      break;
    }
    case "blackmanHarris": {
      const d = (2 * Math.PI) / size;
      for (let i = 0; i < size; i++) {
        w[i] =
          0.35875 -
          0.48829 * Math.cos(d * i) +
          0.14128 * Math.cos(2 * d * i) -
          0.01168 * Math.cos(3 * d * i);
      }
      break;
    }
    default:
      w.fill(1);
      break;
  }
  windowCache.set(key, w);
  return w;
}

/**
 * Band-limited resampling to a lower analysis rate.
 *
 * A 33-tap Blackman-windowed sinc low-pass removes energy above the target
 * Nyquist before linear interpolation, so transient/centroid measurements stay
 * honest instead of aliasing bright content downwards.
 */
export function resampleSignal(signal: Float32Array, sourceRate: number, targetRate: number): Float32Array {
  if (targetRate === sourceRate || signal.length === 0) return signal;
  if (targetRate > sourceRate) {
    // Upsampling is only used for tiny fixtures; linear interpolation is exact
    // enough for analysis and never invents high-frequency content.
    const ratio = targetRate / sourceRate;
    const length = Math.max(1, Math.floor(signal.length * ratio));
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const pos = i / ratio;
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const a = signal[Math.min(signal.length - 1, i0)];
      const b = signal[Math.min(signal.length - 1, i0 + 1)];
      out[i] = a + (b - a) * frac;
    }
    return out;
  }

  const cutoff = 0.5 * targetRate * 0.92;
  const taps = 33;
  const half = (taps - 1) / 2;
  const kernel = new Float64Array(taps);
  let kernelSum = 0;
  for (let i = 0; i < taps; i++) {
    const t = i - half;
    const x = (2 * cutoff * t) / sourceRate;
    const sinc = t === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1));
    kernel[i] = sinc * w;
    kernelSum += kernel[i];
  }
  for (let i = 0; i < taps; i++) kernel[i] /= kernelSum;

  const ratio = targetRate / sourceRate;
  const outLength = Math.max(1, Math.floor(signal.length * ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const center = i / ratio;
    const base = Math.floor(center) - half;
    let acc = 0;
    for (let k = 0; k < taps; k++) {
      const idx = base + k;
      if (idx >= 0 && idx < signal.length) acc += signal[idx] * kernel[k];
    }
    out[i] = acc;
  }
  return out;
}

/** Analysis copy of the audio: mono, rate limited, deterministic. */
export function prepareAnalysisSignal(data: AudioData, maxRate = 22050): {
  signal: Float32Array;
  sampleRate: number;
} {
  const mono = toMono(data);
  const sampleRate = Math.min(data.sampleRate, maxRate);
  return { signal: resampleSignal(mono, data.sampleRate, sampleRate), sampleRate };
}

// ---------------------------------------------------------------------------
// WAV decoding (used for imports, fixture verification and export parity tests)
// ---------------------------------------------------------------------------

const WAVE_FORMAT_PCM = 1;
const WAVE_FORMAT_IEEE_FLOAT = 3;
const WAVE_FORMAT_EXTENSIBLE = 0xfffe;

export interface DecodedWav {
  channels: Float32Array[];
  sampleRate: number;
  bitDepth: number;
  format: "pcm" | "float";
  dataOffset: number;
  dataBytes: number;
  /** Parsed LIST/INFO or bext metadata when present. */
  metadata: Record<string, string>;
  loopStart?: number;
  loopEnd?: number;
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += String.fromCharCode(view.getUint8(offset + i));
  return out;
}

function decodeInfoList(view: DataView, offset: number, size: number): Record<string, string> {
  const info: Record<string, string> = {};
  // `offset` points at the "INFO" form type; sub-chunks follow it.
  if (readAscii(view, offset, 4) !== "INFO") return info;
  const end = offset + size;
  let pos = offset + 4;
  while (pos + 8 <= end) {
    const id = readAscii(view, pos, 4);
    const length = view.getUint32(pos + 4, true);
    const payload = pos + 8;
    if (payload + length > end) break;
    const raw = readAscii(view, payload, length).replace(/\u0000+$/g, "").trim();
    info[id] = raw;
    pos = payload + length + (length % 2);
  }
  return info;
}

/**
 * Decodes RIFF/WAVE audio: PCM 8/16/24/32-bit and IEEE float 32/64-bit,
 * including WAVE_FORMAT_EXTENSIBLE. Throws a descriptive error on anything else
 * so callers can report a real reason instead of silently producing silence.
 */
export function decodeWav(input: ArrayBuffer | ArrayBufferView): DecodedWav {
  const bytes = input instanceof ArrayBuffer
    ? new Uint8Array(input)
    : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.length < 44) throw new Error("WAV file is too small to contain a header.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readAscii(view, 0, 4) !== "RIFF" || readAscii(view, 8, 4) !== "WAVE") {
    throw new Error("Not a RIFF/WAVE file.");
  }

  let fmtOffset = -1;
  let fmtSize = 0;
  let dataOffset = -1;
  let dataBytes = 0;
  let loopStart: number | undefined;
  let loopEnd: number | undefined;
  let metadata: Record<string, string> = {};

  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const id = readAscii(view, pos, 4);
    const size = view.getUint32(pos + 4, true);
    const payload = pos + 8;
    if (payload + size > bytes.length && id !== "data") {
      // Truncated trailing chunk: stop rather than reading out of bounds.
      break;
    }
    if (id === "fmt ") {
      fmtOffset = payload;
      fmtSize = size;
    } else if (id === "data") {
      dataOffset = payload;
      dataBytes = Math.min(size, bytes.length - payload);
    } else if (id === "LIST") {
      if (readAscii(view, payload, 4) === "INFO") {
        metadata = { ...metadata, ...decodeInfoList(view, payload, size) };
      }
    } else if (id === "smpl" && size >= 52) {
      const loops = view.getUint32(payload + 28, true);
      if (loops > 0) {
        loopStart = view.getUint32(payload + 44, true);
        loopEnd = view.getUint32(payload + 48, true);
      }
    }
    pos = payload + size + (size % 2);
  }

  if (fmtOffset < 0) throw new Error("WAV file has no fmt chunk.");
  if (dataOffset < 0) throw new Error("WAV file has no data chunk.");
  if (fmtSize < 16) throw new Error("WAV fmt chunk is truncated.");

  let formatTag = view.getUint16(fmtOffset, true);
  const channelCount = view.getUint16(fmtOffset + 2, true);
  const sampleRate = view.getUint32(fmtOffset + 4, true);
  const blockAlign = view.getUint16(fmtOffset + 12, true) || 1;
  let bitDepth = view.getUint16(fmtOffset + 14, true);
  if (formatTag === WAVE_FORMAT_EXTENSIBLE && fmtSize >= 40) {
    // The first two bytes of the SubFormat GUID hold the effective format tag.
    formatTag = view.getUint16(fmtOffset + 24, true);
    bitDepth = view.getUint16(fmtOffset + 18, true) || bitDepth;
  }
  if (!channelCount || !sampleRate) throw new Error("WAV header has an invalid channel count or sample rate.");

  const bytesPerSample = Math.ceil(bitDepth / 8);
  const frameCount = Math.floor(dataBytes / (bytesPerSample * channelCount));
  const channels: Float32Array[] = Array.from({ length: channelCount }, () => new Float32Array(frameCount));

  if (formatTag === WAVE_FORMAT_PCM) {
    for (let f = 0; f < frameCount; f++) {
      for (let c = 0; c < channelCount; c++) {
        const offset = dataOffset + (f * channelCount + c) * bytesPerSample;
        let value: number;
        if (bitDepth === 8) {
          value = (view.getUint8(offset) - 128) / 128;
        } else if (bitDepth === 16) {
          value = view.getInt16(offset, true) / 32768;
        } else if (bitDepth === 24) {
          const b0 = view.getUint8(offset);
          const b1 = view.getUint8(offset + 1);
          const b2 = view.getUint8(offset + 2);
          let v = (b2 << 16) | (b1 << 8) | b0;
          if (v & 0x800000) v |= ~0xffffff;
          value = v / 8388608;
        } else if (bitDepth === 32) {
          value = view.getInt32(offset, true) / 2147483648;
        } else {
          throw new Error(`Unsupported PCM bit depth: ${bitDepth}.`);
        }
        channels[c][f] = value;
      }
    }
    return { channels, sampleRate, bitDepth, format: "pcm", dataOffset, dataBytes, metadata, loopStart, loopEnd };
  }

  if (formatTag === WAVE_FORMAT_IEEE_FLOAT) {
    for (let f = 0; f < frameCount; f++) {
      for (let c = 0; c < channelCount; c++) {
        const offset = dataOffset + (f * channelCount + c) * bytesPerSample;
        const value = bitDepth === 64 ? view.getFloat64(offset, true) : view.getFloat32(offset, true);
        channels[c][f] = value;
      }
    }
    return { channels, sampleRate, bitDepth, format: "float", dataOffset, dataBytes, metadata, loopStart, loopEnd };
  }

  throw new Error(`Unsupported WAV codec (format tag 0x${formatTag.toString(16)}); decode it with the browser instead.`);
}

/** Column-major convenience wrapper for decoded WAV data. */
export function decodedWavToAudioData(wav: DecodedWav): AudioData {
  return { sampleRate: wav.sampleRate, channels: wav.channels };
}

/** 64-bit FNV-1a hash over quantised samples; stable content identity. */
export function contentHash(data: AudioData, quantizeBits = 16): string {
  const scale = Math.pow(2, quantizeBits - 1) - 1;
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const mix = (value: number) => {
    // FNV-1a over four bytes of the quantised sample.
    let v = BigInt(value) & mask;
    for (let i = 0; i < 4; i++) {
      hash = ((hash ^ (v & 0xffn)) * prime) & mask;
      v >>= 8n;
    }
  };
  mix(data.channels.length);
  mix(data.sampleRate);
  for (const channel of data.channels) {
    mix(channel.length);
    for (let i = 0; i < channel.length; i++) {
      const q = Math.max(-scale - 1, Math.min(scale, Math.round(channel[i] * scale)));
      mix(q & 0xffffffff);
    }
  }
  return hash.toString(16).padStart(16, "0");
}

/** Median of a small numeric array (caller-owned; does not mutate input). */
export function median(values: ArrayLike<number>, start = 0, end = values.length): number {
  const n = end - start;
  if (n <= 0) return 0;
  const copy = new Float64Array(n);
  for (let i = 0; i < n; i++) copy[i] = values[start + i];
  copy.sort();
  return n % 2 === 1 ? copy[(n - 1) >> 1] : (copy[n / 2 - 1] + copy[n / 2]) / 2;
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function roundTo(value: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  return Math.round(value * f) / f;
}
