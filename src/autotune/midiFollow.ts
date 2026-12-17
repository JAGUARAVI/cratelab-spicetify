/**
 * MIDI-follow target bus for the live Auto-Tune node.
 *
 * The piano roll / sampler panel publishes the *actual* notes the performer
 * wants the live node to follow. The node (or the transport that feeds it)
 * can read the bus without subscribing to React state:
 *
 *   const target = autotuneMidiFollowTargetAtBeat(currentBeat);
 *   const glide  = autotuneMidiFollowTransitionAtBeat(currentBeat, bpm, transitionMs);
 *
 * The store is intentionally small and dependency-free: no DOM, no audio
 * context, no timers. UI owners identify themselves so unmounting one panel
 * cannot clear another track's follow target.
 */

import type { DawTrack, DawTrackType } from "../types";
import type { ScaleId } from "../arrangement/scales";
import type { AutotuneMode } from "./types";
import {
  AutotuneTargetNote,
  buildTargetTimelineFromSamplerEvents,
  buildTargetTimelineFromSynthSteps,
  normalizeTargetNotes,
  targetMidiAtBeat,
  targetTransitionAtBeat,
  TargetTransition,
} from "./midi";

export type AutotuneMidiFollowSource = "track" | "selection";

export interface AutotuneMidiFollowConfig {
  /** Stable id for the UI surface that owns the target (e.g. `pianoroll:t1`). */
  owner: string;
  enabled: boolean;
  source: AutotuneMidiFollowSource;
  trackId: string;
  trackType: DawTrackType;
  key: number;
  scale: ScaleId;
  mode: AutotuneMode;
  transitionMs: number;
  /** Real notes from the clip/track. Empty means "no target", never a guess. */
  notes: AutotuneTargetNote[];
}

export interface AutotuneMidiFollowSnapshot extends AutotuneMidiFollowConfig {
  /** Monotonic revision so consumers can cheaply detect changes. */
  revision: number;
  /** Effective state after empty-note filtering. */
  active: boolean;
}

const EMPTY_SNAPSHOT: AutotuneMidiFollowSnapshot = {
  owner: "",
  enabled: false,
  source: "track",
  trackId: "",
  trackType: "synth",
  key: 0,
  scale: "chromatic",
  mode: "chromatic",
  transitionMs: 0,
  notes: [],
  revision: 0,
  active: false,
};

let snapshot: AutotuneMidiFollowSnapshot = EMPTY_SNAPSHOT;
let revision = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function publish(next: AutotuneMidiFollowSnapshot): void {
  snapshot = next;
  emit();
}

export const autotuneMidiFollowStore = {
  getSnapshot(): AutotuneMidiFollowSnapshot {
    return snapshot;
  },
  /** SSR reads the current value so render smoke tests stay deterministic. */
  getServerSnapshot(): AutotuneMidiFollowSnapshot {
    return snapshot;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  set(config: AutotuneMidiFollowConfig): AutotuneMidiFollowSnapshot {
    const notes = normalizeTargetNotes(config.notes || [], config.transitionMs);
    revision += 1;
    const next: AutotuneMidiFollowSnapshot = {
      owner: String(config.owner || "default"),
      enabled: Boolean(config.enabled),
      source: config.source === "selection" ? "selection" : "track",
      trackId: String(config.trackId || ""),
      trackType: config.trackType,
      key: ((Math.round(Number.isFinite(config.key) ? config.key : 0) % 12) + 12) % 12,
      scale: config.scale,
      mode: config.mode === "chromatic" ? "chromatic" : "scale",
      transitionMs: Math.max(0, Math.min(250, Number(config.transitionMs) || 0)),
      notes,
      revision,
      active: Boolean(config.enabled) && notes.length > 0,
    };
    publish(next);
    return next;
  },
  /** Clear only when the caller still owns the bus (or no owner is supplied). */
  clear(owner?: string): void {
    if (owner && snapshot.owner !== owner) return;
    if (!snapshot.active && snapshot.notes.length === 0 && snapshot.revision === 0) return;
    revision += 1;
    publish({ ...EMPTY_SNAPSHOT, revision });
  },
  /** Test helper: force-reset regardless of owner. */
  reset(): void {
    revision += 1;
    publish({ ...EMPTY_SNAPSHOT, revision });
  },
};

/**
 * Build follow notes from a track, optionally restricted to a selection. This
 * never fabricates notes: empty tracks/selections produce an empty list.
 */
export function buildMidiFollowNotes(
  track: Pick<DawTrack, "id" | "type" | "synthSteps" | "events"> | null | undefined,
  options: {
    source?: AutotuneMidiFollowSource;
    transitionMs?: number;
    /** Synth step keys (`step:midi`) when source is "selection". */
    selectedSynthKeys?: ReadonlySet<string>;
    /** Sampler event ids when source is "selection". */
    selectedEventIds?: ReadonlySet<string>;
  } = {}
): AutotuneTargetNote[] {
  if (!track) return [];
  const transitionMs = options.transitionMs;
  const source = options.source ?? "track";
  if (track.type === "synth") {
    const notes = track.synthSteps || [];
    const filtered =
      source === "selection" && options.selectedSynthKeys
        ? notes.filter((note) => options.selectedSynthKeys!.has(`${note.step}:${note.midi}`))
        : source === "selection"
          ? []
          : notes;
    return buildTargetTimelineFromSynthSteps(filtered, { transitionMs });
  }
  if (track.type === "sampler") {
    const events = track.events || [];
    const filtered =
      source === "selection" && options.selectedEventIds
        ? events.filter((event) => options.selectedEventIds!.has(event.id))
        : source === "selection"
          ? []
          : events;
    return buildTargetTimelineFromSamplerEvents(filtered, { transitionMs });
  }
  return [];
}

/** Publish a target from a track and selection in one call. */
export function setAutotuneMidiFollowFromTrack(
  track: Pick<DawTrack, "id" | "type" | "synthSteps" | "events"> | null | undefined,
  config: {
    owner: string;
    enabled: boolean;
    source: AutotuneMidiFollowSource;
    key: number;
    scale: ScaleId;
    mode: AutotuneMode;
    transitionMs: number;
    selectedSynthKeys?: ReadonlySet<string>;
    selectedEventIds?: ReadonlySet<string>;
  }
): AutotuneMidiFollowSnapshot {
  const notes = buildMidiFollowNotes(track, {
    source: config.source,
    transitionMs: config.transitionMs,
    selectedSynthKeys: config.selectedSynthKeys,
    selectedEventIds: config.selectedEventIds,
  });
  return autotuneMidiFollowStore.set({
    owner: config.owner,
    enabled: config.enabled,
    source: config.source,
    trackId: track?.id || "",
    trackType: track?.type || "synth",
    key: config.key,
    scale: config.scale,
    mode: config.mode,
    transitionMs: config.transitionMs,
    notes,
  });
}

export function clearAutotuneMidiFollow(owner?: string): void {
  autotuneMidiFollowStore.clear(owner);
}

export function resetAutotuneMidiFollow(): void {
  autotuneMidiFollowStore.reset();
}

export function autotuneMidiFollowTargetAtBeat(beat: number): number | null {
  if (!snapshot.active) return null;
  return targetMidiAtBeat(snapshot.notes, beat);
}

export function autotuneMidiFollowTransitionAtBeat(
  beat: number,
  bpm: number,
  fallbackTransitionMs?: number
): TargetTransition | null {
  if (!snapshot.active) return null;
  return targetTransitionAtBeat(
    snapshot.notes,
    beat,
    bpm,
    fallbackTransitionMs ?? snapshot.transitionMs
  );
}
