/**
 * Chord and scale theory used by the composition workstream.
 *
 * Everything here is pure: pitch-class tables, symbol parsing/formatting,
 * voicing, chord detection and diatonic harmony. The generated data is real
 * music theory (not placeholders), and the piano roll/chord track render from
 * these same helpers.
 */

import { NOTE_NAMES, SCALES, ScaleId } from "../arrangement/scales";
import type { ChordEvent, ChordQuality } from "../types";

export const CHORD_INTERVALS: Record<ChordQuality, number[]> = {
  maj: [0, 4, 7],
  min: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  power: [0, 7],
  maj7: [0, 4, 7, 11],
  min7: [0, 3, 7, 10],
  dom7: [0, 4, 7, 10],
  m7b5: [0, 3, 6, 10],
  dim7: [0, 3, 6, 9],
  minMaj7: [0, 3, 7, 11],
  maj6: [0, 4, 7, 9],
  min6: [0, 3, 7, 9],
  dom9: [0, 4, 7, 10, 14],
  maj9: [0, 4, 7, 11, 14],
  min9: [0, 3, 7, 10, 14],
  add9: [0, 4, 7, 14],
};

export const CHORD_QUALITY_LABELS: Record<ChordQuality, string> = {
  maj: "Major",
  min: "Minor",
  dim: "Diminished",
  aug: "Augmented",
  sus2: "Sus2",
  sus4: "Sus4",
  power: "Power (5)",
  maj7: "Major 7",
  min7: "Minor 7",
  dom7: "Dominant 7",
  m7b5: "Half-diminished 7",
  dim7: "Diminished 7",
  minMaj7: "Minor-Major 7",
  maj6: "Major 6",
  min6: "Minor 6",
  dom9: "Dominant 9",
  maj9: "Major 9",
  min9: "Minor 9",
  add9: "Add 9",
};

export const CHORD_QUALITY_ORDER: ChordQuality[] = [
  "maj",
  "min",
  "dim",
  "aug",
  "sus2",
  "sus4",
  "power",
  "maj7",
  "min7",
  "dom7",
  "m7b5",
  "dim7",
  "minMaj7",
  "maj6",
  "min6",
  "dom9",
  "maj9",
  "min9",
  "add9",
];

const QUALITY_SUFFIX: Record<ChordQuality, string> = {
  maj: "",
  min: "m",
  dim: "dim",
  aug: "aug",
  sus2: "sus2",
  sus4: "sus4",
  power: "5",
  maj7: "maj7",
  min7: "m7",
  dom7: "7",
  m7b5: "m7b5",
  dim7: "dim7",
  minMaj7: "mMaj7",
  maj6: "6",
  min6: "m6",
  dom9: "9",
  maj9: "maj9",
  min9: "m9",
  add9: "add9",
};

const FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

export function noteName(pc: number, preferFlats = false): string {
  const i = ((Math.round(pc) % 12) + 12) % 12;
  return preferFlats ? FLAT_NAMES[i] : NOTE_NAMES[i];
}

export function pitchClassOf(value: number): number {
  return ((Math.round(value) % 12) + 12) % 12;
}

export function chordSymbol(
  root: number,
  quality: ChordQuality,
  inversion = 0,
  bassNote?: number
): string {
  const base = `${noteName(root)}${QUALITY_SUFFIX[quality]}`;
  if (bassNote === undefined || inversion === 0) return base;
  return `${base}/${noteName(bassNote)}`;
}

export interface ChordIdentity {
  root: number;
  quality: ChordQuality;
  inversion?: number;
  octave?: number;
}

/** Pitch classes of a chord, in interval order (root first). */
export function chordPitchClasses(chord: ChordIdentity): number[] {
  const intervals = CHORD_INTERVALS[chord.quality] || CHORD_INTERVALS.maj;
  const seen = new Set<number>();
  const out: number[] = [];
  for (const interval of intervals) {
    const pc = pitchClassOf(chord.root + interval);
    if (!seen.has(pc)) {
      seen.add(pc);
      out.push(pc);
    }
  }
  return out;
}

/** MIDI notes for a voiced chord. Inversions move the lowest chord tones up an octave. */
export function chordMidiNotes(chord: ChordIdentity): number[] {
  const intervals = CHORD_INTERVALS[chord.quality] || CHORD_INTERVALS.maj;
  const octave = chord.octave === undefined ? 3 : Math.max(0, Math.min(7, Math.round(chord.octave)));
  const rootMidi = (octave + 1) * 12 + pitchClassOf(chord.root);
  const notes = intervals.map((interval) => rootMidi + interval);
  const inversion = Math.max(0, Math.min(Math.max(0, notes.length - 1), Math.round(chord.inversion || 0)));
  for (let i = 0; i < inversion && i < notes.length; i++) {
    notes[i] += 12;
  }
  return notes.sort((a, b) => a - b).map((n) => Math.max(12, Math.min(108, n)));
}

/* -------------------------------------------------------------------------- */
/* Symbol parsing                                                             */
/* -------------------------------------------------------------------------- */

const ROOT_RE = /^([A-Ga-g])([#b♯♭]?)/;

const QUALITY_ALIASES: Record<string, ChordQuality> = {
  "": "maj",
  maj: "maj",
  major: "maj",
  M: "maj",
  m: "min",
  min: "min",
  minor: "min",
  "-": "min",
  dim: "dim",
  "°": "dim",
  o: "dim",
  aug: "aug",
  "+": "aug",
  sus2: "sus2",
  sus4: "sus4",
  sus: "sus4",
  "5": "power",
  power: "power",
  maj7: "maj7",
  M7: "maj7",
  "Δ7": "maj7",
  "△7": "maj7",
  major7: "maj7",
  m7: "min7",
  min7: "min7",
  "-7": "min7",
  minor7: "min7",
  "7": "dom7",
  dom7: "dom7",
  dominant7: "dom7",
  m7b5: "m7b5",
  "ø7": "m7b5",
  halfdim: "m7b5",
  "m7-5": "m7b5",
  dim7: "dim7",
  "°7": "dim7",
  o7: "dim7",
  mmaj7: "minMaj7",
  "mMaj7": "minMaj7",
  "mM7": "minMaj7",
  minmaj7: "minMaj7",
  "6": "maj6",
  maj6: "maj6",
  m6: "min6",
  min6: "min6",
  "9": "dom9",
  dom9: "dom9",
  maj9: "maj9",
  M9: "maj9",
  m9: "min9",
  min9: "min9",
  add9: "add9",
  add2: "add9",
};

export interface ParsedChord {
  root: number;
  quality: ChordQuality;
  /** Bass pitch class when the symbol is a slash chord. */
  bass?: number;
  inversion: number;
}

/** Parses common chord symbols: C, Cm, C#m7, Bbmaj7, F/A, Dm7b5, G7, Asus4, Cadd9. */
export function parseChordSymbol(input: string): ParsedChord | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (!text) return null;

  const slashIndex = text.indexOf("/");
  const head = (slashIndex >= 0 ? text.slice(0, slashIndex) : text).trim();
  const bassText = slashIndex >= 0 ? text.slice(slashIndex + 1).trim() : "";

  const rootMatch = head.match(ROOT_RE);
  if (!rootMatch) return null;
  const letter = rootMatch[1].toUpperCase();
  const accidental = rootMatch[2] || "";
  const natural = NOTE_NAMES.indexOf(letter);
  if (natural < 0) return null;
  const accidentalOffset =
    accidental === "#" || accidental === "♯" ? 1 : accidental === "b" || accidental === "♭" ? -1 : 0;
  const root = pitchClassOf(natural + accidentalOffset);

  let suffix = head.slice(rootMatch[0].length).trim();
  // "C major" / "C minor" with a space.
  suffix = suffix.replace(/\s+/g, "");

  let quality: ChordQuality | null = null;
  if (suffix in QUALITY_ALIASES) {
    quality = QUALITY_ALIASES[suffix];
  } else {
    // Tolerate trailing color tones on known qualities (e.g. "maj7#11").
    const candidates = Object.keys(QUALITY_ALIASES)
      .filter((key) => key.length > 0 && suffix.toLowerCase().startsWith(key.toLowerCase()))
      .sort((a, b) => b.length - a.length);
    if (candidates.length > 0) quality = QUALITY_ALIASES[candidates[0]];
  }
  if (!quality) return null;

  let bass: number | undefined;
  let inversion = 0;
  if (bassText) {
    const bassMatch = bassText.match(ROOT_RE);
    if (bassMatch) {
      const bassLetter = NOTE_NAMES.indexOf(bassMatch[1].toUpperCase());
      const bassAcc =
        bassMatch[2] === "#" || bassMatch[2] === "♯"
          ? 1
          : bassMatch[2] === "b" || bassMatch[2] === "♭"
            ? -1
            : 0;
      bass = pitchClassOf(bassLetter + bassAcc);
      const pcs = chordPitchClasses({ root, quality });
      const index = pcs.indexOf(bass);
      inversion = index > 0 ? index : 0;
    }
  }

  return { root, quality, bass, inversion };
}

/* -------------------------------------------------------------------------- */
/* Detection                                                                  */
/* -------------------------------------------------------------------------- */

export interface ChordDetection {
  root: number;
  quality: ChordQuality;
  inversion: number;
  /** 0..1 — share of played and implied chord tones that matched. */
  confidence: number;
  symbol: string;
  matched: number;
  missing: number;
  extra: number;
}

/**
 * Detects the best-fitting chord for a set of MIDI notes. Scores every
 * root/quality combination on chord-tone coverage, note coverage and whether
 * the bass agrees with the root; ties prefer simple triads and root position.
 */
export function detectChord(midiNotes: number[]): ChordDetection | null {
  if (!Array.isArray(midiNotes) || midiNotes.length === 0) return null;
  const sorted = [...midiNotes].filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const bassMidi = sorted[0];
  const bassPc = pitchClassOf(bassMidi);
  const notes = Array.from(new Set(sorted.map((n) => pitchClassOf(n))));
  if (notes.length < 2) return null;

  let best: ChordDetection | null = null;
  let bestScore = -Infinity;

  for (let root = 0; root < 12; root++) {
    for (const quality of CHORD_QUALITY_ORDER) {
      const chordPcs = chordPitchClasses({ root, quality });
      if (chordPcs.length < 2) continue;
      const matched = chordPcs.filter((pc) => notes.includes(pc)).length;
      if (matched < 2) continue;
      const missing = chordPcs.length - matched;
      const extra = notes.filter((pc) => !chordPcs.includes(pc)).length;
      const bassIsRoot = bassPc === root;
      const bassIsTone = !bassIsRoot && chordPcs.includes(bassPc);
      const chordCoverage = matched / chordPcs.length;
      const noteCoverage = matched / notes.length;
      const score =
        chordCoverage * 3 +
        noteCoverage * 2 +
        (bassIsRoot ? 0.9 : bassIsTone ? 0.35 : 0) -
        extra * 0.7 -
        missing * 0.35 -
        chordPcs.length * 0.05;
      if (score > bestScore + 1e-9) {
        const toneIndex = chordPcs.indexOf(bassPc);
        const inversion = toneIndex > 0 ? toneIndex : 0;
        bestScore = score;
        best = {
          root,
          quality,
          inversion,
          confidence: Math.max(
            0,
            Math.min(1, matched / Math.max(notes.length, chordPcs.length) + (bassIsRoot ? 0.1 : 0))
          ),
          symbol: chordSymbol(root, quality, inversion, inversion > 0 ? bassPc : undefined),
          matched,
          missing,
          extra,
        };
      }
    }
  }
  return best;
}

/** Detects a chord for each slice of the timeline. Empty windows yield null. */
export function detectChordProgression(
  notes: Array<{ step: number; midi: number; lengthSteps?: number }>,
  opts: { startStep: number; endStep: number; windowSteps: number }
): Array<{ startStep: number; endStep: number; detection: ChordDetection | null }> {
  const windowSteps = Math.max(1, Math.round(opts.windowSteps));
  const out: Array<{ startStep: number; endStep: number; detection: ChordDetection | null }> = [];
  const endStep = Math.max(opts.startStep, Math.round(opts.endStep));
  for (let start = Math.max(0, Math.round(opts.startStep)); start < endStep; start += windowSteps) {
    const stop = Math.min(endStep, start + windowSteps);
    const active: number[] = [];
    for (const note of notes) {
      const noteEnd = note.step + Math.max(1, note.lengthSteps ?? 1);
      // A note belongs to a window when it sounds inside it.
      if (note.step < stop && noteEnd > start) active.push(note.midi);
    }
    out.push({ startStep: start, endStep: stop, detection: detectChord(active) });
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Diatonic harmony                                                           */
/* -------------------------------------------------------------------------- */

const INTERVAL_SET_TO_QUALITY: Record<string, ChordQuality> = {
  "0,4,7": "maj",
  "0,3,7": "min",
  "0,3,6": "dim",
  "0,4,8": "aug",
  "0,2,7": "sus2",
  "0,5,7": "sus4",
  "0,7": "power",
  "0,4,7,11": "maj7",
  "0,3,7,10": "min7",
  "0,4,7,10": "dom7",
  "0,3,6,10": "m7b5",
  "0,3,6,9": "dim7",
  "0,3,7,11": "minMaj7",
  "0,4,7,9": "maj6",
  "0,3,7,9": "min6",
};

export interface DiatonicChord {
  degree: number;
  root: number;
  quality: ChordQuality;
  roman: string;
}

function intervalKey(root: number, pcs: number[]): string {
  return Array.from(new Set(pcs.map((pc) => pitchClassOf(pc - root))))
    .sort((a, b) => a - b)
    .join(",");
}

function qualityFromPcs(root: number, pcs: number[]): ChordQuality | null {
  return INTERVAL_SET_TO_QUALITY[intervalKey(root, pcs)] || null;
}

const ROMAN_BASE = ["I", "II", "III", "IV", "V", "VI", "VII"];
const ROMAN_ACCIDENTAL: Record<number, string> = {
  0: "",
  1: "♭",
  2: "",
  3: "♭",
  4: "",
  5: "",
  6: "♯",
  7: "",
  8: "♭",
  9: "",
  10: "♭",
  11: "",
};

function romanFor(
  root: number,
  quality: ChordQuality,
  key: number,
  seventh: boolean,
  degree: number
): string {
  const base = ROMAN_BASE[((degree % 7) + 7) % 7];
  // Scale degrees are diatonic, so the numeral carries no accidental; the
  // quality suffix tells the player whether the third is major or minor.
  const interval = pitchClassOf(root - key);
  const majorRelative = [0, 2, 4, 5, 7, 9, 11];
  const accidental = majorRelative.includes(interval) ? "" : ROMAN_ACCIDENTAL[interval] ?? "";
  const minorish =
    quality === "min" ||
    quality === "min7" ||
    quality === "dim" ||
    quality === "m7b5" ||
    quality === "dim7" ||
    quality === "minMaj7" ||
    quality === "min6" ||
    quality === "min9";
  let text = minorish ? base.toLowerCase() : base;
  const suffix = seventh
    ? quality.includes("7")
      ? quality === "dim7"
        ? "°7"
        : quality === "m7b5"
          ? "ø7"
          : quality === "maj7"
            ? "maj7"
            : quality === "min7"
              ? "7"
              : quality === "minMaj7"
                ? "maj7"
                : "7"
      : ""
    : "";
  if (!seventh && quality === "dim") text += "°";
  if (!seventh && quality === "aug") text += "+";
  return `${accidental}${text}${suffix}`;
}

/** Triads (or seventh chords) built from a scale's own degrees. */
export function diatonicChords(
  key: number,
  scaleId: string,
  seventh = false
): DiatonicChord[] {
  const scale = SCALES[(scaleId as ScaleId) in SCALES ? (scaleId as ScaleId) : "major"];
  const len = scale.length;
  const out: DiatonicChord[] = [];
  for (let degree = 0; degree < len; degree++) {
    const root = pitchClassOf(key + scale[degree]);
    const pcs = [0, 2, 4, ...(seventh ? [6] : [])].map(
      (offset) => pitchClassOf(key + scale[(degree + offset) % len])
    );
    let quality = qualityFromPcs(root, pcs);
    if (!quality) {
      // Non-tertian scales (pentatonics, blues) fall back to the third.
      const third = pitchClassOf(pcs[1] - root);
      const fifth = pitchClassOf(pcs[2] - root);
      quality = fifth === 6 ? "dim" : third === 3 ? "min" : "maj";
    }
    out.push({
      degree,
      root,
      quality,
      roman: romanFor(root, quality, key, seventh, degree),
    });
  }
  return out;
}

/** Diatonic chord for one scale degree (wraps across octaves). */
export function diatonicChordAt(
  key: number,
  scaleId: string,
  degree: number,
  seventh = false
): DiatonicChord {
  const chords = diatonicChords(key, scaleId, seventh);
  const idx = ((Math.round(degree) % chords.length) + chords.length) % chords.length;
  return chords[idx];
}

/** Builds chord events from scale degrees, repeating to fill `bars` bars. */
export function chordEventsFromDegrees(opts: {
  key: number;
  scale: string;
  degrees: number[];
  seventh?: boolean;
  qualityOverrides?: Array<ChordQuality | undefined>;
  startBeat?: number;
  barsPerChord?: number;
  bars?: number;
  octave?: number;
  inversions?: number[];
}): ChordEvent[] {
  const degrees = opts.degrees.length > 0 ? opts.degrees : [0];
  const barsPerChord = Math.max(1, Math.round(opts.barsPerChord ?? 1));
  const bars = Math.max(1, Math.round(opts.bars ?? degrees.length * barsPerChord));
  const startBeat = Math.max(0, Number(opts.startBeat ?? 0));
  const octave = Math.max(0, Math.min(7, Math.round(opts.octave ?? 3)));
  const out: ChordEvent[] = [];
  const totalChords = Math.ceil(bars / barsPerChord);
  for (let i = 0; i < totalChords; i++) {
    const degree = degrees[i % degrees.length];
    const over = opts.qualityOverrides?.[i % degrees.length];
    const diatonic = diatonicChordAt(opts.key, opts.scale, degree, Boolean(opts.seventh));
    const root = diatonic.root;
    const quality = over || diatonic.quality;
    const inversion = Math.max(0, Math.min(3, Math.round(opts.inversions?.[i % degrees.length] ?? 0)));
    out.push({
      id: `chord-${i}-${root}-${quality}`,
      beat: startBeat + i * barsPerChord * 4,
      durationBeats: barsPerChord * 4,
      root,
      quality,
      inversion,
      octave,
    });
  }
  return out;
}

/** Convenience: format an event for the chord ruler / agent responses. */
export function chordEventSymbol(event: Pick<ChordEvent, "root" | "quality" | "inversion">): string {
  const pcs = chordPitchClasses({ root: event.root, quality: event.quality });
  const bass = pcs[Math.max(0, Math.min(pcs.length - 1, Math.round(event.inversion || 0)))];
  return chordSymbol(event.root, event.quality, event.inversion || 0, bass);
}

export function scalePitchClasses(key: number, scaleId: string): number[] {
  const scale = SCALES[(scaleId as ScaleId) in SCALES ? (scaleId as ScaleId) : "major"];
  return scale.map((interval) => pitchClassOf(key + interval));
}
