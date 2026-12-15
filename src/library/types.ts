/**
 * CrateLab sample-library contract.
 *
 * This is the *minimal* shape consumed by the multi-sample clip engine
 * (workstream B). The full asset platform (workstream A) owns the browser,
 * pack manifests and IndexedDB store; when that lands it replaces/extends this
 * file as long as the exported names stay compatible:
 *
 *   AssetType, LicenseInfo, SampleAsset, SamplePack, ProjectAsset
 *
 * Nothing here touches the Web Audio API — it is pure metadata so it can be
 * imported by the MCP bridge, tests and the UI alike.
 */

/** Broad category of a sample. Matches the roadmap §4.3 manifest schema. */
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

/** Where an asset came from and what may be done with it. */
export interface LicenseInfo {
  /** SPDX-ish id: "CC0-1.0" | "public-domain" | "original" | "user-import" | custom. */
  license: string;
  author?: string;
  sourceUrl?: string;
}

/** Cached min/max peaks for waveform drawing. Values are 0..1. */
export interface WaveformPeaks {
  peaks: number[];
  buckets: number;
}

/**
 * A sample inside a pack manifest (roadmap §4.3). `file` is a relative path
 * inside the pack; `id` is the stable, content-addressed asset id.
 */
export interface SampleAsset {
  id: string;
  packId: string;
  name: string;
  type: AssetType;
  file: string;
  durationSec?: number;
  bpm?: number;
  key?: string;
  tags: string[];
  license: string;
  sourceUrl?: string;
  author?: string;
  waveformPeaks?: number[];
  drumLane?: "kick" | "sub808" | "snare" | "hatClosed" | "hatOpen" | "perc";
}

export interface SamplePack {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  license: "CC0-1.0" | "public-domain" | "original" | "user-import" | string;
  sourceUrl?: string;
  assets: SampleAsset[];
}

/**
 * A project-level asset reference. This is what the asset registry stores and
 * what `SampleClip.assetId` points at. It is serializable (no AudioBuffer), so
 * it survives save/load even when the decoded audio lives in IndexedDB.
 *
 * `kind` is deliberately open-ended:
 *  - "legacy"   -> the pre-multi-sample global buffer (`legacy-main`)
 *  - "library"  -> a pack asset browser path
 *  - "import"   -> a user dropped a file onto a track
 *  - "capture"  -> captured/isolated Spotify audio promoted to an asset
 *  - "generated"-> synthesized test/demo material
 */
export type ProjectAssetKind = "legacy" | "library" | "import" | "capture" | "generated";

export interface ProjectAsset extends LicenseInfo {
  assetId: string;
  name: string;
  kind: ProjectAssetKind;
  packId?: string;
  type?: AssetType;
  durationSec?: number;
  sampleRate?: number;
  channels?: number;
  createdAt: number;
  /** True when the decoded AudioBuffer is currently resident in the registry. */
  loaded?: boolean;
}

/**
 * Payload written by the library browser (workstream A) when a sample card is
 * dragged. Accepts both our `assetId` field and a plain `id` for tolerance.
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
