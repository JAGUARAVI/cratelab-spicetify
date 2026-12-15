/**
 * Zero-dependency Standard MIDI File (SMF) reader/writer.
 *
 * Supports format 0/1, PPQ timing, tempo/time-signature meta events, running
 * status, program changes and note on/off. This is deliberately small and pure
 * so it can be unit-tested in Node and reused by the MCP `import_midi` /
 * `export_midi` tools without adding a dependency.
 */

export interface MidiNote {
  tick: number;
  durationTicks: number;
  /** 0..127 */
  midi: number;
  /** 0..1 (written as 1..127) */
  velocity: number;
  /** 0..15, defaults to the track channel */
  channel?: number;
}

export interface MidiTrackSpec {
  name?: string;
  channel?: number;
  program?: number;
  notes: MidiNote[];
}

export interface SmfProject {
  bpm: number;
  /** Ticks per quarter note (default 480). */
  ppq?: number;
  beatsPerBar?: number;
  beatUnit?: number;
  tracks: MidiTrackSpec[];
}

export interface ParsedMidiNote {
  tick: number;
  durationTicks: number;
  midi: number;
  velocity: number;
  channel: number;
}

export interface ParsedMidiTrack {
  name: string;
  channel: number;
  program?: number;
  notes: ParsedMidiNote[];
}

export interface ParsedMidi {
  format: number;
  ppq: number;
  bpm: number;
  timeSignature: { numerator: number; denominator: number };
  tracks: ParsedMidiTrack[];
  durationTicks: number;
}

export const DEFAULT_PPQ = 480;

const META_TRACK_NAME = 0x03;
const META_TEMPO = 0x51;
const META_TIME_SIGNATURE = 0x58;
const META_END_OF_TRACK = 0x2f;

function clampByte(value: number, min = 0, max = 127): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function clampChannel(value: number | undefined): number {
  return Math.max(0, Math.min(15, Math.round(value ?? 0)));
}

export function midiNoteToName(midi: number): string {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const n = clampByte(midi);
  return `${names[n % 12]}${Math.floor(n / 12) - 1}`;
}

/** General MIDI percussion notes mapped onto CrateLab drum lanes. */
export const GM_DRUM_LANES: Record<number, "kick" | "sub808" | "snare" | "hatClosed" | "hatOpen" | "perc"> = {
  35: "sub808", // Acoustic Bass Drum
  36: "kick", // Bass Drum 1
  37: "snare", // Side Stick -> snare lane
  38: "snare",
  39: "perc", // Hand Clap
  40: "snare", // Electric Snare
  41: "sub808", // Low Floor Tom
  42: "hatClosed",
  43: "sub808", // High Floor Tom
  44: "hatClosed", // Pedal Hi-Hat
  45: "perc", // Low Tom
  46: "hatOpen",
  47: "perc", // Low-Mid Tom
  48: "perc", // Hi-Mid Tom
  49: "hatOpen", // Crash Cymbal 1
  50: "perc", // High Tom
  51: "hatOpen", // Ride Cymbal 1
  54: "perc", // Tambourine
  56: "perc", // Cowbell
  70: "perc", // Maracas
  75: "perc", // Claves
};

// --- Byte / VLQ helpers -----------------------------------------------------

function pushVarLen(out: number[], value: number) {
  let v = Math.max(0, Math.round(value));
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  out.push(...bytes);
}

function readVarLen(view: DataView, offset: number): { value: number; next: number } {
  let value = 0;
  let pos = offset;
  for (let i = 0; i < 4; i++) {
    if (pos >= view.byteLength) throw new Error("Unexpected end of MIDI data in VLQ");
    const byte = view.getUint8(pos++);
    value = (value << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) return { value, next: pos };
  }
  throw new Error("Malformed MIDI variable-length quantity");
}

function asciiBytes(text: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    bytes.push(code > 0x7f ? 0x3f : code); // '?' for non-ASCII
  }
  return bytes;
}

function bytesToAscii(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out.replace(/\0+$/, "");
}

function utf8BytesLength(value: number): number[] {
  return [(value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

// --- Writer ----------------------------------------------------------------

export function encodeSmf(project: SmfProject): Uint8Array {
  const ppq = Math.max(24, Math.min(9600, Math.round(project.ppq || DEFAULT_PPQ)));
  const bpm = Math.max(20, Math.min(400, Number.isFinite(project.bpm) ? project.bpm : 120));
  const beatsPerBar = Math.max(1, Math.min(16, Math.round(project.beatsPerBar || 4)));
  const beatUnit = Math.max(1, Math.min(16, Math.round(project.beatUnit || 4)));
  const trackSpecs = Array.isArray(project.tracks) ? project.tracks : [];

  const chunks: number[][] = [];

  // Conductor track: tempo + time signature.
  const conductor: number[] = [];
  const conductorName = asciiBytes("CrateLab");
  pushVarLen(conductor, 0);
  conductor.push(0xff, META_TRACK_NAME, conductorName.length, ...conductorName);
  const microsPerBeat = Math.round(60000000 / bpm);
  pushVarLen(conductor, 0);
  conductor.push(0xff, META_TEMPO, 0x03, ...utf8BytesLength(microsPerBeat));
  pushVarLen(conductor, 0);
  conductor.push(
    0xff,
    META_TIME_SIGNATURE,
    0x04,
    beatsPerBar & 0xff,
    Math.round(Math.log2(beatUnit)) & 0xff,
    24,
    8
  );
  pushVarLen(conductor, 0);
  conductor.push(0xff, META_END_OF_TRACK, 0x00);
  chunks.push(conductor);

  for (const spec of trackSpecs) {
    const channel = clampChannel(spec.channel);
    const events: Array<{ tick: number; order: number; data: number[] }> = [];
    for (const note of spec.notes || []) {
      const tick = Math.max(0, Math.round(note.tick));
      const duration = Math.max(1, Math.round(note.durationTicks));
      const midi = clampByte(note.midi);
      const velocity = clampByte(Math.max(1, Math.min(127, Math.round(note.velocity * 127))), 1, 127);
      const ch = clampChannel(note.channel ?? channel);
      events.push({ tick, order: 0, data: [0x90 | ch, midi, velocity] });
      // Note-off sorts before note-on at the same tick so repeated notes retrigger.
      events.push({ tick: tick + duration, order: -1, data: [0x80 | ch, midi, 0] });
    }
    events.sort((a, b) => a.tick - b.tick || a.order - b.order);

    const body: number[] = [];
    const nameBytes = asciiBytes(spec.name || "Track").slice(0, 127);
    pushVarLen(body, 0);
    body.push(0xff, META_TRACK_NAME, nameBytes.length, ...nameBytes);

    if (typeof spec.program === "number") {
      pushVarLen(body, 0);
      body.push(0xc0 | channel, clampByte(spec.program, 0, 127));
    }

    let lastTick = 0;
    for (const ev of events) {
      pushVarLen(body, ev.tick - lastTick);
      lastTick = ev.tick;
      body.push(...ev.data);
    }
    pushVarLen(body, 0);
    body.push(0xff, META_END_OF_TRACK, 0x00);
    chunks.push(body);
  }

  const header = [
    0x4d, 0x54, 0x68, 0x64, // MThd
    0x00, 0x00, 0x00, 0x06,
    0x00, 0x01, // format 1
    (chunks.length >> 8) & 0xff, chunks.length & 0xff,
    (ppq >> 8) & 0xff, ppq & 0xff,
  ];

  const out: number[] = [...header];
  for (const chunk of chunks) {
    const len = chunk.length;
    out.push(0x4d, 0x54, 0x72, 0x6b); // MTrk
    out.push((len >>> 24) & 0xff, (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff);
    out.push(...chunk);
  }
  return new Uint8Array(out);
}

// --- Parser ----------------------------------------------------------------

export function parseSmf(data: Uint8Array | ArrayBuffer): ParsedMidi {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 14) throw new Error("MIDI file is too small");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readTag = (offset: number) =>
    String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));

  if (readTag(0) !== "MThd") throw new Error("Not a Standard MIDI File (missing MThd header)");
  const headerLen = view.getUint32(4);
  if (headerLen < 6) throw new Error("Invalid MIDI header length");
  const format = view.getUint16(8);
  if (format > 1) throw new Error(`Unsupported MIDI format ${format} (only 0/1)`);
  const declaredTracks = view.getUint16(10);
  const division = view.getUint16(12);
  if (division & 0x8000) throw new Error("SMPTE time division is not supported");
  const ppq = division || DEFAULT_PPQ;

  let pos = 8 + headerLen;
  const tracks: ParsedMidiTrack[] = [];
  let bpm = 120;
  let timeSignature = { numerator: 4, denominator: 4 };
  let durationTicks = 0;

  for (let t = 0; t < declaredTracks && pos + 8 <= bytes.length; t++) {
    if (readTag(pos) !== "MTrk") {
      // Skip unknown chunks rather than failing the whole import.
      const len = view.getUint32(pos + 4);
      pos += 8 + len;
      continue;
    }
    const trackLen = view.getUint32(pos + 4);
    const trackStart = pos + 8;
    const trackEnd = Math.min(bytes.length, trackStart + trackLen);
    pos = trackEnd;

    let cursor = trackStart;
    let runningStatus = 0;
    let tick = 0;
    let name = "";
    let channel = 0;
    let program: number | undefined;
    const active = new Map<string, Array<{ tick: number; velocity: number }>>();
    const notes: ParsedMidiNote[] = [];

    while (cursor < trackEnd) {
      const delta = readVarLen(view, cursor);
      tick += delta.value;
      cursor = delta.next;
      if (cursor >= trackEnd) break;

      let status = view.getUint8(cursor);
      if (status < 0x80) {
        if (!runningStatus) throw new Error("MIDI running status without a previous status byte");
        status = runningStatus;
      } else {
        cursor++;
        // System/meta/sysex statuses do not become running status.
        if (status < 0xf0) runningStatus = status;
      }

      if (status === 0xff) {
        if (cursor >= trackEnd) break;
        const type = view.getUint8(cursor++);
        const metaLen = readVarLen(view, cursor);
        cursor = metaLen.next;
        const metaEnd = Math.min(trackEnd, cursor + metaLen.value);
        const meta = bytes.subarray(cursor, metaEnd);
        if (type === META_TRACK_NAME) {
          name = bytesToAscii(meta);
        } else if (type === META_TEMPO && meta.length >= 3) {
          const micros = (meta[0] << 16) | (meta[1] << 8) | meta[2];
          if (micros > 0) bpm = 60000000 / micros;
        } else if (type === META_TIME_SIGNATURE && meta.length >= 2) {
          timeSignature = { numerator: meta[0] || 4, denominator: Math.pow(2, meta[1] || 2) };
        }
        cursor = metaEnd;
        if (type === META_END_OF_TRACK) break;
        continue;
      }

      if (status === 0xf0 || status === 0xf7) {
        const sysexLen = readVarLen(view, cursor);
        cursor = Math.min(trackEnd, sysexLen.next + sysexLen.value);
        continue;
      }

      if (status >= 0xf1 && status <= 0xfe) {
        // System-common/realtime bytes are not valid SMF track events, but some
        // exporters leak them. Skip their data bytes instead of desyncing.
        const systemData =
          status === 0xf1 ? 1 : status === 0xf2 ? 2 : status === 0xf3 ? 1 : 0;
        cursor = Math.min(trackEnd, cursor + systemData);
        continue;
      }

      const kind = status & 0xf0;
      const ch = status & 0x0f;
      channel = ch;
      const dataLen = kind === 0xc0 || kind === 0xd0 ? 1 : 2;
      if (cursor + dataLen > trackEnd) break;
      const d1 = view.getUint8(cursor);
      const d2 = dataLen > 1 ? view.getUint8(cursor + 1) : 0;
      cursor += dataLen;

      if (kind === 0xc0) {
        program = d1;
      } else if (kind === 0x90 && d2 > 0) {
        const key = `${ch}:${d1}`;
        const queue = active.get(key) || [];
        queue.push({ tick, velocity: d2 / 127 });
        active.set(key, queue);
      } else if (kind === 0x80 || (kind === 0x90 && d2 === 0)) {
        const key = `${ch}:${d1}`;
        const queue = active.get(key);
        const start = queue?.shift();
        if (start) {
          notes.push({
            tick: start.tick,
            durationTicks: Math.max(1, tick - start.tick),
            midi: d1,
            velocity: start.velocity,
            channel: ch,
          });
        }
      }
    }

    for (const [key, queue] of active.entries()) {
      const midi = Number(key.split(":")[1]);
      for (const start of queue) {
        notes.push({ tick: start.tick, durationTicks: Math.max(1, tick - start.tick), midi, velocity: start.velocity, channel });
      }
    }
    notes.sort((a, b) => a.tick - b.tick || a.midi - b.midi);
    for (const n of notes) durationTicks = Math.max(durationTicks, n.tick + n.durationTicks);
    if (notes.length > 0 || name) tracks.push({ name, channel, program, notes });
  }

  // Prefer the conductor track's metadata but fill gaps from any track.
  return {
    format,
    ppq,
    bpm: Number(bpm.toFixed(3)),
    timeSignature,
    tracks,
    durationTicks,
  };
}

// --- Base64 helpers (browser + Node) ---------------------------------------

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const b64 = (globalThis as any).btoa as ((s: string) => string) | undefined;
  if (b64) return b64(binary);
  const B = (globalThis as any).Buffer;
  if (B) return B.from(bytes).toString("base64");
  throw new Error("No base64 encoder available in this environment");
}

export function base64ToBytes(input: string): Uint8Array {
  const clean = String(input || "")
    .replace(/^data:[^,]*,/, "")
    .replace(/\s+/g, "");
  if (!clean) return new Uint8Array(0);
  const atobFn = (globalThis as any).atob as ((s: string) => string) | undefined;
  if (atobFn) {
    const binary = atobFn(clean);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }
  const B = (globalThis as any).Buffer;
  if (B) return new Uint8Array(B.from(clean, "base64"));
  throw new Error("No base64 decoder available in this environment");
}
