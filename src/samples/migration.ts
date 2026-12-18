/**
 * Backward-compatible project migration for the multi-sample clip engine.
 *
 * v3 projects (and older local files) know nothing about assets or clips: they
 * have one global `audioWav` and sampler tracks with chop `events`. Loading
 * them must not change their sound. Migration therefore:
 *
 *   1. keeps every existing track/field byte-for-byte unless it needs a
 *      sanctioned clip/assetId field,
 *   2. registers the legacy global buffer as asset `legacy-main`,
 *   3. keeps clips whose asset metadata is missing by creating a placeholder
 *      reference (so the arrangement doesn't silently lose clips),
 *   4. bumps the schema version to 4.
 *
 * This is pure data manipulation — decode/registration happens in AppShell so
 * it can use the Web Audio context.
 */

import type { ProjectAsset } from "./assetContract";
import { LEGACY_ASSET_ID, sanitizeSampleClip } from "./clipModel";
import { sanitizeProjectAsset } from "./assetRegistry";
import {
  sanitizeTrackCrossfades,
  sanitizeTrackFolders,
  sanitizeTrackTakeLanes,
} from "../arrangement/takes";
import { beatsPerBar, normalizeTimeSignature } from "../arrangement/meter";
import { normalizeTempoMap } from "../arrangement/tempoMap";
import type { TempoMap, TrackFolder } from "../types";

export const SAMPLE_SCHEMA_VERSION = 5;

export interface LegacySessionLike {
  schemaVersion?: number;
  track?: { name?: string };
  tracks?: unknown[];
  assets?: unknown;
  audioWav?: ArrayBuffer | null;
  [key: string]: unknown;
}

export interface SessionMigrationResult {
  session: LegacySessionLike;
  assets: ProjectAsset[];
  notes: string[];
  migrated: boolean;
  /** True when the project carried a legacy single global buffer. */
  legacyAudio: boolean;
}

function hasAudioBytes(audio: unknown): boolean {
  if (!audio || typeof audio !== "object") return false;
  const byteLength = (audio as ArrayBuffer).byteLength;
  return typeof byteLength === "number" && byteLength > 44;
}

/**
 * Normalizes a persisted project/session for the multi-sample engine.
 * `hasLegacyAudio` can be forced when the caller knows a live buffer exists
 * even though the serialized session does not carry the WAV bytes.
 */
export function migrateProjectSession(
  input: unknown,
  opts?: { hasLegacyAudio?: boolean }
): SessionMigrationResult {
  const notes: string[] = [];
  const source = (input && typeof input === "object" ? { ...(input as LegacySessionLike) } : {}) as LegacySessionLike;
  const legacyAudio = opts?.hasLegacyAudio ?? hasAudioBytes(source.audioWav);
  const assets = new Map<string, ProjectAsset>();

  if (Array.isArray(source.assets)) {
    for (const raw of source.assets) {
      const meta = sanitizeProjectAsset(raw);
      if (meta) assets.set(meta.assetId, meta);
    }
  }

  if (legacyAudio && !assets.has(LEGACY_ASSET_ID)) {
    assets.set(LEGACY_ASSET_ID, {
      assetId: LEGACY_ASSET_ID,
      name: source.track?.name ? `${source.track.name} (Main Sample)` : "Legacy Main Sample",
      kind: "legacy",
      license: "user-import",
      createdAt: typeof source.savedAt === "number" ? source.savedAt : Date.now(),
    });
    notes.push("Registered legacy global buffer as asset legacy-main");
  }

  let tracksChanged = false;
  const tracks = Array.isArray(source.tracks)
    ? source.tracks.map((rawTrack) => {
        if (!rawTrack || typeof rawTrack !== "object") return rawTrack;
        const track = { ...(rawTrack as Record<string, unknown>) };
        if (track.type !== "sampler") return track;

        if (typeof track.assetId === "string" && track.assetId.length > 0) {
          if (!assets.has(track.assetId)) {
            assets.set(track.assetId, {
              assetId: track.assetId,
              name: track.assetId,
              kind: "library",
              license: "user-import",
              createdAt: Date.now(),
            });
            notes.push(`Created placeholder metadata for track asset ${track.assetId}`);
          }
        }

        const trackId = typeof track.id === "string" ? track.id : "";

        if (Array.isArray(track.clips)) {
          const clips = track.clips
            .map((rawClip) => sanitizeSampleClip(rawClip, trackId))
            .filter((clip): clip is NonNullable<typeof clip> => clip !== null);
          if (clips.length !== track.clips.length) {
            notes.push(
              `Dropped ${track.clips.length - clips.length} unusable sample clip(s) on track ${
                trackId || "(unnamed)"
              }`
            );
          }
          for (const clip of clips) {
            if (!assets.has(clip.assetId)) {
              assets.set(clip.assetId, {
                assetId: clip.assetId,
                name: clip.name || clip.assetId,
                kind: "library",
                license: "user-import",
                createdAt: Date.now(),
              });
              notes.push(`Created placeholder metadata for clip asset ${clip.assetId}`);
            }
          }
          track.clips = clips;
          tracksChanged = true;
        }

        if (Array.isArray(track.takeLanes)) {
          const lanes = sanitizeTrackTakeLanes(track.takeLanes, trackId) || [];
          if (lanes.length !== track.takeLanes.length) {
            notes.push(
              `Dropped ${track.takeLanes.length - lanes.length} unusable take lane(s) on track ${
                trackId || "(unnamed)"
              }`
            );
          }
          for (const lane of lanes) {
            for (const take of lane.takes) {
              if (!assets.has(take.assetId)) {
                assets.set(take.assetId, {
                  assetId: take.assetId,
                  name: take.name || take.assetId,
                  kind: take.source === "recorded" || take.source === "captured" ? "capture" : "import",
                  license: "user-import",
                  createdAt: take.recordedAt || Date.now(),
                });
                notes.push(`Created placeholder metadata for take asset ${take.assetId}`);
              }
            }
          }
          track.takeLanes = lanes;
          tracksChanged = true;
        }

        if (Array.isArray(track.crossfades)) {
          const crossfades = sanitizeTrackCrossfades(track.crossfades, trackId) || [];
          track.crossfades = crossfades;
          tracksChanged = true;
        }
        return track;
      })
    : undefined;

  const session: LegacySessionLike = { ...source };
  if (tracks) session.tracks = tracks;
  const folders: TrackFolder[] = sanitizeTrackFolders(source.folders);
  if (folders.length > 0) {
    const folderIds = new Set(folders.map((folder) => folder.id));
    if (tracks) {
      session.tracks = tracks.map((rawTrack) => {
        if (!rawTrack || typeof rawTrack !== "object") return rawTrack;
        const track = rawTrack as Record<string, unknown>;
        if (typeof track.folderId !== "string") return track;
        return folderIds.has(track.folderId) ? track : { ...track, folderId: null };
      });
    }
    session.folders = folders;
    notes.push(`Restored ${folders.length} arrangement folder(s)`);
  } else if (source.folders !== undefined) {
    session.folders = [];
  }
  // Tempo maps are optional. When a (newer) project carries one, normalize it
  // against this project's base tempo and length so old readers and the live
  // engine see the same, deduped point list.
  let tempoMapChanged = false;
  if (Array.isArray(source.tempoMap) && source.tempoMap.length > 0) {
    const rawBpm =
      typeof source.projectBpm === "number" && Number.isFinite(source.projectBpm)
        ? source.projectBpm
        : 94;
    const sig = normalizeTimeSignature(
      source.timeSignature && typeof source.timeSignature === "object"
        ? (source.timeSignature as { numerator: number; denominator: number })
        : undefined
    );
    const bars =
      typeof source.bars === "number" && Number.isFinite(source.bars) ? Math.max(1, source.bars) : 4;
    const totalBeats = bars * beatsPerBar(sig);
    const normalized = normalizeTempoMap(source.tempoMap as TempoMap, rawBpm, totalBeats);
    session.tempoMap = normalized;
    tempoMapChanged = normalized.length !== (source.tempoMap as TempoMap).length;
    notes.push(`Normalized tempo map (${normalized.length} point${normalized.length === 1 ? "" : "s"})`);
  }
  session.assets = Array.from(assets.values());
  const prevVersion = typeof source.schemaVersion === "number" ? source.schemaVersion : 0;
  session.schemaVersion = Math.max(prevVersion, SAMPLE_SCHEMA_VERSION);

  return {
    session,
    assets: session.assets as ProjectAsset[],
    notes,
    migrated: prevVersion < SAMPLE_SCHEMA_VERSION || tracksChanged || legacyAudio || tempoMapChanged,
    legacyAudio,
  };
}
