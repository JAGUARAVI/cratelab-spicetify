/**
 * Web MIDI message parsing and human-readable formatting.
 *
 * The browser hands us raw `Uint8Array` status/data bytes. Everything in this
 * module is pure so the mapping, clock, MPE and monitor layers can be tested
 * without a MIDI device or a DOM.
 */

export type MidiEventType =
  | "noteOn"
  | "noteOff"
  | "controlChange"
  | "pitchBend"
  | "channelPressure"
  | "polyPressure"
  | "programChange"
  | "songPosition"
  | "clock"
  | "start"
  | "continue"
  | "stop"
  | "activeSensing"
  | "tuneRequest"
  | "sysex"
  | "reset"
  | "unknown";

export interface MidiEvent {
  type: MidiEventType;
  /** 0-based MIDI channel (0 = channel 1). System messages use -1. */
  channel: number;
  /** First data byte as received (controller number, note, program…). */
  data1: number;
  /** Second data byte as received (value, velocity…). */
  data2: number;
  /** Note number for note/poly-pressure messages. */
  note?: number;
  /** Normalised 0..1 velocity for note messages. */
  velocity?: number;
  /** Controller number for CC / poly pressure. */
  controller?: number;
  /** Raw 0..127 value for CC / pressure. */
  value?: number;
  /** Normalised 0..1 controller/pressure value. */
  normalized?: number;
  /** Pitch bend -1..1 (0 = centre). */
  bend?: number;
  /** Program number 0..127. */
  program?: number;
  /** Song position in MIDI beats (16th notes). */
  position?: number;
  /** Milliseconds (performance.now or event.timeStamp). */
  timestamp: number;
  /** Raw bytes, useful for the monitor and diagnostics. */
  raw: number[];
}

const CC_NAMES: Record<number, string> = {
  0: "Bank Select",
  1: "Mod Wheel",
  2: "Breath",
  4: "Foot",
  5: "Portamento Time",
  6: "Data Entry",
  7: "Channel Volume",
  8: "Balance",
  10: "Pan",
  11: "Expression",
  64: "Sustain",
  65: "Portamento",
  66: "Sostenuto",
  67: "Soft Pedal",
  71: "Resonance",
  72: "Release",
  73: "Attack",
  74: "Cutoff",
  75: "Decay",
  76: "Vibrato Rate",
  77: "Vibrato Depth",
  84: "Portamento Control",
  91: "Reverb Send",
  92: "Tremolo",
  93: "Chorus Send",
  94: "Detune",
  95: "Phaser",
  120: "All Sound Off",
  121: "Reset Controllers",
  123: "All Notes Off",
};

export function controllerName(cc: number): string {
  return CC_NAMES[cc] || `CC ${cc}`;
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export function noteName(midi: number): string {
  const n = Math.max(0, Math.min(127, Math.round(midi)));
  return `${NOTE_NAMES[n % 12]}${Math.floor(n / 12) - 1}`;
}

function lengthForStatus(status: number): number {
  const hi = status & 0xf0;
  if (status >= 0xf0) {
    if (status === 0xf2) return 2; // song position
    if (status === 0xf1 || status === 0xf3) return 1; // MTC / song select
    if (status === 0xf0) return -1; // sysex: variable length
    return 0;
  }
  if (hi === 0xc0 || hi === 0xd0) return 1;
  return 2;
}

/**
 * Parses one complete MIDI message. Returns null for empty/truncated messages
 * and for data bytes without a status byte (Web MIDI always supplies status).
 */
export function parseMidiMessage(
  data: ArrayLike<number>,
  timestamp = 0
): MidiEvent | null {
  if (!data || data.length === 0) return null;
  const status = data[0] & 0xff;
  if (status < 0x80) return null;
  const raw = Array.from(data, (value) => value & 0x7f);
  const event: MidiEvent = {
    type: "unknown",
    channel: -1,
    data1: raw[1] ?? 0,
    data2: raw[2] ?? 0,
    timestamp,
    raw,
  };

  if (status >= 0xf0) {
    switch (status) {
      case 0xf8:
        event.type = "clock";
        return event;
      case 0xfa:
        event.type = "start";
        return event;
      case 0xfb:
        event.type = "continue";
        return event;
      case 0xfc:
        event.type = "stop";
        return event;
      case 0xfe:
        event.type = "activeSensing";
        return event;
      case 0xf6:
        event.type = "tuneRequest";
        return event;
      case 0xff:
        event.type = "reset";
        return event;
      case 0xf2:
        if (data.length < 3) return null;
        event.type = "songPosition";
        event.position = ((data[2] & 0x7f) << 7) | (data[1] & 0x7f);
        return event;
      case 0xf0:
      case 0xf7:
        event.type = "sysex";
        return event;
      default:
        return event;
    }
  }

  const channel = status & 0x0f;
  event.channel = channel;
  const hi = status & 0xf0;
  const needed = lengthForStatus(status);
  if (needed > 0 && data.length < needed + 1) return null;
  const d1 = data[1] & 0x7f;
  const d2 = data[2] & 0x7f;
  event.data1 = d1;
  event.data2 = d2;

  switch (hi) {
    case 0x80:
      event.type = "noteOff";
      event.note = d1;
      event.velocity = d2 / 127;
      break;
    case 0x90:
      event.type = d2 === 0 ? "noteOff" : "noteOn";
      event.note = d1;
      event.velocity = d2 / 127;
      break;
    case 0xa0:
      event.type = "polyPressure";
      event.note = d1;
      event.controller = d1;
      event.value = d2;
      event.normalized = d2 / 127;
      break;
    case 0xb0:
      event.type = "controlChange";
      event.controller = d1;
      event.value = d2;
      event.normalized = d2 / 127;
      break;
    case 0xc0:
      event.type = "programChange";
      event.program = d1;
      break;
    case 0xd0:
      event.type = "channelPressure";
      event.value = d1;
      event.normalized = d1 / 127;
      break;
    case 0xe0: {
      event.type = "pitchBend";
      const value14 = d1 | (d2 << 7);
      event.bend = (value14 - 8192) / 8192;
      break;
    }
    default:
      break;
  }
  return event;
}

/** Stable per-note identity used by the MPE tracker and live voice map. */
export function midiNoteId(channel: number, note: number): string {
  return `${Math.max(0, channel)}:${Math.max(0, Math.min(127, note))}`;
}

/** Compact one-line label used by the MIDI monitor. */
export function formatMidiEvent(event: MidiEvent): string {
  const ch = event.channel >= 0 ? `ch ${event.channel + 1}` : "system";
  switch (event.type) {
    case "noteOn":
      return `${noteName(event.note ?? 0)} on · vel ${Math.round((event.velocity ?? 0) * 127)} · ${ch}`;
    case "noteOff":
      return `${noteName(event.note ?? 0)} off · ${ch}`;
    case "controlChange":
      return `${controllerName(event.controller ?? 0)} · ${event.value ?? 0} · ${ch}`;
    case "pitchBend":
      return `Bend ${Math.round((event.bend ?? 0) * 100)}% · ${ch}`;
    case "channelPressure":
      return `Aftertouch ${event.value ?? 0} · ${ch}`;
    case "polyPressure":
      return `Poly AT ${noteName(event.note ?? 0)} ${event.value ?? 0} · ${ch}`;
    case "programChange":
      return `Program ${(event.program ?? 0) + 1} · ${ch}`;
    case "clock":
      return "Clock";
    case "start":
      return "Start";
    case "continue":
      return "Continue";
    case "stop":
      return "Stop";
    case "songPosition":
      return `Song position ${event.position ?? 0}`;
    case "activeSensing":
      return "Active sensing";
    case "sysex":
      return `SysEx ${event.raw.length} bytes`;
    default:
      return event.type;
  }
}
