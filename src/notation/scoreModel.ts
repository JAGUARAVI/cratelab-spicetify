import {
  DEFAULT_TIME_SIGNATURE,
  DawTrack,
  Marker,
  TimeSignature,
} from "../types";
import {
  beatsPerBar,
  normalizeTimeSignature,
} from "../arrangement/meter";
import { TempoMap } from "../arrangement/tempoMap";
import { buildArrangementSmf } from "../midi/arrangementMidi";
import {
  DEFAULT_PPQ,
  SmfFile,
  SmfKeySignature,
  SmfMarker,
  SmfNote,
  SmfTrack,
} from "../midi/smf";

/**
 * Symbolic score model shared by the notation editor, MusicXML/SVG export and
 * the MIDI round-trip.
 *
 * Notes are stored in *absolute quarter-note beats* so they line up exactly
 * with the arrangement/timeline. `scoreToSmf` / `scoreFromSmf` are the only
 * tick conversions, and both use `ppq` ticks per quarter note.
 */

export type ScoreClef = "treble" | "bass" | "alto" | "percussion";

export interface ScoreNote {
  id: string;
  /** MIDI note number (0..127). */
  pitch: number;
  /** Absolute beat from the start of bar 1 (quarter notes). */
  beat: number;
  /** Sounding length in beats (>= 1/64). */
  durationBeats: number;
  /** 1..127. */
  velocity: number;
  /** 0-based voice inside the part. */
  voice: number;
}

export interface ScorePart {
  id: string;
  /** Source DAW track id for edited parts; undefined for imported files. */
  trackId?: string;
  name: string;
  channel: number;
  clef: ScoreClef;
  percussion: boolean;
  notes: ScoreNote[];
}

export interface ScoreMarker {
  beat: number;
  name: string;
  kind: "marker" | "section";
}

export interface ScoreKey {
  /** Signed circle-of-fifths (-7..7). */
  fifths: number;
  mode: "major" | "minor";
}

export interface Score {
  title: string;
  subtitle?: string;
  bpm: number;
  /** Variable-BPM points when the arrangement has a tempo map. */
  tempoMap?: TempoMap;
  timeSignature: TimeSignature;
  key: ScoreKey;
  ppq: number;
  bars: number;
  parts: ScorePart[];
  markers: ScoreMarker[];
  warnings: string[];
}

export interface ScoreFromSmfOptions {
  title?: string;
  subtitle?: string;
  /** Key to display when the file has no key-signature meta event. */
  key?: ScoreKey;
}

export interface ArrangementScoreOptions {
  title?: string;
  subtitle?: string;
  /** Project key, e.g. "F Minor". */
  key?: string;
  respectMute?: boolean;
  ppq?: number;
}

export const NOTE_DURATION_TYPES: Array<{ beats: number; type: string; dots: number }> = [
  { beats: 4, type: "whole", dots: 0 },
  { beats: 3, type: "half", dots: 1 },
  { beats: 2, type: "half", dots: 0 },
  { beats: 1.5, type: "quarter", dots: 1 },
  { beats: 1, type: "quarter", dots: 0 },
  { beats: 0.75, type: "eighth", dots: 1 },
  { beats: 0.5, type: "eighth", dots: 0 },
  { beats: 0.375, type: "16th", dots: 1 },
  { beats: 0.25, type: "16th", dots: 0 },
  { beats: 0.1875, type: "32nd", dots: 1 },
  { beats: 0.125, type: "32nd", dots: 0 },
  { beats: 0.0625, type: "64th", dots: 0 },
];

/** Clamp helper shared by the score editor and import sanitizer. */
export function clampScoreNote(note: ScoreNote, bars: number, sig: TimeSignature): ScoreNote {
  const totalBeats = Math.max(1, bars) * beatsPerBar(sig);
  const pitch = Number.isFinite(note.pitch) ? note.pitch : 60;
  const rawBeat = Number.isFinite(note.beat) ? note.beat : 0;
  const beat = Math.max(0, Math.min(totalBeats - 1 / 64, Math.round(rawBeat * 480) / 480));
  const rawDuration = Number.isFinite(note.durationBeats) ? note.durationBeats : 1 / 64;
  const velocity = Number.isFinite(note.velocity) ? note.velocity : 100;
  const voice = Number.isFinite(note.voice) ? note.voice : 0;
  return {
    ...note,
    pitch: Math.max(0, Math.min(127, Math.round(pitch))),
    beat,
    durationBeats: Math.max(
      1 / 64,
      Math.min(totalBeats - beat, Math.round(rawDuration * 480) / 480)
    ),
    velocity: Math.max(1, Math.min(127, Math.round(velocity))),
    voice: Math.max(0, Math.round(voice)),
  };
}

/** Total sounding length of a score in beats (used for layout/pagination). */
export function scoreTotalBeats(score: Score): number {
  let maxBeat = score.bars * beatsPerBar(score.timeSignature);
  for (const part of score.parts) {
    for (const note of part.notes) maxBeat = Math.max(maxBeat, note.beat + note.durationBeats);
  }
  return maxBeat;
}

// ---------------------------------------------------------------------------
// Key signatures
// ---------------------------------------------------------------------------

const MAJOR_KEYS: Record<string, number> = {
  C: 0,
  G: 1,
  D: 2,
  A: 3,
  E: 4,
  B: 5,
  "F#": 6,
  "C#": 7,
  F: -1,
  Bb: -2,
  Eb: -3,
  Ab: -4,
  Db: -5,
  Gb: -6,
  Cb: -7,
};

const MINOR_KEYS: Record<string, number> = {
  A: 0,
  E: 1,
  B: 2,
  "F#": 3,
  "C#": 4,
  "G#": 5,
  "D#": 6,
  "A#": 7,
  D: -1,
  G: -2,
  C: -3,
  F: -4,
  Bb: -5,
  Eb: -6,
  Ab: -7,
};

const SHARP_ORDER = ["F", "C", "G", "D", "A", "E", "B"];
const FLAT_ORDER = ["B", "E", "A", "D", "G", "C", "F"];

/** Parses human key labels such as "F Minor", "F#m", "Bb major", "C". */
export function keySignatureFromString(value?: string | null): ScoreKey {
  if (!value || typeof value !== "string") return { fifths: 0, mode: "major" };
  const clean = value.trim().replace(/♯/g, "#").replace(/♭/g, "b");
  const match = clean.match(/^([A-Ga-g])([#b]?)\s*(major|maj|minor|min|m)?\b/i);
  if (!match) return { fifths: 0, mode: "major" };
  const tonic = `${match[1].toUpperCase()}${match[2] || ""}`;
  const modeText = (match[3] || "").toLowerCase();
  const minor = modeText === "minor" || modeText === "min" || modeText === "m";
  const table = minor ? MINOR_KEYS : MAJOR_KEYS;
  const fifths = table[tonic];
  if (fifths === undefined) {
    // Enharmonic spellings (e.g. "D# minor" -> "Eb minor").
    if (tonic.includes("#")) {
      const flatName = { "D#": "Eb", "G#": "Ab", "A#": "Bb" }[tonic];
      if (flatName && table[flatName] !== undefined) {
        return { fifths: table[flatName], mode: minor ? "minor" : "major" };
      }
    }
  }
  return { fifths: fifths ?? 0, mode: minor ? "minor" : "major" };
}

/** Key-signature accidental per natural letter (e.g. F minor: B/E/A/D flat). */
export function keySignatureAlterations(fifths: number): Record<string, number> {
  const alter: Record<string, number> = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  const count = Math.max(-7, Math.min(7, Math.round(fifths)));
  if (count > 0) {
    for (let i = 0; i < count; i++) alter[SHARP_ORDER[i]] = 1;
  } else if (count < 0) {
    for (let i = 0; i < -count; i++) alter[FLAT_ORDER[i]] = -1;
  }
  return alter;
}

export function keySignatureLabel(key: ScoreKey): string {
  const majorByFifths: Record<number, string> = {
    [-7]: "Cb",
    [-6]: "Gb",
    [-5]: "Db",
    [-4]: "Ab",
    [-3]: "Eb",
    [-2]: "Bb",
    [-1]: "F",
    0: "C",
    1: "G",
    2: "D",
    3: "A",
    4: "E",
    5: "B",
    6: "F#",
    7: "C#",
  };
  const minorByFifths: Record<number, string> = {
    [-7]: "Ab",
    [-6]: "Eb",
    [-5]: "Bb",
    [-4]: "F",
    [-3]: "C",
    [-2]: "G",
    [-1]: "D",
    0: "A",
    1: "E",
    2: "B",
    3: "F#",
    4: "C#",
    5: "G#",
    6: "D#",
    7: "A#",
  };
  const fifths = Math.max(-7, Math.min(7, Math.round(key.fifths)));
  const tonic = key.mode === "minor" ? minorByFifths[fifths] : majorByFifths[fifths];
  return `${tonic} ${key.mode === "minor" ? "minor" : "major"}`;
}

// ---------------------------------------------------------------------------
// Pitch spelling
// ---------------------------------------------------------------------------

const LETTER_PITCH_CLASS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const LETTERS = ["C", "D", "E", "F", "G", "A", "B"];

export interface SpelledPitch {
  letter: string;
  alter: number;
  octave: number;
  /** Diatonic staff step (C0 = 0), useful for layout. */
  step: number;
  /** MusicXML-style accidental label ("" | "sharp" | "flat" | "double-sharp"...). */
  accidental: "" | "sharp" | "flat" | "natural" | "double-sharp" | "double-flat";
}

/** Spells a MIDI pitch using the key signature's sharp/flat preference. */
export function spellPitch(midi: number, fifths = 0): SpelledPitch {
  const pitch = Math.max(0, Math.min(127, Math.round(midi)));
  const expected = keySignatureAlterations(fifths);
  let best: SpelledPitch | null = null;
  let bestScore = Infinity;
  for (let letterIndex = 0; letterIndex < LETTERS.length; letterIndex++) {
    const letter = LETTERS[letterIndex];
    const natural = LETTER_PITCH_CLASS[letter];
    for (let alter = -2; alter <= 2; alter++) {
      if (((natural + alter) % 12 + 12) % 12 !== pitch % 12) continue;
      const octave = Math.floor((pitch - natural - alter) / 12) - 1;
      if (octave < -1 || octave > 9) continue;
      // Prefer the spelling implied by the key; then prefer accidentals in the
      // key's direction, then the plainest spelling.
      const expectedAlter = expected[letter] || 0;
      let score = Math.abs(alter - expectedAlter) * 4 + Math.abs(alter) * 0.5;
      if (!expectedAlter && alter !== 0) score += fifths >= 0 ? (alter < 0 ? 1.5 : 0) : alter > 0 ? 1.5 : 0;
      score += letterIndex * 0.001;
      if (score < bestScore) {
        bestScore = score;
        best = {
          letter,
          alter,
          octave,
          step: octave * 7 + letterIndex,
          accidental:
            alter === 0
              ? ""
              : alter === 1
                ? "sharp"
                : alter === -1
                  ? "flat"
                  : alter === 2
                    ? "double-sharp"
                    : "double-flat",
        };
      }
    }
  }
  return (
    best || {
      letter: "C",
      alter: 0,
      octave: 4,
      step: 28,
      accidental: "",
    }
  );
}

// ---------------------------------------------------------------------------
// Durations
// ---------------------------------------------------------------------------

export interface DurationSegment {
  durationBeats: number;
  type: string;
  dots: number;
  /** True when this segment continues the same pitch (tie to the next one). */
  tie: boolean;
}

/** Greedy decomposition of any duration into notatable lengths + ties. */
export function decomposeDuration(durationBeats: number): DurationSegment[] {
  let remaining = Math.max(1 / 64, durationBeats);
  const out: DurationSegment[] = [];
  let guard = 0;
  while (remaining > 1 / 128 && guard++ < 128) {
    const type =
      NOTE_DURATION_TYPES.find((entry) => entry.beats <= remaining + 1e-9) ||
      NOTE_DURATION_TYPES[NOTE_DURATION_TYPES.length - 1];
    const use = Math.min(type.beats, remaining);
    out.push({ durationBeats: use, type: type.type, dots: type.dots, tie: false });
    remaining -= use;
  }
  for (let i = 0; i < out.length - 1; i++) out[i].tie = true;
  if (out.length === 0) {
    out.push({ durationBeats: 1 / 64, type: "64th", dots: 0, tie: false });
  }
  return out;
}

/** Basics used by the layout engine to know how many flags a note draws. */
export function flagsForType(type: string): number {
  if (type === "eighth") return 1;
  if (type === "16th") return 2;
  if (type === "32nd") return 3;
  if (type === "64th") return 4;
  return 0;
}

// ---------------------------------------------------------------------------
// SMF <-> score
// ---------------------------------------------------------------------------

function clefForNotes(notes: ScoreNote[], percussion: boolean): ScoreClef {
  if (percussion) return "percussion";
  if (notes.length === 0) return "treble";
  const sorted = notes.map((n) => n.pitch).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  if (median < 48) return "bass";
  if (median >= 52 && median <= 72) return "treble";
  return median < 52 ? "bass" : "treble";
}

/** Converts a parsed Standard MIDI File into an editable score. */
export function scoreFromSmf(file: SmfFile, options: ScoreFromSmfOptions = {}): Score {
  const timeSignature = normalizeTimeSignature(
    file.tracks.flatMap((t) => t.timeSignatures).sort((a, b) => a.tick - b.tick)[0]
      ? {
          numerator: file.tracks.flatMap((t) => t.timeSignatures)[0].numerator,
          denominator: file.tracks.flatMap((t) => t.timeSignatures)[0].denominator,
        }
      : DEFAULT_TIME_SIGNATURE
  );
  const tempo = file.tracks.flatMap((t) => t.tempos).sort((a, b) => a.tick - b.tick)[0];
  const keyEvent = file.tracks
    .flatMap((t) => t.keySignatures || [])
    .sort((a, b) => a.tick - b.tick)[0];
  const key: ScoreKey = keyEvent
    ? { fifths: keyEvent.fifths, mode: keyEvent.mode }
    : options.key || { fifths: 0, mode: "major" };
  const ppq = Math.max(1, file.ppq || DEFAULT_PPQ);
  const tempoPoints: TempoMap = [];
  for (const event of file.tracks.flatMap((t) => t.tempos || []).sort((a, b) => a.tick - b.tick)) {
    const beat = event.tick / ppq;
    if (
      tempoPoints.length === 0 ||
      Math.abs(tempoPoints[tempoPoints.length - 1].beat - beat) > 1e-9 ||
      Math.abs(tempoPoints[tempoPoints.length - 1].bpm - event.bpm) > 1e-6
    ) {
      tempoPoints.push({ beat, bpm: event.bpm, curve: "step" });
    }
  }
  const warnings = [...file.warnings];

  const parts: ScorePart[] = [];
  for (const track of file.tracks) {
    if (track.notes.length === 0) continue;
    const percussion = track.notes.every((n) => n.channel === 9);
    const channel = percussion ? 9 : track.notes[0]?.channel ?? track.channel ?? 0;
    const notes: ScoreNote[] = track.notes.map((note, index) => ({
      id: `p${parts.length}-n${index}`,
      pitch: Math.max(0, Math.min(127, note.note)),
      beat: note.tick / ppq,
      durationBeats: Math.max(1 / 64, note.durationTicks / ppq),
      velocity: Math.max(1, Math.min(127, note.velocity)),
      voice: 0,
    }));
    // Same-pitch overlapping notes on one channel are separate voices.
    const byPitch = new Map<number, number>();
    for (const note of notes) {
      const overlapping = notes.filter(
        (other) =>
          other !== note &&
          other.pitch === note.pitch &&
          other.beat < note.beat + note.durationBeats - 1e-6 &&
          note.beat < other.beat + other.durationBeats - 1e-6
      );
      if (overlapping.length > 0) {
        const previousVoice = byPitch.get(note.pitch);
        const voice = previousVoice === undefined ? 0 : previousVoice + 1;
        note.voice = voice;
        byPitch.set(note.pitch, voice);
      }
    }
    parts.push({
      id: `part-${parts.length}`,
      trackId: track.sourceTrackId,
      name: track.name || `Part ${parts.length + 1}`,
      channel,
      clef: clefForNotes(notes, percussion),
      percussion,
      notes,
    });
  }

  const markers: ScoreMarker[] = file.tracks
    .flatMap((t) => t.markers)
    .map((m) => ({
      beat: m.tick / ppq,
      name: m.name.replace(/^\[|\]$/g, ""),
      // The arrangement exporter wraps section names in brackets, which is the
      // only lossless hint a MIDI file carries for our marker kind.
      kind: /^\[.*\]$/.test(m.name) ? ("section" as const) : ("marker" as const),
    }))
    .sort((a, b) => a.beat - b.beat);

  let maxBeat = 0;
  for (const part of parts) {
    for (const note of part.notes) maxBeat = Math.max(maxBeat, note.beat + note.durationBeats);
  }
  for (const marker of markers) maxBeat = Math.max(maxBeat, marker.beat);
  const perBar = beatsPerBar(timeSignature);
  const bars = Math.max(1, Math.ceil(maxBeat / perBar - 1e-9));
  if (parts.length === 0) warnings.push("The MIDI file contains no note data to engrave.");

  return {
    title: options.title || "CrateLab Score",
    subtitle: options.subtitle,
    bpm: tempoPoints[0]?.bpm ?? tempo?.bpm ?? 120,
    ...(tempoPoints.length > 1 ? { tempoMap: tempoPoints } : {}),
    timeSignature,
    key,
    ppq,
    bars,
    parts,
    markers,
    warnings,
  };
}

/** Builds a format-1 Standard MIDI File from a score (conductor + one part each). */
export function scoreToSmf(score: Score): SmfFile {
  const ppq = Math.max(24, Math.min(9600, Math.round(score.ppq || DEFAULT_PPQ)));
  const sig = normalizeTimeSignature(score.timeSignature);
  const key: SmfKeySignature = {
    tick: 0,
    fifths: score.key.fifths,
    mode: score.key.mode,
  };
  const conductor: SmfTrack = {
    index: 0,
    name: score.title || "CrateLab Score",
    notes: [],
    tempos:
      score.tempoMap && score.tempoMap.length > 0
        ? score.tempoMap
            .slice()
            .sort((a, b) => a.beat - b.beat)
            .map((point) => ({
              tick: Math.max(0, Math.round(point.beat * ppq)),
              bpm: Math.max(20, Math.min(300, point.bpm)),
            }))
        : [{ tick: 0, bpm: Math.max(20, Math.min(300, score.bpm || 120)) }],
    timeSignatures: [{ tick: 0, numerator: sig.numerator, denominator: sig.denominator }],
    markers: score.markers.map((m) => ({
      tick: Math.round(m.beat * ppq),
      name: m.kind === "section" ? `[${m.name}]` : m.name,
    })),
    programChanges: [],
    keySignatures: [key],
  };
  const tracks: SmfTrack[] = [conductor];
  for (const part of score.parts) {
    if (part.notes.length === 0) continue;
    const channel = part.percussion ? 9 : part.channel & 0x0f;
    const notes: SmfNote[] = part.notes
      .map((note) => ({
        tick: Math.max(0, Math.round(note.beat * ppq)),
        durationTicks: Math.max(1, Math.round(note.durationBeats * ppq)),
        note: Math.max(0, Math.min(127, Math.round(note.pitch))),
        velocity: Math.max(1, Math.min(127, Math.round(note.velocity))),
        channel,
      }))
      .sort((a, b) => a.tick - b.tick || a.note - b.note);
    tracks.push({
      index: tracks.length,
      name: part.name || `Part ${tracks.length}`,
      channel,
      notes,
      tempos: [],
      timeSignatures: [],
      markers: [],
      programChanges: [],
      keySignatures: [],
      sourceTrackId: part.trackId,
    });
  }
  return {
    format: tracks.length > 1 ? 1 : 0,
    ppq,
    tracks,
    warnings: [],
  };
}

/** Builds a score from the live arrangement through the exact MIDI exporter. */
export function buildScoreFromArrangement(
  state: {
    bpm: number;
    bars: number;
    slices: { index: number }[];
    tracks: DawTrack[];
    timeSignature?: TimeSignature;
    markers?: Marker[];
    tempoMap?: { beat: number; bpm: number }[];
  },
  options: ArrangementScoreOptions = {}
): Score {
  const result = buildArrangementSmf({
    bpm: state.bpm,
    bars: state.bars,
    slices: state.slices,
    tracks: state.tracks,
    timeSignature: state.timeSignature,
    markers: state.markers,
    tempoMap: state.tempoMap,
    respectMute: options.respectMute !== false,
    conductorTrack: true,
    ppq: options.ppq,
  });
  const score = scoreFromSmf(result.file, {
    title: options.title,
    subtitle: options.subtitle,
    key: options.key ? keySignatureFromString(options.key) : undefined,
  });
  // Honor the arrangement length even when the last bars contain no notes, so
  // empty bars, late markers and tempo changes stay visible/exportable.
  score.bars = Math.max(score.bars, Math.max(1, Math.round(state.bars)));
  if (!score.tempoMap && state.tempoMap && state.tempoMap.length > 1) {
    score.tempoMap = state.tempoMap.map((point) => ({
      beat: Math.max(0, point.beat),
      bpm: Math.max(20, Math.min(300, point.bpm)),
      curve: "step",
    }));
  }
  // The arrangement exporter stores sampler parts as note-per-slice; make that
  // explicit in the score so the editor can explain the mapping.
  for (const part of score.parts) {
    const source = state.tracks.find((t) => t.id === part.trackId);
    if (source?.type === "sampler") {
      part.clef = "treble";
    }
  }
  if (result.warnings.length > 0) score.warnings.push(...result.warnings);
  return score;
}
