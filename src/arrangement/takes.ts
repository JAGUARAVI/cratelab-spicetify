/**
 * Take lanes, comping and clip crossfades.
 *
 * Everything in this module is pure (no Web Audio, no React) so the live
 * scheduler, the offline bounce, the UI and the Node tests all resolve a comp
 * and its crossfades through exactly the same code. That is what keeps what you
 * hear identical to what is exported.
 *
 * Model at a glance:
 *   - A `TakeLane` owns `Take`s (recorded/imported audio on the beat timeline)
 *     and a `comp` list of `CompSegment`s selecting which take sounds over a
 *     beat range.
 *   - `resolveTakeLaneClips` turns the selection into ordinary `SampleClip`s.
 *   - `effectiveClips(track)` returns the track's own clips plus every comped
 *     take clip, with explicit/overlap crossfades applied.
 *
 * The arrangement keeps beats, the audio source keeps seconds. Comp clips
 * convert between them with the project tempo and take rate, so a BPM change or
 * varispeed pass re-resolves correctly without ever mutating stored audio.
 */

import {
  clamp,
  MIN_CLIP_BEATS,
  SampleClip,
  makeSampleClip,
  secondsPerBeat,
} from "../samples/clipModel";
import type {
  CompSegment,
  Crossfade,
  DawTrack,
  Take,
  TakeLane,
  TrackFolder,
} from "../types";

let idCounter = 0;
function makeId(prefix: string): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

export function makeTakeLaneId(): string {
  return makeId("lane");
}

export function makeTakeId(): string {
  return makeId("take");
}

export function makeCompSegmentId(): string {
  return makeId("comp");
}

export function makeCrossfadeId(): string {
  return makeId("xfade");
}

export function makeFolderId(): string {
  return makeId("folder");
}

/** Playback rate multiplier of a take (pitch only; varispeed is applied later). */
export function takeRate(take: Pick<Take, "pitchSemitones">): number {
  const semis = clamp(take.pitchSemitones ?? 0, -48, 48);
  return Math.pow(2, semis / 12);
}

/** True when a lane has any comp selection (otherwise the active take plays). */
export function hasComp(lane: Pick<TakeLane, "comp">): boolean {
  return Array.isArray(lane.comp) && lane.comp.length > 0;
}

/** Stable clip id for a comp segment so live voices and offline bounces agree. */
export function compClipId(laneId: string, segmentId: string): string {
  return `comp-${laneId}-${segmentId}`;
}

export function sanitizeTake(raw: unknown, fallbackLaneId: string): Take | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const assetId = typeof r.assetId === "string" ? r.assetId.trim() : "";
  if (!assetId) return null;
  const laneId = typeof r.laneId === "string" && r.laneId ? r.laneId : fallbackLaneId;
  const startBeat = Math.max(0, Number(r.startBeat ?? 0) || 0);
  const endBeat = Math.max(
    startBeat + MIN_CLIP_BEATS,
    Number(r.endBeat ?? startBeat + 1) || startBeat + 1
  );
  const source =
    r.source === "recorded" || r.source === "imported" || r.source === "captured"
      ? r.source
      : undefined;
  return {
    id: typeof r.id === "string" && r.id ? r.id : makeTakeId(),
    laneId,
    assetId,
    name: typeof r.name === "string" ? r.name : undefined,
    startBeat,
    endBeat,
    offsetSec: Math.max(0, Number(r.offsetSec ?? 0) || 0),
    gain: clamp(Number(r.gain ?? 1) || 0, 0, 2),
    pitchSemitones:
      r.pitchSemitones === undefined || r.pitchSemitones === null
        ? undefined
        : clamp(Number(r.pitchSemitones) || 0, -48, 48),
    reverse: Boolean(r.reverse),
    ...(source ? { source } : {}),
    recordedAt:
      typeof r.recordedAt === "number" && Number.isFinite(r.recordedAt)
        ? r.recordedAt
        : undefined,
  };
}

export function sanitizeCompSegment(
  raw: unknown,
  takeIds: ReadonlySet<string>
): CompSegment | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const takeId = typeof r.takeId === "string" ? r.takeId : "";
  if (!takeId || !takeIds.has(takeId)) return null;
  const startBeat = Math.max(0, Number(r.startBeat ?? 0) || 0);
  const endBeat = Math.max(
    startBeat + MIN_CLIP_BEATS,
    Number(r.endBeat ?? startBeat + 1) || startBeat + 1
  );
  return {
    id: typeof r.id === "string" && r.id ? r.id : makeCompSegmentId(),
    takeId,
    startBeat,
    endBeat,
    crossfadeSec:
      r.crossfadeSec === undefined || r.crossfadeSec === null
        ? undefined
        : clamp(Number(r.crossfadeSec) || 0, 0, 10),
    gain:
      r.gain === undefined || r.gain === null ? undefined : clamp(Number(r.gain) || 0, 0, 2),
  };
}

export function sanitizeTakeLane(raw: unknown, fallbackTrackId: string): TakeLane | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const trackId = typeof r.trackId === "string" && r.trackId ? r.trackId : fallbackTrackId;
  if (!trackId) return null;
  const laneId =
    typeof r.id === "string" && r.id ? r.id : `lane-${Date.now().toString(36)}-${idCounter++}`;
  const takes = (Array.isArray(r.takes) ? r.takes : [])
    .map((take) => sanitizeTake(take, laneId))
    .filter((take): take is Take => take !== null)
    .map((take) => ({ ...take, laneId }));
  const takeIds = new Set(takes.map((t) => t.id));
  const comp = (Array.isArray(r.comp) ? r.comp : [])
    .map((segment) => sanitizeCompSegment(segment, takeIds))
    .filter((segment): segment is CompSegment => segment !== null)
    .sort((a, b) => a.startBeat - b.startBeat || a.id.localeCompare(b.id));
  const requestedActive = typeof r.activeTakeId === "string" ? r.activeTakeId : "";
  const activeTakeId = takeIds.has(requestedActive)
    ? requestedActive
    : takes[0]?.id || null;
  return {
    id: laneId,
    trackId,
    name: typeof r.name === "string" && r.name.trim() ? r.name : "Take Lane",
    color: typeof r.color === "string" ? r.color : undefined,
    activeTakeId,
    takes,
    comp,
    muted: Boolean(r.muted),
    crossfadeSec:
      r.crossfadeSec === undefined || r.crossfadeSec === null
        ? undefined
        : clamp(Number(r.crossfadeSec) || 0, 0, 10),
  };
}

export function sanitizeTrackTakeLanes(raw: unknown, trackId: string): TakeLane[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const lanes = raw
    .map((lane) => sanitizeTakeLane(lane, trackId))
    .filter((lane): lane is TakeLane => lane !== null)
    .map((lane) => ({ ...lane, trackId }));
  return lanes.length > 0 ? lanes : undefined;
}

export function sanitizeCrossfade(raw: unknown, trackId: string): Crossfade | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const leftClipId = typeof r.leftClipId === "string" ? r.leftClipId : "";
  const rightClipId = typeof r.rightClipId === "string" ? r.rightClipId : "";
  if (!leftClipId || !rightClipId || leftClipId === rightClipId) return null;
  const curve =
    r.curve === "linear" || r.curve === "sCurve" || r.curve === "equalPower"
      ? r.curve
      : "equalPower";
  return {
    id: typeof r.id === "string" && r.id ? r.id : makeCrossfadeId(),
    trackId: typeof r.trackId === "string" && r.trackId ? r.trackId : trackId,
    leftClipId,
    rightClipId,
    lengthBeats: clamp(Number(r.lengthBeats ?? 0) || 0, 0, 1024),
    curve,
  };
}

export function sanitizeTrackCrossfades(raw: unknown, trackId: string): Crossfade[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const list = raw
    .map((crossfade) => sanitizeCrossfade(crossfade, trackId))
    .filter((crossfade): crossfade is Crossfade => crossfade !== null)
    .map((crossfade) => ({ ...crossfade, trackId }));
  return list.length > 0 ? list : undefined;
}

const FOLDER_COLORS = ["#38bdf8", "#f472b6", "#a78bfa", "#fbbf24", "#34d399"];

export function sanitizeTrackFolder(raw: unknown): TrackFolder | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" && r.id ? r.id : "";
  if (!id) return null;
  return {
    id,
    name: typeof r.name === "string" && r.name.trim() ? r.name : "Folder",
    color:
      typeof r.color === "string" && /^#[0-9a-f]{3,8}$/i.test(r.color)
        ? r.color
        : FOLDER_COLORS[id.length % FOLDER_COLORS.length],
    collapsed: Boolean(r.collapsed),
    muted: Boolean(r.muted),
    solo: Boolean(r.solo),
    parentId: typeof r.parentId === "string" && r.parentId ? r.parentId : null,
  };
}

/** Normalizes folders, drops cycles and dangling parent references. */
export function sanitizeTrackFolders(raw: unknown): TrackFolder[] {
  if (!Array.isArray(raw)) return [];
  const folders = raw
    .map((folder) => sanitizeTrackFolder(folder))
    .filter((folder): folder is TrackFolder => folder !== null);
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  for (const folder of byId.values()) {
    if (!folder.parentId || !byId.has(folder.parentId)) {
      folder.parentId = null;
      continue;
    }
    // Walk up; a cycle is broken at the first repeated id.
    const seen = new Set<string>([folder.id]);
    let parent = byId.get(folder.parentId);
    while (parent) {
      if (seen.has(parent.id)) {
        folder.parentId = null;
        break;
      }
      seen.add(parent.id);
      parent = parent.parentId ? byId.get(parent.parentId) : undefined;
    }
  }
  return folders;
}

/** Ancestor chain, nearest parent first. Cycle-safe. */
export function folderChain(folderId: string | null | undefined, folders: TrackFolder[]): TrackFolder[] {
  if (!folderId) return [];
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const chain: TrackFolder[] = [];
  const seen = new Set<string>();
  let current = byId.get(folderId);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    chain.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return chain;
}

/** True when the track or any ancestor folder is muted. */
export function isTrackEffectivelyMuted(track: DawTrack, folders: TrackFolder[]): boolean {
  if (track.muted) return true;
  return folderChain(track.folderId, folders).some((folder) => folder.muted);
}

/** True when the track or any ancestor folder is soloed. */
export function isTrackEffectivelySolo(track: DawTrack, folders: TrackFolder[]): boolean {
  if (track.solo) return true;
  return folderChain(track.folderId, folders).some((folder) => folder.solo);
}

/** Mute/solo propagation used by live playback, bounces and the UI meters. */
export function getAudibleTracks(tracks: DawTrack[], folders: TrackFolder[] = []): DawTrack[] {
  const hasSolo = tracks.some((track) => track.solo) || folders.some((folder) => folder.solo);
  return tracks.filter((track) =>
    hasSolo ? isTrackEffectivelySolo(track, folders) : !isTrackEffectivelyMuted(track, folders)
  );
}

/** True when a folder (or an ancestor) is collapsed. */
export function isFolderCollapsed(folderId: string | null | undefined, folders: TrackFolder[]): boolean {
  return folderChain(folderId, folders).some((folder) => folder.collapsed);
}

// ---------------------------------------------------------------------------
// Comp resolution
// ---------------------------------------------------------------------------

interface ResolvedCompClip {
  clip: SampleClip;
  segment: CompSegment;
  take: Take;
}

/**
 * Resolves a take lane into ordinary clips.
 *
 * With no comp the active take plays whole. With a comp, each segment is
 * clamped to its take's source bounds, merged when two adjacent segments use
 * the same take, and crossfaded at the boundary by extending both sides into
 * their source tails (a true equal-power overlap, not a zero-sum butt join).
 */
export function resolveTakeLaneClips(
  lane: TakeLane,
  trackId: string,
  bpm: number,
  playbackSpeed = 1
): SampleClip[] {
  if (!lane || lane.muted) return [];
  const takes = new Map(lane.takes.map((take) => [take.id, take]));
  const spb = secondsPerBeat(bpm);
  const speed = clamp(playbackSpeed || 1, 0.25, 4);

  const buildClip = (take: Take, startBeat: number, endBeat: number, segment?: CompSegment): SampleClip => {
    const rate = takeRate(take) * speed;
    const start = Math.max(take.startBeat, startBeat);
    const end = Math.min(take.endBeat, endBeat);
    const offsetSec = Math.max(0, take.offsetSec + (start - take.startBeat) * spb * rate);
    return makeSampleClip({
      id: segment ? compClipId(lane.id, segment.id) : `take-${lane.id}-${take.id}`,
      trackId,
      assetId: take.assetId,
      startBeat: start,
      endBeat: Math.max(start + MIN_CLIP_BEATS, end),
      offsetSec,
      gain: clamp(take.gain ?? 1, 0, 2) * clamp(segment?.gain ?? 1, 0, 2),
      fadeInSec: 0,
      fadeOutSec: 0,
      pitchSemitones: take.pitchSemitones,
      reverse: take.reverse,
      name: take.name || lane.name,
      color: lane.color,
    });
  };

  const rawSegments = lane.comp
    .filter((segment) => segment && takes.has(segment.takeId))
    .map((segment) => ({
      ...segment,
      startBeat: Math.max(0, segment.startBeat),
      endBeat: Math.max(segment.startBeat + MIN_CLIP_BEATS, segment.endBeat),
    }))
    .sort((a, b) => a.startBeat - b.startBeat || a.id.localeCompare(b.id));

  if (rawSegments.length === 0) {
    const take =
      takes.get(lane.activeTakeId || "") || lane.takes[0];
    if (!take) return [];
    const clip = buildClip(take, take.startBeat, take.endBeat);
    return [clip];
  }

  // Merge touching segments that select the same take (e.g. a painted comp).
  const merged: CompSegment[] = [];
  for (const segment of rawSegments) {
    const last = merged[merged.length - 1];
    if (last && last.takeId === segment.takeId && segment.startBeat <= last.endBeat + 0.0001) {
      last.endBeat = Math.max(last.endBeat, segment.endBeat);
      last.crossfadeSec = segment.crossfadeSec ?? last.crossfadeSec;
      continue;
    }
    merged.push({ ...segment });
  }

  const resolved: ResolvedCompClip[] = [];
  for (const segment of merged) {
    const take = takes.get(segment.takeId);
    if (!take) continue;
    const start = Math.max(segment.startBeat, take.startBeat);
    const end = Math.min(segment.endBeat, take.endBeat);
    if (end - start < MIN_CLIP_BEATS) continue;
    resolved.push({ clip: buildClip(take, start, end, segment), segment, take });
  }

  // Equal-power crossfades centred on the boundary. Both clips are extended
  // into their own source tails so the overlap carries real audio.
  for (let i = 0; i + 1 < resolved.length; i++) {
    const left = resolved[i];
    const right = resolved[i + 1];
    const requested = left.segment.crossfadeSec ?? lane.crossfadeSec ?? 0;
    if (!(requested > 0.0005)) continue;
    if (Math.abs(left.clip.endBeat - right.clip.startBeat) > 0.01) continue;
    const halfBeats = requested / spb / 2;
    const leftRoom = Math.max(0, left.take.endBeat - left.clip.endBeat);
    const rightRoom = Math.max(0, right.clip.startBeat - right.take.startBeat);
    const extend = Math.min(halfBeats, leftRoom, rightRoom);
    if (!(extend > 0.0001)) continue;
    left.clip.endBeat += extend;
    right.clip.startBeat = Math.max(right.take.startBeat, right.clip.startBeat - extend);
    const rightRate = takeRate(right.take) * speed;
    right.clip.offsetSec = Math.max(0, right.clip.offsetSec - extend * spb * rightRate);
    const fadeSec = Math.min(
      extend * 2 * spb,
      (left.clip.endBeat - left.clip.startBeat) * spb,
      (right.clip.endBeat - right.clip.startBeat) * spb
    );
    left.clip.fadeOutSec = fadeSec;
    right.clip.fadeInSec = fadeSec;
    left.clip.fadeCurve = "equalPower";
    right.clip.fadeCurve = "equalPower";
  }

  return resolved.map((entry) => entry.clip);
}

// ---------------------------------------------------------------------------
// Crossfades
// ---------------------------------------------------------------------------

export interface ResolvedCrossfade {
  id?: string;
  leftClipId: string;
  rightClipId: string;
  /** Beat where the incoming clip starts (crossfade begins here). */
  startBeat: number;
  /** Beat where the crossfade ends. */
  endBeat: number;
  lengthBeats: number;
  curve: Crossfade["curve"];
  /** True when a stored Crossfade record supplied the length/curve. */
  explicit: boolean;
}

/**
 * Finds crossfades between adjacent clips. An explicit record overrides the
 * curve and can shorten (never lengthen) the crossfade; the overlap is the hard
 * upper bound because there is no audio past a clip's own edges.
 */
export function detectCrossfades(
  clips: readonly SampleClip[],
  crossfades: readonly Crossfade[] = []
): ResolvedCrossfade[] {
  const sorted = clips
    .filter((clip) => clip.endBeat > clip.startBeat)
    .slice()
    .sort((a, b) => a.startBeat - b.startBeat || a.id.localeCompare(b.id));
  const byPair = new Map(crossfades.map((xfade) => [`${xfade.leftClipId}>${xfade.rightClipId}`, xfade]));
  const out: ResolvedCrossfade[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const left = sorted[i];
    const right = sorted[i + 1];
    const overlap = Math.min(left.endBeat, right.endBeat) - Math.max(left.startBeat, right.startBeat);
    if (!(overlap > 0.0001)) continue;
    const explicit = byPair.get(`${left.id}>${right.id}`);
    const lengthBeats = explicit
      ? clamp(explicit.lengthBeats, 0, overlap)
      : overlap;
    if (!(lengthBeats > 0.0001)) continue;
    out.push({
      id: explicit?.id,
      leftClipId: left.id,
      rightClipId: right.id,
      startBeat: right.startBeat,
      endBeat: right.startBeat + lengthBeats,
      lengthBeats,
      curve: explicit?.curve || "equalPower",
      explicit: Boolean(explicit),
    });
  }
  return out;
}

/** Applies overlap crossfades to clips (returns copies when anything changes). */
export function applyCrossfades(
  clips: readonly SampleClip[],
  crossfades: readonly Crossfade[],
  bpm: number
): SampleClip[] {
  const resolved = detectCrossfades(clips, crossfades);
  if (resolved.length === 0) {
    return clips.slice().sort((a, b) => a.startBeat - b.startBeat || a.id.localeCompare(b.id));
  }
  const spb = secondsPerBeat(bpm);
  const patched = new Map<string, SampleClip>();
  for (const xfade of resolved) {
    const left = patched.get(xfade.leftClipId) || clips.find((clip) => clip.id === xfade.leftClipId);
    const right = patched.get(xfade.rightClipId) || clips.find((clip) => clip.id === xfade.rightClipId);
    if (!left || !right) continue;
    const fadeOutSec = Math.min(
      xfade.lengthBeats * spb,
      Math.max(0, (left.endBeat - left.startBeat) * spb)
    );
    const fadeInSec = Math.min(
      xfade.lengthBeats * spb,
      Math.max(0, (right.endBeat - right.startBeat) * spb)
    );
    patched.set(left.id, {
      ...left,
      fadeOutSec: Math.max(fadeOutSec, left.fadeOutSec),
      fadeCurve: xfade.curve,
    });
    patched.set(right.id, {
      ...right,
      fadeInSec: Math.max(fadeInSec, right.fadeInSec),
      fadeCurve: xfade.curve,
    });
  }
  return clips.map((clip) => patched.get(clip.id) || clip).sort((a, b) => a.startBeat - b.startBeat);
}

// ---------------------------------------------------------------------------
// Effective arrangement clips (track clips + comps + crossfades)
// ---------------------------------------------------------------------------

const effectiveCache = new WeakMap<DawTrack, Map<string, SampleClip[]>>();

function cacheKey(bpm: number, playbackSpeed: number): string {
  return `${Number(bpm).toFixed(3)}|${Number(playbackSpeed).toFixed(3)}`;
}

/**
 * The clips a track actually plays: its own clip list, every unmuted take lane
 * comp, and crossfades. Cached per immutable track object so the 20 ms live
 * scheduler does not re-resolve comps on every tick.
 */
export function effectiveClips(
  track: DawTrack,
  bpm = 120,
  playbackSpeed = 1
): SampleClip[] {
  const own = track.clips || [];
  const lanes = track.takeLanes || [];
  const crossfades = track.crossfades || [];
  if (lanes.length === 0 && crossfades.length === 0) return own;
  const key = cacheKey(bpm, playbackSpeed);
  let perTrack = effectiveCache.get(track);
  if (!perTrack) {
    perTrack = new Map();
    effectiveCache.set(track, perTrack);
  }
  const cached = perTrack.get(key);
  if (cached) return cached;

  let clips: SampleClip[] = own.slice();
  for (const lane of lanes) {
    clips.push(...resolveTakeLaneClips(lane, track.id, bpm, playbackSpeed));
  }
  clips = applyCrossfades(clips, crossfades, bpm);
  perTrack.set(key, clips);
  // Bound variants: tempo automation can visit many BPMs over a session.
  while (perTrack.size > 8) {
    const oldest = perTrack.keys().next().value;
    if (oldest === undefined) break;
    perTrack.delete(oldest);
  }
  return clips;
}

/** Asset ids referenced by a track's clips *and* its takes. */
export function referencedTrackAssetIds(track: DawTrack): Set<string> {
  const ids = new Set<string>();
  if (track.assetId) ids.add(track.assetId);
  for (const clip of track.clips || []) ids.add(clip.assetId);
  for (const lane of track.takeLanes || []) {
    for (const take of lane.takes) ids.add(take.assetId);
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Comp editing helpers
// ---------------------------------------------------------------------------

/**
 * Paints `[startBeat, endBeat)` from `takeId` into the comp, trimming or
 * splitting whatever selection was there. This is the pure operation behind
 * drag-to-comp in the UI, so tests can cover overlapping comp edits.
 */
export function applyCompRange(
  lane: TakeLane,
  takeId: string,
  startBeat: number,
  endBeat: number,
  crossfadeSec?: number
): TakeLane {
  const start = Math.max(0, Math.min(startBeat, endBeat));
  const end = Math.max(start + MIN_CLIP_BEATS, Math.max(startBeat, endBeat));
  if (!lane.takes.some((take) => take.id === takeId)) return lane;
  const next: CompSegment[] = [];
  for (const segment of lane.comp) {
    const segmentStart = Math.max(0, segment.startBeat);
    const segmentEnd = Math.max(segmentStart + MIN_CLIP_BEATS, segment.endBeat);
    // No intersection: keep untouched.
    if (segmentEnd <= start + 1e-6 || segmentStart >= end - 1e-6) {
      next.push({ ...segment });
      continue;
    }
    // Existing piece left of the new range survives.
    if (segmentStart < start - 1e-6) {
      next.push({ ...segment, endBeat: start });
    }
    // Existing piece right of the new range survives.
    if (segmentEnd > end + 1e-6) {
      next.push({ ...segment, startBeat: end });
    }
  }
  next.push({
    id: makeCompSegmentId(),
    takeId,
    startBeat: start,
    endBeat: end,
    crossfadeSec:
      crossfadeSec === undefined ? lane.crossfadeSec : clamp(crossfadeSec, 0, 10),
  });
  next.sort((a, b) => a.startBeat - b.startBeat || a.id.localeCompare(b.id));
  return { ...lane, comp: next };
}

export function clearComp(lane: TakeLane): TakeLane {
  return { ...lane, comp: [] };
}

export function setActiveTake(lane: TakeLane, takeId: string): TakeLane {
  if (!lane.takes.some((take) => take.id === takeId)) return lane;
  return { ...lane, activeTakeId: takeId, comp: [] };
}

/** Removes a take and every comp segment that referenced it. */
export function removeTakeFromLane(lane: TakeLane, takeId: string): TakeLane | null {
  const takes = lane.takes.filter((take) => take.id !== takeId);
  if (takes.length === 0) return null;
  const activeTakeId =
    lane.activeTakeId === takeId ? takes[0].id : lane.activeTakeId || takes[0].id;
  return {
    ...lane,
    takes,
    comp: lane.comp.filter((segment) => segment.takeId !== takeId),
    activeTakeId,
  };
}

/** Adds/replaces a take in a lane, keeping take ownership consistent. */
export function upsertTake(lane: TakeLane, take: Take): TakeLane {
  const owned = { ...take, laneId: lane.id };
  const existing = lane.takes.findIndex((entry) => entry.id === take.id);
  const takes =
    existing >= 0
      ? lane.takes.map((entry) => (entry.id === take.id ? owned : entry))
      : [...lane.takes, owned];
  const activeTakeId = takes.some((entry) => entry.id === lane.activeTakeId)
    ? (lane.activeTakeId as string)
    : owned.id;
  return { ...lane, takes, activeTakeId };
}
