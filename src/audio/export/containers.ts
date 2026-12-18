/**
 * Ogg container muxer for Opus (RFC 7845) and an ADTS wrapper for AAC.
 *
 * Both containers are simple and fully specified, so browser WebCodecs /
 * MediaRecorder packets can be packaged into real, seekable files without any
 * third-party library:
 *   - OGG  : Ogg pages with CRC-32, OpusHead/OpusTags headers.
 *   - AAC  : ADTS frames (7-byte headers) around raw AAC access units.
 */

const OGG_CAPTURE = [0x4f, 0x67, 0x67, 0x53]; // "OggS"

const OGG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i << 24;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x80000000 ? ((crc << 1) ^ 0x04c11db7) >>> 0 : (crc << 1) >>> 0;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

function oggCrc(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = ((crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
  }
  return crc >>> 0;
}

/** Builds one Ogg page from one or more complete packets. */
function buildOggPage(
  packets: Uint8Array[],
  granulePosition: number,
  headerType: number,
  serial: number,
  sequence: number
): Uint8Array {
  const segments: number[] = [];
  for (const packet of packets) {
    let remaining = packet.length;
    while (remaining >= 255) {
      segments.push(255);
      remaining -= 255;
    }
    segments.push(remaining);
  }
  const headerSize = 27 + segments.length;
  const payloadSize = packets.reduce((acc, packet) => acc + packet.length, 0);
  const page = new Uint8Array(headerSize + payloadSize);
  page[0] = OGG_CAPTURE[0];
  page[1] = OGG_CAPTURE[1];
  page[2] = OGG_CAPTURE[2];
  page[3] = OGG_CAPTURE[3];
  page[4] = 0; // version
  page[5] = headerType;
  // Granule position (64-bit LE; we stay within 2^53).
  let granule = Math.max(0, Math.round(granulePosition));
  for (let i = 0; i < 8; i++) {
    page[6 + i] = granule & 0xff;
    granule = Math.floor(granule / 256);
  }
  const view = new DataView(page.buffer);
  view.setUint32(14, serial >>> 0, true);
  view.setUint32(18, sequence >>> 0, true);
  view.setUint32(22, 0, true); // CRC placeholder
  page[26] = segments.length;
  page.set(Uint8Array.from(segments), 27);
  let offset = headerSize;
  for (const packet of packets) {
    page.set(packet, offset);
    offset += packet.length;
  }
  const crc = oggCrc(page.subarray(0, headerSize + payloadSize));
  view.setUint32(22, crc, true);
  return page;
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((acc, part) => acc + part.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export interface OggOpusOptions {
  sampleRate: number;
  channels: number;
  /** Encoder delay in 48 kHz samples (Opus pre-skip). */
  preSkip?: number;
  /** Original input rate, stored in OpusHead. */
  inputSampleRate?: number;
  bitrate?: number;
  title?: string;
  artist?: string;
}

export interface OpusPacket {
  data: Uint8Array;
  /** Packet duration in 48 kHz samples. */
  durationSamples: number;
}

/** Muxes Opus packets into an Ogg Opus stream (RFC 7845). */
export function muxOggOpus(packets: OpusPacket[], options: OggOpusOptions): Uint8Array {
  const channels = Math.max(1, Math.min(2, options.channels));
  const preSkip = Math.max(0, Math.round(options.preSkip ?? 312));
  const inputRate = Math.max(8000, Math.round(options.inputSampleRate ?? options.sampleRate));
  const serial = 0x43524154; // "CRAT"

  const head = new Uint8Array(19);
  head.set(utf8("OpusHead"), 0);
  head[8] = 1; // version
  head[9] = channels;
  head[10] = preSkip & 0xff;
  head[11] = (preSkip >> 8) & 0xff;
  new DataView(head.buffer).setUint32(12, inputRate, true);
  head[16] = 0; // output gain lo
  head[17] = 0; // output gain hi
  head[18] = 0; // mapping family 0

  const vendor = utf8("CrateLab");
  const tags: Uint8Array[] = [];
  if (options.title) tags.push(utf8(`TITLE=${options.title}`));
  if (options.artist) tags.push(utf8(`ARTIST=${options.artist}`));
  if (options.bitrate) tags.push(utf8(`ENCODER_OPTIONS=bitrate=${options.bitrate}`));
  const tagsPacket = new Uint8Array(
    8 + 4 + vendor.length + 4 + tags.reduce((acc, tag) => acc + 4 + tag.length, 0)
  );
  tagsPacket.set(utf8("OpusTags"), 0);
  const tagsView = new DataView(tagsPacket.buffer);
  let offset = 8;
  tagsView.setUint32(offset, vendor.length, true);
  offset += 4;
  tagsPacket.set(vendor, offset);
  offset += vendor.length;
  tagsView.setUint32(offset, tags.length, true);
  offset += 4;
  for (const tag of tags) {
    tagsView.setUint32(offset, tag.length, true);
    offset += 4;
    tagsPacket.set(tag, offset);
    offset += tag.length;
  }

  const pages: Uint8Array[] = [];
  pages.push(buildOggPage([head], 0, 0x02, serial, 0)); // BOS
  pages.push(buildOggPage([tagsPacket], 0, 0x00, serial, 1));
  let sequence = 2;
  let granule = preSkip;
  // The Ogg page granule is the total decoded samples at 48 kHz minus pre-skip
  // for the first audio page; subsequent pages accumulate packet durations.
  for (let i = 0; i < packets.length; i += 50) {
    const group = packets.slice(i, i + 50);
    let duration = 0;
    for (const packet of group) duration += packet.durationSamples;
    granule += duration;
    const last = i + 50 >= packets.length;
    const headerType = last ? 0x04 : 0x00;
    pages.push(
      buildOggPage(
        group.map((packet) => packet.data),
        granule,
        headerType,
        serial,
        sequence++
      )
    );
  }
  if (packets.length === 0) {
    pages.push(buildOggPage([], preSkip, 0x04, serial, sequence++));
  }
  return concat(pages);
}

/**
 * Wraps raw AAC access units in ADTS frames. Supports AAC-LC at 44.1/48 kHz,
 * which is what browser encoders emit.
 */
export function muxAdts(
  packets: Uint8Array[],
  options: { sampleRate: number; channels: number; profile?: number }
): Uint8Array {
  const sampleRateTable = [
    96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
  ];
  const sampleRateIndex = sampleRateTable.indexOf(options.sampleRate);
  if (sampleRateIndex < 0) throw new Error(`AAC ADTS does not support ${options.sampleRate} Hz.`);
  const profile = options.profile ?? 1; // AAC-LC (profile_ObjectType - 1)
  const frames: Uint8Array[] = [];
  for (const packet of packets) {
    const frameLength = packet.length + 7;
    const header = new Uint8Array(7);
    header[0] = 0xff;
    header[1] = 0xf1; // MPEG-4, layer 0, no CRC
    header[2] = ((profile & 0x03) << 6) | ((sampleRateIndex & 0x0f) << 2) | ((options.channels >> 2) & 0x01);
    header[3] = ((options.channels & 0x03) << 6) | ((frameLength >> 11) & 0x03);
    header[4] = (frameLength >> 3) & 0xff;
    header[5] = ((frameLength & 0x07) << 5) | 0x1f;
    header[6] = 0xfc;
    const frame = new Uint8Array(frameLength);
    frame.set(header, 0);
    frame.set(packet, 7);
    frames.push(frame);
  }
  return concat(frames);
}
