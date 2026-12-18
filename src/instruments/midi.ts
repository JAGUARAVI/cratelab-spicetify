import { INSTRUMENTS, getInstrument } from "./definitions";
import type { TrackInstrumentState } from "./types";

/** General MIDI programs used when exporting an instrument track. */
export const GM_PROGRAM_BY_INSTRUMENT: Record<string, number> = {
  "dawgify.upright-piano": 0, // Acoustic Grand Piano
  "dawgify.violin-section": 48, // String Ensemble 1
  "dawgify.cello-section": 42, // Cello
  "dawgify.trumpet": 56, // Trumpet
  "dawgify.french-horn": 60, // French Horn
  "dawgify.nylon-guitar": 24, // Acoustic Guitar (nylon)
  "dawgify.kalimba": 108, // Kalimba
  "dawgify.bagpipe": 109, // Bag Pipe
  "dawgify.fm-six": 4, // Electric Piano 1
  "dawgify.wt-analog": 81, // Lead 2 (sawtooth)
  "dawgify.wt-vocal": 85, // Lead 6 (voice)
  "dawgify.wt-glass": 14, // Tubular Bells
  "dawgify.granular": 92, // Pad 5 (bowed)
};

export const MIDI_PROGRAM_INSTRUMENT: Record<number, string> = Object.fromEntries(
  Object.entries(GM_PROGRAM_BY_INSTRUMENT).map(([instrumentId, program]) => [program, instrumentId])
);

/** Maps a GM program to the closest bundled instrument (or null). */
export function instrumentForMidiProgram(program: number | undefined): string | null {
  if (program === undefined || !Number.isFinite(program)) return null;
  const direct = MIDI_PROGRAM_INSTRUMENT[Math.max(0, Math.min(127, Math.round(program)))];
  if (direct && getInstrument(direct)) return direct;
  const p = Math.round(program);
  // Family fallbacks keep imported MIDI musical when an exact program is absent.
  if (p >= 0 && p <= 7) return "dawgify.upright-piano";
  if (p >= 24 && p <= 31) return "dawgify.nylon-guitar";
  if (p >= 40 && p <= 45) return "dawgify.cello-section";
  if (p >= 48 && p <= 51) return "dawgify.violin-section";
  if (p >= 56 && p <= 59) return "dawgify.trumpet";
  if (p >= 60 && p <= 63) return "dawgify.french-horn";
  if (p >= 16 && p <= 23) return "dawgify.wt-analog";
  if (p >= 80 && p <= 87) return "dawgify.wt-analog";
  if (p >= 88 && p <= 95) return "dawgify.granular";
  if (p >= 104 && p <= 111) return "dawgify.kalimba";
  if (p >= 4 && p <= 5) return "dawgify.fm-six";
  return null;
}

export function midiProgramForInstrument(instrumentId: string): number | undefined {
  return GM_PROGRAM_BY_INSTRUMENT[instrumentId];
}

export function midiProgramForTrackInstrument(
  state: TrackInstrumentState | undefined
): number | undefined {
  return state ? midiProgramForInstrument(state.instrumentId) : undefined;
}

/** All instrument ids that can be selected from a GM program. */
export function midiInstrumentIds(): string[] {
  return INSTRUMENTS.filter((instrument) => GM_PROGRAM_BY_INSTRUMENT[instrument.id] !== undefined).map(
    (instrument) => instrument.id
  );
}
