/**
 * Note transforms that turn played/held notes into production patterns:
 * arpeggiator, strum, note repeat, ratchet/flam and scale snapping.
 *
 * Every function is pure and deterministic (seeded where randomness applies),
 * so generated material renders identically live and offline and participates
 * in the normal undo/redo + autosave flow.
 */

import type { SynthStep } from "../types";
import { snapToScale, ScaleId } from "../arrangement/scales";
import { createRng, type Seed } from "./rng";
import { dedupeSteps } from "./chords";

export type ArpPattern = "up" | "down" | "updown" | "downup" | "asPlayed" | "random";

export const ARP_PATTERN_LABELS: Record<ArpPattern, string> = {
  up: "Up",
  down: "Down",
  updown: "Up / Down",
  downup: "Down / Up",
  asPlayed: "As played",
  random: "Random",
};

export interface ArpOptions {
  pattern?: ArpPattern;
  /** Distance between arp notes in 16th steps (1 = 1/16, 2 = 1/8, 3 = 1/8T). */
  rateSteps?: number;
  /** Octave range stacked upward (1..4). */
  octaves?: number;
  /** Note length as a fraction of the step (0.1..1). */
  gate?: number;
  startStep?: number;
  endStep?: number;
  seed?: Seed;
  /** Velocity of the first note of each cycle (defaults to source average). */
  velocity?: number;
}

export interface ArpResult {
  steps: SynthStep[];
  notesGenerated: number;
  sourceNotes: number;
}

function rangeBounds(
  steps: SynthStep[],
  startStep?: number,
  endStep?: number
): { start: number; end: number } {
  const start = startStep === undefined ? 0 : Math.max(0, Math.round(startStep));
  if (endStep !== undefined && Number.isFinite(endStep)) {
    return { start, end: Math.max(start + 1, Math.round(endStep)) };
  }
  let maxEnd = start + 16;
  for (const note of steps) {
    maxEnd = Math.max(maxEnd, note.step + Math.max(1, note.lengthSteps ?? 1));
  }
  return { start, end: maxEnd };
}

function filterRange(steps: SynthStep[], start: number, end: number): SynthStep[] {
  return steps.filter((note) => note.step >= start && note.step < end);
}

/** Expands held notes in a range into an arpeggio. */
export function arpeggiate(steps: SynthStep[], options: ArpOptions = {}): ArpResult {
  const pattern = options.pattern || "up";
  const rate = Math.max(1, Math.min(16, Math.round(options.rateSteps ?? 1)));
  const octaves = Math.max(1, Math.min(4, Math.round(options.octaves ?? 1)));
  const gate = Math.max(0.1, Math.min(1, Number(options.gate ?? 0.92)));
  const { start, end } = rangeBounds(steps, options.startStep, options.endStep);
  const source = filterRange(steps, start, end);
  if (source.length === 0) {
    return { steps: steps.slice(), notesGenerated: 0, sourceNotes: 0 };
  }

  let basePitches: number[];
  if (pattern === "asPlayed") {
    const seen = new Set<number>();
    basePitches = [];
    for (const note of [...source].sort((a, b) => a.step - b.step || a.midi - b.midi)) {
      if (!seen.has(note.midi)) {
        seen.add(note.midi);
        basePitches.push(note.midi);
      }
    }
  } else {
    basePitches = Array.from(new Set(source.map((note) => note.midi))).sort((a, b) => a - b);
  }

  const expanded: number[] = [];
  for (let octave = 0; octave < octaves; octave++) {
    for (const midi of basePitches) {
      const value = midi + octave * 12;
      if (value <= 108) expanded.push(value);
    }
  }
  if (expanded.length === 0) {
    return { steps: steps.slice(), notesGenerated: 0, sourceNotes: source.length };
  }

  let sequence: number[];
  switch (pattern) {
    case "down":
      sequence = [...expanded].sort((a, b) => b - a);
      break;
    case "updown":
      sequence = [
        ...expanded,
        ...expanded.slice(1, -1).reverse(),
      ];
      break;
    case "downup": {
      const down = [...expanded].sort((a, b) => b - a);
      sequence = [...down, ...down.slice(1, -1).reverse()];
      break;
    }
    case "random":
      sequence = createRng(options.seed ?? "arp").shuffle(expanded);
      break;
    case "asPlayed":
    case "up":
    default:
      sequence = expanded;
      break;
  }

  const avgVelocity =
    source.reduce((sum, note) => sum + note.velocity, 0) / Math.max(1, source.length);
  const baseVelocity = Math.max(0.05, Math.min(1, options.velocity ?? avgVelocity));
  const length = Math.max(1, Math.round(rate * gate));

  const generated: SynthStep[] = [];
  let index = 0;
  for (let step = start; step < end; step += rate, index++) {
    const midi = sequence[index % sequence.length];
    const accent = index % 4 === 0 ? 1 : 0.86;
    generated.push({
      step,
      midi,
      velocity: Math.max(0.05, Math.min(1, baseVelocity * accent)),
      lengthSteps: Math.min(length, end - step),
    });
  }

  const kept = steps.filter((note) => note.step < start || note.step >= end);
  return {
    steps: dedupeSteps([...kept, ...generated]),
    notesGenerated: generated.length,
    sourceNotes: source.length,
  };
}

export type StrumOrder = "up" | "down" | "random";

export interface StrumOptions {
  /** Delay between successive chord notes in 16th steps (0..1). */
  spreadSteps?: number;
  order?: StrumOrder;
  /** 0..1 random velocity variation. */
  velocitySpread?: number;
  seed?: Seed;
  fromStep?: number;
  toStep?: number;
}

/** Delays chord notes into a real strum while keeping the chord's start step. */
export function strumSteps(steps: SynthStep[], options: StrumOptions = {}): SynthStep[] {
  const spread = Math.max(0, Math.min(1, Number(options.spreadSteps ?? 0.08)));
  const order = options.order || "up";
  const velocitySpread = Math.max(0, Math.min(1, Number(options.velocitySpread ?? 0.08)));
  const fromStep = options.fromStep === undefined ? -Infinity : Math.round(options.fromStep);
  const toStep = options.toStep === undefined ? Infinity : Math.round(options.toStep);
  const rng = createRng(options.seed ?? "strum");

  const groups = new Map<number, SynthStep[]>();
  for (const note of steps) {
    if (note.step < fromStep || note.step >= toStep) continue;
    const group = groups.get(note.step) || [];
    group.push(note);
    groups.set(note.step, group);
  }

  const index = new Map<SynthStep, { offset: number; velocity: number }>();
  for (const group of groups.values()) {
    let ordered = [...group];
    if (order === "up") ordered.sort((a, b) => a.midi - b.midi);
    else if (order === "down") ordered.sort((a, b) => b.midi - a.midi);
    else ordered = rng.shuffle(ordered);
    ordered.forEach((note, i) => {
      const jitter = (rng.next() * 2 - 1) * velocitySpread;
      index.set(note, {
        offset: (note.offsetSteps || 0) + i * spread,
        velocity: Math.max(0.05, Math.min(1, note.velocity * (1 + jitter))),
      });
    });
  }

  return steps.map((note) => {
    const hit = index.get(note);
    if (!hit) return note;
    return { ...note, offsetSteps: hit.offset, velocity: hit.velocity };
  });
}

export interface NoteRepeatOptions {
  /** Echo spacing in 16th steps (1 = 16th, 2 = 8th, 3 = 8th triplet). */
  divisionSteps?: number;
  /** Additional echoes per source note (1..32). */
  repeats?: number;
  /** Echo length in steps (defaults to the division). */
  gateSteps?: number;
  /** 0..0.95 velocity drop per repeat. */
  velocityDecay?: number;
  fromStep?: number;
  toStep?: number;
}

/** Repeats notes across the range at a fixed division (note-repeat / roll). */
export function repeatSteps(steps: SynthStep[], options: NoteRepeatOptions = {}): SynthStep[] {
  const division = Math.max(1, Math.min(16, Math.round(options.divisionSteps ?? 1)));
  const repeats = Math.max(1, Math.min(32, Math.round(options.repeats ?? 3)));
  const gate = Math.max(1, Math.round(options.gateSteps ?? division));
  const decay = Math.max(0, Math.min(0.95, Number(options.velocityDecay ?? 0.12)));
  const fromStep = options.fromStep === undefined ? -Infinity : Math.round(options.fromStep);
  const toStep = options.toStep === undefined ? Infinity : Math.round(options.toStep);
  const sources = steps.filter((note) => note.step >= fromStep && note.step < toStep);
  if (sources.length === 0) return steps.slice();

  const echoes: SynthStep[] = [];
  for (const note of sources) {
    for (let i = 1; i <= repeats; i++) {
      const step = note.step + division * i;
      if (step >= toStep) break;
      echoes.push({
        ...note,
        step,
        velocity: Math.max(0.05, note.velocity * Math.pow(1 - decay, i)),
        lengthSteps: gate,
      });
    }
  }
  return dedupeSteps([...steps, ...echoes]);
}

export interface ScaleFitOptions {
  root: number;
  scale: ScaleId;
  mode?: "nearest" | "up" | "down";
  fromStep?: number;
  toStep?: number;
}

/** Snaps note pitches to the nearest scale tone (scale-aware editing). */
export function fitStepsToScale(steps: SynthStep[], options: ScaleFitOptions): SynthStep[] {
  const root = ((Math.round(options.root) % 12) + 12) % 12;
  const scale = options.scale;
  const mode = options.mode || "nearest";
  const fromStep = options.fromStep === undefined ? -Infinity : Math.round(options.fromStep);
  const toStep = options.toStep === undefined ? Infinity : Math.round(options.toStep);
  if (scale === "chromatic") return steps.slice();

  const inScale = (midi: number): boolean => {
    // snapToScale is nearest; compare against the candidate to see if the note
    // is already a scale tone (cheap and exact for the 12-tone grid).
    return snapToScale(midi, root, scale) === midi;
  };

  return steps.map((note) => {
    if (note.step < fromStep || note.step >= toStep || inScale(note.midi)) return note;
    let target: number | null = null;
    if (mode === "nearest") {
      target = snapToScale(note.midi, root, scale);
    } else if (mode === "up") {
      for (let delta = 1; delta <= 12; delta++) {
        if (inScale(note.midi + delta)) {
          target = note.midi + delta;
          break;
        }
      }
    } else {
      for (let delta = 1; delta <= 12; delta++) {
        if (inScale(note.midi - delta)) {
          target = note.midi - delta;
          break;
        }
      }
    }
    if (target === null) return note;
    return { ...note, midi: Math.max(12, Math.min(108, target)) };
  });
}

/** Sets velocity for every note in the range (velocity lane bulk edit). */
export function setStepVelocity(
  steps: SynthStep[],
  velocity: number,
  options: { fromStep?: number; toStep?: number } = {}
): SynthStep[] {
  const v = Math.max(0.05, Math.min(1, velocity));
  const fromStep = options.fromStep === undefined ? -Infinity : Math.round(options.fromStep);
  const toStep = options.toStep === undefined ? Infinity : Math.round(options.toStep);
  return steps.map((note) =>
    note.step >= fromStep && note.step < toStep ? { ...note, velocity: v } : note
  );
}
