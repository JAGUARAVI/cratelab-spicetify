import { DEFAULT_PPQ, writeSmf, type SmfFile, type SmfTrack } from "../midi/smf";
import type { SampleAnalysis } from "./types";
import type { Slice } from "../types";

/**
 * Audio-to-MIDI export for analysed samples.
 *
 * - Melodic material becomes notes on channel 1 (track "Melody").
 * - Percussion becomes GM drum notes on channel 10 (track "Drums").
 * - Slices become one note per chop on channel 1, C1+index (matching the
 *   arrangement export convention), with velocity taken from slice gain.
 * Times are quantised to ticks at the detected tempo so the result lines up
 * with a DAW grid.
 */

export interface MidiExportOptions {
  /** Tempo override (defaults to the analysis BPM or 120). */
  bpm?: number;
  /** Ticks per quarter note. */
  ppq?: number;
  /** Grid in beats for quantisation; 0 disables quantisation. */
  quantizeBeats?: number;
  /** Include melodic notes (default true). */
  melody?: boolean;
  /** Include the drum transcription (default true). */
  drums?: boolean;
  /** Track name for the melodic track. */
  melodyName?: string;
}

export interface MidiExportResult {
  bytes: Uint8Array;
  file: SmfFile;
  bpm: number;
  noteCount: number;
  drumCount: number;
  quantized: boolean;
}

function secondsToTicks(seconds: number, bpm: number, ppq: number): number {
  const beats = seconds * (bpm / 60);
  return Math.max(0, Math.round(beats * ppq));
}

function quantizeTicks(ticks: number, ppq: number, quantizeBeats: number): number {
  if (!quantizeBeats || quantizeBeats <= 0) return ticks;
  const grid = ppq * quantizeBeats;
  return Math.max(0, Math.round(ticks / grid) * grid);
}

/** Builds a Standard MIDI File from a sample analysis. */
export function analysisToMidi(
  analysis: SampleAnalysis,
  options: MidiExportOptions = {}
): MidiExportResult {
  const bpm = Math.max(30, Math.min(300, options.bpm ?? analysis.bpm ?? 120));
  const ppq = Math.max(24, Math.min(9600, Math.round(options.ppq ?? DEFAULT_PPQ)));
  const quantizeBeats = options.quantizeBeats ?? 0.25;
  const includeMelody = options.melody !== false;
  const includeDrums = options.drums !== false;

  const tracks: SmfTrack[] = [
    {
      index: 0,
      name: "Tempo",
      channel: 0,
      notes: [],
      tempos: [{ tick: 0, bpm }],
      timeSignatures: [
        {
          tick: 0,
          numerator: analysis.timeSignature?.numerator ?? 4,
          denominator: analysis.timeSignature?.denominator ?? 4,
        },
      ],
      markers: [],
      programChanges: [],
    },
  ];

  let noteCount = 0;
  let drumCount = 0;
  let quantized = false;

  if (includeMelody && analysis.notes.length > 0) {
    const notes = analysis.notes.map((note) => {
      const start = secondsToTicks(note.startSec, bpm, ppq);
      const end = secondsToTicks(note.endSec, bpm, ppq);
      const quantizedStart = quantizeTicks(start, ppq, quantizeBeats);
      const quantizedEnd = Math.max(
        quantizedStart + Math.max(1, Math.round(ppq / 8)),
        quantizeTicks(end, ppq, quantizeBeats)
      );
      if (quantizedStart !== start) quantized = true;
      return {
        tick: quantizedStart,
        durationTicks: quantizedEnd - quantizedStart,
        note: Math.max(0, Math.min(127, note.midi)),
        velocity: Math.max(1, Math.min(127, note.velocity)),
        channel: 0,
      };
    });
    noteCount = notes.length;
    tracks.push({
      index: tracks.length,
      name: options.melodyName ?? "Melody",
      channel: 0,
      notes,
      tempos: [],
      timeSignatures: [],
      markers: [],
      programChanges: [{ tick: 0, channel: 0, program: 0 }],
    });
  }

  if (includeDrums && analysis.drumHits.length > 0) {
    // Merge hits closer than 30 ms on the same lane (decay tails) and quantise
    // to the grid.
    const seen = new Set<string>();
    const notes = [] as SmfTrack["notes"];
    for (const hit of analysis.drumHits) {
      const tick = quantizeTicks(secondsToTicks(hit.startSec, bpm, ppq), ppq, quantizeBeats);
      if (tick !== secondsToTicks(hit.startSec, bpm, ppq)) quantized = true;
      const key = `${hit.lane}:${tick}`;
      if (seen.has(key)) continue;
      seen.add(key);
      notes.push({
        tick,
        durationTicks: Math.max(1, Math.round(ppq / 8)),
        note: hit.midi,
        velocity: Math.max(1, Math.min(127, Math.round(60 + hit.onsetStrength * 60))),
        channel: 9,
      });
    }
    drumCount = notes.length;
    tracks.push({
      index: tracks.length,
      name: "Drums",
      channel: 9,
      notes,
      tempos: [],
      timeSignatures: [],
      markers: [],
      programChanges: [],
    });
  }

  const file: SmfFile = { format: tracks.length > 1 ? 1 : 0, ppq, tracks, warnings: [] };
  return { bytes: writeSmf(file), file, bpm, noteCount, drumCount, quantized };
}

/**
 * Slice-to-MIDI: one note per chop, C1+index, starting at the slice's position
 * in the source audio. Used to turn a chopped break into a playable pattern.
 */
export function slicesToMidi(
  slices: Slice[],
  options: { bpm: number; ppq?: number; quantizeBeats?: number; name?: string } = { bpm: 120 }
): MidiExportResult {
  const bpm = Math.max(30, Math.min(300, options.bpm));
  const ppq = Math.max(24, Math.min(9600, Math.round(options.ppq ?? DEFAULT_PPQ)));
  const quantizeBeats = options.quantizeBeats ?? 0;
  const notes = slices.map((slice) => {
    const rawStart = secondsToTicks(slice.start, bpm, ppq);
    const start = quantizeTicks(rawStart, ppq, quantizeBeats);
    const rawEnd = secondsToTicks(Math.max(slice.end, slice.start + 0.02), bpm, ppq);
    return {
      tick: start,
      durationTicks: Math.max(1, rawEnd - start),
      note: Math.max(0, Math.min(127, 24 + (slice.ordinal ? slice.ordinal - 1 : slice.index))),
      velocity: Math.max(1, Math.min(127, Math.round(40 + Math.min(1, slice.gain) * 80))),
      channel: 0,
    };
  });
  const tracks: SmfTrack[] = [
    {
      index: 0,
      name: "Tempo",
      channel: 0,
      notes: [],
      tempos: [{ tick: 0, bpm }],
      timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
      markers: [],
      programChanges: [],
    },
    {
      index: 1,
      name: options.name ?? "Slices",
      channel: 0,
      notes,
      tempos: [],
      timeSignatures: [],
      markers: [],
      programChanges: [],
    },
  ];
  const file: SmfFile = { format: 1, ppq, tracks, warnings: [] };
  return {
    bytes: writeSmf(file),
    file,
    bpm,
    noteCount: notes.length,
    drumCount: 0,
    quantized: quantizeBeats > 0,
  };
}
