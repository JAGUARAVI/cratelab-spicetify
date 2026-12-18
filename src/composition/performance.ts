/**
 * Shared note-expansion used by every playback path (live transport, offline
 * arrangement bounce, mixer stems and parallel chunk renders).
 *
 * Having a single function here is what guarantees an "offline render matches"
 * result: probability, ratchet, flam and micro-timing are resolved identically
 * for a given note and absolute song step, so a rendered WAV contains exactly
 * the notes that were played live. No Math.random, no time dependence.
 */

import type { DawTrack, DrumLaneId, SynthStep } from "../types";
import { hashUnit } from "./rng";

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export interface SynthHit {
  /** Timing offset from the step's grid position, in 16th steps. */
  offsetSteps: number;
  /** Sounding length in 16th steps. */
  lengthSteps: number;
  midi: number;
  velocity: number;
}

/** True when the note's probability lets this occurrence play. */
export function notePlays(
  note: Pick<SynthStep, "step" | "midi" | "probability">,
  trackId: string,
  songStep: number
): boolean {
  const p = note.probability;
  if (p === undefined || p === null || p >= 1) return true;
  if (p <= 0) return false;
  return hashUnit(trackId, "prob", Math.round(note.step), Math.round(note.midi), Math.round(songStep)) < p;
}

/**
 * Expands one synth note into the hits that should be triggered when its grid
 * step is scheduled. Handles flam grace notes and ratchet subdivisions.
 */
export function expandSynthNote(
  note: SynthStep,
  trackId: string,
  songStep: number
): SynthHit[] {
  if (!notePlays(note, trackId, songStep)) return [];
  const baseOffset = clamp(Number(note.offsetSteps) || 0, -4, 4);
  const length = Math.max(0.5, Number(note.lengthSteps ?? 2));
  const hits: SynthHit[] = [];

  const flam = clamp(Number(note.flam) || 0, 0, 0.75);
  if (flam > 0) {
    hits.push({
      offsetSteps: baseOffset - flam,
      lengthSteps: Math.min(0.5, length),
      midi: note.midi,
      velocity: clamp(note.velocity * 0.5, 0.05, 1),
    });
  }

  const ratchet = clamp(Math.round(Number(note.ratchet) || 1), 1, 8);
  if (ratchet > 1) {
    const division = length / ratchet;
    for (let i = 0; i < ratchet; i++) {
      hits.push({
        offsetSteps: baseOffset + i * division,
        lengthSteps: Math.max(0.25, division * 0.85),
        midi: note.midi,
        velocity: clamp(note.velocity * (i === 0 ? 1 : 0.88), 0.05, 1),
      });
    }
    return hits.sort((a, b) => a.offsetSteps - b.offsetSteps);
  }

  hits.push({
    offsetSteps: baseOffset,
    lengthSteps: length,
    midi: note.midi,
    velocity: clamp(note.velocity, 0.05, 1),
  });
  return hits.sort((a, b) => a.offsetSteps - b.offsetSteps);
}

export interface DrumHit {
  offsetSteps: number;
  velocity: number;
}

/**
 * Resolves a drum hit for one lane/step, honouring per-step velocity,
 * probability and micro-timing. Returns null when the step is empty, muted or
 * skipped by its probability.
 */
export function drumHitAt(
  track: DawTrack,
  lane: DrumLaneId,
  patternStep: number,
  songStep: number
): DrumHit | null {
  const grid = track.drumGrid;
  if (!grid) return null;
  if ((track.mutedDrums || []).includes(lane)) return null;
  const laneSteps = grid[lane];
  if (!laneSteps || laneSteps.length === 0) return null;
  const index = ((patternStep % laneSteps.length) + laneSteps.length) % laneSteps.length;
  if (!laneSteps[index]) return null;

  const dynamics = track.drumDynamics?.[lane];
  const velArray = dynamics?.velocity;
  const offsetArray = dynamics?.offsetSteps;
  const probabilityArray = dynamics?.probability;

  const probability =
    probabilityArray && probabilityArray.length > 0
      ? probabilityArray[index % probabilityArray.length]
      : 1;
  if (
    probability < 1 &&
    hashUnit(track.id, "drum", lane, Math.round(songStep)) >= probability
  ) {
    return null;
  }

  const velocity =
    velArray && velArray.length > 0 ? velArray[index % velArray.length] : 0.9;
  const offset =
    offsetArray && offsetArray.length > 0 ? offsetArray[index % offsetArray.length] : 0;

  return {
    offsetSteps: clamp(Number(offset) || 0, -4, 4),
    velocity: clamp(Number(velocity) || 0.9, 0.05, 1),
  };
}
