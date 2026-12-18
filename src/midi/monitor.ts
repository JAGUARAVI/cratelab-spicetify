/**
 * Bounded MIDI monitor ring buffer shared by the MIDI panel and diagnostics.
 * Pure data + listeners; it never touches the audio graph.
 */

import { formatMidiEvent, type MidiEvent } from "./messages";

export type MidiMonitorDirection = "in" | "out";

export interface MidiMonitorEntry {
  id: number;
  receivedAt: number;
  direction: MidiMonitorDirection;
  event: MidiEvent;
  /** Short label, e.g. "C4 on · vel 96 · ch 1". */
  text: string;
  /** Device/source name when known. */
  source: string;
}

export class MidiMonitor {
  private entries: MidiMonitorEntry[] = [];
  private listeners = new Set<() => void>();
  private nextId = 1;
  private revision = 0;
  limit: number;

  constructor(limit = 200) {
    this.limit = Math.max(1, Math.min(2000, Math.round(limit)));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    this.revision++;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Monitoring must never interfere with the MIDI callback.
      }
    }
  }

  record(
    event: MidiEvent,
    direction: MidiMonitorDirection = "in",
    source = "MIDI",
    receivedAt = event.timestamp || Date.now()
  ): MidiMonitorEntry {
    const entry: MidiMonitorEntry = {
      id: this.nextId++,
      receivedAt,
      direction,
      event,
      text: formatMidiEvent(event),
      source,
    };
    this.entries.push(entry);
    if (this.entries.length > this.limit) {
      this.entries.splice(0, this.entries.length - this.limit);
    }
    this.emit();
    return entry;
  }

  snapshot(): MidiMonitorEntry[] {
    return this.entries.map((entry) => ({ ...entry, event: { ...entry.event } }));
  }

  recent(count = 20): MidiMonitorEntry[] {
    return this.snapshot().slice(-Math.max(1, count));
  }

  clear(): void {
    if (this.entries.length === 0) return;
    this.entries = [];
    this.emit();
  }

  getRevision(): number {
    return this.revision;
  }

  stats(): { total: number; noteOn: number; noteOff: number; cc: number } {
    let noteOn = 0;
    let noteOff = 0;
    let cc = 0;
    for (const entry of this.entries) {
      if (entry.event.type === "noteOn") noteOn++;
      else if (entry.event.type === "noteOff") noteOff++;
      else if (entry.event.type === "controlChange") cc++;
    }
    return { total: this.entries.length, noteOn, noteOff, cc };
  }
}

/** Process-wide monitor used when no explicit instance is supplied. */
export const midiMonitor = new MidiMonitor();
