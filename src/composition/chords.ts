/**
 * Chord track: progression presets, deterministic generation, voicing,
 * pad-performance pads and chord detection from synth notes.
 */

import type { ChordEvent, ChordQuality, ChordSet, ChordTrackState, SynthStep } from "../types";
import { SCALES, ScaleId } from "../arrangement/scales";
import { createRng, type Seed } from "./rng";
import {
  CHORD_INTERVALS,
  chordEventSymbol,
  chordMidiNotes,
  chordPitchClasses,
  chordSymbol,
  detectChordProgression,
  diatonicChordAt,
  diatonicChords,
} from "./theory";

export { chordEventSymbol } from "./theory";

export interface ProgressionPreset {
  id: string;
  name: string;
  scale: ScaleId;
  /** Scale degree indices (0 = tonic). */
  degrees: number[];
  seventh?: boolean;
  /** Force specific qualities (e.g. dominant 7 in a blues). */
  qualityOverrides?: ChordQuality[];
  barsPerChord?: number;
  description: string;
}

export const PROGRESSION_PRESETS: ProgressionPreset[] = [
  {
    id: "pop-1564",
    name: "I–V–vi–IV",
    scale: "major",
    degrees: [0, 4, 5, 3],
    description: "The four-chord pop loop, one chord per bar.",
  },
  {
    id: "pop-6415",
    name: "vi–IV–I–V",
    scale: "major",
    degrees: [5, 3, 0, 4],
    description: "Anthemic relative-minor start that resolves home.",
  },
  {
    id: "jazz-251",
    name: "ii–V–I",
    scale: "major",
    degrees: [1, 4, 0],
    seventh: true,
    description: "The core jazz cadence with seventh chords.",
  },
  {
    id: "jazz-turnaround",
    name: "I–vi–ii–V",
    scale: "major",
    degrees: [0, 5, 1, 4],
    seventh: true,
    description: "Rhythm-changes turnaround for looping vamps.",
  },
  {
    id: "pop-pachelbel",
    name: "Pachelbel (I–V–vi–iii–IV–I–IV–V)",
    scale: "major",
    degrees: [0, 4, 5, 2, 3, 0, 3, 4],
    description: "Canon progression across eight bars.",
  },
  {
    id: "minor-iVIiiv",
    name: "i–VI–III–VII",
    scale: "minor",
    degrees: [0, 5, 2, 6],
    description: "Dark minor loop used across trap, drill and R&B.",
  },
  {
    id: "minor-andalusian",
    name: "Andalusian i–VII–VI–V",
    scale: "harmonicMinor",
    degrees: [0, 6, 5, 4],
    description: "Flamenco cadence with a major V.",
  },
  {
    id: "minor-neosoul",
    name: "i–iv–VII–III (neo-soul)",
    scale: "minor",
    degrees: [0, 3, 6, 2],
    seventh: true,
    description: "Lush seventh chords with a iv–VII lift.",
  },
  {
    id: "blues-12",
    name: "12-bar blues",
    scale: "major",
    degrees: [0, 0, 0, 0, 3, 3, 0, 0, 4, 4, 0, 0],
    qualityOverrides: [
      "dom7",
      "dom7",
      "dom7",
      "dom7",
      "dom7",
      "dom7",
      "dom7",
      "dom7",
      "dom7",
      "dom7",
      "dom7",
      "dom7",
    ],
    description: "Twelve bars of dominant-seventh blues changes.",
  },
  {
    id: "modal-dorian",
    name: "Dorian vamp i–IV",
    scale: "dorian",
    degrees: [0, 3, 0, 3],
    seventh: true,
    description: "Two-chord modal vamp for house and broken beat.",
  },
];

export function findProgressionPreset(id: string): ProgressionPreset | null {
  return PROGRESSION_PRESETS.find((p) => p.id === id) || null;
}

/** Presets that fit the currently selected scale family (major/minor/modal). */
export function progressionsForScale(scale: ScaleId): ProgressionPreset[] {
  const majorFamily = scale === "major" || scale === "lydian" || scale === "mixolydian";
  return PROGRESSION_PRESETS.filter((preset) =>
    majorFamily ? preset.scale === "major" : preset.scale !== "major"
  );
}

/* -------------------------------------------------------------------------- */
/* Generation                                                                 */
/* -------------------------------------------------------------------------- */

export type ChordRhythm = "hold" | "pulse" | "arpUp" | "arpDown" | "stab";

export interface GenerateChordsOptions {
  key: number;
  scale: string;
  presetId?: string;
  degrees?: number[];
  qualityOverrides?: Array<ChordQuality | undefined>;
  seventh?: boolean;
  barsPerChord?: number;
  bars?: number;
  startBeat?: number;
  octave?: number;
  inversionStrategy?: "root" | "voiceLead" | "seeded";
  seed?: Seed;
  /** Arrangement length clamp in bars (defaults to 128). */
  maxBars?: number;
}

export interface GeneratedProgression {
  presetId: string | null;
  key: number;
  scale: string;
  events: ChordEvent[];
  inversions: number[];
}

function validScale(scale: string): ScaleId {
  return (scale as ScaleId) in SCALES ? (scale as ScaleId) : "major";
}

function chordToneCount(quality: ChordQuality): number {
  return Math.max(1, (CHORD_INTERVALS[quality] || CHORD_INTERVALS.maj).length);
}

/**
 * Deterministically builds a chord progression. Voice leading is a pure
 * nearest-voicing search; the seeded strategy only chooses inversions (and is
 * stable for the same seed), so repeated calls are byte-identical.
 */
export function generateProgression(options: GenerateChordsOptions): GeneratedProgression {
  const key = ((Math.round(options.key) % 12) + 12) % 12;
  const scale = validScale(options.scale);
  const preset = options.presetId ? findProgressionPreset(options.presetId) : null;
  const degrees =
    options.degrees && options.degrees.length > 0
      ? options.degrees.map((d) => Math.round(d))
      : preset
        ? preset.degrees
        : [0, 4, 5, 3];
  const seventh = options.seventh ?? preset?.seventh ?? false;
  const barsPerChord = Math.max(1, Math.round(options.barsPerChord ?? preset?.barsPerChord ?? 1));
  const maxBars = Math.max(1, Math.min(128, Math.round(options.maxBars ?? 128)));
  const bars = Math.max(
    1,
    Math.min(maxBars, Math.round(options.bars ?? degrees.length * barsPerChord))
  );
  const startBeat = Math.max(0, Number(options.startBeat ?? 0));
  const octave = Math.max(1, Math.min(6, Math.round(options.octave ?? 3)));
  const strategy = options.inversionStrategy || "voiceLead";
  const rng = createRng(options.seed ?? "chords");
  const overrides = options.qualityOverrides || preset?.qualityOverrides;

  const totalChords = Math.max(1, Math.ceil(bars / barsPerChord));
  const events: ChordEvent[] = [];
  const inversions: number[] = [];
  let previousNotes: number[] = [];

  for (let i = 0; i < totalChords; i++) {
    const degree = degrees[i % degrees.length];
    const over = overrides?.[i % degrees.length] as ChordQuality | undefined;
    const diatonic = diatonicChordAt(key, scale, degree, seventh);
    const quality = over || diatonic.quality;
    const root = diatonic.root;
    const maxInversion = chordToneCount(quality) - 1;

    let inversion = 0;
    if (maxInversion > 0) {
      if (strategy === "seeded") {
        inversion = rng.int(0, Math.min(3, maxInversion));
      } else if (strategy === "voiceLead" && previousNotes.length > 0) {
        const prevAvg =
          previousNotes.reduce((sum, n) => sum + n, 0) / Math.max(1, previousNotes.length);
        let bestDistance = Infinity;
        for (let inv = 0; inv <= Math.min(3, maxInversion); inv++) {
          const notes = chordMidiNotes({ root, quality, inversion: inv, octave });
          const avg = notes.reduce((sum, n) => sum + n, 0) / Math.max(1, notes.length);
          const distance = Math.abs(avg - prevAvg);
          if (distance < bestDistance - 1e-9) {
            bestDistance = distance;
            inversion = inv;
          }
        }
      }
    }
    const event: ChordEvent = {
      id: `chord-${i}-${root}-${quality}-${inversion}`,
      beat: startBeat + i * barsPerChord * 4,
      durationBeats: Math.min(barsPerChord * 4, Math.max(1, bars * 4 - i * barsPerChord * 4)),
      root,
      quality,
      inversion,
      octave,
    };
    events.push(event);
    inversions.push(inversion);
    previousNotes = chordMidiNotes(event);
  }

  return { presetId: preset?.id ?? null, key, scale, events, inversions };
}

/* -------------------------------------------------------------------------- */
/* Progression -> piano-roll steps                                            */
/* -------------------------------------------------------------------------- */

export interface ChordToStepsOptions {
  rhythm?: ChordRhythm;
  /** Pulse separation in 16th steps (pulse/stab rhythms). */
  pulseSteps?: number;
  /** Note length written for each chord/arp note. */
  gateSteps?: number;
  velocity?: number;
  /** Add a root note one octave down at each chord change. */
  bass?: boolean;
  /** Total arrangement length in steps (clamps generated notes). */
  totalSteps?: number;
  startStep?: number;
  /** Highest MIDI note allowed. */
  maxMidi?: number;
}

/** Converts chord events to real piano-roll notes for the selected synth track. */
export function chordEventsToSteps(
  events: ChordEvent[],
  options: ChordToStepsOptions = {}
): SynthStep[] {
  const rhythm = options.rhythm || "hold";
  const pulseSteps = Math.max(1, Math.round(options.pulseSteps ?? 4));
  const gate = Math.max(1, Math.round(options.gateSteps ?? (rhythm === "hold" ? 0 : 1)));
  const velocity = Math.max(0.05, Math.min(1, options.velocity ?? 0.78));
  const totalSteps = Math.max(1, Math.round(options.totalSteps ?? 128 * 16));
  const minStep = Math.max(0, Math.round(options.startStep ?? 0));
  const maxMidi = Math.max(12, Math.min(108, options.maxMidi ?? 108));
  const out: SynthStep[] = [];

  const push = (step: number, midi: number, lengthSteps: number, vel: number) => {
    const clampedMidi = Math.max(12, Math.min(maxMidi, Math.round(midi)));
    const clampedStep = Math.max(minStep, Math.round(step));
    if (clampedStep >= totalSteps) return;
    out.push({
      step: clampedStep,
      midi: clampedMidi,
      velocity: Math.max(0.05, Math.min(1, vel)),
      lengthSteps: Math.max(1, Math.min(totalSteps - clampedStep, Math.round(lengthSteps))),
    });
  };

  for (const event of events) {
    const startStep = Math.round(event.beat * 4);
    const lengthSteps = Math.max(1, Math.round(event.durationBeats * 4));
    const chordNotes = chordMidiNotes(event);
    const rootMidi = (Math.max(0, Math.min(7, event.octave)) + 1) * 12 + event.root;

    if (options.bass) {
      const bassStep = startStep;
      const bassLength = rhythm === "hold" ? lengthSteps : Math.max(2, pulseSteps);
      push(bassStep, rootMidi - 12, bassLength, velocity * 0.95);
    }

    if (rhythm === "hold") {
      for (const midi of chordNotes) push(startStep, midi, lengthSteps, velocity);
      continue;
    }

    if (rhythm === "pulse" || rhythm === "stab") {
      const stepSize = rhythm === "stab" ? Math.max(2, pulseSteps) : pulseSteps;
      let index = 0;
      for (let offset = 0; offset < lengthSteps; offset += stepSize, index++) {
        const accent = index % 2 === 0 ? 1 : 0.82;
        for (const midi of chordNotes) {
          push(
            startStep + offset,
            midi,
            Math.min(gate, lengthSteps - offset),
            velocity * accent
          );
        }
      }
      continue;
    }

    // Arpeggios: cycle the chord tones (plus the root an octave up at the top).
    const cycle = [...chordNotes, rootMidi + 12];
    const ordered =
      rhythm === "arpDown" ? [...cycle].sort((a, b) => b - a) : [...cycle].sort((a, b) => a - b);
    let index = 0;
    for (let offset = 0; offset < lengthSteps; offset += Math.max(1, pulseSteps), index++) {
      const midi = ordered[index % ordered.length];
      push(
        startStep + offset,
        midi,
        Math.min(Math.max(1, gate), lengthSteps - offset),
        velocity * (index % 4 === 0 ? 1 : 0.78)
      );
    }
  }

  return dedupeSteps(out);
}

/** Removes duplicate (step, midi) pairs, keeping the louder/longer note. */
export function dedupeSteps(steps: SynthStep[]): SynthStep[] {
  const map = new Map<string, SynthStep>();
  for (const note of steps) {
    const key = `${Math.round(note.step)}:${Math.round(note.midi)}`;
    const existing = map.get(key);
    if (!existing || note.velocity > existing.velocity) map.set(key, note);
  }
  return Array.from(map.values()).sort((a, b) => a.step - b.step || a.midi - b.midi);
}

/* -------------------------------------------------------------------------- */
/* Detection                                                                   */
/* -------------------------------------------------------------------------- */

export interface DetectChordsOptions {
  startBeat?: number;
  endBeat?: number;
  /** Window size in beats (default 4 = one bar). */
  windowBeats?: number;
  octave?: number;
  /** Drop windows whose detection confidence is below this (default 0.45). */
  minConfidence?: number;
}

export function detectChordsFromSteps(
  steps: SynthStep[],
  options: DetectChordsOptions = {}
): ChordEvent[] {
  const windowBeats = Math.max(0.25, Number(options.windowBeats ?? 4));
  const startBeat = Math.max(0, Number(options.startBeat ?? 0));
  let endBeat = Number(options.endBeat ?? 0);
  if (!Number.isFinite(endBeat) || endBeat <= startBeat) {
    const last = steps.reduce((max, note) => Math.max(max, note.step), 0);
    endBeat = Math.max(windowBeats, (last + 1) * 0.25);
  }
  const octave = Math.max(1, Math.min(6, Math.round(options.octave ?? 3)));
  const minConfidence = Math.max(0, Math.min(1, Number(options.minConfidence ?? 0.45)));
  const windows = detectChordProgression(steps, {
    startStep: Math.round(startBeat * 4),
    endStep: Math.round(endBeat * 4),
    windowSteps: Math.round(windowBeats * 4),
  });
  const out: ChordEvent[] = [];
  for (const window of windows) {
    const detection = window.detection;
    if (!detection || detection.confidence < minConfidence) continue;
    out.push({
      id: `detected-${window.startStep}-${detection.root}-${detection.quality}`,
      beat: window.startStep * 0.25,
      durationBeats: (window.endStep - window.startStep) * 0.25,
      root: detection.root,
      quality: detection.quality,
      inversion: detection.inversion,
      octave,
    });
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Pad performance & chord sets                                               */
/* -------------------------------------------------------------------------- */

export interface PadChord {
  index: number;
  label: string;
  symbol: string;
  notes: number[];
  /** Set/preset origin, useful for pad wiring and agent responses. */
  root: number;
  quality: ChordQuality;
  inversion: number;
  octave: number;
}

export function chordTrackDefaults(): ChordTrackState {
  return {
    enabled: true,
    key: 0,
    scale: "major",
    events: [],
    sets: defaultChordSets(),
    activeSetId: "set-pop-c",
    padMode: "degrees",
  };
}

/** Real starter chord sets (relative keys, generated through the same theory). */
export function defaultChordSets(): ChordSet[] {
  const make = (id: string, name: string, key: number, scale: ScaleId, presetId: string, octave: number): ChordSet => {
    const generated = generateProgression({
      key,
      scale,
      presetId,
      bars: 4,
      octave,
      seed: id,
    });
    return { id, name, key, scale, events: generated.events };
  };
  return [
    make("set-pop-c", "Pop I–V–vi–IV in C", 0, "major", "pop-1564", 3),
    make("set-neosoul-am", "Neo-soul in A minor", 9, "minor", "minor-neosoul", 3),
    make("set-jazz-c", "Jazz ii–V–I in C", 0, "major", "jazz-251", 3),
  ];
}

/** The pads shown by Pad Perform: either the active set or the key's degrees. */
export function padChords(state: ChordTrackState): PadChord[] {
  const activeSet =
    state.sets.find((s) => s.id === state.activeSetId) || state.sets[0] || null;
  const octave = 3;
  if (state.padMode === "set" && activeSet && activeSet.events.length > 0) {
    return activeSet.events.slice(0, 12).map((event, index) => {
      const notes = chordMidiNotes(event);
      return {
        index,
        label: chordSymbol(event.root, event.quality),
        symbol: chordEventSymbol(event),
        notes,
        root: event.root,
        quality: event.quality,
        inversion: event.inversion,
        octave: event.octave,
      };
    });
  }
  return diatonicChords(state.key, state.scale, false)
    .slice(0, 12)
    .map((chord, index) => ({
      index,
      label: chord.roman,
      symbol: chordSymbol(chord.root, chord.quality),
      notes: chordMidiNotes({ root: chord.root, quality: chord.quality, octave }),
      root: chord.root,
      quality: chord.quality,
      inversion: 0,
      octave,
    }));
}

/** Chord sounding at a song beat, or the last chord before it. */
export function chordAtBeat(events: ChordEvent[], beat: number): ChordEvent | null {
  let best: ChordEvent | null = null;
  for (const event of events) {
    if (event.beat <= beat + 1e-6 && event.beat + event.durationBeats > beat - 1e-6) return event;
    if (event.beat <= beat + 1e-6) {
      if (!best || event.beat > best.beat) best = event;
    }
  }
  if (best) return best;
  return events.length > 0 ? [...events].sort((a, b) => a.beat - b.beat)[0] : null;
}

function sanitizeChordEvent(raw: unknown, index: number): ChordEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const event = raw as Partial<ChordEvent>;
  const beat = Number(event.beat);
  if (!Number.isFinite(beat)) return null;
  const quality =
    typeof event.quality === "string" && event.quality in CHORD_INTERVALS
      ? (event.quality as ChordQuality)
      : "maj";
  return {
    id:
      typeof event.id === "string" && event.id
        ? event.id
        : `chord-${index}-${Math.round(beat * 4)}`,
    beat: Math.max(0, beat),
    durationBeats: Math.max(0.25, Number(event.durationBeats) || 4),
    root: ((Math.round(Number(event.root) || 0) % 12) + 12) % 12,
    quality,
    inversion: Math.max(0, Math.min(3, Math.round(Number(event.inversion) || 0))),
    octave: Math.max(0, Math.min(7, Math.round(Number(event.octave) || 3))),
  };
}

/** Normalizes a persisted chord track (drops malformed events/sets). */
export function sanitizeChordTrack(raw: unknown): ChordTrackState {
  const defaults = chordTrackDefaults();
  if (!raw || typeof raw !== "object") return defaults;
  const input = raw as Partial<ChordTrackState>;
  const key = Number.isFinite(input.key) ? ((Math.round(Number(input.key)) % 12) + 12) % 12 : defaults.key;
  const scale = typeof input.scale === "string" && input.scale in SCALES ? input.scale : defaults.scale;
  const events = (Array.isArray(input.events) ? input.events : [])
    .map((event, index) => sanitizeChordEvent(event, index))
    .filter((event): event is ChordEvent => event !== null)
    .sort((a, b) => a.beat - b.beat);
  const sets = (Array.isArray(input.sets) ? input.sets : [])
    .filter((set) => set && typeof set.id === "string" && typeof set.name === "string")
    .map((set) => ({
      id: set.id,
      name: set.name.slice(0, 80),
      key: Number.isFinite(set.key) ? ((Math.round(Number(set.key)) % 12) + 12) % 12 : key,
      scale: typeof set.scale === "string" && set.scale in SCALES ? set.scale : scale,
      events: (Array.isArray(set.events) ? set.events : [])
        .map((event, index) => sanitizeChordEvent(event, index))
        .filter((event): event is ChordEvent => event !== null)
        .sort((a, b) => a.beat - b.beat),
    }))
    .filter((set) => set.events.length > 0);
  const mergedSets = sets.length > 0 ? sets : defaults.sets;
  const activeSetId =
    typeof input.activeSetId === "string" && mergedSets.some((s) => s.id === input.activeSetId)
      ? input.activeSetId
      : mergedSets[0].id;
  return {
    enabled: input.enabled !== false,
    key,
    scale,
    events,
    sets: mergedSets,
    activeSetId,
    padMode: input.padMode === "set" ? "set" : "degrees",
  };
}
