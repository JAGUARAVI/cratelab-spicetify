/**
 * Multichannel / ambisonic WAV I/O and channel-layout math.
 *
 * Scope and honesty:
 *  - This is an open, standards-based path: RIFF/WAVE_FORMAT_EXTENSIBLE,
 *    broadcast-WAVE metadata, standard speaker masks and AmbiX (ACN/SN3D)
 *    ambisonics.
 *  - It is NOT Dolby Atmos. Object-based Dolby Atmos authoring, RMU rendering
 *    and Atmos certification require proprietary Dolby tools and are not
 *    available here. Files produced with `ambisonic` layouts are open AmbiX
 *    B-format, not Atmos objects.
 *  - Surround layouts are produced from the stereo master with a documented
 *    matrix upmix (center/LFE/ambience derivation), not by claiming discrete
 *    object stems that do not exist.
 */

export type ChannelLayoutId =
  | "mono"
  | "stereo"
  | "quad"
  | "5.1"
  | "7.1"
  | "5.1.4"
  | "7.1.4"
  | "ambisonic-1"
  | "ambisonic-2"
  | "ambisonic-3"
  | `custom:${number}`;

export type AmbisonicOrder = 1 | 2 | 3;

export interface AmbisonicInfo {
  order: AmbisonicOrder;
  ordering: "ACN";
  normalization: "SN3D";
  format: "AmbiX";
  channelNames: string[];
}

export interface ChannelLayout {
  id: ChannelLayoutId;
  label: string;
  channels: number;
  /** WAVE speaker mask. 0 for ambisonic/custom layouts without speaker semantics. */
  mask: number;
  /** Speaker labels in file channel order. */
  speakers: string[];
  ambisonic?: AmbisonicInfo;
  /** One-line caveat shown in the UI/export metadata. */
  note?: string;
}

export const SPEAKER_MASKS = {
  FRONT_LEFT: 0x1,
  FRONT_RIGHT: 0x2,
  FRONT_CENTER: 0x4,
  LOW_FREQUENCY: 0x8,
  BACK_LEFT: 0x10,
  BACK_RIGHT: 0x20,
  FRONT_LEFT_OF_CENTER: 0x40,
  FRONT_RIGHT_OF_CENTER: 0x80,
  BACK_CENTER: 0x100,
  SIDE_LEFT: 0x200,
  SIDE_RIGHT: 0x400,
  TOP_CENTER: 0x800,
  TOP_FRONT_LEFT: 0x1000,
  TOP_FRONT_CENTER: 0x2000,
  TOP_FRONT_RIGHT: 0x4000,
  TOP_BACK_LEFT: 0x8000,
  TOP_BACK_CENTER: 0x10000,
  TOP_BACK_RIGHT: 0x20000,
} as const;

const ACN_NAMES = ["W", "Y", "Z", "X", "V", "T", "R", "S", "U", "Q", "O", "M", "K", "L", "N", "P"];

export function ambisonicChannelNames(order: AmbisonicOrder): string[] {
  const count = (order + 1) * (order + 1);
  return Array.from({ length: count }, (_, index) => `${ACN_NAMES[index] || `H${index}`}${index}`);
}

export const AMBISONIC_NOTE =
  "Open AmbiX (ACN/SN3D) B-format. Dolby Atmos object authoring/certification is not available in CrateLab.";

const LAYOUTS: ChannelLayout[] = [
  {
    id: "mono",
    label: "Mono",
    channels: 1,
    mask: SPEAKER_MASKS.FRONT_CENTER,
    speakers: ["FC"],
  },
  {
    id: "stereo",
    label: "Stereo",
    channels: 2,
    mask: SPEAKER_MASKS.FRONT_LEFT | SPEAKER_MASKS.FRONT_RIGHT,
    speakers: ["FL", "FR"],
  },
  {
    id: "quad",
    label: "Quad (4.0)",
    channels: 4,
    mask:
      SPEAKER_MASKS.FRONT_LEFT |
      SPEAKER_MASKS.FRONT_RIGHT |
      SPEAKER_MASKS.BACK_LEFT |
      SPEAKER_MASKS.BACK_RIGHT,
    speakers: ["FL", "FR", "BL", "BR"],
  },
  {
    id: "5.1",
    label: "5.1 surround",
    channels: 6,
    mask:
      SPEAKER_MASKS.FRONT_LEFT |
      SPEAKER_MASKS.FRONT_RIGHT |
      SPEAKER_MASKS.FRONT_CENTER |
      SPEAKER_MASKS.LOW_FREQUENCY |
      SPEAKER_MASKS.BACK_LEFT |
      SPEAKER_MASKS.BACK_RIGHT,
    speakers: ["FL", "FR", "FC", "LFE", "BL", "BR"],
  },
  {
    id: "7.1",
    label: "7.1 surround",
    channels: 8,
    mask:
      SPEAKER_MASKS.FRONT_LEFT |
      SPEAKER_MASKS.FRONT_RIGHT |
      SPEAKER_MASKS.FRONT_CENTER |
      SPEAKER_MASKS.LOW_FREQUENCY |
      SPEAKER_MASKS.BACK_LEFT |
      SPEAKER_MASKS.BACK_RIGHT |
      SPEAKER_MASKS.SIDE_LEFT |
      SPEAKER_MASKS.SIDE_RIGHT,
    speakers: ["FL", "FR", "FC", "LFE", "BL", "BR", "SL", "SR"],
  },
  {
    id: "5.1.4",
    label: "5.1.4",
    channels: 10,
    mask:
      SPEAKER_MASKS.FRONT_LEFT |
      SPEAKER_MASKS.FRONT_RIGHT |
      SPEAKER_MASKS.FRONT_CENTER |
      SPEAKER_MASKS.LOW_FREQUENCY |
      SPEAKER_MASKS.BACK_LEFT |
      SPEAKER_MASKS.BACK_RIGHT |
      SPEAKER_MASKS.TOP_FRONT_LEFT |
      SPEAKER_MASKS.TOP_FRONT_RIGHT |
      SPEAKER_MASKS.TOP_BACK_LEFT |
      SPEAKER_MASKS.TOP_BACK_RIGHT,
    speakers: ["FL", "FR", "FC", "LFE", "BL", "BR", "TFL", "TFR", "TBL", "TBR"],
  },
  {
    id: "7.1.4",
    label: "7.1.4",
    channels: 12,
    mask:
      SPEAKER_MASKS.FRONT_LEFT |
      SPEAKER_MASKS.FRONT_RIGHT |
      SPEAKER_MASKS.FRONT_CENTER |
      SPEAKER_MASKS.LOW_FREQUENCY |
      SPEAKER_MASKS.BACK_LEFT |
      SPEAKER_MASKS.BACK_RIGHT |
      SPEAKER_MASKS.SIDE_LEFT |
      SPEAKER_MASKS.SIDE_RIGHT |
      SPEAKER_MASKS.TOP_FRONT_LEFT |
      SPEAKER_MASKS.TOP_FRONT_RIGHT |
      SPEAKER_MASKS.TOP_BACK_LEFT |
      SPEAKER_MASKS.TOP_BACK_RIGHT,
    speakers: ["FL", "FR", "FC", "LFE", "BL", "BR", "SL", "SR", "TFL", "TFR", "TBL", "TBR"],
  },
];

function ambisonicLayout(order: AmbisonicOrder): ChannelLayout {
  return {
    id: `ambisonic-${order}`,
    label: `AmbiX ${order}${order === 1 ? "st" : order === 2 ? "nd" : "rd"}-order`,
    channels: (order + 1) * (order + 1),
    mask: 0,
    speakers: ambisonicChannelNames(order),
    ambisonic: {
      order,
      ordering: "ACN",
      normalization: "SN3D",
      format: "AmbiX",
      channelNames: ambisonicChannelNames(order),
    },
    note: AMBISONIC_NOTE,
  };
}

export const CHANNEL_LAYOUTS: ChannelLayout[] = [
  ...LAYOUTS,
  ambisonicLayout(1),
  ambisonicLayout(2),
  ambisonicLayout(3),
];

export function getChannelLayout(id: string, channels?: number): ChannelLayout {
  const found = CHANNEL_LAYOUTS.find((layout) => layout.id === id);
  if (found) return found;
  if (id.startsWith("custom:")) {
    const count = Math.max(1, Math.min(64, Math.round(Number(id.slice(7)) || channels || 2)));
    return {
      id: `custom:${count}`,
      label: `Custom ${count}-channel`,
      channels: count,
      mask: 0,
      speakers: Array.from({ length: count }, (_, i) => `CH${i + 1}`),
      note: "Custom layout without speaker-mask semantics.",
    };
  }
  return CHANNEL_LAYOUTS.find((layout) => layout.id === "stereo")!;
}

export function layoutFromChannelMask(mask: number, channels: number): ChannelLayout {
  const exact = CHANNEL_LAYOUTS.find((layout) => layout.mask === mask && layout.channels === channels);
  if (exact) return exact;
  if (mask === 0 && (channels === 4 || channels === 9 || channels === 16)) {
    const order = channels === 4 ? 1 : channels === 9 ? 2 : 3;
    return ambisonicLayout(order as AmbisonicOrder);
  }
  const speakers: string[] = [];
  for (const [name, bit] of Object.entries(SPEAKER_MASKS)) {
    if ((mask & bit) !== 0) speakers.push(name.replace(/_/g, " "));
  }
  return {
    id: `custom:${channels}`,
    label: mask === 0 ? `Custom ${channels}-channel` : `Custom ${channels}-channel (0x${mask.toString(16)})`,
    channels,
    mask,
    speakers: speakers.length === channels ? speakers : Array.from({ length: channels }, (_, i) => `CH${i + 1}`),
  };
}

export function channelMaskForLayout(layout: ChannelLayout): number {
  return layout.mask >>> 0;
}

// ---------------------------------------------------------------------------
// Ambisonics (ACN / SN3D)
// ---------------------------------------------------------------------------

const SQ3_2 = Math.sqrt(3) / 2;
const SQ5_8 = Math.sqrt(5 / 8);
const SQ3_8 = Math.sqrt(3 / 8);
const SQ15_2 = Math.sqrt(15) / 2;

/** Real spherical-harmonic gains for a direction, ACN/SN3D order. */
export function ambisonicGains(
  azimuthDeg: number,
  elevationDeg: number,
  order: AmbisonicOrder = 1
): Float32Array {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  const cx = Math.cos(az);
  const sx = Math.sin(az);
  const cz = Math.cos(el);
  const sz = Math.sin(el);
  const out = new Float32Array((order + 1) * (order + 1));
  out[0] = 1;
  if (order >= 1) {
    out[1] = sx * cz; // Y
    out[2] = sz; // Z
    out[3] = cx * cz; // X
  }
  if (order >= 2) {
    out[4] = SQ3_2 * cz * cz * Math.sin(2 * az); // V
    out[5] = SQ3_2 * Math.sin(2 * el) * sx; // T
    out[6] = (3 * sz * sz - 1) / 2; // R
    out[7] = SQ3_2 * Math.sin(2 * el) * cx; // S
    out[8] = SQ3_2 * cz * cz * Math.cos(2 * az); // U
  }
  if (order >= 3) {
    out[9] = SQ5_8 * cz * cz * cz * Math.sin(3 * az); // Q
    out[10] = SQ15_2 * sz * cz * cz * Math.sin(2 * az); // O
    out[11] = SQ3_8 * cz * (5 * sz * sz - 1) * sx; // M
    out[12] = (5 * sz * sz * sz - 3 * sz) / 2; // K
    out[13] = SQ3_8 * cz * (5 * sz * sz - 1) * cx; // L
    out[14] = SQ15_2 * sz * cz * cz * Math.cos(2 * az); // N
    out[15] = SQ5_8 * cz * cz * cz * Math.cos(3 * az); // P
  }
  return out;
}

export interface AmbisonicSourceOptions {
  azimuthDeg?: number;
  elevationDeg?: number;
  gain?: number;
  order?: AmbisonicOrder;
}

/** Encodes a mono signal as an ACN/SN3D ambisonic point source. */
export function encodePointSource(
  samples: Float32Array,
  options: AmbisonicSourceOptions = {}
): Float32Array[] {
  const order = options.order || 1;
  const gains = ambisonicGains(options.azimuthDeg ?? 0, options.elevationDeg ?? 0, order);
  const gain = options.gain ?? 1;
  return Array.from(gains, (coefficient) => {
    const channel = new Float32Array(samples.length);
    const scale = coefficient * gain;
    for (let i = 0; i < samples.length; i++) channel[i] = samples[i] * scale;
    return channel;
  });
}

/**
 * Encodes a stereo master as an open AmbiX B-format field. Left/right are
 * treated as two virtual sources at ±30°, which is the standard stereo-to-
 * ambisonic upmix assumption (not a discrete Atmos object mix).
 */
export function encodeStereoToAmbisonic(
  left: Float32Array,
  right: Float32Array,
  order: AmbisonicOrder = 1,
  sourceAngleDeg = 30
): Float32Array[] {
  const frames = Math.max(left.length, right.length);
  const count = (order + 1) * (order + 1);
  const out = Array.from({ length: count }, () => new Float32Array(frames));
  const gl = ambisonicGains(-sourceAngleDeg, 0, order);
  const gr = ambisonicGains(sourceAngleDeg, 0, order);
  const norm = Math.SQRT1_2;
  for (let c = 0; c < count; c++) {
    const channel = out[c];
    const cl = gl[c] * norm;
    const cr = gr[c] * norm;
    for (let i = 0; i < frames; i++) {
      channel[i] = (left[i] || 0) * cl + (right[i] || 0) * cr;
    }
  }
  return out;
}

/** Rotates the first-order component of a B-format field around Z (yaw). */
export function rotateFirstOrder(channels: Float32Array[], yawDeg: number): Float32Array[] {
  if (channels.length < 4) return channels.map((channel) => channel.slice());
  const yaw = (yawDeg * Math.PI) / 180;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const out = channels.map((channel) => channel.slice());
  const y = out[1];
  const x = out[3];
  const wy = channels[1];
  const wx = channels[3];
  for (let i = 0; i < y.length; i++) {
    y[i] = -wx[i] * sin + wy[i] * cos;
    x[i] = wx[i] * cos + wy[i] * sin;
  }
  return out;
}

export interface AmbisonicDecodeOptions {
  order?: AmbisonicOrder;
  yawDeg?: number;
  gain?: number;
  /** Virtual speaker angle for the stereo fold-down (default ±30°). */
  speakerAngleDeg?: number;
}

/** Decodes AmbiX B-format to stereo with listener yaw and first-order rotation. */
export function decodeAmbisonicToStereo(
  channels: Float32Array[],
  options: AmbisonicDecodeOptions = {}
): { left: Float32Array; right: Float32Array; order: AmbisonicOrder } {
  const detected =
    channels.length === 4 ? 1 : channels.length === 9 ? 2 : channels.length === 16 ? 3 : options.order || 1;
  const order = Math.min(3, Math.max(1, (options.order || detected) as number)) as AmbisonicOrder;
  const expected = (order + 1) * (order + 1);
  const frames = channels[0]?.length || 0;
  const rotated = options.yawDeg ? rotateFirstOrder(channels.slice(0, expected), options.yawDeg) : channels;
  const angle = options.speakerAngleDeg ?? 30;
  const gl = ambisonicGains(-angle, 0, order);
  const gr = ambisonicGains(angle, 0, order);
  const normalize = (options.gain ?? 1) / (order + 1);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let l = 0;
    let r = 0;
    for (let c = 0; c < expected && c < rotated.length; c++) {
      const value = rotated[c][i] || 0;
      l += value * gl[c];
      r += value * gr[c];
    }
    left[i] = l * normalize;
    right[i] = r * normalize;
  }
  return { left, right, order };
}

// ---------------------------------------------------------------------------
// Speaker up/down-mix
// ---------------------------------------------------------------------------

function lowpass(samples: Float32Array, cutoffHz: number, sampleRate: number): Float32Array {
  const out = new Float32Array(samples.length);
  const alpha = 1 - Math.exp((-2 * Math.PI * cutoffHz) / Math.max(1, sampleRate));
  let state = 0;
  for (let i = 0; i < samples.length; i++) {
    state += alpha * (samples[i] - state);
    out[i] = state;
  }
  return out;
}

function delayed(samples: Float32Array, delaySamples: number): Float32Array {
  const out = new Float32Array(samples.length);
  const delay = Math.max(0, Math.round(delaySamples));
  if (delay === 0) {
    out.set(samples);
    return out;
  }
  for (let i = delay; i < samples.length; i++) out[i] = samples[i - delay];
  return out;
}

function mixInto(target: Float32Array, source: Float32Array, gain: number) {
  for (let i = 0; i < target.length; i++) target[i] += (source[i] || 0) * gain;
}

/**
 * Derives a speaker layout from a stereo mix. Center is a mid extraction, LFE a
 * low-passed mono sum, surrounds a short-delay difference/ambience extraction
 * and height channels a high band of the sides. This is a real matrix upmix,
 * not a claim of object-based content.
 */
export function upmixStereoToLayout(
  left: Float32Array,
  right: Float32Array,
  layout: ChannelLayout,
  sampleRate: number
): Float32Array[] {
  if (layout.ambisonic) return encodeStereoToAmbisonic(left, right, layout.ambisonic.order);
  const frames = Math.max(left.length, right.length);
  const channels = Array.from({ length: layout.channels }, () => new Float32Array(frames));
  const mono = new Float32Array(frames);
  const mid = new Float32Array(frames);
  const side = new Float32Array(frames);
  const ambience = new Float32Array(frames);
  const delaySamples = Math.round(sampleRate * 0.012);
  const dell = delayed(left, delaySamples);
  const delr = delayed(right, delaySamples);
  for (let i = 0; i < frames; i++) {
    const l = left[i] || 0;
    const r = right[i] || 0;
    mono[i] = (l + r) * 0.5;
    mid[i] = (l + r) * 0.5;
    side[i] = (l - r) * 0.5;
    ambience[i] = ((l - dell[i]) + (r - delr[i])) * 0.5;
  }
  const lfe = lowpass(mono, 80, sampleRate);
  const high = new Float32Array(frames);
  for (let i = 0; i < frames; i++) high[i] = mono[i] - lfe[i];

  for (let c = 0; c < layout.channels; c++) {
    const speaker = layout.speakers[c] || `CH${c + 1}`;
    const out = channels[c];
    switch (speaker) {
      case "FL":
        out.set(left);
        break;
      case "TFL":
        out.set(left);
        mixInto(out, high, 0.12);
        break;
      case "FR":
        out.set(right);
        break;
      case "TFR":
        out.set(right);
        mixInto(out, high, 0.12);
        break;
      case "FC":
        mixInto(out, mid, 0.707);
        break;
      case "LFE":
        mixInto(out, lfe, 0.5);
        break;
      case "BL":
      case "SL":
        mixInto(out, delayed(left, delaySamples * 2), 0.45);
        mixInto(out, side, -0.25);
        break;
      case "BR":
      case "SR":
        mixInto(out, delayed(right, delaySamples * 2), 0.45);
        mixInto(out, side, 0.25);
        break;
      case "BC":
        mixInto(out, dell, 0.3);
        mixInto(out, delr, 0.3);
        break;
      case "TBL":
        mixInto(out, delayed(left, delaySamples * 3), 0.3);
        mixInto(out, high, 0.15);
        break;
      case "TBR":
        mixInto(out, delayed(right, delaySamples * 3), 0.3);
        mixInto(out, high, 0.15);
        break;
      case "TFC":
        mixInto(out, high, 0.2);
        mixInto(out, ambience, 0.1);
        break;
      default:
        mixInto(out, mono, 0.5);
        break;
    }
  }
  return channels;
}

/** Folds any speaker/ambisonic layout down to stereo for monitoring. */
export function downmixLayoutToStereo(
  channels: Float32Array[],
  layout: ChannelLayout,
  options: { yawDeg?: number; order?: AmbisonicOrder } = {}
): { left: Float32Array; right: Float32Array } {
  if (layout.ambisonic) {
    const decoded = decodeAmbisonicToStereo(channels, {
      order: layout.ambisonic.order,
      yawDeg: options.yawDeg,
    });
    return { left: decoded.left, right: decoded.right };
  }
  const frames = channels[0]?.length || 0;
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let c = 0; c < Math.min(channels.length, layout.channels); c++) {
    const speaker = layout.speakers[c] || "";
    switch (speaker) {
      case "FL":
      case "TFL":
        mixInto(left, channels[c], 1);
        break;
      case "FR":
      case "TFR":
        mixInto(right, channels[c], 1);
        break;
      case "FC":
      case "TFC":
        mixInto(left, channels[c], 0.707);
        mixInto(right, channels[c], 0.707);
        break;
      case "LFE":
        // LFE is intentionally excluded from a music stereo fold-down.
        break;
      case "BL":
      case "SL":
      case "TBL":
        mixInto(left, channels[c], 0.707);
        break;
      case "BR":
      case "SR":
      case "TBR":
        mixInto(right, channels[c], 0.707);
        break;
      case "BC":
      case "TBC":
        mixInto(left, channels[c], 0.5);
        mixInto(right, channels[c], 0.5);
        break;
      default:
        mixInto(left, channels[c], 0.5);
        mixInto(right, channels[c], 0.5);
        break;
    }
  }
  return { left, right };
}

// ---------------------------------------------------------------------------
// WAV writing / parsing
// ---------------------------------------------------------------------------

const PCM_SUBFORMAT = [0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];
const FLOAT_SUBFORMAT = [0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];

export interface WavMarker {
  name: string;
  /** Sample position from the start of the data chunk. */
  sample: number;
}

export interface BroadcastMetadata {
  description?: string;
  originator?: string;
  originatorReference?: string;
  /** Samples since midnight for the bext time reference. */
  timeReferenceSamples?: number;
  date?: string;
  time?: string;
  markers?: WavMarker[];
  /** Free-form note appended to the LIST/INFO comment chunk. */
  comment?: string;
}

export interface WriteMultichannelWavOptions {
  channels: Float32Array[];
  sampleRate: number;
  layout: ChannelLayout;
  bitDepth?: 16 | 24 | 32;
  metadata?: BroadcastMetadata;
}

export interface ParsedWav {
  formatTag: number;
  extensible: boolean;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitDepth: number;
  validBits: number;
  mask: number;
  layout: ChannelLayout;
  dataOffset: number;
  dataSize: number;
  frames: number;
  bext?: {
    description: string;
    originator: string;
    originatorReference: string;
    date: string;
    time: string;
    timeReferenceSamples: number;
    version: number;
    codingHistory: string;
  };
  markers: WavMarker[];
  info: Record<string, string>;
}

function writeAscii(target: Uint8Array, offset: number, text: string, length: number) {
  const encoded = new TextEncoder().encode(text);
  for (let i = 0; i < Math.min(length, encoded.length); i++) target[offset + i] = encoded[i];
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    const byte = bytes[offset + i];
    if (byte === 0) break;
    out += String.fromCharCode(byte);
  }
  return out;
}

function pushU16(out: number[], value: number) {
  out.push(value & 0xff, (value >>> 8) & 0xff);
}

function pushU32(out: number[], value: number) {
  out.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

function pushAscii(out: number[], text: string) {
  for (const char of text) out.push(char.charCodeAt(0) & 0xff);
}

function buildBext(metadata: BroadcastMetadata, sampleRate: number, channels: number, bitDepth: number): number[] {
  const out: number[] = [];
  const fixed = 602;
  const mode = channels === 1 ? "mono" : channels === 2 ? "stereo" : `${channels}ch`;
  const codingHistory = `A=PCM,F=${sampleRate},W=${bitDepth},M=${mode},T=CrateLab`;
  for (let i = 0; i < fixed + codingHistory.length; i++) out.push(0);
  const bytes = Uint8Array.from(out);
  writeAscii(bytes, 0, metadata.description || "CrateLab multichannel export", 256);
  writeAscii(bytes, 256, metadata.originator || "CrateLab", 32);
  writeAscii(bytes, 288, metadata.originatorReference || "cratelab", 32);
  const now = new Date();
  const date =
    metadata.date ||
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const time =
    metadata.time ||
    `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
  writeAscii(bytes, 320, date, 10);
  writeAscii(bytes, 330, time, 8);
  const timeRef = Math.max(0, Math.round(metadata.timeReferenceSamples || 0));
  const view = new DataView(bytes.buffer);
  view.setUint32(338, timeRef >>> 0, true);
  view.setUint32(342, Math.floor(timeRef / 0x100000000) >>> 0, true);
  view.setUint16(346, 2, true);
  writeAscii(bytes, 602, codingHistory, Math.max(0, bytes.length - 602));
  return Array.from(bytes);
}

function buildCueAndList(markers: WavMarker[]): number[] {
  const out: number[] = [];
  if (markers.length === 0) return out;
  // cue chunk
  const cue: number[] = [];
  pushU32(cue, markers.length);
  markers.forEach((marker, index) => {
    pushU32(cue, index + 1);
    pushU32(cue, Math.max(0, Math.round(marker.sample)));
    pushAscii(cue, "data");
    pushU32(cue, 0);
    pushU32(cue, 0);
    pushU32(cue, 0);
  });
  pushAscii(out, "cue ");
  pushU32(out, cue.length);
  for (const b of cue) out.push(b);
  if (cue.length % 2 === 1) out.push(0);
  // LIST/adtl with labl entries
  const adtl: number[] = [];
  pushAscii(adtl, "adtl");
  markers.forEach((marker, index) => {
    const text = new TextEncoder().encode(marker.name);
    const len = 4 + text.length + 1;
    pushAscii(adtl, "labl");
    pushU32(adtl, len);
    pushU32(adtl, index + 1);
    for (const b of text) adtl.push(b);
    adtl.push(0);
    if (len % 2 === 1) adtl.push(0);
  });
  pushAscii(out, "LIST");
  pushU32(out, adtl.length);
  for (const b of adtl) out.push(b);
  return out;
}

function buildInfoChunks(metadata: BroadcastMetadata): number[] {
  const entries: Array<[string, string]> = [];
  if (metadata.comment) entries.push(["ICMT", metadata.comment]);
  if (metadata.description) entries.push(["INAM", metadata.description]);
  entries.push(["ISFT", "CrateLab"]);
  if (entries.length === 0) return [];
  const info: number[] = [];
  pushAscii(info, "INFO");
  for (const [id, value] of entries) {
    const text = new TextEncoder().encode(value);
    pushAscii(info, id);
    pushU32(info, text.length + 1);
    for (const b of text) info.push(b);
    info.push(0);
    if ((text.length + 1) % 2 === 1) info.push(0);
  }
  const out: number[] = [];
  pushAscii(out, "LIST");
  pushU32(out, info.length);
  for (const b of info) out.push(b);
  return out;
}

/**
 * Encodes interleaved multichannel PCM/float WAV. Uses WAVE_FORMAT_EXTENSIBLE
 * whenever the layout needs an explicit channel mask (anything beyond plain
 * stereo) or is ambisonic.
 */
export function encodeMultichannelWav(options: WriteMultichannelWavOptions): Uint8Array {
  const { channels, sampleRate, layout } = options;
  const bitDepth = options.bitDepth ?? 24;
  if (channels.length !== layout.channels) {
    throw new Error(
      `Channel layout ${layout.id} expects ${layout.channels} channels, received ${channels.length}.`
    );
  }
  if (!(sampleRate > 0)) throw new Error("A positive sample rate is required.");
  if (bitDepth !== 16 && bitDepth !== 24 && bitDepth !== 32) {
    throw new Error("Unsupported bit depth (use 16, 24 or 32-bit float).");
  }
  const frames = channels.reduce((max, channel) => Math.max(max, channel.length), 0);
  const bytesPerSample = bitDepth === 32 ? 4 : bitDepth / 8;
  const blockAlign = channels.length * bytesPerSample;
  const dataSize = frames * blockAlign;
  const extensible =
    layout.channels > 2 || layout.mask === 0 || layout.ambisonic !== undefined || bitDepth === 32;
  const fmtSize = extensible ? 40 : 16;
  const out: number[] = [];
  pushAscii(out, "RIFF");
  // patched after all chunks are built
  pushU32(out, 0);
  pushAscii(out, "WAVE");

  pushAscii(out, "fmt ");
  pushU32(out, fmtSize);
  pushU16(out, extensible ? 0xfffe : 1);
  pushU16(out, channels.length);
  pushU32(out, sampleRate);
  pushU32(out, sampleRate * blockAlign);
  pushU16(out, blockAlign);
  pushU16(out, bitDepth);
  if (extensible) {
    pushU16(out, 22);
    pushU16(out, bitDepth);
    pushU32(out, channelMaskForLayout(layout));
    const guid = bitDepth === 32 ? FLOAT_SUBFORMAT : PCM_SUBFORMAT;
    for (const b of guid) out.push(b);
  }

  let bextPayload: number[] | null = null;
  if (options.metadata) {
    bextPayload = buildBext(options.metadata, sampleRate, channels.length, bitDepth);
    pushAscii(out, "bext");
    pushU32(out, bextPayload.length);
    for (const b of bextPayload) out.push(b);
    if (bextPayload.length % 2 === 1) out.push(0);
  }

  pushAscii(out, "data");
  pushU32(out, dataSize);

  const dataStart = out.length;
  const dataBytes = new Uint8Array(dataSize);
  const view = new DataView(dataBytes.buffer);
  let offset = 0;
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels.length; channel++) {
      let sample = channels[channel][frame] || 0;
      if (!Number.isFinite(sample)) sample = 0;
      sample = Math.max(-1, Math.min(1, sample));
      if (bitDepth === 16) {
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += 2;
      } else if (bitDepth === 24) {
        const value = Math.round(sample < 0 ? sample * 0x800000 : sample * 0x7fffff);
        dataBytes[offset++] = value & 0xff;
        dataBytes[offset++] = (value >> 8) & 0xff;
        dataBytes[offset++] = (value >> 16) & 0xff;
      } else {
        view.setFloat32(offset, sample, true);
        offset += 4;
      }
    }
  }
  for (const b of dataBytes) out.push(b);
  if (dataBytes.length % 2 === 1) out.push(0);

  const cue = buildCueAndList(options.metadata?.markers || []);
  for (const b of cue) out.push(b);
  const info = buildInfoChunks(options.metadata || {});
  for (const b of info) out.push(b);

  const bytes = Uint8Array.from(out);
  const riffSize = bytes.length - 8;
  bytes[4] = riffSize & 0xff;
  bytes[5] = (riffSize >>> 8) & 0xff;
  bytes[6] = (riffSize >>> 16) & 0xff;
  bytes[7] = (riffSize >>> 24) & 0xff;
  return bytes;
}

/** Reads a WAV header (and bext/cue/LIST metadata) without decoding samples. */
export function parseWavHeader(input: ArrayBuffer | Uint8Array): ParsedWav {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 44) throw new Error("WAV file is too small.");
  if (readAscii(bytes, 0, 4) !== "RIFF" || readAscii(bytes, 8, 4) !== "WAVE") {
    throw new Error("Not a RIFF/WAVE file.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  let formatTag = 0;
  let extensible = false;
  let channels = 0;
  let sampleRate = 0;
  let byteRate = 0;
  let blockAlign = 0;
  let bitDepth = 0;
  let validBits = 0;
  let mask = 0;
  let dataOffset = 0;
  let dataSize = 0;
  let bext: ParsedWav["bext"];
  const markers: WavMarker[] = [];
  const cueNames = new Map<number, string>();
  const info: Record<string, string> = {};

  while (offset + 8 <= bytes.length) {
    const id = readAscii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (id === "fmt ") {
      formatTag = view.getUint16(start, true);
      channels = view.getUint16(start + 2, true);
      sampleRate = view.getUint32(start + 4, true);
      byteRate = view.getUint32(start + 8, true);
      blockAlign = view.getUint16(start + 12, true);
      bitDepth = view.getUint16(start + 14, true);
      if (formatTag === 0xfffe && size >= 40) {
        extensible = true;
        validBits = view.getUint16(start + 18, true);
        mask = view.getUint32(start + 20, true);
        formatTag = view.getUint16(start + 24, true);
      } else {
        validBits = bitDepth;
        // Plain PCM has no explicit mask field; infer the conventional mono /
        // stereo mask so layout detection still works for old files.
        mask = channels === 1 ? SPEAKER_MASKS.FRONT_CENTER : channels === 2 ? SPEAKER_MASKS.FRONT_LEFT | SPEAKER_MASKS.FRONT_RIGHT : 0;
      }
    } else if (id === "data") {
      dataOffset = start;
      dataSize = Math.min(size, Math.max(0, bytes.length - start));
    } else if (id === "bext" && size >= 348) {
      const timeRefLow = view.getUint32(start + 338, true);
      const timeRefHigh = view.getUint32(start + 342, true);
      bext = {
        description: readAscii(bytes, start, 256),
        originator: readAscii(bytes, start + 256, 32),
        originatorReference: readAscii(bytes, start + 288, 32),
        date: readAscii(bytes, start + 320, 10),
        time: readAscii(bytes, start + 330, 8),
        timeReferenceSamples: timeRefLow + timeRefHigh * 0x100000000,
        version: view.getUint16(start + 346, true),
        codingHistory: readAscii(bytes, start + 602, Math.max(0, size - 602)),
      };
    } else if (id === "cue " && size >= 4) {
      const count = view.getUint32(start, true);
      for (let i = 0; i < count; i++) {
        const cueOffset = start + 4 + i * 24;
        if (cueOffset + 24 > bytes.length) break;
        const cueId = view.getUint32(cueOffset, true);
        const position = view.getUint32(cueOffset + 4, true);
        cueNames.set(cueId, `Cue ${cueId}`);
        markers.push({ name: `Cue ${cueId}`, sample: position });
      }
    } else if (id === "LIST") {
      const listType = readAscii(bytes, start, 4);
      if (listType === "adtl") {
        let cursor = start + 4;
        while (cursor + 8 <= Math.min(bytes.length, start + size)) {
          const subId = readAscii(bytes, cursor, 4);
          const subSize = view.getUint32(cursor + 4, true);
          if (subId === "labl" && subSize >= 4) {
            const cueId = view.getUint32(cursor + 8, true);
            const name = readAscii(bytes, cursor + 12, Math.max(0, subSize - 4));
            cueNames.set(cueId, name);
          }
          cursor += 8 + subSize + (subSize % 2);
        }
      } else if (listType === "INFO") {
        let cursor = start + 4;
        while (cursor + 8 <= Math.min(bytes.length, start + size)) {
          const subId = readAscii(bytes, cursor, 4);
          const subSize = view.getUint32(cursor + 4, true);
          info[subId] = readAscii(bytes, cursor + 8, subSize);
          cursor += 8 + subSize + (subSize % 2);
        }
      }
    }
    offset = start + size + (size % 2);
  }

  if (channels <= 0 || sampleRate <= 0 || dataOffset <= 0) {
    throw new Error("WAV header is missing fmt/data chunks.");
  }
  for (const marker of markers) {
    const name = cueNames.get(Number(marker.name.replace(/\D/g, "")));
    if (name) marker.name = name;
  }
  return {
    formatTag,
    extensible,
    channels,
    sampleRate,
    byteRate,
    blockAlign,
    bitDepth,
    validBits,
    mask,
    layout: layoutFromChannelMask(mask, channels),
    dataOffset,
    dataSize,
    frames: blockAlign > 0 ? Math.floor(dataSize / blockAlign) : 0,
    bext,
    markers,
    info,
  };
}

export interface DecodedWav {
  channels: Float32Array[];
  sampleRate: number;
  bitDepth: number;
  layout: ChannelLayout;
  frames: number;
  parsed: ParsedWav;
}

/** Decodes PCM (16/24/32-bit) or 32-bit float WAV samples. */
export function decodeWav(input: ArrayBuffer | Uint8Array): DecodedWav {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const parsed = parseWavHeader(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const channels = Array.from({ length: parsed.channels }, () => new Float32Array(parsed.frames));
  let offset = parsed.dataOffset;
  for (let frame = 0; frame < parsed.frames; frame++) {
    for (let channel = 0; channel < parsed.channels; channel++) {
      if (parsed.bitDepth === 16) {
        channels[channel][frame] = view.getInt16(offset, true) / 0x8000;
        offset += 2;
      } else if (parsed.bitDepth === 24) {
        let value = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
        if (value & 0x800000) value |= 0xff000000;
        channels[channel][frame] = value / 0x800000;
        offset += 3;
      } else if (parsed.bitDepth === 32) {
        if (parsed.formatTag === 3) {
          channels[channel][frame] = view.getFloat32(offset, true);
        } else {
          channels[channel][frame] = view.getInt32(offset, true) / 0x80000000;
        }
        offset += 4;
      } else {
        throw new Error(`Unsupported WAV bit depth ${parsed.bitDepth}.`);
      }
    }
  }
  return {
    channels,
    sampleRate: parsed.sampleRate,
    bitDepth: parsed.bitDepth,
    layout: parsed.layout,
    frames: parsed.frames,
    parsed,
  };
}

/** Builds a multichannel WAV from a stereo master. */
export function multichannelWavFromStereo(
  left: Float32Array,
  right: Float32Array,
  layout: ChannelLayout,
  sampleRate: number,
  options: { bitDepth?: 16 | 24 | 32; metadata?: BroadcastMetadata } = {}
): Uint8Array {
  const channels = upmixStereoToLayout(left, right, layout, sampleRate);
  return encodeMultichannelWav({
    channels,
    sampleRate,
    layout,
    bitDepth: options.bitDepth,
    metadata: options.metadata,
  });
}
