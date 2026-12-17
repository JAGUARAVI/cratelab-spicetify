/**
 * Backward-compatible migration from single-pattern sessions to the pattern
 * library.
 *
 * Legacy sessions store one implicit pattern per track in `events`, `drumGrid`
 * and `synthSteps`. Migration snapshots that content into a named "Pattern 1"
 * and creates an arrangement clip that reproduces the old playback exactly:
 *
 *   sampler: one non-looping clip spanning the whole song (events are absolute)
 *   drums/synth: one looping clip spanning the song (legacy playback looped the
 *                whole-bar pattern for the entire arrangement)
 *
 * Original fields are left untouched, so an older CrateLab can still open the
 * session and manual conversion remains reversible. No content is discarded.
 */

import {
  DawTrack,
  LauncherScene,
  LauncherState,
  PatternClip,
  TimeSignature,
  TrackPattern,
} from "../types";
import { beatsPerBar, normalizeTimeSignature, stepsPerBar } from "../arrangement/meter";
import {
  createPattern,
  createScene,
  makePatternClip,
  normalizePatternClips,
  sanitizeScenes,
  sanitizeTrackPatternClips,
  sanitizeTrackPatterns,
  trackUsesPatterns,
} from "./model";

export const PATTERN_SCHEMA_VERSION = 5;

export interface LegacyPatternSessionLike {
  schemaVersion?: number;
  bars?: number;
  timeSignature?: TimeSignature;
  tracks?: unknown;
  launcher?: unknown;
  [key: string]: unknown;
}

export interface PatternMigrationOptions {
  /** Session length in beats; derived from bars/meter when omitted. */
  totalBeats?: number;
  /** Create a starter scene containing each migrated pattern. */
  createDefaultScene?: boolean;
}

export interface PatternMigrationResult {
  session: LegacyPatternSessionLike;
  tracks: DawTrack[];
  launcher: LauncherState;
  notes: string[];
  migrated: boolean;
  /** Number of tracks that received a migrated pattern library. */
  migratedTracks: number;
}

function totalBeatsFor(
  source: LegacyPatternSessionLike,
  opts: PatternMigrationOptions
): number {
  if (opts.totalBeats && Number.isFinite(opts.totalBeats) && opts.totalBeats > 0) {
    return opts.totalBeats;
  }
  const bars = Number(source.bars);
  const sig = normalizeTimeSignature(source.timeSignature);
  if (Number.isFinite(bars) && bars > 0) return bars * beatsPerBar(sig);
  return 16;
}

/**
 * Ensures one track has a valid pattern library. Existing libraries are
 * sanitized; legacy content is snapshotted into a pattern + clip.
 */
export function migrateTrackPatterns(
  track: DawTrack,
  totalBeats: number,
  opts: { beatsPerBar?: number; stepsPerBar?: number } = {}
): { track: DawTrack; changed: boolean; notes: string[] } {
  const notes: string[] = [];
  const beats = Math.max(1, totalBeats);
  const perBar = Math.max(1, opts.beatsPerBar ?? 4);
  const perBarSteps = Math.max(1, opts.stepsPerBar ?? perBar * 4);

  const patterns = sanitizeTrackPatterns(track.patterns, track.id, {
    beatsPerBar: perBar,
    stepsPerBar: perBarSteps,
  });
  let clips = sanitizeTrackPatternClips(track.patternClips, track.id, patterns);

  let nextPatterns = patterns;
  let changed = false;

  const hasLegacyContent = Boolean(
    (track.events && track.events.length > 0) ||
      (track.drumGrid && Object.values(track.drumGrid).some((lane) => lane?.some(Boolean))) ||
      (track.synthSteps && track.synthSteps.length > 0)
  );

  if (nextPatterns.length === 0) {
    const pattern = createPattern(track, {
      name: "Pattern 1",
      fromTrack: true,
      totalBeats: beats,
      beatsPerBar: perBar,
      stepsPerBar: perBarSteps,
      ...(track.type === "sampler"
        ? { lengthBeats: beats }
        : { lengthBeats: undefined }),
    });
    nextPatterns = [pattern];
    const clip = makePatternClip(track.id, pattern.id, 0, beats, {
      loop: track.type !== "sampler",
      gain: 1,
      velocityScale: 1,
      transposeSemitones: 0,
      name: pattern.name,
      color: pattern.color,
    });
    clips = [clip];
    changed = true;
    notes.push(
      `Track '${track.name}': created "${pattern.name}" from ${hasLegacyContent ? "existing" : "empty"} ${
        track.type
      } content`
    );
  } else {
    // A library that exists without an arrangement clip is intentionally a
    // library: the legacy timeline continues to play until the user explicitly
    // converts the track. Migration only fills the arrangement for tracks that
    // had no pattern library at all (pre-pattern sessions).
  }

  const activePatternId =
    typeof track.activePatternId === "string" &&
    nextPatterns.some((pattern) => pattern.id === track.activePatternId)
      ? track.activePatternId
      : nextPatterns[0]?.id;

  const normalizedClips = normalizePatternClips(clips);
  const nextTrack: DawTrack = {
    ...track,
    patterns: nextPatterns,
    patternClips: normalizedClips,
    ...(activePatternId ? { activePatternId } : {}),
  };
  const clipSignature = (list: PatternClip[] | undefined) =>
    (list || [])
      .map(
        (clip) =>
          `${clip.id}:${clip.patternId}:${clip.startBeat}:${clip.endBeat}:${clip.loop ? 1 : 0}`
      )
      .join("|");
  if (
    nextPatterns.length !== patterns.length ||
    clipSignature(normalizedClips) !== clipSignature(track.patternClips) ||
    activePatternId !== track.activePatternId
  ) {
    changed = true;
  }
  return { track: nextTrack, changed, notes };
}

/**
 * Migrates a whole session. The function is pure and safe to call on every
 * load; already-migrated sessions are sanitized rather than rewritten.
 */
export function migratePatternSession(
  input: unknown,
  opts: PatternMigrationOptions = {}
): PatternMigrationResult {
  const notes: string[] = [];
  const source =
    input && typeof input === "object"
      ? ({ ...(input as LegacyPatternSessionLike) } as LegacyPatternSessionLike)
      : ({} as LegacyPatternSessionLike);
  const sig = normalizeTimeSignature(source.timeSignature);
  const perBar = beatsPerBar(sig);
  const perBarSteps = stepsPerBar(sig);
  const totalBeats = totalBeatsFor(source, opts);
  const rawTracks = Array.isArray(source.tracks) ? (source.tracks as DawTrack[]) : [];
  let migratedTracks = 0;

  const tracks = rawTracks.map((track) => {
    if (!track || typeof track !== "object" || typeof track.id !== "string") {
      notes.push("Dropped a malformed track without an id");
      return track;
    }
    const result = migrateTrackPatterns(track, totalBeats, {
      beatsPerBar: perBar,
      stepsPerBar: perBarSteps,
    });
    notes.push(...result.notes);
    if (result.changed) migratedTracks++;
    return result.track;
  });

  const patternIdsByTrack = new Map<string, Set<string>>();
  for (const track of tracks) {
    if (!track?.id) continue;
    patternIdsByTrack.set(
      track.id,
      new Set((track.patterns || []).map((pattern) => pattern.id))
    );
  }

  const validTracks = tracks.filter(
    (track): track is DawTrack => Boolean(track && typeof track === "object" && track.id)
  );
  let scenes = sanitizeScenes(
    (source.launcher && typeof source.launcher === "object"
      ? (source.launcher as Record<string, unknown>).scenes
      : undefined) || (source as Record<string, unknown>).scenes,
    validTracks,
    patternIdsByTrack
  );
  if (
    scenes.length === 0 &&
    opts.createDefaultScene !== false &&
    validTracks.some((track) => track.patterns && track.patterns.length > 0)
  ) {
    const scene = createScene("Scene 1", validTracks, 0);
    for (const track of validTracks) {
      const first = track.patterns?.[0];
      if (first) scene.slots[track.id] = { patternId: first.id };
    }
    scenes = [scene];
    notes.push("Created a starter launcher scene from each track's first pattern");
  }

  const rawLauncher =
    source.launcher && typeof source.launcher === "object"
      ? (source.launcher as Record<string, unknown>)
      : {};
  const launcher: LauncherState = {
    scenes,
    quantizeBeats:
      typeof rawLauncher.quantizeBeats === "number" &&
      Number.isFinite(rawLauncher.quantizeBeats)
        ? Math.max(0.25, Math.min(32, Math.round(rawLauncher.quantizeBeats * 4) / 4))
        : 4,
    performanceMode: Boolean(rawLauncher.performanceMode),
  };

  const prevVersion = typeof source.schemaVersion === "number" ? source.schemaVersion : 0;
  const session: LegacyPatternSessionLike = {
    ...source,
    tracks,
    launcher,
    schemaVersion: Math.max(prevVersion, PATTERN_SCHEMA_VERSION),
  };

  return {
    session,
    tracks,
    launcher,
    notes,
    migrated:
      prevVersion < PATTERN_SCHEMA_VERSION ||
      migratedTracks > 0 ||
      scenes.length > 0,
    migratedTracks,
  };
}

/** True when a track has an explicit pattern arrangement (not legacy fields). */
export function sessionUsesPatternArrangement(tracks: DawTrack[]): boolean {
  return (tracks || []).some(trackUsesPatterns);
}

/** Exported for tests / UI copy. */
export function describePatternMigration(result: PatternMigrationResult): string {
  if (!result.migrated) return "Pattern library already up to date.";
  const parts = [`Migrated ${result.migratedTracks} track(s) to named patterns`];
  if (result.notes.length > 0) parts.push(result.notes[0]);
  return parts.join(" · ");
}

export type { LauncherScene, PatternClip, TrackPattern };
