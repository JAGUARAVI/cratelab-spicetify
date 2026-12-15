/**
 * CrateLab sample-library contract.
 *
 * This is the minimal compatible shape consumed by the multi-sample clip engine
 * (workstream B). The full asset platform (workstream A) owns the browser, pack
 * manifests and IndexedDB store; when that lands it may replace the manifest
 * types below. The engine's runtime contract lives in `src/samples/assetContract.ts`
 * and is re-exported here, so replacing this file with workstream A's version
 * cannot break project persistence or drag/drop.
 */

export type { AssetDragPayload, ProjectAsset, ProjectAssetKind } from "../samples/assetContract";
export { ASSET_DRAG_MIME, ASSET_DRAG_TEXT_MIME } from "../samples/assetContract";
export type { AssetType, LicenseInfo, WaveformPeaks } from "../samples/assetContract";

/**
 * A sample inside a pack manifest (roadmap §4.3). `file` is a relative path
 * inside the pack; `id` is the stable, content-addressed asset id.
 */
export interface SampleAsset {
  id: string;
  packId: string;
  name: string;
  type:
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
