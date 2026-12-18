import { quantizePcm, type DitherOptions } from "./dither";
import type { ExportMetadata } from "./metadata";
import { cleanMetadata } from "./metadata";

/**
 * RIFF/WAVE delivery encoder.
 *
 * Supports PCM 16/24-bit (with dither/noise shaping), 32-bit IEEE float, a
 * `LIST/INFO` metadata chunk and an `smpl` loop chunk for sampled material.
 * The output is a byte-exact RIFF file that decodes in every DAW and in
 * `ffprobe`, and is verified against a reference decoder in the test suite.
 */

export type WavBitDepth = 16 | 24 | 32;

export interface WavLoop {
  /** Loop start in samples. */
  start: number;
  /** Loop end in samples (exclusive). */
  end: number;
  /** Play count: 0 means infinite. */
  playCount?: number;
}

export interface WavEncodeOptions {
  bitDepth?: WavBitDepth;
  /** 32-bit IEEE float instead of 32-bit PCM. */
  float?: boolean;
  dither?: DitherOptions;
  metadata?: ExportMetadata;
  loop?: WavLoop;
}

export interface WavEncodeResult {
  bytes: Uint8Array;
  bitDepth: WavBitDepth;
  format: "pcm" | "float";
  sampleRate: number;
  channels: number;
  frames: number;
  peak: number;
  clipped: boolean;
  ditherMode: string;
  bytesPerSample: number;
}

const WAVE_FORMAT_PCM = 1;
const WAVE_FORMAT_IEEE_FLOAT = 3;
const WAVE_FORMAT_EXTENSIBLE = 0xfffe;

function ascii(value: string, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length && i < value.length; i++) out[i] = value.charCodeAt(i) & 0x7f;
  return out;
}

function infoTag(id: string, value: string): Uint8Array {
  const encoded = new TextEncoder().encode(value);
  const padded = encoded.length % 2 === 0 ? encoded : new Uint8Array([...encoded, 0]);
  const out = new Uint8Array(8 + padded.length);
  out.set(ascii(id, 4), 0);
  new DataView(out.buffer).setUint32(4, encoded.length, true);
  out.set(padded, 8);
  return out;
}

function buildInfoChunk(metadata: ExportMetadata): Uint8Array | null {
  const clean = cleanMetadata(metadata);
  const parts: Uint8Array[] = [ascii("INFO", 4)];
  const add = (id: string, value: string | undefined) => {
    if (value) parts.push(infoTag(id, value));
  };
  add("INAM", clean.title);
  add("IART", clean.artist);
  add("IPRD", clean.album);
  add("ICMT", clean.comment);
  add("ICRD", clean.date);
  add("IGNR", clean.genre);
  add("ITRK", clean.trackNumber);
  add("ICOP", clean.copyright);
  add("ISFT", clean.software);
  if (parts.length === 1) return null;
  const size = parts.reduce((acc, part) => acc + part.length, 0);
  const chunk = new Uint8Array(8 + size);
  chunk.set(ascii("LIST", 4), 0);
  new DataView(chunk.buffer).setUint32(4, size, true);
  let offset = 8;
  for (const part of parts) {
    chunk.set(part, offset);
    offset += part.length;
  }
  return chunk;
}

function buildSmplChunk(loop: WavLoop, sampleRate: number): Uint8Array {
  const chunk = new Uint8Array(60);
  const view = new DataView(chunk.buffer);
  chunk.set(ascii("smpl", 4), 0);
  view.setUint32(4, 52, true);
  view.setUint32(8, 0, true); // manufacturer
  view.setUint32(12, 0, true); // product
  view.setUint32(16, Math.round(1e9 / sampleRate), true); // sample period (ns)
  view.setUint32(20, 60, true); // MIDI unity note (C4)
  view.setUint32(24, 0, true); // MIDI pitch fraction
  view.setUint32(28, 0, true); // SMPTE format
  view.setUint32(32, 0, true); // SMPTE offset
  view.setUint32(36, 1, true); // loop count
  view.setUint32(40, 0, true); // sampler data
  view.setUint32(44, 0, true); // cue point id
  view.setUint32(48, 0, true); // type: forward
  view.setUint32(52, loop.start, true);
  view.setUint32(56, Math.max(loop.start + 1, loop.end), true);
  return chunk;
}

/** Encodes float channels as a delivery WAV file. */
export function encodeWav(
  channels: Float32Array[],
  sampleRate: number,
  options: WavEncodeOptions = {}
): WavEncodeResult {
  if (channels.length === 0) throw new Error("WAV encoding needs at least one channel.");
  const bitDepth = options.bitDepth ?? 16;
  const float = Boolean(options.float) || bitDepth === 32;
  const channelCount = channels.length;
  const frames = channels[0].length;
  for (const channel of channels) {
    if (channel.length !== frames) throw new Error("All channels must have the same length.");
  }
  const bytesPerSample = float ? 4 : bitDepth / 8;
  const blockAlign = channelCount * bytesPerSample;
  const dataSize = frames * blockAlign;
  const fmtSize = channelCount > 2 ? 40 : 16;
  const info = buildInfoChunk(options.metadata ?? {});
  const smpl = options.loop ? buildSmplChunk(options.loop, sampleRate) : null;
  const fact = float ? 12 : 0;
  const total =
    12 + 8 + fmtSize + 8 + dataSize + fact + (info ? info.length : 0) + (smpl ? smpl.length : 0);
  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);
  let offset = 0;
  const writeAscii = (value: string) => {
    bytes.set(ascii(value, 4), offset);
    offset += 4;
  };
  const writeU32 = (value: number) => {
    view.setUint32(offset, value, true);
    offset += 4;
  };
  const writeU16 = (value: number) => {
    view.setUint16(offset, value, true);
    offset += 2;
  };

  writeAscii("RIFF");
  writeU32(total - 8);
  writeAscii("WAVE");

  writeAscii("fmt ");
  writeU32(fmtSize);
  writeU16(channelCount > 2 ? WAVE_FORMAT_EXTENSIBLE : float ? WAVE_FORMAT_IEEE_FLOAT : WAVE_FORMAT_PCM);
  writeU16(channelCount);
  writeU32(sampleRate);
  writeU32(sampleRate * blockAlign);
  writeU16(blockAlign);
  writeU16(float ? 32 : bitDepth);
  if (channelCount > 2) {
    writeU16(22); // cbSize
    writeU16(float ? 32 : bitDepth); // valid bits
    writeU32(channelCount > 2 ? 0x3 : 0); // channel mask (basic)
    // SubFormat GUID: {format tag} 0000-0010-8000-00AA00389B71
    writeU16(float ? WAVE_FORMAT_IEEE_FLOAT : WAVE_FORMAT_PCM);
    writeU16(0x0000);
    const guid = [0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];
    bytes.set(new Uint8Array(guid), offset);
    offset += 12;
  }

  if (float) {
    writeAscii("fact");
    writeU32(4);
    writeU32(frames);
  }

  writeAscii("data");
  writeU32(dataSize);

  let peak = 0;
  let clipped = false;
  let ditherMode = "none";

  if (float) {
    for (let i = 0; i < frames; i++) {
      for (let ch = 0; ch < channelCount; ch++) {
        const value = Math.max(-1, Math.min(1, channels[ch][i] || 0));
        view.setFloat32(offset, value, true);
        offset += 4;
        const abs = Math.abs(value);
        if (abs > peak) peak = abs;
        if (abs >= 1) clipped = true;
      }
    }
  } else {
    const quantized = quantizePcm(channels, bitDepth as 16 | 24, options.dither);
    peak = quantized.peak;
    clipped = quantized.clipped;
    ditherMode = quantized.ditherMode;
    const maxValue = bitDepth === 16 ? 32767 : 8388607;
    const minValue = bitDepth === 16 ? -32768 : -8388608;
    for (let i = 0; i < frames; i++) {
      for (let ch = 0; ch < channelCount; ch++) {
        let value = quantized.pcm[ch][i];
        if (value > maxValue) value = maxValue;
        if (value < minValue) value = minValue;
        if (bitDepth === 16) {
          view.setInt16(offset, value, true);
          offset += 2;
        } else {
          bytes[offset] = value & 0xff;
          bytes[offset + 1] = (value >> 8) & 0xff;
          bytes[offset + 2] = (value >> 16) & 0xff;
          offset += 3;
        }
      }
    }
  }

  if (info) {
    bytes.set(info, offset);
    offset += info.length;
  }
  if (smpl) {
    bytes.set(smpl, offset);
    offset += smpl.length;
  }

  return {
    bytes,
    bitDepth,
    format: float ? "float" : "pcm",
    sampleRate,
    channels: channelCount,
    frames,
    peak: peak / (float ? 1 : Math.pow(2, bitDepth - 1)),
    clipped,
    ditherMode,
    bytesPerSample,
  };
}

export interface ParsedWavInfo {
  formatTag: number;
  channels: number;
  sampleRate: number;
  bitDepth: number;
  frames: number;
  metadata: Record<string, string>;
  loop?: { start: number; end: number };
}

/** Lightweight header parser used by export tests and the import path. */
export function parseWavHeader(input: ArrayBuffer | Uint8Array): ParsedWavInfo {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const read = (offset: number, length: number) => {
    let out = "";
    for (let i = 0; i < length; i++) out += String.fromCharCode(view.getUint8(offset + i));
    return out;
  };
  if (read(0, 4) !== "RIFF" || read(8, 4) !== "WAVE") throw new Error("Not a WAV file.");
  let offset = 12;
  let formatTag = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitDepth = 0;
  let frames = 0;
  const metadata: Record<string, string> = {};
  let loop: ParsedWavInfo["loop"];
  while (offset + 8 <= bytes.length) {
    const id = read(offset, 4);
    const size = view.getUint32(offset + 4, true);
    const payload = offset + 8;
    if (id === "fmt ") {
      formatTag = view.getUint16(payload, true);
      channels = view.getUint16(payload + 2, true);
      sampleRate = view.getUint32(payload + 4, true);
      bitDepth = view.getUint16(payload + 14, true);
    } else if (id === "data") {
      frames = Math.floor(size / (channels * Math.max(1, bitDepth / 8)));
    } else if (id === "LIST" && read(payload, 4) === "INFO") {
      let pos = payload + 4;
      const end = payload + size;
      while (pos + 8 <= end) {
        const subId = read(pos, 4);
        const subSize = view.getUint32(pos + 4, true);
        metadata[subId] = read(pos + 8, subSize).replace(/\u0000+$/g, "");
        pos += 8 + subSize + (subSize % 2);
      }
    } else if (id === "smpl" && size >= 52) {
      const loops = view.getUint32(payload + 28, true);
      if (loops > 0) {
        loop = { start: view.getUint32(payload + 44, true), end: view.getUint32(payload + 48, true) };
      }
    }
    offset = payload + size + (size % 2);
  }
  return { formatTag, channels, sampleRate, bitDepth, frames, metadata, loop };
}
