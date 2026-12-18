import type { DrumLaneId } from "../types";

/**
 * DAWgify sample-library domain model.
 *
 * The library is the single source of truth for every playable audio asset in
 * the app: built-in packs ship with the bundle (data URLs, no network), while
 * user imports live locally in IndexedDB and are never redistributed.
 */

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
  | "drumkit"
  | "other";

export type AssetLicense =
  | "CC0-1.0"
  | "public-domain"
  | "CC-BY-3.0"
  | "CC-BY-4.0"
  | "mixed"
  | "original"
  | "user-import";

export type AssetCategory =
  | "drums"
  | "kits"
  | "bass"
  | "melodic"
  | "vocals"
  | "loops"
  | "fx"
  | "other";

export const ASSET_LICENSES: AssetLicense[] = [
  "CC0-1.0",
  "public-domain",
  "CC-BY-3.0",
  "CC-BY-4.0",
  "mixed",
  "original",
  "user-import",
];

export const ASSET_TYPES: AssetType[] = [
  "kick",
  "snare",
  "hat",
  "perc",
  "808",
  "bass",
  "keys",
  "pluck",
  "pad",
  "brass",
  "vocal",
  "fx",
  "loop",
  "drumkit",
  "other",
];

/** Human-facing grouping used by the Library sidebar and filters. */
export const ASSET_CATEGORIES: Array<{
  id: AssetCategory;
  label: string;
  types: AssetType[];
}> = [
  { id: "drums", label: "Drums", types: ["kick", "snare", "hat", "perc", "808"] },
  { id: "kits", label: "Drum Kits", types: ["drumkit"] },
  { id: "bass", label: "Bass", types: ["bass"] },
  { id: "melodic", label: "Keys & Melodic", types: ["keys", "pluck", "pad", "brass"] },
  { id: "vocals", label: "Vocals", types: ["vocal"] },
  { id: "loops", label: "Loops", types: ["loop"] },
  { id: "fx", label: "FX", types: ["fx"] },
  { id: "other", label: "Other", types: ["other"] },
];

export interface WaveformPeaks {
  /** Normalized 0..1 amplitude buckets, left-to-right. */
  peaks: number[];
  /** Peak amplitude before normalization (0..1). */
  peak: number;
  /** RMS amplitude (0..1). */
  rms: number;
  version: 1;
}

/** A playable sample, drum-kit lane sample, loop, or kit definition. */
export interface SampleAsset {
  /** Stable content id used by projects, MCP and favorites. */
  id: string;
  packId: string;
  name: string;
  type: AssetType;
  /** Relative path inside the pack (virtual path for drumkit definitions). */
  file: string;
  durationSec?: number;
  bpm?: number;
  /** Musical key, e.g. "F Minor" for loops, "F1" for pitched one-shots. */
  key?: string;
  /** Root note for pitched one-shots, e.g. "C3". */
  rootNote?: string;
  tags: string[];
  license: AssetLicense;
  author?: string;
  /** Human-readable provenance, e.g. "Procedurally synthesized by DAWgify". */
  source?: string;
  sourceUrl?: string;
  /** Explicit attribution line for CC-BY assets (shown in Library and NOTICE). */
  attribution?: string;
  /** Licence deed/legal-code URL for third-party assets. */
  licenseUrl?: string;
  description?: string;
  /** Precomputed waveform peaks (built-in packs and cached user imports). */
  waveformPeaks?: number[];
  /** For drum one-shots: the lane this sample was designed for. */
  drumLane?: DrumLaneId;
  /** For kit assets: map of lane -> sample asset id. */
  kitLanes?: Partial<Record<DrumLaneId, string>>;
  /** Inline data URL for self-contained imported packs. */
  dataUrl?: string;
  channels?: number;
  sampleRate?: number;
  sizeBytes?: number;
  createdAt?: number;
  userImported?: boolean;
}

export interface SamplePack {
  id: string;
  name: string;
  version: string;
  schemaVersion: 1;
  description?: string;
  author?: string;
  license: AssetLicense;
  sourceUrl?: string;
  tags?: string[];
  builtin?: boolean;
  createdAt?: number;
  /** Built-in audio, keyed by asset `file` (data URLs at build time). */
  audio?: Record<string, string>;
  assets: SampleAsset[];
}

export type LibrarySort = "relevance" | "name" | "type" | "bpm" | "duration" | "recent";

export interface LibraryFilter {
  packId?: string;
  category?: AssetCategory | "all";
  type?: AssetType | "all";
  key?: string;
  bpmMin?: number;
  bpmMax?: number;
  favoritesOnly?: boolean;
  tags?: string[];
  sort?: LibrarySort;
  limit?: number;
}

export interface LibraryPackSummary {
  pack: SamplePack;
  assetCount: number;
  audioBytes: number;
  audioCount: number;
  builtin: boolean;
}

export interface LibraryStats {
  totalAssets: number;
  builtinAssets: number;
  userAssets: number;
  totalAudioBytes: number;
  userAudioBytes: number;
  packCount: number;
  builtinPackCount: number;
  userPackCount: number;
  favoriteCount: number;
  byType: Record<string, number>;
  byCategory: Record<string, number>;
}

export interface LibraryPreviewOptions {
  loop?: boolean;
  gain?: number;
  offsetSec?: number;
}

export interface ImportResult {
  pack: SamplePack;
  added: number;
  skipped: Array<{ file: string; reason: string }>;
  persisted: boolean;
  warnings: string[];
}

export const DRUM_LANE_IDS: DrumLaneId[] = [
  "kick",
  "sub808",
  "snare",
  "hatClosed",
  "hatOpen",
  "perc",
];

export const DRUM_LANE_LABELS: Record<DrumLaneId, string> = {
  kick: "Kick",
  sub808: "808 Sub",
  snare: "Snare",
  hatClosed: "Closed Hat",
  hatOpen: "Open Hat",
  perc: "Perc",
};

/**
 * Runtime contract re-exports for the multi-sample clip engine. The engine owns
 * the canonical definitions in `src/samples/assetContract.ts`; the library file
 * exposes them for compatibility with drag/drop and project persistence.
 */
export type {
  AssetDragPayload,
  ProjectAsset,
  ProjectAssetKind,
  LicenseInfo,
} from "../samples/assetContract";
export { ASSET_DRAG_MIME, ASSET_DRAG_TEXT_MIME } from "../samples/assetContract";
