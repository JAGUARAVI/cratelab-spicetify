/**
 * Ripple editing: delete/insert a beat range and close/open the gap.
 *
 * Ripple edits move musical time, so they are pure arrangement operations.
 * Clips are split at the edit boundaries (keeping their source offsets aligned)
 * rather than being trimmed to silence, which is what makes ripple delete
 * usable on recorded takes instead of destructive.
 */

import {
  clamp,
  MIN_CLIP_BEATS,
  SampleClip,
  secondsPerBeat,
} from "../samples/clipModel";
import type { CompSegment, Crossfade, DawTrack, Take, TakeLane } from "../types";

export interface RippleOptions {
  bpm?: number;
  playbackSpeed?: number;
}

let splitCounter = 0;

function splitClipId(clip: SampleClip): string {
  splitCounter = (splitCounter + 1) % 1_000_000;
  return `${clip.id}-r${splitCounter.toString(36)}`;
}

function splitTakeId(take: Take): string {
  splitCounter = (splitCounter + 1) % 1_000_000;
  return `${take.id}-r${splitCounter.toString(36)}`;
}

function playbackRate(clip: SampleClip, speed: number): number {
  return Math.pow(2, clamp(clip.pitchSemitones ?? 0, -48, 48) / 12) * speed;
}

function takePlaybackRate(take: Take, speed: number): number {
  return Math.pow(2, clamp(take.pitchSemitones ?? 0, -48, 48) / 12) * speed;
}

function normalizeRange(startBeat: number, endBeat: number): { start: number; end: number } {
  const start = Math.max(0, Number.isFinite(startBeat) ? startBeat : 0);
  const end = Math.max(start, Number.isFinite(endBeat) ? endBeat : start);
  return { start, end };
}

/**
 * Removes `[startBeat, endBeat)` from a clip list and shifts everything after
 * the range left by its length. Clips that span either boundary are split.
 */
export function rippleDeleteRange(
  clips: readonly SampleClip[],
  startBeat: number,
  endBeat: number,
  opts: RippleOptions = {}
): SampleClip[] {
  const { start, end } = normalizeRange(startBeat, endBeat);
  const length = end - start;
  if (!(length > 0.0001)) return clips.slice();
  const bpm = clamp(opts.bpm ?? 120, 20, 400);
  const speed = clamp(opts.playbackSpeed ?? 1, 0.25, 4);
  const spb = secondsPerBeat(bpm);
  const out: SampleClip[] = [];

  for (const clip of clips) {
    const cs = Math.max(0, clip.startBeat);
    const ce = Math.max(cs + MIN_CLIP_BEATS, clip.endBeat);
    if (ce <= start + 0.0001) {
      out.push(clip);
      continue;
    }
    if (cs >= end - 0.0001) {
      out.push({ ...clip, startBeat: cs - length, endBeat: ce - length });
      continue;
    }

    const leftEnd = Math.min(ce, start);
    const rightStart = Math.max(cs, end);
    const rate = playbackRate(clip, speed);

    if (leftEnd > cs + MIN_CLIP_BEATS) {
      out.push({ ...clip, startBeat: cs, endBeat: leftEnd });
    }
    if (rightStart < ce - MIN_CLIP_BEATS) {
      out.push({
        ...clip,
        id: splitClipId(clip),
        startBeat: Math.max(0, rightStart - length),
        endBeat: ce - length,
        offsetSec: Math.max(0, clip.offsetSec + (rightStart - cs) * spb * rate),
      });
    }
  }

  return out.sort((a, b) => a.startBeat - b.startBeat || a.id.localeCompare(b.id));
}

/**
 * Opens a gap of `lengthBeats` at `atBeat`, shifting later material right.
 * A clip crossing the insertion point is split so its audio stays continuous.
 */
export function rippleInsertGap(
  clips: readonly SampleClip[],
  atBeat: number,
  lengthBeats: number,
  opts: RippleOptions = {}
): SampleClip[] {
  const at = Math.max(0, Number.isFinite(atBeat) ? atBeat : 0);
  const length = Math.max(0, Number.isFinite(lengthBeats) ? lengthBeats : 0);
  if (!(length > 0.0001)) return clips.slice();
  const bpm = clamp(opts.bpm ?? 120, 20, 400);
  const speed = clamp(opts.playbackSpeed ?? 1, 0.25, 4);
  const spb = secondsPerBeat(bpm);
  const out: SampleClip[] = [];

  for (const clip of clips) {
    const cs = Math.max(0, clip.startBeat);
    const ce = Math.max(cs + MIN_CLIP_BEATS, clip.endBeat);
    if (ce <= at + 0.0001) {
      out.push(clip);
      continue;
    }
    if (cs >= at - 0.0001) {
      out.push({ ...clip, startBeat: cs + length, endBeat: ce + length });
      continue;
    }
    const rate = playbackRate(clip, speed);
    if (at > cs + MIN_CLIP_BEATS) {
      out.push({ ...clip, startBeat: cs, endBeat: at });
    }
    if (ce > at + MIN_CLIP_BEATS) {
      out.push({
        ...clip,
        id: splitClipId(clip),
        startBeat: at + length,
        endBeat: ce + length,
        offsetSec: Math.max(0, clip.offsetSec + (at - cs) * spb * rate),
      });
    }
  }

  return out.sort((a, b) => a.startBeat - b.startBeat || a.id.localeCompare(b.id));
}

function rippleDeleteTake(
  take: Take,
  start: number,
  end: number,
  spb: number,
  speed: number
): Take[] {
  const length = end - start;
  const cs = Math.max(0, take.startBeat);
  const ce = Math.max(cs + MIN_CLIP_BEATS, take.endBeat);
  if (ce <= start + 0.0001) return [take];
  if (cs >= end - 0.0001) {
    return [{ ...take, startBeat: cs - length, endBeat: ce - length }];
  }
  const out: Take[] = [];
  const rate = takePlaybackRate(take, speed);
  const leftEnd = Math.min(ce, start);
  const rightStart = Math.max(cs, end);
  if (leftEnd > cs + MIN_CLIP_BEATS) out.push({ ...take, startBeat: cs, endBeat: leftEnd });
  if (rightStart < ce - MIN_CLIP_BEATS) {
    out.push({
      ...take,
      id: splitTakeId(take),
      startBeat: Math.max(0, rightStart - length),
      endBeat: ce - length,
      offsetSec: Math.max(0, take.offsetSec + (rightStart - cs) * spb * rate),
    });
  }
  return out;
}

function rippleDeleteComp(
  segments: readonly CompSegment[],
  start: number,
  end: number
): CompSegment[] {
  const length = end - start;
  const out: CompSegment[] = [];
  for (const segment of segments) {
    const ss = Math.max(0, segment.startBeat);
    const se = Math.max(ss + MIN_CLIP_BEATS, segment.endBeat);
    if (se <= start + 0.0001) {
      out.push(segment);
    } else if (ss >= end - 0.0001) {
      out.push({ ...segment, startBeat: ss - length, endBeat: se - length });
    } else {
      if (ss < start - 0.0001) out.push({ ...segment, startBeat: ss, endBeat: start });
      if (se > end + 0.0001) {
        out.push({ ...segment, startBeat: Math.max(0, end - length), endBeat: se - length });
      }
    }
  }
  return out.sort((a, b) => a.startBeat - b.startBeat || a.id.localeCompare(b.id));
}

function pruneCrossfades(crossfades: readonly Crossfade[], clips: readonly SampleClip[]): Crossfade[] {
  const ids = new Set(clips.map((clip) => clip.id));
  return crossfades.filter((xfade) => ids.has(xfade.leftClipId) && ids.has(xfade.rightClipId));
}

/**
 * Applies ripple delete to one track (clips, take lanes, takes, comps and
 * crossfade records). Returns a new track object; untouched tracks can be
 * passed through unchanged.
 */
export function rippleDeleteTrackRange(
  track: DawTrack,
  startBeat: number,
  endBeat: number,
  opts: RippleOptions = {}
): DawTrack {
  const { start, end } = normalizeRange(startBeat, endBeat);
  if (!(end - start > 0.0001)) return track;
  const bpm = clamp(opts.bpm ?? 120, 20, 400);
  const speed = clamp(opts.playbackSpeed ?? 1, 0.25, 4);
  const spb = secondsPerBeat(bpm);
  const clips = rippleDeleteRange(track.clips || [], start, end, opts);
  const takeLanes = (track.takeLanes || []).map((lane): TakeLane => {
    const takes = lane.takes
      .flatMap((take) => rippleDeleteTake(take, start, end, spb, speed))
      .filter((take) => take.endBeat > take.startBeat + MIN_CLIP_BEATS);
    const comp = rippleDeleteComp(lane.comp, start, end);
    const activeTakeId = takes.some((take) => take.id === lane.activeTakeId)
      ? lane.activeTakeId
      : takes[0]?.id || null;
    return { ...lane, takes, comp, activeTakeId };
  });
  const crossfades = pruneCrossfades(track.crossfades || [], clips);
  return {
    ...track,
    clips,
    takeLanes: takeLanes.length > 0 ? takeLanes : undefined,
    // Explicitly overwrite the pruned list; spreading `track` first would
    // otherwise resurrect crossfades whose clips the ripple edit removed.
    crossfades: crossfades.length > 0 ? crossfades : undefined,
  };
}

/** Applies ripple delete across every track (used by the arrangement action). */
export function rippleDeleteAcrossTracks(
  tracks: readonly DawTrack[],
  startBeat: number,
  endBeat: number,
  opts: RippleOptions = {}
): DawTrack[] {
  return tracks.map((track) => rippleDeleteTrackRange(track, startBeat, endBeat, opts));
}

/** Opens a gap across every track. */
export function rippleInsertAcrossTracks(
  tracks: readonly DawTrack[],
  atBeat: number,
  lengthBeats: number,
  opts: RippleOptions = {}
): DawTrack[] {
  const at = Math.max(0, atBeat);
  const length = Math.max(0, lengthBeats);
  if (!(length > 0.0001)) return tracks.slice();
  const bpm = clamp(opts.bpm ?? 120, 20, 400);
  const speed = clamp(opts.playbackSpeed ?? 1, 0.25, 4);
  const spb = secondsPerBeat(bpm);
  return tracks.map((track) => {
    const clips = rippleInsertGap(track.clips || [], at, length, opts);
    const takeLanes = (track.takeLanes || []).map((lane): TakeLane => {
      const takes = lane.takes.flatMap((take): Take[] => {
        const cs = Math.max(0, take.startBeat);
        const ce = Math.max(cs + MIN_CLIP_BEATS, take.endBeat);
        if (ce <= at + 0.0001) return [take];
        if (cs >= at - 0.0001) {
          return [{ ...take, startBeat: cs + length, endBeat: ce + length }];
        }
        const rate = takePlaybackRate(take, speed);
        const out: Take[] = [];
        if (at > cs + MIN_CLIP_BEATS) out.push({ ...take, startBeat: cs, endBeat: at });
        if (ce > at + MIN_CLIP_BEATS) {
          out.push({
            ...take,
            id: splitTakeId(take),
            startBeat: at + length,
            endBeat: ce + length,
            offsetSec: Math.max(0, take.offsetSec + (at - cs) * spb * rate),
          });
        }
        return out;
      });
      const comp = lane.comp.flatMap((segment): CompSegment[] => {
        const ss = Math.max(0, segment.startBeat);
        const se = Math.max(ss + MIN_CLIP_BEATS, segment.endBeat);
        if (se <= at + 0.0001) return [segment];
        if (ss >= at - 0.0001) {
          return [{ ...segment, startBeat: ss + length, endBeat: se + length }];
        }
        const next: CompSegment[] = [];
        if (at > ss + MIN_CLIP_BEATS) next.push({ ...segment, startBeat: ss, endBeat: at });
        if (se > at + MIN_CLIP_BEATS) {
          next.push({ ...segment, startBeat: at + length, endBeat: se + length });
        }
        return next;
      });
      comp.sort((a, b) => a.startBeat - b.startBeat || a.id.localeCompare(b.id));
      return { ...lane, takes, comp };
    });
    return {
      ...track,
      clips,
      ...(takeLanes.length > 0 ? { takeLanes } : {}),
    };
  });
}
