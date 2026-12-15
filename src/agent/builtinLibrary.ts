import catalog from "./builtin-library.json";

export type CatalogAssetType =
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
  | "demo";

export interface CatalogAsset {
  id: string;
  name: string;
  type: CatalogAssetType;
  tags: string[];
  license: string;
  source: string;
  author: string;
  durationSec?: number;
  bpm?: number;
  key?: string;
  generated?: boolean;
  loadable?: boolean;
  kitId?: string;
  drumLane?: string;
  packId: string;
}

export interface CatalogPack {
  id: string;
  name: string;
  version: string;
  description?: string;
  author: string;
  license: string;
  sourceUrl?: string;
  assets: CatalogAsset[];
}

interface CatalogFile {
  path: string;
  license: string;
  author: string;
  source: string;
  redistributable?: boolean;
  note?: string;
}

interface CatalogDocument {
  schemaVersion: number;
  updatedAt: string;
  packs: CatalogPack[];
  files: CatalogFile[];
}

const DOC = catalog as unknown as CatalogDocument;

export const BUILTIN_PACKS: CatalogPack[] = DOC.packs;
export const BUNDLED_FILES: CatalogFile[] = DOC.files;
export const BUILTIN_CATALOG_VERSION = DOC.updatedAt;

const ALL_ASSETS: CatalogAsset[] = DOC.packs.flatMap((p) =>
  p.assets.map((a) => ({ ...a, packId: p.id }))
);
const ASSET_BY_ID = new Map(ALL_ASSETS.map((a) => [a.id, a]));

export interface PackSummary {
  id: string;
  name: string;
  version: string;
  description?: string;
  author: string;
  license: string;
  sourceUrl?: string;
  assetCount: number;
  licenses: string[];
}

export function listPacks(): PackSummary[] {
  return DOC.packs.map((p) => ({
    id: p.id,
    name: p.name,
    version: p.version,
    description: p.description,
    author: p.author,
    license: p.license,
    sourceUrl: p.sourceUrl,
    assetCount: p.assets.length,
    licenses: Array.from(new Set(p.assets.map((a) => a.license))),
  }));
}

export function allAssets(): CatalogAsset[] {
  return [...ALL_ASSETS];
}

export function getSampleInfo(assetId: string): CatalogAsset | null {
  return ASSET_BY_ID.get(String(assetId || "")) || null;
}

export interface SearchOptions {
  type?: string;
  packId?: string;
  license?: string;
  limit?: number;
}

function score(asset: CatalogAsset, query: string): number {
  if (!query) return 1;
  const name = asset.name.toLowerCase();
  const id = asset.id.toLowerCase();
  const type = asset.type.toLowerCase();
  const tags = asset.tags.map((t) => t.toLowerCase());
  let s = 0;
  if (name === query) s += 100;
  if (name.startsWith(query)) s += 40;
  if (name.includes(query)) s += 25;
  if (id.includes(query)) s += 15;
  if (type === query) s += 20;
  if (type.includes(query)) s += 8;
  if (tags.some((t) => t === query)) s += 18;
  if (tags.some((t) => t.includes(query))) s += 6;
  return s;
}

/** Deterministic, dependency-free search over the built-in catalog. */
export function searchSamples(query: string, options: SearchOptions = {}): CatalogAsset[] {
  const q = String(query || "").trim().toLowerCase();
  const limit = Math.max(1, Math.min(200, Number(options.limit) || 25));
  return ALL_ASSETS.map((asset) => ({ asset, s: score(asset, q) }))
    .filter(({ asset, s }) => {
      if (s <= 0) return false;
      if (options.type && asset.type !== options.type) return false;
      if (options.packId && asset.packId !== options.packId) return false;
      if (options.license && asset.license !== options.license) return false;
      return true;
    })
    .sort((a, b) => b.s - a.s || a.asset.name.localeCompare(b.asset.name))
    .slice(0, limit)
    .map(({ asset }) => asset);
}

export function kitLanes(kitId: string): CatalogAsset[] {
  return ALL_ASSETS.filter((a) => a.kitId === kitId && a.drumLane);
}

export function catalogStats(): { packs: number; assets: number; licenses: string[]; kits: number } {
  return {
    packs: DOC.packs.length,
    assets: ALL_ASSETS.length,
    licenses: Array.from(new Set(ALL_ASSETS.map((a) => a.license))),
    kits: ALL_ASSETS.filter((a) => a.type === "drumkit").length,
  };
}
