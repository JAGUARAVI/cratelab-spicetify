/**
 * Project-wide audio asset registry.
 *
 * The old engine kept exactly one decoded `AudioBuffer` on `AudioEngine`; every
 * sampler track shared it. This registry is the replacement: assets are keyed
 * by `assetId`, decoded buffers are cached behind a byte budget and evicted LRU
 * when memory pressure grows, and metadata is serializable so a project can be
 * saved without shipping megabyte blobs in the arrangement JSON.
 *
 * The `legacy-main` id is reserved for the pre-multi-sample global buffer, so
 * existing projects (and every code path that still calls
 * `audioEngine.setBuffer`) keep working unchanged.
 */

import type { ProjectAsset, ProjectAssetKind, WaveformPeaks } from "./assetContract";
import { LEGACY_ASSET_ID } from "./clipModel";

const BYTES_PER_SAMPLE = 4;
const DEFAULT_BUDGET_BYTES = 320 * 1024 * 1024; // ~320 MB of decoded PCM

let assetCounter = 0;

export function makeAssetId(prefix = "asset"): string {
  assetCounter = (assetCounter + 1) % 1_000_000;
  return `${prefix}-${Date.now().toString(36)}-${assetCounter.toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 6)}`;
}

export function sanitizeProjectAsset(raw: unknown): ProjectAsset | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const assetId = typeof r.assetId === "string" ? r.assetId : "";
  if (!assetId) return null;
  const kind: ProjectAssetKind =
    r.kind === "legacy" ||
    r.kind === "library" ||
    r.kind === "import" ||
    r.kind === "capture" ||
    r.kind === "generated"
      ? r.kind
      : "library";
  return {
    assetId,
    name: typeof r.name === "string" && r.name.trim() ? r.name : assetId,
    kind,
    packId: typeof r.packId === "string" ? r.packId : undefined,
    type: typeof r.type === "string" ? (r.type as ProjectAsset["type"]) : undefined,
    durationSec:
      typeof r.durationSec === "number" && Number.isFinite(r.durationSec)
        ? r.durationSec
        : undefined,
    sampleRate: typeof r.sampleRate === "number" ? r.sampleRate : undefined,
    channels: typeof r.channels === "number" ? r.channels : undefined,
    license: typeof r.license === "string" ? r.license : "user-import",
    author: typeof r.author === "string" ? r.author : undefined,
    sourceUrl: typeof r.sourceUrl === "string" ? r.sourceUrl : undefined,
    createdAt:
      typeof r.createdAt === "number" && Number.isFinite(r.createdAt) ? r.createdAt : Date.now(),
  };
}

export interface RegisterBufferInput {
  assetId?: string;
  name: string;
  kind?: ProjectAssetKind;
  packId?: string;
  type?: ProjectAsset["type"];
  license?: string;
  author?: string;
  sourceUrl?: string;
  createdAt?: number;
}

export class AudioAssetRegistry {
  private assets = new Map<string, ProjectAsset>();
  private buffers = new Map<string, AudioBuffer>();
  /** Per-asset peak cache keyed by bucket count (LRU-bounded per asset). */
  private peaks = new Map<string, Map<number, number[]>>();
  private usedAt = new Map<string, number>();
  /** Asset ids referenced by the arrangement; never LRU-evicted. */
  private pinned = new Set<string>([LEGACY_ASSET_ID]);
  private clock = 0;
  private budgetBytes: number;

  constructor(budgetBytes = DEFAULT_BUDGET_BYTES) {
    this.budgetBytes = budgetBytes;
  }

  /** Total resident decoded PCM, bytes. */
  memoryBytes(): number {
    let total = 0;
    for (const buf of this.buffers.values()) {
      total += buf.length * Math.max(1, buf.numberOfChannels) * BYTES_PER_SAMPLE;
    }
    return total;
  }

  cachedBufferCount(): number {
    return this.buffers.size;
  }

  get(assetId: string | null | undefined): ProjectAsset | undefined {
    if (!assetId) return undefined;
    return this.assets.get(assetId);
  }

  has(assetId: string | null | undefined): boolean {
    return Boolean(assetId && this.assets.has(assetId));
  }

  /** True when the metadata exists *and* the decoded buffer is resident. */
  hasAudio(assetId: string | null | undefined): boolean {
    return Boolean(assetId && this.buffers.has(assetId));
  }

  list(): ProjectAsset[] {
    return Array.from(this.assets.values())
      .map((a) => ({ ...a, loaded: this.buffers.has(a.assetId) }))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Registers or refreshes metadata without touching the decoded buffer. */
  upsertMetadata(raw: ProjectAsset | unknown): ProjectAsset | null {
    const meta = sanitizeProjectAsset(raw);
    if (!meta) return null;
    const existing = this.assets.get(meta.assetId);
    const merged: ProjectAsset = { ...existing, ...meta };
    // A sparse metadata record (e.g. a placeholder created by migration) must
    // never erase facts learned from the decoded buffer or a richer save.
    for (const key of ["packId", "type", "durationSec", "sampleRate", "channels", "author", "sourceUrl"] as const) {
      if ((merged as any)[key] === undefined && existing && (existing as any)[key] !== undefined) {
        (merged as any)[key] = (existing as any)[key];
      }
    }
    this.assets.set(meta.assetId, merged);
    return merged;
  }

  setMetadata(list: readonly unknown[]): ProjectAsset[] {
    for (const raw of list) this.upsertMetadata(raw);
    return this.list();
  }

  /** Registers decoded audio + metadata in one go. */
  registerBuffer(input: RegisterBufferInput, buffer: AudioBuffer): ProjectAsset {
    const assetId = input.assetId || makeAssetId("asset");
    const existing = this.assets.get(assetId);
    const meta: ProjectAsset = {
      assetId,
      name: input.name || existing?.name || assetId,
      kind: input.kind || existing?.kind || "import",
      packId: input.packId ?? existing?.packId,
      type: input.type ?? existing?.type,
      durationSec: buffer.duration,
      sampleRate: buffer.sampleRate,
      channels: buffer.numberOfChannels,
      license: input.license || existing?.license || "user-import",
      author: input.author ?? existing?.author,
      sourceUrl: input.sourceUrl ?? existing?.sourceUrl,
      createdAt: existing?.createdAt ?? input.createdAt ?? Date.now(),
    };
    this.assets.set(assetId, meta);
    this.buffers.set(assetId, buffer);
    this.peaks.delete(assetId);
    this.touch(assetId);
    this.enforceBudget([LEGACY_ASSET_ID, assetId]);
    return this.assets.get(assetId)!;
  }

  /** Updates metadata only — used when a buffer moved to another browser. */
  updateMetadata(assetId: string, patch: Partial<ProjectAsset>): ProjectAsset | null {
    const existing = this.assets.get(assetId);
    if (!existing) return null;
    const next = { ...existing, ...patch, assetId };
    this.assets.set(assetId, next);
    return next;
  }

  getBuffer(assetId: string | null | undefined): AudioBuffer | null {
    if (!assetId) return null;
    const buf = this.buffers.get(assetId);
    if (buf) this.touch(assetId);
    return buf ?? null;
  }

  touch(assetId: string): void {
    this.usedAt.set(assetId, ++this.clock);
  }

  /**
   * Marks the assets currently referenced by tracks/clips. Pinned buffers are
   * exempt from the LRU budget, so an active project can never lose its sound
   * just because the user auditioned many samples.
   */
  setPinnedAssets(assetIds: Iterable<string>): void {
    this.pinned = new Set<string>([LEGACY_ASSET_ID]);
    for (const id of assetIds) this.pinned.add(id);
    this.enforceBudget([]);
  }

  isPinned(assetId: string): boolean {
    return this.pinned.has(assetId);
  }

  remove(assetId: string): void {
    this.assets.delete(assetId);
    this.buffers.delete(assetId);
    this.peaks.delete(assetId);
    this.usedAt.delete(assetId);
  }

  /** Drops cached PCM that nothing references anymore (keeps metadata). */
  releaseBuffers(keepAssetIds: Iterable<string>): number {
    const keep = new Set(keepAssetIds);
    keep.add(LEGACY_ASSET_ID);
    let released = 0;
    for (const id of Array.from(this.buffers.keys())) {
      if (keep.has(id)) continue;
      this.buffers.delete(id);
      this.peaks.delete(id);
      released++;
    }
    return released;
  }

  clear(): void {
    this.assets.clear();
    this.buffers.clear();
    this.peaks.clear();
    this.usedAt.clear();
  }

  /**
   * Downsampled waveform peaks for clip drawing (0..1). Cached per asset;
   * cheap enough to call from render because the heavy pass happens once.
   */
  getPeaks(assetId: string, buckets = 96): number[] {
    const buf = this.getBuffer(assetId);
    if (!buf || buf.length === 0) return [];
    const byBuckets = this.peaks.get(assetId);
    const cached = byBuckets?.get(buckets);
    if (cached) return cached;
    const data = buf.getChannelData(0);
    const step = Math.max(1, Math.floor(data.length / buckets));
    const out: number[] = new Array(buckets);
    for (let b = 0; b < buckets; b++) {
      const start = b * step;
      const end = Math.min(data.length, start + step);
      let peak = 0;
      for (let i = start; i < end; i++) {
        const v = data[i] < 0 ? -data[i] : data[i];
        if (v > peak) peak = v;
      }
      out[b] = peak > 1 ? 1 : peak;
    }
    let map = byBuckets;
    if (!map) {
      map = new Map();
      this.peaks.set(assetId, map);
    }
    // Bound variants per asset so alternating UI bucket widths never thrash the
    // dominant width out of the cache.
    while (map.size >= 8) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
    map.set(buckets, out);
    return out;
  }

  getPeaksInfo(assetId: string, buckets = 96): WaveformPeaks {
    return { peaks: this.getPeaks(assetId, buckets), buckets };
  }

  private enforceBudget(protectedIds: string[] = []): void {
    if (this.memoryBytes() <= this.budgetBytes) return;
    const keep = new Set<string>([LEGACY_ASSET_ID, ...this.pinned, ...protectedIds]);
    const candidates = Array.from(this.buffers.keys())
      .filter((id) => !keep.has(id))
      .sort((a, b) => (this.usedAt.get(a) || 0) - (this.usedAt.get(b) || 0));
    for (const id of candidates) {
      if (this.memoryBytes() <= this.budgetBytes) break;
      this.buffers.delete(id);
      this.peaks.delete(id);
    }
  }
}

/** One registry per Studio instance (mirrors the `audioEngine` singleton). */
export const projectAssets = new AudioAssetRegistry();

/** Collect every asset id referenced by tracks/clips/takes so caches can be pruned. */
export function referencedAssetIds(
  tracks: ReadonlyArray<{
    assetId?: string;
    clips?: ReadonlyArray<{ assetId: string }>;
    takeLanes?: ReadonlyArray<{ takes?: ReadonlyArray<{ assetId: string }> }>;
  }>
): Set<string> {
  const ids = new Set<string>([LEGACY_ASSET_ID]);
  for (const track of tracks) {
    if (track.assetId) ids.add(track.assetId);
    for (const clip of track.clips || []) ids.add(clip.assetId);
    for (const lane of track.takeLanes || []) {
      for (const take of lane.takes || []) ids.add(take.assetId);
    }
  }
  return ids;
}
