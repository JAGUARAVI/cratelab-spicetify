/**
 * Advanced groove editing: quantize with strength/swing, deterministic
 * humanize, per-note swing, groove template extraction and application.
 *
 * A groove template stores, per 16th-note cell, how far hits sit from the grid
 * and how loud they are. Applying a template writes `offsetSteps`/velocity onto
 * notes; extracting the same notes reproduces the template, which is what the
 * round-trip tests verify. Nothing here uses Math.random — humanize takes a
 * seed so its output is reproducible.
 */

import type { DrumLaneId, DrumStepDynamics, GrooveCell, GrooveTemplate, SynthStep } from "../types";
import { createRng, hashParts, type Seed } from "./rng";

const TAU = Math.PI * 2;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function normalizeOffset(offset: number): number {
  let value = offset;
  while (value > 0.5) value -= 1;
  while (value < -0.5) value += 1;
  return value;
}

export function emptyGrooveCells(sizeCells: number): GrooveCell[] {
  return Array.from({ length: Math.max(1, Math.round(sizeCells)) }, () => ({
    offsetSteps: 0,
    velocity: 0,
    hits: 0,
  }));
}

/* -------------------------------------------------------------------------- */
/* Built-in grooves (real timing/velocity tables, not generated noise)        */
/* -------------------------------------------------------------------------- */

function buildPreset(
  id: string,
  name: string,
  offsets: number[],
  velocities: number[]
): GrooveTemplate {
  const cells = offsets.map((offset, index) => ({
    offsetSteps: offset,
    velocity: clamp(velocities[index] ?? 0.8, 0.05, 1),
    hits: 1,
  }));
  return {
    id,
    name,
    sizeCells: cells.length,
    cells,
    source: "preset",
    createdAt: 0,
  };
}

function repeatPattern(pattern: number[], size: number): number[] {
  if (pattern.length === 0) return Array.from({ length: size }, () => 0);
  return Array.from({ length: size }, (_, i) => pattern[i % pattern.length]);
}

const SIXTEENTH_VELOCITY = repeatPattern([1, 0.62, 0.9, 0.66, 0.96, 0.6, 0.88, 0.64], 16);
const SIXTEENTH_VELOCITY_LAID = repeatPattern([0.94, 0.7, 0.86, 0.68, 0.98, 0.66, 0.84, 0.7], 16);

export const GROOVE_PRESETS: GrooveTemplate[] = [
  buildPreset(
    "preset-straight",
    "Straight 16ths",
    Array.from({ length: 16 }, () => 0),
    repeatPattern([1, 0.72, 0.9, 0.74, 0.96, 0.72, 0.9, 0.74], 16)
  ),
  buildPreset(
    "preset-mpc54",
    "MPC 54% swing",
    repeatPattern([0, 0.05, 0, 0.05], 16),
    SIXTEENTH_VELOCITY
  ),
  buildPreset(
    "preset-mpc58",
    "MPC 58% swing",
    repeatPattern([0, 0.11, 0, 0.11], 16),
    SIXTEENTH_VELOCITY
  ),
  buildPreset(
    "preset-mpc62",
    "MPC 62% swing",
    repeatPattern([0, 0.18, 0, 0.18], 16),
    SIXTEENTH_VELOCITY
  ),
  buildPreset(
    "preset-triplet16",
    "16th triplet feel",
    repeatPattern([0, 0.3333, 0, 0.3333], 16),
    repeatPattern([1, 0.66, 0.92, 0.7, 0.98, 0.64, 0.9, 0.68], 16)
  ),
  buildPreset(
    "preset-laidback",
    "Laid-back boom-bap",
    repeatPattern([0, 0.07, 0.02, 0.08, 0, 0.06, 0.02, 0.09], 16),
    SIXTEENTH_VELOCITY_LAID
  ),
  buildPreset(
    "preset-trap-push",
    "Trap pushed 16ths",
    repeatPattern([-0.04, 0.02, -0.03, 0.03], 16),
    repeatPattern([1, 0.58, 0.88, 0.62, 0.98, 0.56, 0.86, 0.6], 16)
  ),
];

export function findGroovePreset(id: string): GrooveTemplate | null {
  return GROOVE_PRESETS.find((g) => g.id === id) || null;
}

export function allGrooveTemplates(saved: GrooveTemplate[] = []): GrooveTemplate[] {
  return [...GROOVE_PRESETS, ...saved.filter((g) => g.source !== "preset")];
}

/* -------------------------------------------------------------------------- */
/* Extraction                                                                 */
/* -------------------------------------------------------------------------- */

export interface ExtractGrooveOptions {
  sizeCells?: number;
  name?: string;
  id?: string;
  fromStep?: number;
  toStep?: number;
  /** Include velocities (default true). */
  velocity?: boolean;
}

/**
 * Extracts a groove template from note timing/velocity. Offsets are circular-
 * averaged (so +0.49 and -0.49 average to ±0.5, not 0), which keeps the
 * template stable when the same cells were humanized across bars.
 */
export function extractGroove(
  steps: SynthStep[],
  options: ExtractGrooveOptions = {}
): GrooveTemplate {
  const sizeCells = Math.max(1, Math.min(64, Math.round(options.sizeCells ?? 16)));
  const fromStep = options.fromStep === undefined ? -Infinity : Math.round(options.fromStep);
  const toStep = options.toStep === undefined ? Infinity : Math.round(options.toStep);
  const useVelocity = options.velocity !== false;

  const acc = Array.from({ length: sizeCells }, () => ({ x: 0, y: 0, vel: 0, count: 0 }));
  for (const note of steps) {
    if (note.step < fromStep || note.step >= toStep) continue;
    if (!Number.isFinite(note.step)) continue;
    const position = note.step + (note.offsetSteps || 0);
    const nearest = Math.round(position);
    const cell = ((nearest % sizeCells) + sizeCells) % sizeCells;
    const offset = normalizeOffset(position - nearest);
    const bucket = acc[cell];
    bucket.x += Math.cos(offset * TAU);
    bucket.y += Math.sin(offset * TAU);
    bucket.vel += clamp(note.velocity ?? 0.8, 0, 1);
    bucket.count += 1;
  }

  const cells: GrooveCell[] = acc.map((bucket) => {
    if (bucket.count === 0) return { offsetSteps: 0, velocity: 0, hits: 0 };
    const angle = Math.atan2(bucket.y, bucket.x);
    return {
      offsetSteps: clamp(angle / TAU, -0.5, 0.5),
      velocity: useVelocity ? clamp(bucket.vel / bucket.count, 0.05, 1) : 0,
      hits: bucket.count,
    };
  });

  return {
    id: options.id || `groove-${hashParts(sizeCells, cells.map((c) => c.offsetSteps.toFixed(4)).join(","), cells.map((c) => c.velocity.toFixed(3)).join(","))}`,
    name: options.name || "Extracted groove",
    sizeCells,
    cells,
    source: "extract",
    createdAt: Date.now(),
  };
}

/* -------------------------------------------------------------------------- */
/* Application                                                                */
/* -------------------------------------------------------------------------- */

export interface ApplyGrooveOptions {
  strength?: number;
  timingAmount?: number;
  velocityAmount?: number;
  fromStep?: number;
  toStep?: number;
}

/**
 * Applies a groove template to notes. Timing is blended from the note's current
 * offset toward the template cell (strength 1 = exactly the template), and
 * velocity is blended the same way. Cells with no extracted hits leave notes
 * untouched.
 */
export function applyGroove(
  steps: SynthStep[],
  template: GrooveTemplate,
  options: ApplyGrooveOptions = {}
): SynthStep[] {
  const size = Math.max(1, Math.round(template.sizeCells || template.cells.length || 16));
  const strength = clamp(options.strength ?? 1, 0, 1);
  const timingAmount = clamp(options.timingAmount ?? 1, 0, 1);
  const velocityAmount = clamp(options.velocityAmount ?? 1, 0, 1);
  const fromStep = options.fromStep === undefined ? -Infinity : Math.round(options.fromStep);
  const toStep = options.toStep === undefined ? Infinity : Math.round(options.toStep);
  const timing = strength * timingAmount;
  const velocity = strength * velocityAmount;

  return steps.map((note) => {
    if (note.step < fromStep || note.step >= toStep) return note;
    const cellIndex = ((Math.round(note.step) % size) + size) % size;
    const cell = template.cells[cellIndex];
    if (!cell || cell.hits === 0) return note;
    const currentOffset = note.offsetSteps || 0;
    const nextOffset = normalizeOffset(currentOffset + (cell.offsetSteps - currentOffset) * timing);
    const nextVelocity = clamp(
      note.velocity + (cell.velocity - note.velocity) * velocity,
      0.05,
      1
    );
    return {
      ...note,
      offsetSteps: Math.abs(nextOffset) < 1e-6 ? undefined : nextOffset,
      velocity: nextVelocity,
    };
  });
}

/** Writes a groove's timing/velocity onto every active drum step. */
export function applyGrooveToDrums(
  grid: Record<DrumLaneId, boolean[]>,
  template: GrooveTemplate,
  existing: Partial<Record<DrumLaneId, DrumStepDynamics>> = {},
  options: ApplyGrooveOptions = {}
): Partial<Record<DrumLaneId, DrumStepDynamics>> {
  const size = Math.max(1, Math.round(template.sizeCells || template.cells.length || 16));
  const strength = clamp(options.strength ?? 1, 0, 1);
  const timingAmount = clamp(options.timingAmount ?? 1, 0, 1);
  const velocityAmount = clamp(options.velocityAmount ?? 1, 0, 1);
  const out: Partial<Record<DrumLaneId, DrumStepDynamics>> = { ...existing };
  for (const lane of Object.keys(grid) as DrumLaneId[]) {
    const laneSteps = grid[lane] || [];
    const velocity: number[] = [];
    const offsetSteps: number[] = [];
    // 0.9 is the engine's default drum velocity; dynamics blend from there.
    const baseVelocity = 0.9;
    for (let step = 0; step < laneSteps.length; step++) {
      if (!laneSteps[step]) {
        velocity.push(baseVelocity);
        offsetSteps.push(0);
        continue;
      }
      const cell = template.cells[((step % size) + size) % size];
      if (!cell || cell.hits === 0) {
        velocity.push(baseVelocity);
        offsetSteps.push(0);
        continue;
      }
      velocity.push(
        clamp(baseVelocity + (cell.velocity - baseVelocity) * strength * velocityAmount, 0.05, 1)
      );
      offsetSteps.push(cell.offsetSteps * strength * timingAmount);
    }
    out[lane] = { ...existing[lane], velocity, offsetSteps };
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Quantize / humanize / swing                                               */
/* -------------------------------------------------------------------------- */

export interface QuantizeOptions {
  /** Grid in 16th steps: 1 = 1/16, 2 = 1/8, 4 = 1/4, 8 = 1/2, 16 = bar. */
  gridSteps?: number;
  /** 0..1 — how far notes move toward the grid. */
  strength?: number;
  /** 0..0.65 — delays odd 16ths like the MPC/transport swing. */
  swing?: number;
  fromStep?: number;
  toStep?: number;
}

export function quantizeSteps(steps: SynthStep[], options: QuantizeOptions = {}): SynthStep[] {
  const grid = Math.max(0.25, Number(options.gridSteps ?? 1));
  const strength = clamp(options.strength ?? 1, 0, 1);
  const swing = clamp(options.swing ?? 0, 0, 0.65);
  const fromStep = options.fromStep === undefined ? -Infinity : Math.round(options.fromStep);
  const toStep = options.toStep === undefined ? Infinity : Math.round(options.toStep);

  return steps.map((note) => {
    if (note.step < fromStep || note.step >= toStep) return note;
    const position = note.step + (note.offsetSteps || 0);
    const target = Math.round(position / grid) * grid;
    let nextPosition = position + (target - position) * strength;
    const nearest = Math.round(nextPosition);
    if (nearest % 2 !== 0 && swing > 0) nextPosition += swing * 0.5;
    const nextStep = Math.max(0, Math.round(nextPosition));
    const offset = normalizeOffset(nextPosition - nextStep);
    return {
      ...note,
      step: nextStep,
      offsetSteps: Math.abs(offset) < 1e-6 ? undefined : offset,
    };
  });
}

export interface HumanizeOptions {
  /** Timing spread in 16th steps (default 0.06 — subtle). */
  timingSteps?: number;
  /** Velocity spread 0..1 (default 0.08). */
  velocity?: number;
  seed?: Seed;
  fromStep?: number;
  toStep?: number;
}

/** Deterministic musical humanization (same seed ⇒ identical notes). */
export function humanizeSteps(steps: SynthStep[], options: HumanizeOptions = {}): SynthStep[] {
  const timing = Math.max(0, Number(options.timingSteps ?? 0.06));
  const velocityAmount = clamp(options.velocity ?? 0.08, 0, 1);
  const fromStep = options.fromStep === undefined ? -Infinity : Math.round(options.fromStep);
  const toStep = options.toStep === undefined ? Infinity : Math.round(options.toStep);
  const rng = createRng(options.seed ?? "humanize");

  return steps.map((note) => {
    if (note.step < fromStep || note.step >= toStep) return note;
    const timingJitter = (rng.next() * 2 - 1) * timing;
    const velocityJitter = (rng.next() * 2 - 1) * velocityAmount;
    const offset = normalizeOffset((note.offsetSteps || 0) + timingJitter);
    return {
      ...note,
      offsetSteps: Math.abs(offset) < 1e-6 ? undefined : offset,
      velocity: clamp(note.velocity + velocityJitter, 0.05, 1),
    };
  });
}

/** Bakes per-note swing into offsets (amount 0..0.65). */
export function applyNoteSwing(
  steps: SynthStep[],
  amount: number,
  options: { fromStep?: number; toStep?: number } = {}
): SynthStep[] {
  const swing = clamp(amount, 0, 0.65);
  const fromStep = options.fromStep === undefined ? -Infinity : Math.round(options.fromStep);
  const toStep = options.toStep === undefined ? Infinity : Math.round(options.toStep);
  return steps.map((note) => {
    if (note.step < fromStep || note.step >= toStep) return note;
    if (Math.round(note.step) % 2 === 0) return note;
    const offset = normalizeOffset((note.offsetSteps || 0) + swing * 0.5);
    return { ...note, offsetSteps: Math.abs(offset) < 1e-6 ? undefined : offset };
  });
}

export interface NoteExpressionOptions {
  fromStep?: number;
  toStep?: number;
}

/** Sets the deterministic playback probability on notes in range. */
export function setNoteProbability(
  steps: SynthStep[],
  probability: number,
  options: NoteExpressionOptions = {}
): SynthStep[] {
  const p = clamp(probability, 0, 1);
  const fromStep = options.fromStep === undefined ? -Infinity : Math.round(options.fromStep);
  const toStep = options.toStep === undefined ? Infinity : Math.round(options.toStep);
  return steps.map((note) =>
    note.step >= fromStep && note.step < toStep ? { ...note, probability: p } : note
  );
}

/** Sets ratchet subdivisions (1 removes the field) on notes in range. */
export function setNoteRatchet(
  steps: SynthStep[],
  count: number,
  options: NoteExpressionOptions = {}
): SynthStep[] {
  const n = Math.max(1, Math.min(8, Math.round(count)));
  const fromStep = options.fromStep === undefined ? -Infinity : Math.round(options.fromStep);
  const toStep = options.toStep === undefined ? Infinity : Math.round(options.toStep);
  return steps.map((note) =>
    note.step >= fromStep && note.step < toStep
      ? { ...note, ratchet: n === 1 ? undefined : n }
      : note
  );
}

/** Sets a flam grace-note distance (0..0.75 steps; 0 removes it). */
export function setNoteFlam(
  steps: SynthStep[],
  amount: number,
  options: NoteExpressionOptions = {}
): SynthStep[] {
  const a = clamp(amount, 0, 0.75);
  const fromStep = options.fromStep === undefined ? -Infinity : Math.round(options.fromStep);
  const toStep = options.toStep === undefined ? Infinity : Math.round(options.toStep);
  return steps.map((note) =>
    note.step >= fromStep && note.step < toStep
      ? { ...note, flam: a === 0 ? undefined : a }
      : note
  );
}

/* -------------------------------------------------------------------------- */
/* Persistence sanitizers                                                     */
/* -------------------------------------------------------------------------- */

const MAX_GROOVE_CELLS = 64;

/** Normalizes one persisted groove template, or null when unusable. */
export function sanitizeGrooveTemplate(raw: unknown): GrooveTemplate | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as Partial<GrooveTemplate>;
  if (!Array.isArray(input.cells) || input.cells.length === 0) return null;
  const sizeCells = Math.max(
    1,
    Math.min(MAX_GROOVE_CELLS, Math.round(Number(input.sizeCells) || input.cells.length))
  );
  const cells: GrooveCell[] = Array.from({ length: sizeCells }, (_, index) => {
    const cell = input.cells![index];
    if (!cell || typeof cell !== "object") return { offsetSteps: 0, velocity: 0, hits: 0 };
    const hits = Math.max(0, Math.round(Number((cell as GrooveCell).hits) || 0));
    if (hits === 0) return { offsetSteps: 0, velocity: 0, hits: 0 };
    return {
      offsetSteps: clamp(Number((cell as GrooveCell).offsetSteps) || 0, -0.5, 0.5),
      velocity: clamp(Number((cell as GrooveCell).velocity) || 0.8, 0.05, 1),
      hits,
    };
  });
  const id =
    typeof input.id === "string" && input.id.trim()
      ? input.id.trim()
      : `groove-${hashParts(
          sizeCells,
          cells.map((cell) => cell.offsetSteps.toFixed(4)).join(","),
          cells.map((cell) => cell.velocity.toFixed(3)).join(",")
        )}`;
  return {
    id,
    name:
      typeof input.name === "string" && input.name.trim()
        ? input.name.trim().slice(0, 80)
        : "Groove",
    sizeCells,
    cells,
    source: input.source === "preset" ? "preset" : "extract",
    createdAt: Number.isFinite(input.createdAt) ? Number(input.createdAt) : 0,
  };
}

/** Normalizes a persisted list of user-extracted groove templates. */
export function sanitizeGrooveTemplates(raw: unknown): GrooveTemplate[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: GrooveTemplate[] = [];
  for (const item of raw) {
    const template = sanitizeGrooveTemplate(item);
    if (!template || seen.has(template.id)) continue;
    seen.add(template.id);
    out.push(template);
  }
  return out;
}
