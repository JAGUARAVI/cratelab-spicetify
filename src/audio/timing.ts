import { LoopRegion, QuantizeGrid } from "../types";

/**
 * Pure timing/loop/scheduling math shared by the live transport, the offline
 * bounce and the MCP handlers. Keeping it dependency-free makes the trickiest
 * DAW arithmetic (loop wrapping, swing, quantize, tempo) unit-testable without
 * Web Audio.
 */

export const MIN_BARS = 1;
export const MAX_BARS = 128;
export const MIN_BPM = 40;
export const MAX_BPM = 240;

/** A bar is always 4 beats in this build (4/4 only). */
export function totalBeatsForBars(bars: number): number {
  const safeBars = Number.isFinite(bars) ? bars : MIN_BARS;
  return Math.max(4, Math.min(MAX_BARS, safeBars) * 4);
}

export function clampBpm(bpm: number, fallback = 94): number {
  if (!Number.isFinite(bpm)) return fallback;
  return Math.max(MIN_BPM, Math.min(MAX_BPM, bpm));
}

export function secondsPerBeat(bpm: number): number {
  return 60 / clampBpm(bpm);
}

export function beatsToSeconds(beats: number, bpm: number): number {
  return beats * secondsPerBeat(bpm);
}

export function secondsToBeats(seconds: number, bpm: number): number {
  return seconds / secondsPerBeat(bpm);
}

/**
 * BPM for a phrase/bar of `barSeconds` at `beatsPerBar` beats (default 4/4).
 * Used by the varispeed workflow: BPM = 240 / phraseSeconds for one bar.
 */
export function bpmFromBarSeconds(barSeconds: number, beatsPerBar = 4): number {
  if (!Number.isFinite(barSeconds) || barSeconds <= 0) return 94;
  return clampBpm((60 * beatsPerBar) / barSeconds);
}

export function wrapBeat(beat: number, totalBeats: number): number {
  if (!Number.isFinite(totalBeats) || totalBeats <= 0) return 0;
  return ((beat % totalBeats) + totalBeats) % totalBeats;
}

export function snapBeat(beat: number, stepBeats = 0.25): number {
  if (!Number.isFinite(beat)) return 0;
  return Math.round(beat / stepBeats) * stepBeats;
}

/** MPC-style swing: delayed odd 16th steps, returned in beats. */
export function swingOffsetBeats(absoluteStep16: number, swing: number): number {
  const s = Math.max(0, Math.min(0.65, Number.isFinite(swing) ? swing : 0));
  return Math.abs(absoluteStep16) % 2 === 1 ? s * 0.125 : 0;
}

/** Time in seconds of one swung 16th step from song start. */
export function stepTimeSeconds(absoluteStep16: number, bpm: number, swing: number): number {
  return absoluteStep16 * 0.25 * secondsPerBeat(bpm) + swingOffsetBeats(absoluteStep16, swing) * secondsPerBeat(bpm);
}

export interface LoopBounds {
  loopStart: number;
  loopEnd: number;
  loopLen: number;
  totalBeats: number;
}

/**
 * Normalizes a loop region into playable bounds. Invalid/disabled regions fall
 * back to the whole arrangement (matching the transport's historic behavior).
 */
export function getLoopBounds(bars: number, loopRegion?: LoopRegion | null): LoopBounds {
  const totalBeats = totalBeatsForBars(bars);
  if (loopRegion && loopRegion.enabled && loopRegion.endBeat > loopRegion.startBeat + 0.25) {
    const loopStart = Math.max(0, Math.min(totalBeats - 0.5, loopRegion.startBeat));
    const loopEnd = Math.max(loopStart + 0.5, Math.min(totalBeats, loopRegion.endBeat));
    return { loopStart, loopEnd, loopLen: loopEnd - loopStart, totalBeats };
  }
  return { loopStart: 0, loopEnd: totalBeats, loopLen: totalBeats, totalBeats };
}

/**
 * Maps elapsed playback beats onto the song timeline, wrapping inside the loop
 * region when the playhead runs past its end. `anchorSongBeat` is the song beat
 * corresponding to elapsed time zero (set on play/seek/BPM change).
 */
export function mapElapsedToSongBeat(
  anchorSongBeat: number,
  elapsedBeats: number,
  bars: number,
  loopRegion?: LoopRegion | null
): number {
  const { loopStart, loopEnd, loopLen, totalBeats } = getLoopBounds(bars, loopRegion);
  const raw = anchorSongBeat + elapsedBeats;
  if (raw >= loopStart && raw < loopEnd) return raw;
  if (raw >= loopEnd) {
    return loopStart + (((raw - loopStart) % loopLen) + loopLen) % loopLen;
  }
  return wrapBeat(raw, totalBeats);
}

/** Playback may only start inside the active loop (or the whole song). */
export function clampStartBeatToLoop(beat: number, bars: number, loopRegion?: LoopRegion | null): number {
  const { loopStart, loopEnd } = getLoopBounds(bars, loopRegion);
  if (!Number.isFinite(beat)) return loopStart;
  return beat >= loopStart && beat < loopEnd ? beat : loopStart;
}

export function barIndexForBeat(beat: number): number {
  return Math.max(0, Math.floor(beat / 4));
}

export function step16ForBeat(beat: number): number {
  return Math.floor(Math.max(0, beat) * 4) % 16;
}

/** Snaps an arbitrary beat to the given quantize grid, clamped into the song. */
export function quantizeBeat(beat: number, grid: QuantizeGrid, totalBeats: number): number {
  if (grid === "off") {
    return beat >= 0 && beat < totalBeats ? beat : wrapBeat(beat, totalBeats);
  }
  const step = grid === "1/16" ? 0.25 : grid === "1/8" ? 0.5 : 1.0;
  return wrapBeat(Math.round(beat / step) * step, totalBeats);
}

/** Clamps an event start into the arrangement without changing its musical grid. */
export function clampBeatToArrangement(beat: number, bars: number): number {
  const total = totalBeatsForBars(bars);
  if (!Number.isFinite(beat)) return 0;
  return Math.max(0, Math.min(total - 0.0001, beat));
}
