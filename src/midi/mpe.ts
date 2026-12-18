/**
 * MPE (MIDI Polyphonic Expression) channel-zone tracking.
 *
 * MPE reserves one master channel plus member channels: note messages on a
 * member channel apply to that channel's single note, so pitch bend, channel
 * pressure and timbre (CC 74) are per-note. This tracker converts the raw
 * stream into per-note expression updates; it deliberately does not touch the
 * audio graph (the caller owns voices).
 */

import type { MidiEvent } from "./messages";
import { midiNoteId } from "./messages";

export type MpeZone = "lower" | "upper";

export interface MpeConfig {
  enabled: boolean;
  zone: MpeZone;
  /** Member channels in this zone, 1..15 (lower zone starts at channel 2). */
  memberCount: number;
  /** Pitch-bend range in semitones (ROLI/MPE default is 48). */
  bendRangeSemitones: number;
  /** CC number used for per-note timbre ("slide"); 74 is the MPE default. */
  timbreController: number;
}

export const DEFAULT_MPE_CONFIG: MpeConfig = {
  enabled: false,
  zone: "lower",
  memberCount: 15,
  bendRangeSemitones: 48,
  timbreController: 74,
};

export interface MpeActiveNote {
  id: string;
  channel: number;
  note: number;
  velocity: number;
  bendCents: number;
  pressure: number;
}

export type MpeUpdate =
  | {
      kind: "noteOn";
      id: string;
      channel: number;
      note: number;
      velocity: number;
      bendCents: number;
      pressure: number;
    }
  | { kind: "noteOff"; id: string; channel: number; note: number }
  | {
      kind: "expression";
      id: string;
      channel: number;
      note: number;
      bendCents?: number;
      pressure?: number;
      timbre?: number;
    }
  | { kind: "globalBend"; cents: number }
  | { kind: "globalPressure"; pressure: number };

/** Member channel numbers (0-based) for a zone configuration. */
export function mpeMemberChannels(config: MpeConfig): number[] {
  const count = Math.max(0, Math.min(15, Math.round(config.memberCount)));
  if (count === 0) return [];
  if (config.zone === "upper") {
    return Array.from({ length: count }, (_, index) => 15 - count + index);
  }
  return Array.from({ length: count }, (_, index) => 1 + index);
}

export function mpeMasterChannel(config: MpeConfig): number {
  return config.zone === "upper" ? 15 : 0;
}

export function isMpeMemberChannel(config: MpeConfig, channel: number): boolean {
  return config.enabled && mpeMemberChannels(config).includes(channel);
}

/**
 * Tracks active MPE notes and their per-note expression. One note per member
 * channel is the MPE contract; a second note-on on the same channel replaces
 * the previous note (matching hardware behaviour).
 */
export class MpeTracker {
  config: MpeConfig;
  private notes = new Map<string, MpeActiveNote>();
  private byChannel = new Map<number, string>();

  constructor(config: MpeConfig = DEFAULT_MPE_CONFIG) {
    this.config = { ...config };
  }

  setConfig(config: MpeConfig): void {
    this.config = { ...config };
    if (!config.enabled) this.clear();
  }

  clear(): void {
    this.notes.clear();
    this.byChannel.clear();
  }

  active(): MpeActiveNote[] {
    return Array.from(this.notes.values()).map((note) => ({ ...note }));
  }

  noteFor(channel: number): MpeActiveNote | null {
    const id = this.byChannel.get(channel);
    return id ? this.notes.get(id) || null : null;
  }

  /** Feeds one parsed event and returns zero or more per-note updates. */
  handle(event: MidiEvent): MpeUpdate[] {
    const master = mpeMasterChannel(this.config);
    if (event.type === "pitchBend" && event.channel >= 0) {
      const cents = (event.bend ?? 0) * this.config.bendRangeSemitones * 100;
      if (event.channel === master) return [{ kind: "globalBend", cents }];
      if (!isMpeMemberChannel(this.config, event.channel)) return [];
      const note = this.noteFor(event.channel);
      if (!note) return [];
      note.bendCents = cents;
      return [
        {
          kind: "expression",
          id: note.id,
          channel: note.channel,
          note: note.note,
          bendCents: cents,
        },
      ];
    }

    if (event.type === "channelPressure" && event.channel >= 0) {
      const pressure = event.normalized ?? 0;
      if (event.channel === master) {
        return isMpeMemberChannel(this.config, event.channel) ? [] : [{ kind: "globalPressure", pressure }];
      }
      if (!isMpeMemberChannel(this.config, event.channel)) return [];
      const note = this.noteFor(event.channel);
      if (!note) return [];
      note.pressure = pressure;
      return [
        {
          kind: "expression",
          id: note.id,
          channel: note.channel,
          note: note.note,
          pressure,
        },
      ];
    }

    if (event.type === "polyPressure" && event.note !== undefined) {
      if (!isMpeMemberChannel(this.config, event.channel)) return [];
      const note = this.noteFor(event.channel);
      if (!note) return [];
      note.pressure = event.normalized ?? 0;
      return [
        {
          kind: "expression",
          id: note.id,
          channel: note.channel,
          note: note.note,
          pressure: note.pressure,
        },
      ];
    }

    if (event.type === "controlChange" && event.controller === this.config.timbreController) {
      if (!isMpeMemberChannel(this.config, event.channel)) return [];
      const note = this.noteFor(event.channel);
      if (!note) return [];
      return [
        {
          kind: "expression",
          id: note.id,
          channel: note.channel,
          note: note.note,
          timbre: event.normalized ?? 0,
        },
      ];
    }

    if (event.type === "noteOn" && event.note !== undefined && isMpeMemberChannel(this.config, event.channel)) {
      const previous = this.noteFor(event.channel);
      const updates: MpeUpdate[] = [];
      if (previous) {
        this.notes.delete(previous.id);
        updates.push({
          kind: "noteOff",
          id: previous.id,
          channel: previous.channel,
          note: previous.note,
        });
      }
      const id = midiNoteId(event.channel, event.note);
      const note: MpeActiveNote = {
        id,
        channel: event.channel,
        note: event.note,
        velocity: event.velocity ?? 0.8,
        bendCents: previous ? previous.bendCents : 0,
        pressure: previous ? previous.pressure : 0.5,
      };
      this.notes.set(id, note);
      this.byChannel.set(event.channel, id);
      updates.push({
        kind: "noteOn",
        id,
        channel: note.channel,
        note: note.note,
        velocity: note.velocity,
        bendCents: note.bendCents,
        pressure: note.pressure,
      });
      return updates;
    }

    if (event.type === "noteOff" && event.note !== undefined && isMpeMemberChannel(this.config, event.channel)) {
      const note = this.noteFor(event.channel);
      if (!note || note.note !== event.note) return [];
      this.notes.delete(note.id);
      this.byChannel.delete(event.channel);
      return [{ kind: "noteOff", id: note.id, channel: note.channel, note: note.note }];
    }

    return [];
  }
}
