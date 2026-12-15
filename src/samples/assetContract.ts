/**
 * Runtime asset contract owned by the multi-sample clip engine.
 *
 * It lives outside `src/library/types.ts` on purpose: workstream A owns that
 * file and will replace it with the full manifest/browser contract at merge
 * time. The engine's project registry, drag parser and persistence must keep
 * working even then, so `src/library/types.ts` re-exports these symbols and the
 * engine imports them from here.
 */

/** Broad category of a sample (mirrors the roadmap manifest union). */
export type AssetType =
  | "kick"
  | "snare"
  | "hat"
  | "perc"
  | "808"
  | "bass"
  | "keys"
  | "pluck"
  | "pad"
  | "brass"
  | "vocal"
  | "fx"
  | "loop"
  | "drumkit";

/** Cached waveform peaks (0..1), used for clip and browser drawing. */
export interface WaveformPeaks {
  peaks: number[];
  buckets: number;
}

export interface LicenseInfo {
  license: string;
  author?: string;
  sourceUrl?: string;
}

/**
 * Project-level asset metadata stored in the registry and serialized with the
 * project. Contains no AudioBuffer; decoded audio is cached separately.
 */
export type ProjectAssetKind = "legacy" | "library" | "import" | "capture" | "generated";

export interface ProjectAsset {
  assetId: string;
  name: string;
  kind: ProjectAssetKind;
  packId?: string;
  type?: AssetType;
  durationSec?: number;
  sampleRate?: number;
  channels?: number;
  license: string;
  author?: string;
  sourceUrl?: string;
  createdAt: number;
  /** True when the decoded AudioBuffer is currently resident in the registry. */
  loaded?: boolean;
}

/**
 * Payload written by the library browser when a sample card is dragged.
 * Accepts both our `assetId` field and a plain `id` for tolerance.
 */
export interface AssetDragPayload {
  assetId?: string;
  id?: string;
  name?: string;
  durationSec?: number;
  packId?: string;
  type?: AssetType;
  file?: string;
}

/** Custom MIME type used for library -> track/timeline drags. */
export const ASSET_DRAG_MIME = "application/x-cratelab-asset";

/** Plain-text MIME fallback used when a drag only carries an asset id. */
export const ASSET_DRAG_TEXT_MIME = "text/plain";
