/**
 * Shared tempo-map scheduling helpers.
 *
 * The live transport and the offline renderer must agree on exactly where an
 * event lands, so both call this module instead of dividing by a single
 * seconds-per-beat value. Everything here is pure and frame-free.
 *
 * Key model:
 *  - `secondsAtBeat` is absolute song time from beat 0 (via the tempo map).
 *  - `elapsedSecondsForBeatDistance` walks *forward* through the song timeline,
 *    wrapping at the loop brace or song end exactly like the playhead does.
 *  - Event times are `startCtxTime + elapsedSecondsForBeatDistance(...)`; note
 *    gates/fades use the local seconds between two beat positions.
 */

import type { TempoMap } from "../types";
import {
  beatAtSeconds,
  normalizeTempoMap,
  secondsAtBeat,
  secondsPerBeatAtBeat,
  tempoAtBeat,
  tempoMapDurationSeconds,
  tempoMapRange,
  tempoMapSignature,
} from "./tempoMap";

export interface TempoSchedule {
  /** Normalized map (always contains a beat-0 point). */
  map: TempoMap;
  /** Project BPM used as the fallback/base tempo. */
  fallbackBpm: number;
  /** Arrangement length in beats. */
  totalBeats: number;
}

export interface TempoLoopPath {
  active: boolean;
  loopStart: number;
  loopEnd: number;
}

export const NO_LOOP: TempoLoopPath = { active: false, loopStart: 0, loopEnd: 0 };

/** Creates a reusable schedule. `totalBeats` is clamped to a positive length. */
export function createTempoSchedule(
  map: TempoMap | null | undefined,
  fallbackBpm: number,
  totalBeats: number
): TempoSchedule {
  const total = Number.isFinite(totalBeats) && totalBeats > 0 ? totalBeats : 1;
  return {
    map: normalizeTempoMap(map, fallbackBpm, total),
    fallbackBpm,
    totalBeats: total,
  };
}

/** Absolute seconds from song beat 0 to `beat` under the schedule. */
export function scheduleSecondsAt(schedule: TempoSchedule, beat: number): number {
  return secondsAtBeat(schedule.map, beat, schedule.totalBeats, schedule.fallbackBpm);
}

/** Inverse of `scheduleSecondsAt`. */
export function scheduleBeatAt(schedule: TempoSchedule, seconds: number): number {
  return beatAtSeconds(schedule.map, seconds, schedule.totalBeats, schedule.fallbackBpm);
}

/** Local seconds between two beat positions (never negative, no loop wrap). */
export function scheduleSecondsBetween(
  schedule: TempoSchedule,
  fromBeat: number,
  toBeat: number
): number {
  const from = Math.max(0, Number.isFinite(fromBeat) ? fromBeat : 0);
  const to = Math.max(from, Number.isFinite(toBeat) ? toBeat : from);
  return Math.max(0, scheduleSecondsAt(schedule, to) - scheduleSecondsAt(schedule, from));
}

/** Local seconds per beat at a song beat (used for swing and short gates). */
export function scheduleSecondsPerBeatAt(schedule: TempoSchedule, beat: number): number {
  return secondsPerBeatAtBeat(schedule.map, beat, schedule.fallbackBpm);
}

/** Tempo at a song beat. */
export function scheduleTempoAt(schedule: TempoSchedule, beat: number): number {
  return tempoAtBeat(schedule.map, beat, schedule.fallbackBpm);
}

/** Full arrangement duration in seconds. */
export function scheduleDurationSeconds(schedule: TempoSchedule): number {
  return tempoMapDurationSeconds(schedule.map, schedule.totalBeats, schedule.fallbackBpm);
}

/**
 * Seconds travelled when advancing `distanceBeats` forward from `startBeat`.
 * Wraps at the loop end (to the loop start) or at the song end (to beat 0),
 * matching the transport's elapsed-beat mapping.
 */
export function elapsedSecondsForBeatDistance(
  schedule: TempoSchedule,
  startBeat: number,
  distanceBeats: number,
  loop: TempoLoopPath = NO_LOOP
): number {
  let remaining = Math.max(0, Number.isFinite(distanceBeats) ? distanceBeats : 0);
  if (remaining <= 0) return 0;
  const loopActive =
    loop.active && loop.loopEnd > loop.loopStart + 1e-9 && loop.loopEnd <= schedule.totalBeats + 1e-9;
  const boundaryFor = () => (loopActive ? loop.loopEnd : schedule.totalBeats);
  let cursor = Math.max(0, Math.min(boundaryFor(), Number.isFinite(startBeat) ? startBeat : 0));
  let seconds = 0;
  let guard = 0;
  while (remaining > 1e-12 && guard++ < 512) {
    const boundary = boundaryFor();
    if (cursor >= boundary - 1e-12) {
      cursor = loopActive ? loop.loopStart : 0;
      continue;
    }
    const available = boundary - cursor;
    if (remaining <= available + 1e-12) {
      seconds += scheduleSecondsAt(schedule, cursor + remaining) - scheduleSecondsAt(schedule, cursor);
      remaining = 0;
      break;
    }
    seconds += scheduleSecondsAt(schedule, boundary) - scheduleSecondsAt(schedule, cursor);
    remaining -= available;
    cursor = loopActive ? loop.loopStart : 0;
  }
  return Math.max(0, seconds);
}

/**
 * Song beat reached after advancing `elapsedSeconds` from `startBeat`.
 * Mirrors the transport's loop/song wrapping (`mapElapsedToSongBeat`).
 */
export function beatAfterElapsedSeconds(
  schedule: TempoSchedule,
  startBeat: number,
  elapsedSeconds: number,
  loop: TempoLoopPath = NO_LOOP
): number {
  const loopActive =
    loop.active && loop.loopEnd > loop.loopStart + 1e-9 && loop.loopEnd <= schedule.totalBeats + 1e-9;
  let remaining = Math.max(0, Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0);
  let cursor = Math.max(
    0,
    Math.min(loopActive ? loop.loopEnd : schedule.totalBeats, Number.isFinite(startBeat) ? startBeat : 0)
  );
  if (remaining <= 0) return cursor;
  let guard = 0;
  while (guard++ < 512) {
    const boundary = loopActive ? loop.loopEnd : schedule.totalBeats;
    if (cursor >= boundary - 1e-12) {
      cursor = loopActive ? loop.loopStart : 0;
      continue;
    }
    const availableSec = scheduleSecondsAt(schedule, boundary) - scheduleSecondsAt(schedule, cursor);
    if (remaining <= availableSec + 1e-12) {
      const beat = scheduleBeatAt(schedule, scheduleSecondsAt(schedule, cursor) + remaining);
      return Math.max(cursor, Math.min(boundary, beat));
    }
    remaining -= availableSec;
    cursor = loopActive ? loop.loopStart : 0;
  }
  return cursor;
}

/** Swing delay in local seconds for an absolute 16th step. */
export function swingOffsetSeconds(
  schedule: TempoSchedule,
  beat: number,
  swing: number
): number {
  const amount = Math.max(0, Math.min(0.65, Number.isFinite(swing) ? swing : 0));
  if (amount <= 0) return 0;
  const absoluteStep = Math.round(beat * 4);
  if (Math.abs(absoluteStep) % 2 === 0) return 0;
  return amount * 0.125 * scheduleSecondsPerBeatAt(schedule, beat);
}

/**
 * Tempo-map signature restricted to everything that can affect audio up to
 * `endBeat`. A tempo edit after the section therefore leaves earlier render
 * caches valid while invalidating every section that contains the edit.
 */
export function tempoMapSignatureThrough(
  map: TempoMap | null | undefined,
  fallbackBpm: number,
  endBeat: number
): string {
  if (!Array.isArray(map) || map.length === 0) {
    return tempoMapSignature([], fallbackBpm);
  }
  const end = Number.isFinite(endBeat) ? Math.max(0, endBeat) : Number.POSITIVE_INFINITY;
  const filtered = map.filter((point) => point && Number.isFinite(point.beat) && point.beat <= end + 1e-9);
  return tempoMapSignature(filtered.length > 0 ? filtered : [], fallbackBpm);
}

/** Full-map signature used when the dependency window is the whole song. */
export function tempoMapSignatureFull(
  map: TempoMap | null | undefined,
  fallbackBpm: number
): string {
  return tempoMapSignature(map, fallbackBpm);
}

/** Fastest BPM present, used to keep parallel chunks inside a seconds budget. */
export function scheduleMaxTempo(schedule: TempoSchedule): number {
  return tempoMapRange(schedule.map, schedule.fallbackBpm).max;
}

/** Slowest BPM present. */
export function scheduleMinTempo(schedule: TempoSchedule): number {
  return tempoMapRange(schedule.map, schedule.fallbackBpm).min;
}
