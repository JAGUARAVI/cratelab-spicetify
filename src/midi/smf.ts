/**
 * Zero-dependency Standard MIDI File (SMF) parser + writer.
 *
 * Supports format 0 (single multi-channel track), format 1 (song + tracks) and
 * tolerates format 2 (treated as a set of independent tracks). Reads PPQ time
 * division, running status, all channel voice messages relevant to note data,
 * and the meta events CrateLab produces/consumes: track name, tempo, time
 * signature, marker/cue and end-of-track. Writes deterministic format 0/1 files
 * with an explicit tempo/time-signature conductor track.
 *
 * No external packages, no DOM APIs: safe inside Spotify/Spicetify, the
 * standalone popout and Node-based tooling.
 */

export interface SmfNote {
  tick: number;
  durationTicks: number;
  /** MIDI note number 0..127. */
  note: number;
  /** 1..127. */
  velocity: number;
  /** 0-based MIDI channel (0..15). */
  channel: number;
}

export interface SmfTempo {
  tick: number;
  bpm: number;
}

export interface SmfTimeSignature {
  tick: number;
  numerator: number;
  denominator: number;
}

export interface SmfMarker {
  tick: number;
  name: string;
}

export interface SmfProgramChange {
  tick: number;
  channel: number;
  program: number;
}

/**
 * Key signature meta event (0x59). `fifths` is the signed circle-of-fifths
 * position (-7..7) and `mode` follows the MIDI convention (0 = major,
 * 1 = minor).
 */
export interface SmfKeySignature {
  tick: number;
  fifths: number;
  mode: "major" | "minor";
}

export interface SmfTrack {
  index: number;
  name?: string;
  channel?: number;
  notes: SmfNote[];
  tempos: SmfTempo[];
  timeSignatures: SmfTimeSignature[];
  markers: SmfMarker[];
  programChanges: SmfProgramChange[];
  /** Key changes; optional so older callers/tests stay source-compatible. */
  keySignatures?: SmfKeySignature[];
  /** Non-serialized link back to the DAW track that produced this part. */
  sourceTrackId?: string;
}

export interface SmfFile {
  format: 0 | 1 | 2;
  /** Ticks per quarter note. */
  ppq: number;
  /** True when the file used SMPTE frames instead of PPQ. */
  smpte?: boolean;
  /** SMPTE frames per second (29.97 for drop-frame). */
  smpteFps?: number;
  /** SMPTE ticks per frame. */
  ticksPerFrame?: number;
  tracks: SmfTrack[];
  warnings: string[];
}

export const DEFAULT_PPQ = 480;
const MAX_TRACKS = 64;
const DEFAULT_TEMPO_BPM = 120;

class ByteReader {
  private view: DataView;
  private bytes: Uint8Array;
  offset = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  eof(): boolean {
    return this.offset >= this.bytes.length;
  }

  u8(): number {
    if (this.offset >= this.bytes.length) throw new Error("Unexpected end of MIDI data");
    return this.bytes[this.offset++];
  }

  peekU8(): number {
    if (this.offset >= this.bytes.length) throw new Error("Unexpected end of MIDI data");
    return this.bytes[this.offset];
  }

  u16(): number {
    const v = this.view.getUint16(this.offset, false);
    this.offset += 2;
    return v;
  }

  u32(): number {
    const v = this.view.getUint32(this.offset, false);
    this.offset += 4;
    return v;
  }

  ascii(len: number): string {
    let out = "";
    for (let i = 0; i < len; i++) out += String.fromCharCode(this.u8());
    return out;
  }

  skip(len: number) {
    this.offset = Math.min(this.bytes.length, this.offset + len);
  }

  vlq(): number {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const b = this.u8();
      value = (value << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) return value;
    }
    throw new Error("Malformed MIDI variable-length quantity");
  }

  bytesOf(len: number): Uint8Array {
    const slice = this.bytes.subarray(this.offset, Math.min(this.bytes.length, this.offset + len));
    this.offset += len;
    return slice;
  }
}

function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(/\0+$/g, "").trim();
  } catch {
    let out = "";
    for (const b of bytes) out += String.fromCharCode(b);
    return out;
  }
}

/**
 * Parse a Standard MIDI File. Throws a descriptive Error when the header is not
 * a MIDI file; individual malformed events are skipped and reported in
 * `warnings` so a slightly corrupt file still imports.
 */
export function parseSmf(data: ArrayBuffer | Uint8Array): SmfFile {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 14) throw new Error("MIDI file is too small to contain a header");
  const reader = new ByteReader(bytes);
  const magic = reader.ascii(4);
  if (magic !== "MThd") throw new Error(`Not a Standard MIDI File (header "${magic}")`);
  const headerLen = reader.u32();
  if (headerLen < 6) throw new Error("Malformed MIDI header chunk");
  const headerEnd = reader.offset + headerLen;
  const format = reader.u16();
  if (format !== 0 && format !== 1 && format !== 2) {
    throw new Error(`Unsupported MIDI format ${format}`);
  }
  const declaredTracks = reader.u16();
  const division = reader.u16();
  reader.offset = headerEnd;

  const warnings: string[] = [];
  const smpte = (division & 0x8000) !== 0;
  let ppq = DEFAULT_PPQ;
  let smpteFps: number | undefined;
  let ticksPerFrame: number | undefined;
  if (smpte) {
    const fpsByte = (division >> 8) & 0x7f;
    const fps = 256 - fpsByte;
    smpteFps = fps === 29 ? 29.97 : fps;
    ticksPerFrame = Math.max(1, division & 0xff);
    warnings.push(
      `SMPTE time division (${smpteFps} fps × ${ticksPerFrame} ticks) converted to musical time on import`
    );
  } else if (division > 0) {
    ppq = division;
  } else {
    warnings.push("MIDI header declares 0 PPQ; assuming 480");
  }

  const tracks: SmfTrack[] = [];
  let safety = 0;
  while (!reader.eof() && tracks.length < MAX_TRACKS) {
    if (safety++ > 100000) throw new Error("MIDI parser exceeded event budget");
    let chunkType: string;
    try {
      chunkType = reader.ascii(4);
    } catch {
      break;
    }
    if (chunkType === "") break;
    const chunkLen = reader.u32();
    const chunkEnd = Math.min(bytes.length, reader.offset + chunkLen);
    if (chunkType !== "MTrk") {
      // Unknown chunk (e.g. "MThd" repeated, vendor chunks): skip it.
      reader.offset = chunkEnd;
      continue;
    }
    tracks.push(parseTrack(reader, chunkEnd, tracks.length, warnings));
    reader.offset = chunkEnd;
  }

  if (tracks.length === 0) throw new Error("MIDI file contains no track chunks");
  if (declaredTracks && declaredTracks !== tracks.length) {
    warnings.push(`Header declared ${declaredTracks} tracks, found ${tracks.length}`);
  }

  return {
    format: format === 0 ? 0 : format === 2 ? 2 : 1,
    ppq,
    smpte,
    smpteFps,
    ticksPerFrame,
    tracks,
    warnings,
  };
}

function parseTrack(
  reader: ByteReader,
  end: number,
  index: number,
  warnings: string[]
): SmfTrack {
  const track: SmfTrack = {
    index,
    notes: [],
    tempos: [],
    timeSignatures: [],
    markers: [],
    programChanges: [],
    keySignatures: [],
  };
  let tick = 0;
  let runningStatus = 0;
  // Pending note-ons keyed channel:note, FIFO so overlapping same-pitch notes pair
  // with their own note-off instead of collapsing onto one voice.
  const pending = new Map<string, { tick: number; velocity: number }[]>();

  while (reader.offset < end) {
    let delta: number;
    try {
      delta = reader.vlq();
    } catch (err) {
      warnings.push(`Track ${index + 1}: ${(err as Error).message}`);
      break;
    }
    tick += delta;
    if (reader.offset >= end) break;

    let status = reader.peekU8();
    if (status & 0x80) {
      reader.u8();
      if (status < 0xf0) runningStatus = status;
    } else {
      // Running status: reuse the last channel status byte.
      status = runningStatus;
      if (!status) {
        warnings.push(`Track ${index + 1}: data byte without running status at tick ${tick}`);
        reader.u8();
        continue;
      }
    }

    // System / meta events. Meta and SysEx cancel running status (SMF spec).
    if (status === 0xff) {
      runningStatus = 0;
      const metaType = reader.u8();
      const len = reader.vlq();
      const payload = reader.bytesOf(len);
      switch (metaType) {
        case 0x03:
          if (!track.name) track.name = decodeText(payload);
          break;
        case 0x04:
          if (!track.name) track.name = decodeText(payload);
          break;
        case 0x06:
        case 0x07: {
          const name = decodeText(payload);
          if (name) track.markers.push({ tick, name });
          break;
        }
        case 0x51: {
          if (payload.length >= 3) {
            const micros = (payload[0] << 16) | (payload[1] << 8) | payload[2];
            const bpm = micros > 0 ? 60_000_000 / micros : DEFAULT_TEMPO_BPM;
            track.tempos.push({ tick, bpm: Math.round(bpm * 100) / 100 });
          }
          break;
        }
        case 0x58: {
          if (payload.length >= 2) {
            track.timeSignatures.push({
              tick,
              numerator: Math.max(1, payload[0]),
              denominator: Math.max(1, Math.pow(2, payload[1])),
            });
          }
          break;
        }
        case 0x59: {
          if (payload.length >= 2) {
            // MIDI stores the circle-of-fifths position as a signed byte.
            const raw = payload[0] > 127 ? payload[0] - 256 : payload[0];
            track.keySignatures!.push({
              tick,
              fifths: Math.max(-7, Math.min(7, raw)),
              mode: payload[1] === 1 ? "minor" : "major",
            });
          }
          break;
        }
        case 0x2f:
          reader.offset = end;
          break;
        default:
          break;
      }
      continue;
    }
    if (status === 0xf0 || status === 0xf7) {
      runningStatus = 0;
      const len = reader.vlq();
      reader.skip(len);
      continue;
    }
    if (status >= 0xf1) {
      // System common (clock, song position, etc.) — ignore payload and cancel
      // running status.
      runningStatus = 0;
      const extra = status === 0xf2 ? 2 : status === 0xf1 || status === 0xf3 ? 1 : 0;
      reader.skip(extra);
      continue;
    }

    const command = status & 0xf0;
    const channel = status & 0x0f;
    if (track.channel === undefined) track.channel = channel;

    switch (command) {
      case 0x80: {
        const note = reader.u8() & 0x7f;
        reader.u8(); // release velocity
        closeNote(note, channel, tick);
        break;
      }
      case 0x90: {
        const note = reader.u8() & 0x7f;
        const velocity = reader.u8() & 0x7f;
        if (velocity === 0) {
          closeNote(note, channel, tick);
        } else {
          const key = `${channel}:${note}`;
          const list = pending.get(key) || [];
          list.push({ tick, velocity });
          pending.set(key, list);
        }
        break;
      }
      case 0xa0: {
        reader.skip(2);
        break;
      }
      case 0xb0: {
        reader.skip(2);
        break;
      }
      case 0xc0: {
        const program = reader.u8() & 0x7f;
        track.programChanges.push({ tick, channel, program });
        break;
      }
      case 0xd0: {
        reader.skip(1);
        break;
      }
      case 0xe0: {
        reader.skip(2);
        break;
      }
      default:
        // Unknown data: consume two bytes to avoid an infinite loop.
        reader.skip(2);
        break;
    }
  }

  function closeNote(note: number, channel: number, offTick: number) {
    const key = `${channel}:${note}`;
    const list = pending.get(key);
    if (!list || list.length === 0) return;
    const on = list.shift() as { tick: number; velocity: number };
    if (list.length === 0) pending.delete(key);
    track.notes.push({
      tick: on.tick,
      durationTicks: Math.max(1, offTick - on.tick),
      note,
      velocity: Math.max(1, Math.min(127, on.velocity)),
      channel,
    });
  }

  // Close any hanging notes at the end of the track so they still import.
  const endTick = tick;
  for (const [key, list] of pending) {
    const [ch, note] = key.split(":").map(Number);
    for (const on of list) {
      track.notes.push({
        tick: on.tick,
        durationTicks: Math.max(1, endTick - on.tick),
        note,
        velocity: Math.max(1, Math.min(127, on.velocity)),
        channel: ch,
      });
    }
  }
  if (pending.size > 0) {
    warnings.push(`Track ${index + 1}: closed ${pending.size} hanging note(s)`);
  }

  track.notes.sort((a, b) => a.tick - b.tick || a.note - b.note);
  return track;
}

// ---------------------------------------------------------------------------
// Writer
// ---------------------------------------------------------------------------

function writeVlq(value: number, out: number[]) {
  const v = Math.max(0, Math.min(0x0fffffff, Math.round(value)));
  const stack: number[] = [v & 0x7f];
  let rest = v >>> 7;
  while (rest > 0) {
    stack.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  for (let i = stack.length - 1; i >= 0; i--) out.push(stack[i]);
}

function writeU32(value: number, out: number[]) {
  out.push((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

function writeU16(value: number, out: number[]) {
  out.push((value >>> 8) & 0xff, value & 0xff);
}

function encodeText(text: string): number[] {
  const out: number[] = [];
  const encoded =
    typeof TextEncoder !== "undefined"
      ? new TextEncoder().encode(text)
      : Uint8Array.from(text, (c) => c.charCodeAt(0) & 0x7f);
  for (const b of encoded) out.push(b);
  return out;
}

interface TrackEvent {
  tick: number;
  /** Lower sorts first at the same tick (meta before notes so tempo applies). */
  order: number;
  data: number[];
}

function metaEvent(metaType: number, payload: number[]): number[] {
  const out: number[] = [0xff, metaType];
  writeVlq(payload.length, out);
  for (const b of payload) out.push(b);
  return out;
}

function serializeTrack(track: SmfTrack, ppq: number): number[] {
  const events: TrackEvent[] = [];
  const push = (tick: number, order: number, data: number[]) =>
    events.push({ tick: Math.max(0, Math.round(tick)), order, data });

  if (track.name) push(0, 0, metaEvent(0x03, encodeText(track.name)));

  for (const ts of track.timeSignatures || []) {
    const denomPow = Math.max(0, Math.round(Math.log2(Math.max(1, ts.denominator))));
    push(ts.tick, 1, metaEvent(0x58, [Math.max(1, Math.min(255, ts.numerator)), denomPow, 24, 8]));
  }
  for (const key of track.keySignatures || []) {
    const fifths = Math.max(-7, Math.min(7, Math.round(key.fifths)));
    push(key.tick, 1, metaEvent(0x59, [fifths < 0 ? fifths + 256 : fifths, key.mode === "minor" ? 1 : 0]));
  }
  for (const tempo of track.tempos || []) {
    const micros = Math.max(1, Math.min(0xffffff, Math.round(60_000_000 / Math.max(1, tempo.bpm))));
    push(tempo.tick, 2, metaEvent(0x51, [(micros >>> 16) & 0xff, (micros >>> 8) & 0xff, micros & 0xff]));
  }
  for (const marker of track.markers || []) {
    push(marker.tick, 3, metaEvent(0x06, encodeText(marker.name)));
  }
  for (const pc of track.programChanges || []) {
    push(pc.tick, 4, [0xc0 | (pc.channel & 0x0f), pc.program & 0x7f]);
  }

  for (const note of track.notes || []) {
    const channel = (note.channel ?? 0) & 0x0f;
    const noteNum = Math.max(0, Math.min(127, Math.round(note.note)));
    const velocity = Math.max(1, Math.min(127, Math.round(note.velocity)));
    push(note.tick, 10, [0x90 | channel, noteNum, velocity]);
    push(note.tick + Math.max(1, Math.round(note.durationTicks)), 11, [0x80 | channel, noteNum, 64]);
  }

  // End of track is mandatory; give it a small tail so DAWs do not clip the
  // final note-off at the exact same tick.
  const lastTick = events.reduce((max, e) => Math.max(max, e.tick), 0);
  push(lastTick + Math.max(1, Math.round(ppq / 8)), 99, metaEvent(0x2f, []));

  events.sort((a, b) => a.tick - b.tick || a.order - b.order);

  const bytes: number[] = [];
  let prevTick = 0;
  for (const ev of events) {
    writeVlq(ev.tick - prevTick, bytes);
    prevTick = ev.tick;
    for (const b of ev.data) bytes.push(b & 0xff);
  }
  return bytes;
}

/** Serialize a MIDI file as a Uint8Array (format 0 when there is one track). */
export function writeSmf(file: SmfFile): Uint8Array {
  const ppq = Math.max(1, Math.min(0x7fff, Math.round(file.ppq || DEFAULT_PPQ)));
  const tracks = file.tracks.length > 0 ? file.tracks : [{ index: 0 } as SmfTrack];
  const format: 0 | 1 = tracks.length > 1 ? 1 : 0;
  const out: number[] = [];

  out.push(0x4d, 0x54, 0x68, 0x64); // MThd
  writeU32(6, out);
  writeU16(format, out);
  writeU16(tracks.length, out);
  writeU16(ppq, out);

  for (const track of tracks) {
    const body = serializeTrack(track, ppq);
    out.push(0x4d, 0x54, 0x72, 0x6b); // MTrk
    writeU32(body.length, out);
    for (const b of body) out.push(b);
  }
  return Uint8Array.from(out);
}

export interface SmfSummary {
  format: number;
  ppq: number;
  trackCount: number;
  noteCount: number;
  bpm: number;
  timeSignature: string;
  markers: string[];
  durationTicks: number;
}

/** Compact, agent-friendly description of a parsed file. */
export function summarizeSmf(file: SmfFile): SmfSummary {
  const tempo = file.tracks.flatMap((t) => t.tempos)[0];
  const ts = file.tracks.flatMap((t) => t.timeSignatures)[0];
  let maxTick = 0;
  let noteCount = 0;
  for (const t of file.tracks) {
    noteCount += t.notes.length;
    for (const n of t.notes) maxTick = Math.max(maxTick, n.tick + n.durationTicks);
    for (const m of t.markers) maxTick = Math.max(maxTick, m.tick);
  }
  return {
    format: file.format,
    ppq: file.ppq,
    trackCount: file.tracks.length,
    noteCount,
    bpm: tempo?.bpm ?? DEFAULT_TEMPO_BPM,
    timeSignature: ts ? `${ts.numerator}/${ts.denominator}` : "4/4",
    markers: file.tracks.flatMap((t) => t.markers.map((m) => m.name)),
    durationTicks: maxTick,
  };
}
