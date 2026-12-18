import { audioEngine } from "../audio/AudioEngine";
import { registerCustomDrumKit, setDrumLaneSample } from "../audio/DrumSynth";
import type { DrumLaneId } from "../types";
import {
  LibraryStorageError,
  StoredAnalysis,
  StoredAsset,
  cachePeaks,
  clearLibraryStore,
  deleteUserPack,
  estimateLibraryStorage,
  isIndexedDbAvailable,
  loadFavoriteIds,
  loadLibrarySnapshot,
  readCachedPeaks,
  saveFavoriteIds,
  saveAnalysis,
  saveUserPack,
  loadAnalyses,
  updateStoredAssetPeaks,
} from "./assetStore";
import {
  categoryOf,
  inferAssetTypeFromName,
  inferBpmFromName,
  inferDrumLaneFromName,
  inferKeyFromName,
  inferTagsFromName,
  isBuiltinPackId,
  isSupportedAudioFile,
  slugify,
  titleFromFilename,
  validateSamplePack,
} from "./manifest";
import { computeWaveformPeaks, isValidPeaks, resamplePeaks } from "./peaks";
import { CORE_PACKS } from "./packs/core/manifest";
import { analyzeSample } from "../analysis/analyze";
import type { AnalysisOptions, SampleAnalysis } from "../analysis/types";
import { buildAutoCollections, type CollectionMatch, type CollectionItem } from "../analysis/collections";
import { findDuplicates, findSimilar, type DuplicateGroup, type SimilarityMatch } from "../analysis/features";
import {
  AssetCategory,
  AssetType,
  DRUM_LANE_IDS,
  ImportResult,
  LibraryFilter,
  LibraryPackSummary,
  LibraryPreviewOptions,
  LibrarySort,
  LibraryStats,
  SampleAsset,
  SamplePack,
} from "./types";

const PEAK_BUCKETS = 96;

/**
 * Resampled waveform views are derived purely from a peak array, so cache them
 * per source-array/bucket count. Keying by the source array identity means a
 * replaced manifest/cached peak array invalidates automatically via WeakMap.
 */
const resampledPeaksCache = new WeakMap<number[], Map<number, number[]>>();
const kitPeaksCache = new WeakMap<object, Map<number, number[]>>();

function resamplePeaksCached(peaks: number[] | undefined, buckets: number): number[] {
  if (!peaks || peaks.length === 0) return new Array(Math.max(1, buckets)).fill(0);
  let byBuckets = resampledPeaksCache.get(peaks);
  if (!byBuckets) {
    byBuckets = new Map();
    resampledPeaksCache.set(peaks, byBuckets);
  }
  const cached = byBuckets.get(buckets);
  if (cached) return cached;
  const out = resamplePeaks(peaks, buckets);
  byBuckets.set(buckets, out);
  return out;
}

function logWarn(message: string, err?: unknown) {
  if (err) console.warn(`[CrateLab Library] ${message}`, err);
  else console.warn(`[CrateLab Library] ${message}`);
}

function dataUrlToArrayBuffer(dataUrl: string): ArrayBuffer {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) throw new Error("Malformed data URL.");
  const meta = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  if (/;base64/i.test(meta)) {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  }
  const decoded = decodeURIComponent(payload);
  const bytes = new TextEncoder().encode(decoded);
  return bytes.buffer;
}

function stripBlobFields(asset: StoredAsset): SampleAsset {
  const { blob: _blob, mime: _mime, fileName, ...meta } = asset;
  if (meta.type === "hat") {
    const combined = `${fileName || ""} ${meta.file || ""} ${meta.name || ""}`;
    const inferred = inferDrumLaneFromName(combined, "hat");
    if (inferred && meta.drumLane !== inferred) {
      // Only override when the name/file explicitly mentions open/closed; a
      // generic "hat-01" keeps an imported manifest's explicit lane.
      const explicitOpen = /(open[_\-\s]*hat|openhat|hat[_\-\s]*open|\bohat\b|\boh\b|open[_\-\s]*hh)/.test(
        combined.toLowerCase()
      );
      const explicitClosed = /(closed[_\-\s]*hat|closedhat|hat[_\-\s]*closed|\bchh?\b|\bhh\b|hi[_\-\s]*hat)/.test(
        combined.toLowerCase()
      );
      if (explicitOpen || explicitClosed) return { ...meta, drumLane: inferred };
    }
  }
  return meta;
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values.map((v) => v.trim()).filter(Boolean)));
}

function mimeForFile(file: File): string {
  if (file.type) return file.type;
  const name = file.name.toLowerCase();
  if (name.endsWith(".wav")) return "audio/wav";
  if (name.endsWith(".mp3")) return "audio/mpeg";
  if (name.endsWith(".ogg") || name.endsWith(".oga")) return "audio/ogg";
  if (name.endsWith(".flac")) return "audio/flac";
  if (name.endsWith(".m4a")) return "audio/mp4";
  if (name.endsWith(".aif") || name.endsWith(".aiff")) return "audio/aiff";
  return "audio/*";
}

function sortAssets(assets: SampleAsset[], sort: LibrarySort, query: string): SampleAsset[] {
  const list = [...assets];
  switch (sort) {
    case "name":
      list.sort((a, b) => a.name.localeCompare(b.name));
      break;
    case "type":
      list.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
      break;
    case "bpm":
      list.sort((a, b) => (a.bpm ?? 9999) - (b.bpm ?? 9999) || a.name.localeCompare(b.name));
      break;
    case "duration":
      list.sort((a, b) => (a.durationSec ?? 0) - (b.durationSec ?? 0) || a.name.localeCompare(b.name));
      break;
    case "recent":
      list.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || a.name.localeCompare(b.name));
      break;
    case "relevance":
    default: {
      if (!query) {
        list.sort((a, b) => a.name.localeCompare(b.name));
        break;
      }
      const q = query.toLowerCase();
      const score = (a: SampleAsset) => {
        const name = a.name.toLowerCase();
        if (name === q) return 0;
        if (name.startsWith(q)) return 1;
        if (name.includes(q)) return 2;
        if (a.tags.some((t) => t.toLowerCase() === q)) return 3;
        if (a.tags.some((t) => t.toLowerCase().includes(q))) return 4;
        return 5;
      };
      list.sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name));
      break;
    }
  }
  return list;
}

/**
 * Library client used by the UI, the drag/drop layer and the MCP bridge.
 *
 * Lifecycle: `init()` registers built-in packs immediately, then hydrates
 * user packs/favorites from IndexedDB asynchronously. All methods are safe to
 * call before hydration finishes; listeners are notified as data arrives.
 */
export class LibraryClient {
  private packs = new Map<string, SamplePack>();
  private assets = new Map<string, SampleAsset>();
  private userAssetRecords = new Map<string, StoredAsset>();
  private searchIndex = new Map<string, string>();
  private buffers = new Map<string, AudioBuffer>();
  private bufferPromises = new Map<string, Promise<AudioBuffer>>();
  private peaksCache = new Map<string, number[]>();
  private objectUrls = new Map<string, string>();
  private favorites = new Set<string>();
  private listeners = new Set<() => void>();
  private initPromise: Promise<void> | null = null;
  private hydrated = false;
  private lastError: string | null = null;
  private previewSources: AudioBufferSourceNode[] = [];
  private previewGain: GainNode | null = null;
  private previewToken = 0;
  private previewId: string | null = null;
  private analyses = new Map<string, SampleAnalysis>();
  private analysisByHash = new Map<string, SampleAnalysis>();
  private analysisPromises = new Map<string, Promise<SampleAnalysis>>();
  private analysesHydrated = false;

  /** Set by the UI to reflect preview start/stop. */
  onPreviewStateChange?: (assetId: string | null) => void;

  isReady(): boolean {
    return this.hydrated;
  }

  isInitialized(): boolean {
    return this.initPromise !== null;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    for (const listener of Array.from(this.listeners)) {
      try {
        listener();
      } catch (err) {
        logWarn("Library listener failed", err);
      }
    }
  }

  async init(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.registerBuiltins();
    // The built-in catalog is usable immediately; IndexedDB hydration (imports
    // and favorites) continues without blocking the browser.
    this.hydrated = true;
    this.notify();
    this.initPromise = this.hydrateUserData();
    return this.initPromise;
  }

  private registerBuiltins() {
    for (const pack of CORE_PACKS) {
      this.packs.set(pack.id, pack);
      for (const asset of pack.assets) {
        this.assets.set(asset.id, asset);
        this.indexAsset(asset);
      }
    }
  }

  private async hydrateUserData(): Promise<void> {
    try {
      const favorites = await loadFavoriteIds();
      this.favorites = new Set(favorites.filter((id) => this.assets.has(id)));
    } catch (err) {
      logWarn("Could not load favorites", err);
    }

    try {
      const snapshot = await loadLibrarySnapshot();
      for (const pack of snapshot.packs) {
        const cleanAssets: SampleAsset[] = [];
        for (const stored of pack.assets as StoredAsset[]) {
          if (!stored || typeof stored.id !== "string") continue;
          this.userAssetRecords.set(stored.id, stored);
          cleanAssets.push(stripBlobFields(stored));
        }
        const cleanPack: SamplePack = {
          ...pack,
          assets: cleanAssets,
          audio: undefined,
          builtin: false,
          license: "user-import",
        };
        // Register the pack before indexing its assets so search can match the
        // pack name after a reload, not just during the original import.
        this.packs.set(cleanPack.id, cleanPack);
        for (const meta of cleanAssets) {
          this.assets.set(meta.id, meta);
          this.indexAsset(meta);
        }
      }
      if (snapshot.packs.length > 0) {
        // Favorites may reference assets loaded after the favorite list.
        const favorites = await loadFavoriteIds();
        this.favorites = new Set(favorites.filter((id) => this.assets.has(id)));
      }
    } catch (err) {
      this.lastError =
        err instanceof LibraryStorageError
          ? err.message
          : `Could not load imported packs: ${String((err as Error)?.message || err)}`;
      logWarn(this.lastError, err);
    }

    try {
      await this.hydrateAnalyses();
    } catch (err) {
      logWarn("Could not load stored sample analyses", err);
    }

    this.hydrated = true;
    this.notify();
  }

  private async hydrateAnalyses(): Promise<void> {
    if (this.analysesHydrated) return;
    this.analysesHydrated = true;
    const stored = await loadAnalyses();
    for (const record of stored) {
      if (!record || typeof record.assetId !== "string") continue;
      const analysis = record.analysis as SampleAnalysis | undefined;
      if (!analysis || analysis.version !== 1) continue;
      this.analyses.set(record.assetId, analysis);
      this.analysisByHash.set(analysis.contentHash, analysis);
    }
  }

  private indexAsset(asset: SampleAsset) {
    this.searchIndex.set(
      asset.id,
      [
        asset.name,
        asset.type,
        asset.packId,
        this.packs.get(asset.packId)?.name || "",
        asset.key || "",
        asset.rootNote || "",
        asset.description || "",
        asset.tags.join(" "),
      ]
        .join(" ")
        .toLowerCase()
    );
  }

  // --- Queries ----------------------------------------------------------

  listPacks(): LibraryPackSummary[] {
    return Array.from(this.packs.values())
      .map((pack) => {
        const audioFiles = new Set(pack.assets.map((a) => a.file));
        let audioCount = 0;
        let audioBytes = 0;
        for (const asset of pack.assets) {
          if (asset.type === "drumkit") continue;
          audioCount++;
          audioBytes += asset.sizeBytes || 0;
        }
        // Built-in packs expose their embedded audio map; user packs are local.
        if (!audioCount && audioFiles.size) audioCount = audioFiles.size;
        return {
          pack,
          assetCount: pack.assets.length,
          audioCount,
          audioBytes,
          builtin: pack.builtin === true || isBuiltinPackId(pack.id),
        };
      })
      .sort((a, b) => {
        if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
        return a.pack.name.localeCompare(b.pack.name);
      });
  }

  getPack(packId: string): SamplePack | undefined {
    return this.packs.get(packId);
  }

  getPackAssets(packId: string): SampleAsset[] {
    const pack = this.packs.get(packId);
    return pack ? [...pack.assets] : [];
  }

  getAsset(idOrName: string): SampleAsset | undefined {
    if (!idOrName) return undefined;
    const byId = this.assets.get(idOrName);
    if (byId) return byId;
    const needle = idOrName.toLowerCase();
    let match: SampleAsset | undefined;
    for (const asset of this.assets.values()) {
      if (asset.name.toLowerCase() === needle) return asset;
      if (!match && asset.id.toLowerCase() === needle) match = asset;
    }
    if (match) return match;
    for (const asset of this.assets.values()) {
      if (asset.name.toLowerCase().includes(needle)) return asset;
    }
    return undefined;
  }

  listAssets(filter: LibraryFilter = {}): SampleAsset[] {
    const list: SampleAsset[] = [];
    for (const asset of this.assets.values()) {
      if (filter.packId && asset.packId !== filter.packId) continue;
      if (filter.category && filter.category !== "all" && categoryOf(asset.type) !== filter.category) {
        continue;
      }
      if (filter.type && filter.type !== "all" && asset.type !== filter.type) continue;
      if (filter.favoritesOnly && !this.favorites.has(asset.id)) continue;
      if (filter.tags && filter.tags.length > 0) {
        const tags = new Set(asset.tags.map((t) => t.toLowerCase()));
        if (!filter.tags.every((t) => tags.has(t.toLowerCase()))) continue;
      }
      if (filter.key) {
        const key = (asset.key || asset.rootNote || "").toLowerCase();
        if (key !== filter.key.toLowerCase()) continue;
      }
      const hasBpmFilter = filter.bpmMin !== undefined || filter.bpmMax !== undefined;
      if (hasBpmFilter) {
        if (asset.bpm === undefined) continue;
        if (filter.bpmMin !== undefined && asset.bpm < filter.bpmMin) continue;
        if (filter.bpmMax !== undefined && asset.bpm > filter.bpmMax) continue;
      }
      list.push(asset);
    }
    return list;
  }

  searchSamples(query = "", filter: LibraryFilter = {}): SampleAsset[] {
    const base = this.listAssets(filter);
    const q = query.trim().toLowerCase();
    const filtered = q
      ? base.filter((asset) => (this.searchIndex.get(asset.id) || "").includes(q))
      : base;
    const sorted = sortAssets(filtered, filter.sort || "relevance", q);
    return filter.limit && filter.limit > 0 ? sorted.slice(0, filter.limit) : sorted;
  }

  listTags(): Array<{ tag: string; count: number }> {
    const counts = new Map<string, number>();
    for (const asset of this.assets.values()) {
      for (const tag of asset.tags) {
        const t = tag.toLowerCase();
        counts.set(t, (counts.get(t) || 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  listKeys(): string[] {
    const keys = new Set<string>();
    for (const asset of this.assets.values()) {
      if (asset.key) keys.add(asset.key);
    }
    return Array.from(keys).sort();
  }

  listTypes(): AssetType[] {
    const types = new Set<AssetType>();
    for (const asset of this.assets.values()) types.add(asset.type);
    return Array.from(types).sort();
  }

  categoryCounts(): Record<AssetCategory, number> {
    const counts = {
      drums: 0,
      kits: 0,
      bass: 0,
      melodic: 0,
      vocals: 0,
      loops: 0,
      fx: 0,
      other: 0,
    } as Record<AssetCategory, number>;
    for (const asset of this.assets.values()) {
      counts[categoryOf(asset.type)] += 1;
    }
    return counts;
  }

  getFavorites(): string[] {
    return Array.from(this.favorites);
  }

  isFavorite(id: string): boolean {
    return this.favorites.has(id);
  }

  async toggleFavorite(id: string): Promise<boolean> {
    if (!this.assets.has(id)) return false;
    const next = !this.favorites.has(id);
    if (next) this.favorites.add(id);
    else this.favorites.delete(id);
    this.notify();
    try {
      await saveFavoriteIds(Array.from(this.favorites));
    } catch (err) {
      logWarn("Could not persist favorites (kept in memory)", err);
    }
    return next;
  }

  getStats(): LibraryStats {
    const byType: Record<string, number> = {};
    const byCategory: Record<string, number> = {};
    let builtinAssets = 0;
    let userAssets = 0;
    let totalAudioBytes = 0;
    let userAudioBytes = 0;
    for (const asset of this.assets.values()) {
      byType[asset.type] = (byType[asset.type] || 0) + 1;
      const cat = categoryOf(asset.type);
      byCategory[cat] = (byCategory[cat] || 0) + 1;
      if (asset.packId.startsWith("cratelab-core-")) {
        builtinAssets++;
        totalAudioBytes += asset.sizeBytes || 0;
      } else {
        userAssets++;
        userAudioBytes += asset.sizeBytes || 0;
        totalAudioBytes += asset.sizeBytes || 0;
      }
    }
    return {
      totalAssets: this.assets.size,
      builtinAssets,
      userAssets,
      totalAudioBytes,
      userAudioBytes,
      packCount: this.packs.size,
      builtinPackCount: CORE_PACKS.length,
      userPackCount: this.packs.size - CORE_PACKS.length,
      favoriteCount: this.favorites.size,
      byType,
      byCategory,
    };
  }

  isUserPack(packId: string): boolean {
    const pack = this.packs.get(packId);
    return Boolean(pack && !pack.builtin && !isBuiltinPackId(packId));
  }

  // --- Audio access -----------------------------------------------------

  private assertAsset(id: string): SampleAsset {
    const asset = this.assets.get(id);
    if (!asset) throw new Error(`Sample "${id}" was not found in the library.`);
    return asset;
  }

  private async resolveAudioSource(asset: SampleAsset): Promise<Blob | ArrayBuffer> {
    const stored = this.userAssetRecords.get(asset.id);
    if (stored?.blob) return stored.blob;
    const pack = this.packs.get(asset.packId);
    const dataUrl = asset.dataUrl || pack?.audio?.[asset.file];
    if (dataUrl) {
      if (dataUrl.startsWith("data:")) return dataUrlToArrayBuffer(dataUrl);
      const res = await fetch(dataUrl);
      if (!res.ok) throw new Error(`Could not fetch audio for "${asset.name}" (HTTP ${res.status}).`);
      return await res.arrayBuffer();
    }
    throw new Error(
      `Missing audio file for "${asset.name}" (${asset.file}). Re-import the pack or delete it.`
    );
  }

  async getAudioBuffer(id: string): Promise<AudioBuffer> {
    const cached = this.buffers.get(id);
    if (cached) return cached;
    const pending = this.bufferPromises.get(id);
    if (pending) return pending;
    const asset = this.assertAsset(id);

    const task = (async () => {
      const source = await this.resolveAudioSource(asset);
      const arrayBuffer = source instanceof Blob ? await source.arrayBuffer() : source;
      if (!arrayBuffer || arrayBuffer.byteLength < 44) {
        throw new Error(`Audio file for "${asset.name}" is empty or corrupt.`);
      }
      const ctx = audioEngine.ensureContext();
      let decoded: AudioBuffer;
      try {
        // decodeAudioData detaches its input, so always hand it a copy.
        decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
      } catch (err) {
        throw new Error(
          `Could not decode "${asset.name}" — the file may be corrupt or use an unsupported codec.`
        );
      }
      this.buffers.set(id, decoded);
      if (!asset.waveformPeaks || asset.waveformPeaks.length < 8) {
        try {
          const computed = computeWaveformPeaks(decoded, PEAK_BUCKETS);
          this.peaksCache.set(id, computed.peaks);
          if (this.userAssetRecords.has(id)) {
            await updateStoredAssetPeaks(id, computed.peaks);
          }
        } catch (err) {
          logWarn(`Could not compute peaks for ${asset.name}`, err);
        }
      }
      return decoded;
    })();

    this.bufferPromises.set(id, task);
    try {
      return await task;
    } finally {
      this.bufferPromises.delete(id);
    }
  }

  /** Returns known peaks synchronously (manifest peaks or cached peaks). */
  getPeaksSync(id: string, buckets = PEAK_BUCKETS): number[] {
    const asset = this.assets.get(id);
    if (asset?.waveformPeaks && isValidPeaks(asset.waveformPeaks)) {
      return resamplePeaksCached(asset.waveformPeaks, buckets);
    }
    if (asset?.type === "drumkit" && asset.kitLanes) {
      // Kit rows show a composite of their lane waveforms (max envelope). Cache
      // the composite per asset object/bucket width.
      let byBuckets = kitPeaksCache.get(asset);
      const cachedKit = byBuckets?.get(buckets);
      if (cachedKit) return cachedKit;
      let hasLane = false;
      const out = new Array(buckets).fill(0);
      for (const lane of DRUM_LANE_IDS) {
        const ref = asset.kitLanes?.[lane];
        const laneAsset = ref ? this.assets.get(ref) : undefined;
        if (!laneAsset?.waveformPeaks || !isValidPeaks(laneAsset.waveformPeaks)) continue;
        hasLane = true;
        const lanePeaks = resamplePeaksCached(laneAsset.waveformPeaks, buckets);
        for (let i = 0; i < out.length; i++) {
          const v = lanePeaks[i] || 0;
          if (v > out[i]) out[i] = v;
        }
      }
      if (hasLane) {
        if (!byBuckets) {
          byBuckets = new Map();
          kitPeaksCache.set(asset, byBuckets);
        }
        byBuckets.set(buckets, out);
        return out;
      }
    }
    const cached = this.peaksCache.get(id);
    if (cached) return resamplePeaksCached(cached, buckets);
    return new Array(buckets).fill(0);
  }

  async getPeaks(id: string, buckets = PEAK_BUCKETS): Promise<number[]> {
    const asset = this.assertAsset(id);
    if (asset.waveformPeaks && isValidPeaks(asset.waveformPeaks)) {
      return resamplePeaksCached(asset.waveformPeaks, buckets);
    }
    const cached = this.peaksCache.get(id) || (await readCachedPeaks(id));
    if (cached && isValidPeaks(cached)) {
      this.peaksCache.set(id, cached);
      return resamplePeaksCached(cached, buckets);
    }
    try {
      const buffer = await this.getAudioBuffer(id);
      const computed = computeWaveformPeaks(buffer, PEAK_BUCKETS);
      this.peaksCache.set(id, computed.peaks);
      await cachePeaks(id, computed.peaks);
      return resamplePeaksCached(computed.peaks, buckets);
    } catch (err) {
      logWarn(`Waveform unavailable for ${asset.name}`, err);
      return new Array(buckets).fill(0);
    }
  }

  getDuration(id: string): number | undefined {
    const asset = this.assets.get(id);
    return asset?.durationSec;
  }

  // --- Preview ----------------------------------------------------------

  getPreviewId(): string | null {
    return this.previewId;
  }

  /**
   * Auditions one asset, or a short lane sequence for a drum kit. Decoding is
   * cancellable: starting/stopping another preview invalidates this request.
   */
  async preview(id: string, options: LibraryPreviewOptions = {}): Promise<void> {
    const asset = this.assertAsset(id);
    this.stopPreview();
    const token = this.previewToken;
    const ctx = audioEngine.ensureContext();

    type Scheduled = { buffer: AudioBuffer; delay: number; loop: boolean; offset: number };
    const schedule: Scheduled[] = [];

    if (asset.type === "drumkit") {
      if (!asset.kitLanes) throw new Error(`Kit "${asset.name}" has no lane mapping.`);
      const order: DrumLaneId[] = ["kick", "snare", "hatClosed", "hatOpen", "perc", "sub808"];
      let delay = 0;
      for (const lane of order) {
        const ref = asset.kitLanes[lane];
        if (!ref) continue;
        try {
          const buffer = await this.getAudioBuffer(ref);
          if (token !== this.previewToken) return;
          schedule.push({ buffer, delay, loop: false, offset: 0 });
          delay += 0.2;
        } catch {
          // A broken lane must not prevent auditioning the rest of the kit.
        }
      }
      if (schedule.length === 0) {
        throw new Error(`Kit "${asset.name}" has no playable lane samples.`);
      }
    } else {
      const buffer = await this.getAudioBuffer(id);
      if (token !== this.previewToken) return;
      const offset = Math.max(0, Math.min(buffer.duration - 0.01, options.offsetSec ?? 0));
      schedule.push({ buffer, delay: 0, loop: Boolean(options.loop), offset });
    }

    const gainNode = ctx.createGain();
    const gain = Math.max(0, Math.min(1.5, options.gain ?? 0.9));
    gainNode.gain.value = gain;
    const master = audioEngine.getMasterOutput();
    gainNode.connect(master || ctx.destination);

    const startAt = ctx.currentTime + 0.02;
    let remaining = schedule.length;
    const finalize = () => {
      if (token !== this.previewToken) return;
      this.previewSources = [];
      this.previewId = null;
      this.previewGain = null;
      try {
        gainNode.disconnect();
      } catch {}
      this.onPreviewStateChange?.(null);
    };

    for (const item of schedule) {
      const source = ctx.createBufferSource();
      source.buffer = item.buffer;
      source.loop = item.loop;
      source.connect(gainNode);
      source.onended = () => {
        if (token !== this.previewToken) return;
        try {
          source.disconnect();
        } catch {}
        remaining--;
        if (remaining <= 0) finalize();
      };
      source.start(startAt + item.delay, item.offset);
      this.previewSources.push(source);
    }

    this.previewGain = gainNode;
    this.previewId = id;
    this.onPreviewStateChange?.(id);
  }

  stopPreview() {
    this.previewToken++;
    for (const source of this.previewSources) {
      try {
        source.stop();
      } catch {}
      try {
        source.disconnect();
      } catch {}
    }
    this.previewSources = [];
    if (this.previewGain) {
      try {
        this.previewGain.disconnect();
      } catch {}
    }
    this.previewGain = null;
    if (this.previewId !== null) {
      this.previewId = null;
      this.onPreviewStateChange?.(null);
    }
  }

  // --- Drum kit integration --------------------------------------------

  async loadDrumKit(kitAssetId: string): Promise<{ kitName: string; loaded: number; missing: DrumLaneId[] }> {
    const asset = this.assertAsset(kitAssetId);
    if (asset.type !== "drumkit" || !asset.kitLanes) {
      throw new Error(`"${asset.name}" is not a drum-kit asset.`);
    }
    const buffers: Partial<Record<DrumLaneId, AudioBuffer>> = {};
    const names: Partial<Record<DrumLaneId, string>> = {};
    const missing: DrumLaneId[] = [];
    for (const lane of DRUM_LANE_IDS) {
      const ref = asset.kitLanes[lane];
      if (!ref) {
        missing.push(lane);
        continue;
      }
      try {
        buffers[lane] = await this.getAudioBuffer(ref);
        names[lane] = this.assets.get(ref)?.name || `${lane}.wav`;
      } catch (err) {
        missing.push(lane);
        logWarn(`Kit lane ${lane} failed to decode`, err);
      }
    }
    if (Object.keys(buffers).length === 0) {
      throw new Error(`No playable lane samples were found for kit "${asset.name}".`);
    }
    const kitName = `CrateLab ${asset.name}`;
    registerCustomDrumKit(kitName, buffers, names);
    return { kitName, loaded: Object.keys(buffers).length, missing };
  }

  /**
   * Restores a library kit from its display name (e.g. "CrateLab TR-909 House")
   * after a session/project reload. Returns null when it is not a library kit.
   */
  async loadDrumKitByName(
    kitName: string
  ): Promise<{ kitName: string; loaded: number; missing: DrumLaneId[] } | null> {
    await this.init();
    const target = kitName.replace(/^CrateLab\s+/, "").trim().toLowerCase();
    if (!target) return null;
    for (const asset of this.assets.values()) {
      if (asset.type !== "drumkit") continue;
      if (
        asset.name.toLowerCase() === target ||
        `CrateLab ${asset.name}`.toLowerCase() === kitName.toLowerCase()
      ) {
        return this.loadDrumKit(asset.id);
      }
    }
    return null;
  }

  async loadDrumLane(assetId: string, lane: DrumLaneId): Promise<string> {
    const asset = this.assertAsset(assetId);
    const buffer = await this.getAudioBuffer(assetId);
    setDrumLaneSample(lane, buffer, `${asset.name}.wav`);
    return asset.name;
  }

  // --- Import / pack manager -------------------------------------------

  private allocatePackId(requested: string): string {
    // Normalize any caller-provided id into a single `user.` namespace.
    const slug = slugify(requested, "pack").replace(/^user[-._]?/, "") || "pack";
    let base = `user.${slug}`;
    if (isBuiltinPackId(base)) base = `user.import.${slug}`;
    let candidate = base;
    let n = 2;
    while (this.packs.has(candidate)) candidate = `${base}-${n++}`;
    return candidate;
  }

  private allocateAssetId(base: string): string {
    let candidate = base;
    let n = 2;
    while (this.assets.has(candidate)) candidate = `${base}-${n++}`;
    return candidate;
  }

  private registerUserPack(pack: SamplePack, records: StoredAsset[]) {
    const cleanAssets = records.map(stripBlobFields);
    const cleanPack: SamplePack = {
      ...pack,
      assets: cleanAssets,
      audio: undefined,
      builtin: false,
      license: "user-import",
    };
    this.packs.set(cleanPack.id, cleanPack);
    for (const record of records) {
      this.userAssetRecords.set(record.id, record);
      const meta = stripBlobFields(record);
      this.assets.set(meta.id, meta);
      this.indexAsset(meta);
    }
  }

  private async persistUserPack(pack: SamplePack, records: StoredAsset[]): Promise<string[]> {
    const warnings: string[] = [];
    try {
      await saveUserPack(pack, records);
    } catch (err) {
      const message =
        err instanceof LibraryStorageError
          ? err.message
          : `Could not persist the import: ${String((err as Error)?.message || err)}`;
      warnings.push(`${message} The pack is available until you reload CrateLab.`);
      logWarn(message, err);
    }
    return warnings;
  }

  /**
   * Imports loose audio files (or a whole folder) as a local `user-import`
   * pack. Decode failures are skipped and reported instead of aborting the
   * whole import; storage failures keep the pack in memory for the session.
   */
  async importAudioFiles(
    files: File[] | FileList,
    options: { packName?: string } = {}
  ): Promise<ImportResult> {
    const all = Array.from(files);
    const audioFiles = all.filter((file) => isSupportedAudioFile(file.name));
    if (audioFiles.length === 0) {
      throw new Error("No supported audio files were selected (WAV, MP3, OGG, FLAC, M4A, AIFF).");
    }
    const ctx = audioEngine.ensureContext();
    const now = Date.now();
    const packId = this.allocatePackId(`user.import-${now.toString(36)}`);
    const packName =
      options.packName?.trim() ||
      (audioFiles[0] && (audioFiles[0] as File & { webkitRelativePath?: string }).webkitRelativePath
        ? String((audioFiles[0] as any).webkitRelativePath).split("/")[0]
        : `Imported Samples ${new Date(now).toLocaleDateString()}`);

    const records: StoredAsset[] = [];
    const skipped: ImportResult["skipped"] = [];
    const usedIds = new Set<string>();

    for (const file of audioFiles) {
      try {
        const raw = await file.arrayBuffer();
        const decoded = await ctx.decodeAudioData(raw.slice(0));
        const peaks = computeWaveformPeaks(decoded, PEAK_BUCKETS);
        const type = inferAssetTypeFromName(file.name);
        const bpm = inferBpmFromName(file.name);
        const key = inferKeyFromName(file.name);
        const rootNote = key && /^[A-G][#b]?\d$/.test(key) ? key : undefined;
        const baseId = `user.${packId.replace(/^user\./, "")}.${slugify(titleFromFilename(file.name), "sample")}`;
        let assetId = this.allocateAssetId(baseId);
        while (usedIds.has(assetId)) assetId = this.allocateAssetId(`${baseId}-${records.length + 2}`);
        usedIds.add(assetId);
        const fileName = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        const record: StoredAsset = {
          id: assetId,
          packId,
          name: titleFromFilename(file.name),
          type: type === "drumkit" ? "other" : type,
          file: fileName,
          durationSec: Number(decoded.duration.toFixed(3)),
          bpm,
          key,
          rootNote,
          tags: uniqueStrings([...inferTagsFromName(file.name), type, "user-import"]).slice(0, 8),
          license: "user-import",
          author: "Local import",
          source: "User-imported audio (local only)",
          description: `Imported from ${fileName}. Stored locally and never redistributed.`,
          waveformPeaks: peaks.peaks,
          drumLane: inferDrumLaneFromName(file.name, type),
          channels: decoded.numberOfChannels,
          sampleRate: decoded.sampleRate,
          sizeBytes: file.size,
          createdAt: now,
          userImported: true,
          blob: file.slice(0, file.size, mimeForFile(file)),
          mime: mimeForFile(file),
          fileName,
        };
        records.push(record);
      } catch (err) {
        skipped.push({
          file: file.name,
          reason: `Could not decode (${String((err as Error)?.message || err)})`,
        });
      }
    }

    if (records.length === 0) {
      throw new Error(
        `None of the selected files could be decoded. ${skipped
          .slice(0, 3)
          .map((s) => `${s.file}: ${s.reason}`)
          .join(" ")}`
      );
    }

    const pack: SamplePack = {
      id: packId,
      name: packName,
      version: "1.0.0",
      schemaVersion: 1,
      description: `Local import of ${records.length} file${records.length === 1 ? "" : "s"}.`,
      author: "Local user",
      license: "user-import",
      tags: ["user-import"],
      builtin: false,
      createdAt: now,
      assets: records.map(stripBlobFields),
    };
    const warnings = await this.persistUserPack(pack, records);
    this.registerUserPack(pack, records);
    this.notify();
    return {
      pack: this.packs.get(packId) || pack,
      added: records.length,
      skipped,
      persisted: warnings.length === 0,
      warnings,
    };
  }

  /**
   * Imports a pack manifest (JSON). Audio may be embedded as data URLs in
   * `audio`, inline `dataUrl` fields, or supplied as companion files from the
   * same folder. Imported licenses are always forced to `user-import`.
   */
  async importPackManifest(
    manifestText: string,
    companionFiles: File[] = []
  ): Promise<ImportResult> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(manifestText);
    } catch (err) {
      throw new Error(`Pack manifest is not valid JSON: ${String((err as Error)?.message || err)}`);
    }
    const validation = validateSamplePack(parsed);
    if (!validation.pack) {
      throw new Error(
        `Invalid pack manifest:\n• ${validation.errors.slice(0, 8).join("\n• ")}${
          validation.errors.length > 8 ? `\n• (+${validation.errors.length - 8} more)` : ""
        }`
      );
    }
    const pack = validation.pack;
    const ctx = audioEngine.ensureContext();
    const byName = new Map<string, File>();
    for (const file of companionFiles) {
      byName.set(file.name, file);
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
      if (rel) byName.set(rel, file);
    }

    const now = Date.now();
    const packId = this.allocatePackId(`user.${slugify(pack.name || pack.id)}-${now.toString(36)}`);
    const records: StoredAsset[] = [];
    const skipped: ImportResult["skipped"] = [];
    const warnings: string[] = [
      "Imported packs are stored locally only and their license is recorded as user-import.",
    ];
    const idMap = new Map<string, string>();

    for (const asset of pack.assets) {
      if (asset.type === "drumkit") continue;
      let file: File | undefined;
      if (asset.file) {
        file = byName.get(asset.file) || byName.get(asset.file.split("/").pop() || "");
        if (!file) {
          for (const [name, candidate] of byName) {
            if (name.endsWith(`/${asset.file}`) || name.endsWith(asset.file)) {
              file = candidate;
              break;
            }
          }
        }
      }
      const dataUrl = asset.dataUrl || pack.audio?.[asset.file];
      try {
        let decoded: AudioBuffer;
        let blob: Blob;
        let fileName = asset.file;
        if (file) {
          const raw = await file.arrayBuffer();
          decoded = await ctx.decodeAudioData(raw.slice(0));
          blob = file.slice(0, file.size, mimeForFile(file));
          fileName = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        } else if (dataUrl) {
          const raw = dataUrl.startsWith("data:")
            ? dataUrlToArrayBuffer(dataUrl)
            : await (async () => {
                const res = await fetch(dataUrl);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                return res.arrayBuffer();
              })();
          decoded = await ctx.decodeAudioData(raw.slice(0));
          const mimeMatch = dataUrl?.match(/^data:([^;,]+)/i);
          blob = new Blob([raw], { type: mimeMatch?.[1] || "audio/wav" });
          warnings.push(`Asset "${asset.name}" has no companion file; using embedded audio.`);
        } else {
          throw new Error("no audio file or data URL found");
        }
        const peaks = computeWaveformPeaks(decoded, PEAK_BUCKETS);
        const requestedId = asset.id || `user.${slugify(asset.name)}`;
        const assetId = this.assets.has(requestedId)
          ? this.allocateAssetId(`${packId}.${slugify(asset.name, "sample")}`)
          : requestedId;
        idMap.set(asset.id, assetId);
        const record: StoredAsset = {
          ...asset,
          id: assetId,
          packId,
          license: "user-import",
          author: asset.author || "Local import",
          source: asset.source || "User-imported pack (local only)",
          durationSec: Number(decoded.duration.toFixed(3)),
          channels: decoded.numberOfChannels,
          sampleRate: decoded.sampleRate,
          waveformPeaks: peaks.peaks,
          sizeBytes: blob.size,
          createdAt: now,
          userImported: true,
          dataUrl: undefined,
          blob,
          mime: blob.type || "audio/wav",
          fileName,
        };
        records.push(record);
      } catch (err) {
        skipped.push({
          file: `${asset.name} (${asset.file || "virtual"})`,
          reason: String((err as Error)?.message || err),
        });
      }
    }

    // Preserve drum-kit definitions from the manifest, remapping every lane to
    // the (possibly renamed) imported asset id. Kits carry no audio blob.
    for (const asset of pack.assets) {
      if (asset.type !== "drumkit") continue;
      const mappedLanes: Partial<Record<DrumLaneId, string>> = {};
      for (const lane of DRUM_LANE_IDS) {
        const ref = asset.kitLanes?.[lane];
        if (!ref) continue;
        const mapped = idMap.get(ref);
        if (mapped) mappedLanes[lane] = mapped;
      }
      if (Object.keys(mappedLanes).length === 0) {
        skipped.push({
          file: `${asset.name} (kit)`,
          reason: "None of the kit's lane samples were imported.",
        });
        continue;
      }
      const kitId = this.assets.has(asset.id)
        ? this.allocateAssetId(`${packId}.${slugify(asset.name, "kit")}`)
        : asset.id;
      records.push({
        ...asset,
        id: kitId,
        packId,
        license: "user-import",
        author: asset.author || "Local import",
        source: asset.source || "User-imported kit (local only)",
        kitLanes: mappedLanes,
        dataUrl: undefined,
        durationSec: undefined,
        sizeBytes: undefined,
        createdAt: now,
        userImported: true,
        mime: "",
        fileName: "",
        blob: undefined,
      });
      if (Object.keys(mappedLanes).length < DRUM_LANE_IDS.length) {
        warnings.push(`Kit "${asset.name}" imported with ${Object.keys(mappedLanes).length}/6 lanes.`);
      }
    }

    if (records.length === 0) {
      throw new Error(
        `No audio assets could be imported from "${pack.name}". ${
          skipped.slice(0, 3).map((s) => `${s.file}: ${s.reason}`).join(" ")
        }`
      );
    }

    const importedPack: SamplePack = {
      ...pack,
      id: packId,
      name: pack.name,
      version: pack.version || "1.0.0",
      license: "user-import",
      builtin: false,
      createdAt: now,
      audio: undefined,
      assets: records.map(stripBlobFields),
    };

    const persistWarnings = await this.persistUserPack(importedPack, records);
    warnings.push(...persistWarnings);
    this.registerUserPack(importedPack, records);
    this.notify();
    return {
      pack: this.packs.get(packId) || importedPack,
      added: records.length,
      skipped,
      persisted: persistWarnings.length === 0,
      warnings,
    };
  }

  /**
   * Handles a mixed folder drop: a `.json` manifest imports as a pack (with
   * companion audio), otherwise every audio file becomes a user pack.
   */
  async importFilesOrFolder(files: File[] | FileList): Promise<ImportResult> {
    const all = Array.from(files);
    const manifest = all.find((f) => /\.json$/i.test(f.name));
    if (manifest) {
      const text = await manifest.text();
      return this.importPackManifest(
        text,
        all.filter((f) => f !== manifest)
      );
    }
    return this.importAudioFiles(all);
  }

  exportPackManifest(packId: string): string {
    const pack = this.packs.get(packId);
    if (!pack) throw new Error(`Pack "${packId}" was not found.`);
    const payload = {
      schemaVersion: 1,
      id: pack.id,
      name: pack.name,
      version: pack.version,
      description: pack.description,
      author: pack.author,
      license: pack.license,
      sourceUrl: pack.sourceUrl,
      tags: pack.tags,
      assets: pack.assets.map((asset) => ({
        id: asset.id,
        name: asset.name,
        type: asset.type,
        file: asset.file,
        durationSec: asset.durationSec,
        bpm: asset.bpm,
        key: asset.key,
        rootNote: asset.rootNote,
        tags: asset.tags,
        license: asset.license,
        author: asset.author,
        source: asset.source,
        description: asset.description,
        drumLane: asset.drumLane,
        kitLanes: asset.kitLanes,
      })),
    };
    return JSON.stringify(payload, null, 2);
  }

  async deletePack(packId: string): Promise<void> {
    if (!this.isUserPack(packId)) {
      throw new Error("Built-in packs cannot be deleted.");
    }
    try {
      await deleteUserPack(packId);
    } catch (err) {
      throw err;
    }
    const pack = this.packs.get(packId);
    if (pack) {
      if (this.previewId && pack.assets.some((a) => a.id === this.previewId)) {
        this.stopPreview();
      }
      for (const asset of pack.assets) {
        this.assets.delete(asset.id);
        this.searchIndex.delete(asset.id);
        this.buffers.delete(asset.id);
        this.bufferPromises.delete(asset.id);
        this.peaksCache.delete(asset.id);
        this.favorites.delete(asset.id);
        this.userAssetRecords.delete(asset.id);
        const url = this.objectUrls.get(asset.id);
        if (url) {
          try {
            URL.revokeObjectURL(url);
          } catch {}
          this.objectUrls.delete(asset.id);
        }
      }
    }
    this.packs.delete(packId);
    try {
      await saveFavoriteIds(Array.from(this.favorites));
    } catch {}
    this.notify();
  }

  async clearImportedPacks(): Promise<void> {
    await clearLibraryStore();
    if (this.previewId) this.stopPreview();
    for (const pack of Array.from(this.packs.values())) {
      if (this.isUserPack(pack.id)) {
        this.packs.delete(pack.id);
        for (const asset of pack.assets) {
          this.assets.delete(asset.id);
          this.searchIndex.delete(asset.id);
          this.buffers.delete(asset.id);
          this.peaksCache.delete(asset.id);
          this.favorites.delete(asset.id);
          this.userAssetRecords.delete(asset.id);
          const url = this.objectUrls.get(asset.id);
          if (url) {
            try {
              URL.revokeObjectURL(url);
            } catch {}
            this.objectUrls.delete(asset.id);
          }
        }
      }
    }
    this.notify();
  }

  // --- Misc -------------------------------------------------------------

  async getStorageEstimate() {
    return estimateLibraryStorage();
  }

  canPersist(): boolean {
    return isIndexedDbAvailable();
  }

  getAssetObjectUrl(id: string): string | null {
    const stored = this.userAssetRecords.get(id);
    if (!stored?.blob) return null;
    const existing = this.objectUrls.get(id);
    if (existing) return existing;
    const url = URL.createObjectURL(stored.blob);
    this.objectUrls.set(id, url);
    return url;
  }

  downloadAsset(id: string): void {
    const asset = this.assertAsset(id);
    const url =
      this.getAssetObjectUrl(id) ||
      asset.dataUrl ||
      this.packs.get(asset.packId)?.audio?.[asset.file];
    if (!url) throw new Error(`No downloadable audio for "${asset.name}".`);
    const a = document.createElement("a");
    a.href = url;
    const safe = asset.name.replace(/[^a-z0-9]+/gi, "_");
    const storedName = this.userAssetRecords.get(id)?.fileName || "";
    const extMatch = storedName.match(/\.[a-z0-9]+$/i);
    a.download = `${safe}${extMatch ? extMatch[0] : ".wav"}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (url.startsWith("blob:")) {
      window.setTimeout(() => {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }, 30000);
      this.objectUrls.delete(id);
    }
  }

  // --- Sample intelligence -------------------------------------------------

  /** Analysis record for an asset, when it has been computed/stored. */
  getAnalysis(id: string): SampleAnalysis | undefined {
    return this.analyses.get(id);
  }

  /** Analysis for any asset sharing the same content (hash dedup). */
  getAnalysisByHash(hash: string): SampleAnalysis | undefined {
    return this.analysisByHash.get(hash);
  }

  listAnalyses(): Array<{ asset: SampleAsset; analysis: SampleAnalysis }> {
    const out: Array<{ asset: SampleAsset; analysis: SampleAnalysis }> = [];
    for (const [assetId, analysis] of this.analyses) {
      const asset = this.assets.get(assetId);
      if (asset) out.push({ asset, analysis });
    }
    return out;
  }

  /**
   * Analyses one asset, reusing stored results and content-hash matches.
   * Drum-kit definitions have no audio and are skipped.
   */
  async analyzeAsset(id: string, options: AnalysisOptions = {}): Promise<SampleAnalysis> {
    const asset = this.assertAsset(id);
    if (asset.type === "drumkit") {
      throw new Error(`"${asset.name}" is a drum-kit definition; analyse its lane samples instead.`);
    }
    const existing = this.analyses.get(id);
    if (existing) return existing;
    const pending = this.analysisPromises.get(id);
    if (pending) return pending;

    const task = (async () => {
      const buffer = await this.getAudioBuffer(id);
      const channels: Float32Array[] = [];
      for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
      const analysis = analyzeSample(
        { sampleRate: buffer.sampleRate, channels },
        {
          ...options,
          // Library metadata is authoritative for tempo: use it to lock the
          // beat grid when present (the detector still fills in groove/key).
          bpmHint: options.bpmHint ?? asset.bpm,
        }
      );
      this.analyses.set(id, analysis);
      this.analysisByHash.set(analysis.contentHash, analysis);
      try {
        await saveAnalysis({
          assetId: id,
          contentHash: analysis.contentHash,
          analysis,
          savedAt: Date.now(),
          analysisVersion: analysis.version,
        });
      } catch (err) {
        logWarn(`Could not persist analysis for ${asset.name}`, err);
      }
      this.notify();
      return analysis;
    })();

    this.analysisPromises.set(id, task);
    try {
      return await task;
    } finally {
      this.analysisPromises.delete(id);
    }
  }

  /**
   * Analyses many assets with progress reporting. Failures are collected, not
   * thrown, so one broken import cannot abort a library scan.
   */
  async analyzeAssets(
    ids: string[],
    options: AnalysisOptions & {
      onProgress?: (done: number, total: number, assetId: string) => void;
    } = {}
  ): Promise<{ analyzed: number; failed: Array<{ id: string; error: string }> }> {
    let analyzed = 0;
    const failed: Array<{ id: string; error: string }> = [];
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      if (options.signal?.aborted) break;
      try {
        await this.analyzeAsset(id, options);
        analyzed++;
      } catch (err) {
        failed.push({ id, error: String((err as Error)?.message || err) });
      }
      options.onProgress?.(i + 1, ids.length, id);
    }
    return { analyzed, failed };
  }

  /** Ids that still need analysis (skips drum kits). */
  unanalyzedAssetIds(): string[] {
    const out: string[] = [];
    for (const asset of this.assets.values()) {
      if (asset.type === "drumkit") continue;
      if (!this.analyses.has(asset.id)) out.push(asset.id);
    }
    return out;
  }

  private collectionItems(): CollectionItem[] {
    const items: CollectionItem[] = [];
    for (const [assetId, analysis] of this.analyses) {
      const asset = this.assets.get(assetId);
      if (!asset) continue;
      items.push({ id: assetId, assetType: asset.type, analysis });
    }
    return items;
  }

  autoCollections(): CollectionMatch[] {
    return buildAutoCollections(this.collectionItems());
  }

  /** Assets that are exact or near duplicates of another asset. */
  findDuplicates(): DuplicateGroup[] {
    const candidates = this.collectionItems().map((item) => ({ id: item.id, analysis: item.analysis }));
    return findDuplicates(candidates);
  }

  /** Assets most similar to the given one (harmonic/timbral/similarity blend). */
  findSimilar(id: string, limit = 8): SimilarityMatch[] {
    const analysis = this.analyses.get(id);
    if (!analysis) return [];
    const candidates = this.collectionItems()
      .filter((item) => item.id !== id)
      .map((item) => ({ id: item.id, analysis: item.analysis }));
    return findSimilar(analysis, candidates, { limit });
  }

  getAnalysisStats(): { analyzed: number; total: number; byRole: Record<string, number> } {
    const byRole: Record<string, number> = {};
    for (const analysis of this.analyses.values()) {
      byRole[analysis.role] = (byRole[analysis.role] || 0) + 1;
    }
    return {
      analyzed: this.analyses.size,
      total: this.assets.size,
      byRole,
    };
  }
}

export const libraryClient = new LibraryClient();
