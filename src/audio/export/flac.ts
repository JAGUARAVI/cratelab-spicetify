/**
 * Zero-dependency FLAC encoder (subset 1.4.3 compliant).
 *
 * Why hand-written: shipping MP3/AAC/Vorbis encoders means vendoring LGPL or
 * patent-encumbered binaries; FLAC is royalty-free and fully specified, so a
 * correct in-browser encoder is possible without any third-party code. The
 * encoder emits:
 *   - 16/24-bit PCM, 1–8 independent channels,
 *   - fixed predictors (order 0–4) with partitioned Rice residual coding,
 *   - constant and verbatim subframes when they are smaller,
 *   - correct frame CRC-8/CRC-16, STREAMINFO with the MD5 of the raw PCM,
 *   - VORBIS_COMMENT tags + PADDING.
 *
 * Output is verified in tests against the reference `flac` decoder and ffmpeg
 * (bit-exact PCM round trip, metadata, and seek/stream info).
 */

const BLOCK_SIZE = 4096;
const MAX_RICE_PARAM = 14;

// ---------------------------------------------------------------------------
// Bit writer (FLAC is MSB-first)
// ---------------------------------------------------------------------------

class BitWriter {
  private bytes: number[] = [];
  private bitBuffer = 0;
  private bitCount = 0;

  get byteLength(): number {
    return this.bytes.length + (this.bitCount > 0 ? 1 : 0);
  }

  writeBits(value: number, bits: number): void {
    if (bits <= 0) return;
    const v = value >>> 0;
    for (let i = bits - 1; i >= 0; i--) {
      const bit = i < 32 ? (v >>> i) & 1 : 0;
      this.bitBuffer = (this.bitBuffer << 1) | bit;
      this.bitCount++;
      if (this.bitCount === 8) {
        this.bytes.push(this.bitBuffer & 0xff);
        this.bitBuffer = 0;
        this.bitCount = 0;
      }
    }
  }

  /** Writes a signed value in two's complement, MSB first. */
  writeSigned(value: number, bits: number): void {
    const unsigned = value < 0 ? value + Math.pow(2, bits) : value;
    this.writeBits(unsigned, bits);
  }

  writeUnary(zeros: number): void {
    let remaining = zeros;
    while (remaining >= 32) {
      this.writeBits(0, 32);
      remaining -= 32;
    }
    if (remaining > 0) this.writeBits(0, remaining);
    this.writeBits(1, 1);
  }

  align(): void {
    if (this.bitCount > 0) {
      this.bitBuffer <<= 8 - this.bitCount;
      this.bytes.push(this.bitBuffer & 0xff);
      this.bitBuffer = 0;
      this.bitCount = 0;
    }
  }

  toBytes(): Uint8Array {
    this.align();
    return Uint8Array.from(this.bytes);
  }
}

// ---------------------------------------------------------------------------
// CRC
// ---------------------------------------------------------------------------

const CRC8_TABLE = (() => {
  const table = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
    table[i] = crc;
  }
  return table;
})();

const CRC16_TABLE = (() => {
  const table = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x8005) & 0xffff : (crc << 1) & 0xffff;
    }
    table[i] = crc;
  }
  return table;
})();

export function crc8(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) crc = CRC8_TABLE[(crc ^ bytes[i]) & 0xff];
  return crc;
}

export function crc16(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) crc = ((crc << 8) & 0xffff) ^ CRC16_TABLE[((crc >> 8) ^ bytes[i]) & 0xff];
  return crc;
}

// ---------------------------------------------------------------------------
// MD5 (required by STREAMINFO)
// ---------------------------------------------------------------------------

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = new Uint32Array(64);
for (let i = 0; i < 64; i++) MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;

export class Md5 {
  private a = 0x67452301;
  private b = 0xefcdab89;
  private c = 0x98badcfe;
  private d = 0x10325476;
  private buffer = new Uint8Array(64);
  private bufferLength = 0;
  private totalLength = 0;

  update(data: Uint8Array): this {
    let offset = 0;
    this.totalLength += data.length;
    if (this.bufferLength > 0) {
      const need = 64 - this.bufferLength;
      const take = Math.min(need, data.length);
      this.buffer.set(data.subarray(0, take), this.bufferLength);
      this.bufferLength += take;
      offset = take;
      if (this.bufferLength === 64) {
        this.compress(this.buffer, 0);
        this.bufferLength = 0;
      }
    }
    while (offset + 64 <= data.length) {
      this.compress(data, offset);
      offset += 64;
    }
    if (offset < data.length) {
      this.buffer.set(data.subarray(offset), 0);
      this.bufferLength = data.length - offset;
    }
    return this;
  }

  private compress(block: Uint8Array, offset: number): void {
    const m = new Uint32Array(16);
    for (let i = 0; i < 16; i++) {
      const p = offset + i * 4;
      m[i] = (block[p] | (block[p + 1] << 8) | (block[p + 2] << 16) | (block[p + 3] << 24)) >>> 0;
    }
    let a = this.a;
    let b = this.b;
    let c = this.c;
    let d = this.d;
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const sum = (a + f + MD5_K[i] + m[g]) >>> 0;
      const rotated = ((sum << MD5_S[i]) | (sum >>> (32 - MD5_S[i]))) >>> 0;
      a = d;
      d = c;
      c = b;
      b = (b + rotated) >>> 0;
    }
    this.a = (this.a + a) >>> 0;
    this.b = (this.b + b) >>> 0;
    this.c = (this.c + c) >>> 0;
    this.d = (this.d + d) >>> 0;
  }

  digest(): Uint8Array {
    const bitLength = this.totalLength * 8;
    const padLength = this.bufferLength < 56 ? 56 - this.bufferLength : 120 - this.bufferLength;
    const padding = new Uint8Array(padLength + 8);
    padding[0] = 0x80;
    let bits = bitLength;
    for (let i = 0; i < 8; i++) {
      padding[padLength + i] = bits & 0xff;
      bits = Math.floor(bits / 256);
    }
    this.update(padding);
    const out = new Uint8Array(16);
    const words = [this.a, this.b, this.c, this.d];
    for (let i = 0; i < 4; i++) {
      out[i * 4] = words[i] & 0xff;
      out[i * 4 + 1] = (words[i] >>> 8) & 0xff;
      out[i * 4 + 2] = (words[i] >>> 16) & 0xff;
      out[i * 4 + 3] = (words[i] >>> 24) & 0xff;
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// Encoder
// ---------------------------------------------------------------------------

export interface FlacMetadata {
  title?: string;
  artist?: string;
  album?: string;
  comment?: string;
  date?: string;
  genre?: string;
  trackNumber?: string;
  software?: string;
  copyright?: string;
}

export interface FlacEncodeOptions {
  /** 16 or 24. */
  bitDepth?: 16 | 24;
  blockSize?: number;
  metadata?: FlacMetadata;
  /** Extra padding bytes after the VORBIS_COMMENT block (default 2048). */
  paddingBytes?: number;
}

export interface FlacEncodeResult {
  bytes: Uint8Array;
  bitDepth: 16 | 24;
  sampleRate: number;
  channels: number;
  totalSamples: number;
  /** MD5 of the interleaved PCM, as stored in STREAMINFO. */
  md5: Uint8Array;
  compressedBytes: number;
  /** Raw PCM size in bytes. */
  pcmBytes: number;
  blockSize: number;
}

function writeUint32BE(out: number[], value: number): void {
  out.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

function writeUint32LE(out: number[], value: number): void {
  out.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

function encodeUtf8(text: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text);
  // Minimal fallback for very old runtimes (ASCII-safe tags).
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0x7f;
  return out;
}

function zigzag(value: number): number {
  return value >= 0 ? value * 2 : -value * 2 - 1;
}

/** Number of bytes needed for the UTF-8 style frame/sample number (FLAC). */
function frameNumberBytes(value: number): number {
  if (value < 0x80) return 1;
  if (value < 0x800) return 2;
  if (value < 0x10000) return 3;
  if (value < 0x200000) return 4;
  if (value < 0x4000000) return 5;
  if (value < 0x80000000) return 6;
  return 7;
}

function writeFrameNumber(writer: BitWriter, value: number, byteCount: number): void {
  if (byteCount === 1) {
    writer.writeBits(value & 0x7f, 8);
    return;
  }
  const leadMask = (0xff << (8 - byteCount)) & 0xff;
  const leadBits = 7 - byteCount;
  const leadValue = (value >>> (6 * (byteCount - 1))) & ((1 << leadBits) - 1);
  writer.writeBits(leadMask | leadValue, 8);
  for (let i = byteCount - 2; i >= 0; i--) {
    writer.writeBits(0x80 | ((value >>> (6 * i)) & 0x3f), 8);
  }
}

interface SubframeChoice {
  type: "constant" | "verbatim" | "fixed";
  order: number;
  residual: Float64Array | null;
  bits: number;
}

function fixedResidual(samples: Float64Array, order: number, out: Float64Array): void {
  const n = samples.length;
  for (let i = 0; i < order; i++) out[i] = 0;
  for (let i = order; i < n; i++) {
    let prediction = 0;
    if (order === 1) prediction = samples[i - 1];
    else if (order === 2) prediction = 2 * samples[i - 1] - samples[i - 2];
    else if (order === 3) prediction = 3 * samples[i - 1] - 3 * samples[i - 2] + samples[i - 3];
    else if (order === 4) {
      prediction =
        4 * samples[i - 1] - 6 * samples[i - 2] + 4 * samples[i - 3] - samples[i - 4];
    }
    out[i] = samples[i] - prediction;
  }
}

/** Counts bits for a partitioned Rice-coded residual (best partition order). */
function riceBits(residual: Float64Array, order: number, count: number): number {
  let bestTotal = Number.POSITIVE_INFINITY;
  for (let partitionOrder = 0; partitionOrder <= 4; partitionOrder++) {
    const partitions = 1 << partitionOrder;
    const perPartition = count / partitions;
    if (!Number.isInteger(perPartition)) continue;
    if (order > 0 && perPartition <= order) continue;
    let total = 2 + 4 + partitions * 4; // coding method + partition order + parameters
    for (let p = 0; p < partitions; p++) {
      const start = p * perPartition + (p === 0 ? order : 0);
      const end = (p + 1) * perPartition;
      const samples = Math.max(0, end - start);
      if (samples <= 0) continue;
      let bestPartition = Number.POSITIVE_INFINITY;
      for (let k = 0; k <= MAX_RICE_PARAM; k++) {
        let bits = 0;
        for (let i = start; i < end; i++) {
          const u = zigzag(residual[i]);
          bits += (u >>> k) + 1 + k;
        }
        if (bits < bestPartition) bestPartition = bits;
      }
      total += bestPartition;
    }
    if (total < bestTotal) bestTotal = total;
  }
  return bestTotal;
}

function writeRicePartition(
  writer: BitWriter,
  residual: Float64Array,
  start: number,
  end: number,
  order: number
): void {
  const samples = end - start;
  if (samples <= 0) {
    writer.writeBits(0, 4);
    return;
  }
  let bestK = 0;
  let bestBits = Number.POSITIVE_INFINITY;
  for (let k = 0; k <= MAX_RICE_PARAM; k++) {
    let bits = 0;
    for (let i = start; i < end; i++) {
      const u = zigzag(residual[i]);
      bits += (u >>> k) + 1 + k;
    }
    if (bits < bestBits) {
      bestBits = bits;
      bestK = k;
    }
  }
  void order;
  writer.writeBits(bestK, 4);
  for (let i = start; i < end; i++) {
    const u = zigzag(residual[i]);
    writer.writeUnary(u >>> bestK);
    if (bestK > 0) writer.writeBits(u & ((1 << bestK) - 1), bestK);
  }
}

function chooseSubframe(samples: Float64Array, count: number, bitsPerSample: number): SubframeChoice {
  const constant = samples.every((value) => value === samples[0]);
  if (constant) {
    return { type: "constant", order: 0, residual: null, bits: bitsPerSample };
  }
  const verbatimBits = count * bitsPerSample;
  let best: SubframeChoice = { type: "verbatim", order: 0, residual: null, bits: verbatimBits };
  for (let order = 0; order <= Math.min(4, count - 1); order++) {
    const residual = new Float64Array(count);
    fixedResidual(samples, order, residual);
    const bits = order * bitsPerSample + riceBits(residual, order, count);
    if (bits < best.bits) best = { type: "fixed", order, residual, bits };
  }
  return best;
}

function writeSubframe(
  writer: BitWriter,
  samples: Float64Array,
  choice: SubframeChoice,
  bitsPerSample: number
): void {
  writer.writeBits(0, 1); // zero bit
  if (choice.type === "constant") {
    writer.writeBits(0, 6);
    writer.writeBits(0, 1); // wasted-bits flag (none)
    writer.writeSigned(samples[0], bitsPerSample);
    return;
  }
  if (choice.type === "verbatim") {
    writer.writeBits(1, 6);
    writer.writeBits(0, 1); // wasted-bits flag
    for (let i = 0; i < samples.length; i++) writer.writeSigned(samples[i], bitsPerSample);
    return;
  }
  // FIXED subframe: 0b001000 | order
  writer.writeBits(0b001000 | choice.order, 6);
  writer.writeBits(0, 1); // wasted-bits flag
  for (let i = 0; i < choice.order; i++) writer.writeSigned(samples[i], bitsPerSample);
  const residual = choice.residual!;
  const count = samples.length;
  // Pick the partition order with the fewest bits (same search as riceBits).
  let bestPartitionOrder = 0;
  let bestBits = Number.POSITIVE_INFINITY;
  for (let partitionOrder = 0; partitionOrder <= 4; partitionOrder++) {
    const partitions = 1 << partitionOrder;
    const perPartition = count / partitions;
    if (!Number.isInteger(perPartition)) continue;
    if (choice.order > 0 && perPartition <= choice.order) continue;
    let total = partitions * 4;
    for (let p = 0; p < partitions; p++) {
      const start = p * perPartition + (p === 0 ? choice.order : 0);
      const end = (p + 1) * perPartition;
      let bestPartition = Number.POSITIVE_INFINITY;
      for (let k = 0; k <= MAX_RICE_PARAM; k++) {
        let bits = 0;
        for (let i = start; i < end; i++) {
          const u = zigzag(residual[i]);
          bits += (u >>> k) + 1 + k;
        }
        if (bits < bestPartition) bestPartition = bits;
      }
      total += bestPartition;
    }
    if (total < bestBits) {
      bestBits = total;
      bestPartitionOrder = partitionOrder;
    }
  }
  writer.writeBits(0, 2); // residual coding method: Rice with 4-bit parameters
  writer.writeBits(bestPartitionOrder, 4);
  const partitions = 1 << bestPartitionOrder;
  const perPartition = count / partitions;
  for (let p = 0; p < partitions; p++) {
    const start = p * perPartition + (p === 0 ? choice.order : 0);
    const end = (p + 1) * perPartition;
    writeRicePartition(writer, residual, start, end, choice.order);
  }
}

function buildVorbisComment(metadata: FlacMetadata): Uint8Array {
  const vendor = encodeUtf8("CrateLab");
  const fields: Array<[string, string]> = [];
  const add = (key: string, value: string | undefined) => {
    if (value && value.trim()) fields.push([key, value.trim()]);
  };
  add("TITLE", metadata.title);
  add("ARTIST", metadata.artist);
  add("ALBUM", metadata.album);
  add("COMMENT", metadata.comment);
  add("DATE", metadata.date);
  add("GENRE", metadata.genre);
  add("TRACKNUMBER", metadata.trackNumber);
  add("ENCODER", metadata.software ?? "CrateLab");
  add("COPYRIGHT", metadata.copyright);
  const encoded = fields.map(([key, value]) => encodeUtf8(`${key}=${value}`));
  const length = 4 + vendor.length + 4 + encoded.reduce((acc, item) => acc + 4 + item.length, 0);
  const out = new Uint8Array(length);
  const view = new DataView(out.buffer);
  let offset = 0;
  view.setUint32(offset, vendor.length, true);
  offset += 4;
  out.set(vendor, offset);
  offset += vendor.length;
  view.setUint32(offset, encoded.length, true);
  offset += 4;
  for (const item of encoded) {
    view.setUint32(offset, item.length, true);
    offset += 4;
    out.set(item, offset);
    offset += item.length;
  }
  return out;
}

/**
 * Encodes interleaved float audio to FLAC. Samples are clipped to [-1, 1) and
 * quantised with the requested bit depth (no dither here — the delivery
 * pipeline applies dither before handing samples over).
 */
export function encodeFlac(
  channels: Float32Array[],
  sampleRate: number,
  options: FlacEncodeOptions = {}
): FlacEncodeResult {
  if (channels.length === 0) throw new Error("FLAC encoding needs at least one channel.");
  if (channels.length > 8) throw new Error("FLAC supports up to 8 channels.");
  const bitDepth = options.bitDepth ?? 16;
  if (bitDepth !== 16 && bitDepth !== 24) throw new Error("FLAC export supports 16 or 24 bits.");
  const totalSamples = channels[0].length;
  for (const channel of channels) {
    if (channel.length !== totalSamples) throw new Error("All channels must have the same length.");
  }
  const blockSize = Math.max(16, Math.min(65535, options.blockSize ?? BLOCK_SIZE));
  const scale = bitDepth === 16 ? 32768 : 8388608;
  const maxValue = bitDepth === 16 ? 32767 : 8388607;
  const minValue = -scale;

  const quantised: Int32Array[] = channels.map((channel) => {
    const out = new Int32Array(channel.length);
    for (let i = 0; i < channel.length; i++) {
      const v = channel[i];
      const clipped = v > 1 ? 1 : v < -1 ? -1 : v;
      out[i] = Math.max(minValue, Math.min(maxValue, Math.round(clipped * scale)));
    }
    return out;
  });

  // MD5 over interleaved little-endian PCM (required by STREAMINFO).
  const md5 = new Md5();
  const bytesPerSample = bitDepth / 8;
  const chunkFrames = 16384;
  const pcmBuffer = new Uint8Array(chunkFrames * channels.length * bytesPerSample);
  for (let start = 0; start < totalSamples; start += chunkFrames) {
    const frames = Math.min(chunkFrames, totalSamples - start);
    let offset = 0;
    for (let f = 0; f < frames; f++) {
      for (let ch = 0; ch < channels.length; ch++) {
        const value = quantised[ch][start + f];
        pcmBuffer[offset++] = value & 0xff;
        pcmBuffer[offset++] = (value >> 8) & 0xff;
        if (bytesPerSample === 3) pcmBuffer[offset++] = (value >> 16) & 0xff;
      }
    }
    md5.update(pcmBuffer.subarray(0, offset));
  }
  const digest = md5.digest();

  const frames: Uint8Array[] = [];
  const scratch = new Float64Array(blockSize);
  let frameNumber = 0;
  let minFrameSize = Number.POSITIVE_INFINITY;
  let maxFrameSize = 0;

  for (let start = 0; start < totalSamples; start += blockSize) {
    const count = Math.min(blockSize, totalSamples - start);
    const header = new BitWriter();
    header.writeBits(0x3ffe, 14); // sync
    header.writeBits(0, 1); // reserved
    header.writeBits(0, 1); // fixed block size stream
    // Block size code: use the explicit 16-bit code for every frame so the
    // final short block is legal without a second code path.
    header.writeBits(0b0111, 4);
    // Sample rate code.
    const sampleRateCode =
      sampleRate === 88200
        ? 1
        : sampleRate === 176400
        ? 2
        : sampleRate === 192000
        ? 3
        : sampleRate === 8000
        ? 4
        : sampleRate === 16000
        ? 5
        : sampleRate === 22050
        ? 6
        : sampleRate === 24000
        ? 7
        : sampleRate === 32000
        ? 8
        : sampleRate === 44100
        ? 9
        : sampleRate === 48000
        ? 10
        : sampleRate === 96000
        ? 11
        : 13; // 16-bit Hz follows
    header.writeBits(sampleRateCode, 4);
    header.writeBits(channels.length - 1, 4); // independent channels
    header.writeBits(bitDepth === 16 ? 0b100 : 0b110, 3);
    header.writeBits(0, 1); // reserved
    const numberBytes = frameNumberBytes(frameNumber);
    writeFrameNumber(header, frameNumber, numberBytes);
    header.writeBits(count - 1, 16); // explicit block size - 1
    if (sampleRateCode === 13) header.writeBits(sampleRate, 16);
    const headerBytes = header.toBytes();
    const headerCrc = crc8(headerBytes);

    const writer = new BitWriter();
    for (const byte of headerBytes) writer.writeBits(byte, 8);
    writer.writeBits(headerCrc, 8);

    for (let ch = 0; ch < channels.length; ch++) {
      const data = quantised[ch];
      for (let i = 0; i < count; i++) scratch[i] = data[start + i];
      const samples = scratch.subarray(0, count);
      const choice = chooseSubframe(samples, count, bitDepth);
      writeSubframe(writer, samples, choice, bitDepth);
    }
    const frameBytesWithoutCrc = writer.toBytes();
    const frameCrc = crc16(frameBytesWithoutCrc);
    const frame = new Uint8Array(frameBytesWithoutCrc.length + 2);
    frame.set(frameBytesWithoutCrc, 0);
    frame[frameBytesWithoutCrc.length] = (frameCrc >> 8) & 0xff;
    frame[frameBytesWithoutCrc.length + 1] = frameCrc & 0xff;
    frames.push(frame);
    if (frame.length < minFrameSize) minFrameSize = frame.length;
    if (frame.length > maxFrameSize) maxFrameSize = frame.length;
    frameNumber++;
  }

  // Metadata: fLaC + STREAMINFO + VORBIS_COMMENT + PADDING
  const vorbis = buildVorbisComment(options.metadata ?? {});
  const paddingBytes = Math.max(0, Math.min(1 << 20, options.paddingBytes ?? 2048));
  const head: number[] = [];
  for (const ch of "fLaC") head.push(ch.charCodeAt(0));

  // STREAMINFO (34 bytes, type 0, last=false)
  head.push(0x00);
  head.push(0x00, 0x00, 0x22);
  const minBlock = Math.min(blockSize, totalSamples || blockSize);
  const maxBlock = Math.min(blockSize, totalSamples || blockSize);
  head.push((minBlock >> 8) & 0xff, minBlock & 0xff);
  head.push((maxBlock >> 8) & 0xff, maxBlock & 0xff);
  const minFrame = Number.isFinite(minFrameSize) ? minFrameSize : 0;
  head.push((minFrame >> 16) & 0xff, (minFrame >> 8) & 0xff, minFrame & 0xff);
  head.push((maxFrameSize >> 16) & 0xff, (maxFrameSize >> 8) & 0xff, maxFrameSize & 0xff);
  // sample rate (20) | channels-1 (3) | bits-1 (5) | total samples (36)
  const total = totalSamples;
  head.push(
    (sampleRate >> 12) & 0xff,
    (sampleRate >> 4) & 0xff,
    ((sampleRate & 0x0f) << 4) | ((channels.length - 1) << 1) | ((bitDepth - 1) >> 4),
    (((bitDepth - 1) & 0x0f) << 4) | ((total / Math.pow(2, 32)) & 0x0f),
    (total >> 24) & 0xff,
    (total >> 16) & 0xff,
    (total >> 8) & 0xff,
    total & 0xff
  );
  for (let i = 0; i < 16; i++) head.push(digest[i]);

  // VORBIS_COMMENT (type 4, not last)
  head.push(0x04);
  head.push((vorbis.length >> 16) & 0xff, (vorbis.length >> 8) & 0xff, vorbis.length & 0xff);
  for (let i = 0; i < vorbis.length; i++) head.push(vorbis[i]);

  // PADDING (type 1, last)
  head.push(0x81);
  head.push((paddingBytes >> 16) & 0xff, (paddingBytes >> 8) & 0xff, paddingBytes & 0xff);
  for (let i = 0; i < paddingBytes; i++) head.push(0);

  const totalLength = head.length + frames.reduce((acc, frame) => acc + frame.length, 0);
  const bytes = new Uint8Array(totalLength);
  bytes.set(Uint8Array.from(head), 0);
  let offset = head.length;
  for (const frame of frames) {
    bytes.set(frame, offset);
    offset += frame.length;
  }

  return {
    bytes,
    bitDepth,
    sampleRate,
    channels: channels.length,
    totalSamples,
    md5: digest,
    compressedBytes: bytes.length,
    pcmBytes: totalSamples * channels.length * bytesPerSample,
    blockSize,
  };
}
