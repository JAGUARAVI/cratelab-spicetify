/**
 * MIDI event router: turns raw Web MIDI bytes into notes, per-note expression,
 * mapped CC values and transport/clock actions.
 *
 * The router is deliberately UI-free: AppShell supplies a sink that plays the
 * selected instrument/gate, applies macros and moves the transport. Unit tests
 * supply a recording sink, so CC learn, MPE, clock and monitor behaviour can be
 * verified without a browser MIDI device.
 */

import {
  findMidiMapping,
  scaleMidiValue,
  type MidiCcMapping,
} from "./controllers";
import { MidiClockTracker, type MidiClockState } from "./clock";
import { midiMappingStore, type MidiMappingStore } from "./mappingStore";
import { midiMonitor, type MidiMonitor } from "./monitor";
import {
  parseMidiMessage,
  midiNoteId,
  type MidiEvent,
} from "./messages";
import { MpeTracker, type MpeConfig, type MpeConfig as MpeConfigType } from "./mpe";

export interface MidiPlayedNote {
  /** `channel:note`; stable across snap so note-off matches. */
  id: string;
  /** Original MIDI channel (0-based). */
  channel: number;
  /** Note after optional scale snap. */
  midi: number;
  /** Original note before snap. */
  sourceMidi: number;
  velocity: number;
  bendCents: number;
  pressure: number;
}

export interface MidiPlayedNoteOff {
  id: string;
  channel: number;
  midi: number;
}

export interface MidiExpression {
  /** Present for per-note (MPE/poly) expression. */
  id?: string;
  channel: number;
  midi?: number;
  bendCents?: number;
  pressure?: number;
  /** MPE slide/timbre CC value 0..1. */
  timbre?: number;
}

export type MidiTransportEvent = "play" | "stop" | "record" | "tapTempo" | "loop";

export interface MidiRouterSink {
  noteOn(note: MidiPlayedNote): void;
  noteOff(note: MidiPlayedNoteOff): void;
  expression(update: MidiExpression): void;
  control(
    mapping: MidiCcMapping,
    value: number,
    normalized: number,
    event: MidiEvent
  ): void;
  transport(action: MidiTransportEvent, event: MidiEvent): void;
  clock(state: MidiClockState, event: MidiEvent): void;
  programChange?(program: number, channel: number): void;
}

export interface MidiRouterOptions {
  store?: MidiMappingStore;
  monitor?: MidiMonitor;
  clock?: MidiClockTracker;
  mpe?: MpeTracker;
  /** Optional scale snap applied to note-on (Auto-Tune key/scale). */
  snapNote?: (midi: number) => number;
  sink: MidiRouterSink;
}

export class MidiRouter {
  store: MidiMappingStore;
  monitor: MidiMonitor;
  clock: MidiClockTracker;
  mpe: MpeTracker;
  private sink: MidiRouterSink;
  private snapNote?: (midi: number) => number;

  constructor(options: MidiRouterOptions) {
    this.store = options.store || midiMappingStore;
    this.monitor = options.monitor || midiMonitor;
    this.clock = options.clock || new MidiClockTracker(this.store.snapshot().clock);
    this.mpe = options.mpe || new MpeTracker(this.store.snapshot().mpe);
    this.sink = options.sink;
    this.snapNote = options.snapNote;
    this.mpe.setConfig(this.store.snapshot().mpe);
  }

  onMpeConfigChanged(config: MpeConfigType): void {
    this.mpe.setConfig(config);
  }

  onClockConfigChanged(config: Partial<MidiClockTracker["config"]>): void {
    this.clock.setConfig(config);
  }

  /** Parses and routes one raw MIDI message. Returns the parsed event. */
  handle(
    data: ArrayLike<number>,
    timestamp = typeof performance !== "undefined" ? performance.now() : Date.now(),
    source = "MIDI"
  ): MidiEvent | null {
    const event = parseMidiMessage(data, timestamp);
    if (!event) return null;
    this.monitor.record(event, "in", source, timestamp);
    this.route(event);
    return event;
  }

  /** Routes an already-parsed event (used by tests and the RTP-MIDI bridge). */
  route(event: MidiEvent): void {
    const state = this.store.snapshot();
    this.mpe.setConfig(state.mpe);

    switch (event.type) {
      case "clock": {
        const clockState = this.clock.handleClock(event.timestamp);
        this.sink.clock(clockState, event);
        return;
      }
      case "start": {
        const clockState = this.clock.handleStart(event.timestamp);
        this.sink.clock(clockState, event);
        if (state.clock.followTransport) this.sink.transport("play", event);
        return;
      }
      case "continue": {
        const clockState = this.clock.handleContinue(event.timestamp);
        this.sink.clock(clockState, event);
        if (state.clock.followTransport) this.sink.transport("play", event);
        return;
      }
      case "stop": {
        const clockState = this.clock.handleStop();
        this.sink.clock(clockState, event);
        if (state.clock.followTransport) this.sink.transport("stop", event);
        return;
      }
      case "songPosition": {
        const clockState = this.clock.handleSongPosition(event.position ?? 0);
        this.sink.clock(clockState, event);
        return;
      }
      case "noteOn": {
        this.routeNoteOn(event);
        return;
      }
      case "noteOff": {
        this.routeNoteOff(event);
        return;
      }
      case "pitchBend": {
        if (state.mpe.enabled && this.mpe.config.enabled) {
          const updates = this.mpe.handle(event);
          if (updates.length > 0) {
            for (const update of updates) {
              if (update.kind === "globalBend") {
                this.sink.expression({
                  channel: event.channel,
                  bendCents: update.cents,
                });
              } else if (update.kind === "expression") {
                this.sink.expression({
                  id: update.id,
                  channel: update.channel,
                  midi: update.note,
                  bendCents: update.bendCents,
                });
              }
            }
            return;
          }
        }
        this.sink.expression({
          channel: event.channel,
          bendCents: (event.bend ?? 0) * 200,
        });
        return;
      }
      case "channelPressure": {
        if (state.mpe.enabled) {
          const updates = this.mpe.handle(event);
          if (updates.length > 0) {
            for (const update of updates) {
              if (update.kind === "globalPressure") {
                this.sink.expression({
                  channel: event.channel,
                  pressure: update.pressure,
                });
              } else if (update.kind === "expression") {
                this.sink.expression({
                  id: update.id,
                  channel: update.channel,
                  midi: update.note,
                  pressure: update.pressure,
                });
              }
            }
            return;
          }
        }
        this.sink.expression({
          channel: event.channel,
          pressure: event.normalized ?? 0,
        });
        return;
      }
      case "polyPressure": {
        if (state.mpe.enabled) {
          const updates = this.mpe.handle(event);
          if (updates.length > 0) {
            for (const update of updates) {
              if (update.kind === "expression") {
                this.sink.expression({
                  id: update.id,
                  channel: update.channel,
                  midi: update.note,
                  pressure: update.pressure,
                });
              }
            }
            return;
          }
        }
        if (event.note === undefined) return;
        this.sink.expression({
          channel: event.channel,
          midi: event.note,
          pressure: event.normalized ?? 0,
        });
        return;
      }
      case "controlChange": {
        this.routeControl(event);
        return;
      }
      case "programChange": {
        if (event.program !== undefined) {
          this.sink.programChange?.(event.program, event.channel);
        }
        return;
      }
      default:
        return;
    }
  }

  private routeNoteOn(event: MidiEvent): void {
    if (event.note === undefined) return;
    const state = this.store.snapshot();
    this.mpe.setConfig(state.mpe);
    if (state.mpe.enabled) {
      const updates = this.mpe.handle(event);
      const noteOn = updates.find((update) => update.kind === "noteOn");
      if (noteOn && noteOn.kind === "noteOn") {
        const snapped = this.applySnap(noteOn.note);
        this.sink.noteOn({
          id: noteOn.id,
          channel: noteOn.channel,
          midi: snapped,
          sourceMidi: noteOn.note,
          velocity: noteOn.velocity,
          bendCents: noteOn.bendCents,
          pressure: noteOn.pressure,
        });
        return;
      }
    }
    const id = midiNoteId(event.channel, event.note);
    this.sink.noteOn({
      id,
      channel: event.channel,
      midi: this.applySnap(event.note),
      sourceMidi: event.note,
      velocity: event.velocity ?? 0.8,
      bendCents: 0,
      pressure: 0.5,
    });
  }

  private routeNoteOff(event: MidiEvent): void {
    if (event.note === undefined) return;
    const state = this.store.snapshot();
    if (state.mpe.enabled) {
      const updates = this.mpe.handle(event);
      const noteOff = updates.find((update) => update.kind === "noteOff");
      if (noteOff && noteOff.kind === "noteOff") {
        this.sink.noteOff({ id: noteOff.id, channel: noteOff.channel, midi: noteOff.note });
        return;
      }
    }
    this.sink.noteOff({
      id: midiNoteId(event.channel, event.note),
      channel: event.channel,
      midi: event.note,
    });
  }

  private routeControl(event: MidiEvent): void {
    const controller = event.controller ?? 0;
    const normalized = event.normalized ?? (event.value ?? 0) / 127;
    // Learn takes precedence: the user explicitly asked to re-bind this knob,
    // even if the CC already drives another parameter.
    if (this.store.getLearnTarget()) {
      const learned = this.store.completeLearn(event.channel, controller);
      if (learned) {
        this.sink.control(learned, scaleMidiValue(learned, normalized), normalized, event);
        return;
      }
    }
    const mapping = this.store.getMapping(event.channel, controller);
    if (!mapping) return;
    if (mapping.target.kind === "transport") {
      if ((event.value ?? 0) >= 64) {
        this.sink.transport(mapping.target.action, event);
      }
      return;
    }
    this.sink.control(mapping, scaleMidiValue(mapping, normalized), normalized, event);
  }

  private applySnap(note: number): number {
    const state = this.store.snapshot();
    if (!state.snapNotes || !this.snapNote) return note;
    const snapped = this.snapNote(note);
    return Number.isFinite(snapped) ? Math.max(0, Math.min(127, snapped)) : note;
  }
}

/** Looks up a mapping for the monitor's "what will this control?" readout. */
export function previewMidiMapping(
  store: MidiMappingStore,
  channel: number,
  cc: number
): MidiCcMapping | null {
  return findMidiMapping(store.snapshot().mappings, channel, cc);
}
