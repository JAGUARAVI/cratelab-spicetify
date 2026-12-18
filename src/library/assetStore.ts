import type { SampleAsset, SamplePack } from "./types";

/**
 * IndexedDB persistence for the CrateLab library.
 *
 * Built-in packs live in the bundle and are never written to disk. Only
 * user-imported audio (blobs), their pack metadata, favorites and a waveform
 * peaks cache are stored here. Every operation degrades gracefully: if
 * IndexedDB is unavailable, callers can still use the in-memory library and
 * surface a persistence warning.
 */

export interface StoredAsset extends SampleAsset {
  /** Audio blob for playable assets; drum-kit definitions have no blob. */
  blob?: Blob;
  mime: string;
  fileName: string;
}

export type StoredPack = Omit<SamplePack, "assets" | "audio">;

export interface LibrarySnapshot {
  packs: SamplePack[];
  assets: StoredAsset[];
}

const DB_NAME = "cratelab_library_v1";
const DB_VERSION = 2;
const STORE_PACKS = "packs";
const STORE_ASSETS = "assets";
const STORE_META = "meta";
const STORE_ANALYSIS = "analysis";

export class LibraryStorageError extends Error {
  readonly code: "unavailable" | "quota" | "blocked" | "unknown";

  constructor(message: string, code: LibraryStorageError["code"] = "unknown", cause?: unknown) {
    super(message);
    this.name = "LibraryStorageError";
    this.code = code;
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

let dbPromise: Promise<IDBDatabase> | null = null;
let unavailableReason: string | null = null;

export function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

function openDb(): Promise<IDBDatabase> {
  if (unavailableReason) {
    return Promise.reject(new LibraryStorageError(unavailableReason, "unavailable"));
  }
  if (!isIndexedDbAvailable()) {
    unavailableReason = "IndexedDB is not available in this environment.";
    return Promise.reject(new LibraryStorageError(unavailableReason, "unavailable"));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const fail = (err: unknown, code: LibraryStorageError["code"] = "unknown") => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      dbPromise = null;
      reject(new LibraryStorageError("Could not open the CrateLab library database.", code, err));
    };
    timer = setTimeout(() => {
      fail(new Error("IndexedDB open timed out after 8s."), "blocked");
    }, 8000);
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PACKS)) {
        db.createObjectStore(STORE_PACKS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_ASSETS)) {
        const store = db.createObjectStore(STORE_ASSETS, { keyPath: "id" });
        store.createIndex("packId", "packId", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains(STORE_ANALYSIS)) {
        const store = db.createObjectStore(STORE_ANALYSIS, { keyPath: "assetId" });
        store.createIndex("contentHash", "contentHash", { unique: false });
      }
    };
    req.onsuccess = () => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => fail(req.error);
    req.onblocked = () => fail(new Error("IndexedDB upgrade blocked by another tab."), "blocked");
  });
  return dbPromise;
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Transaction aborted."));
  });
}

function asStorageError(err: unknown, context: string): LibraryStorageError {
  if (err instanceof LibraryStorageError) return err;
  if (typeof DOMException !== "undefined" && err instanceof DOMException) {
    if (err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED") {
      return new LibraryStorageError(
        `${context} failed: browser storage is full. Delete an imported pack and try again.`,
        "quota",
        err
      );
    }
    if (err.name === "InvalidStateError" || err.name === "VersionError") {
      return new LibraryStorageError(
        `${context} failed: the library database is busy. Reload the page and try again.`,
        "blocked",
        err
      );
    }
  }
  return new LibraryStorageError(`${context} failed: ${String((err as Error)?.message || err)}`, "unknown", err);
}

/** Stores a pack plus its decoded assets in one transaction (atomic). */
export async function saveUserPack(pack: SamplePack, assets: StoredAsset[]): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_PACKS, STORE_ASSETS], "readwrite");
    const done = txDone(tx);
    const { audio: _audio, assets: _assets, ...packMeta } = pack;
    tx.objectStore(STORE_PACKS).put({ ...packMeta, builtin: false });
    const assetStore = tx.objectStore(STORE_ASSETS);
    for (const asset of assets) assetStore.put(asset);
    await done;
  } catch (err) {
    throw asStorageError(err, "Saving the imported pack");
  }
}

export async function loadLibrarySnapshot(): Promise<LibrarySnapshot> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_PACKS, STORE_ASSETS], "readonly");
    const done = txDone(tx);
    const packsReq = tx.objectStore(STORE_PACKS).getAll();
    const assetsReq = tx.objectStore(STORE_ASSETS).getAll();
    const [packMetas, storedAssets] = await Promise.all([
      requestToPromise(packsReq) as Promise<StoredPack[]>,
      requestToPromise(assetsReq) as Promise<StoredAsset[]>,
    ]);
    await done;
    const byPack = new Map<string, StoredAsset[]>();
    for (const asset of storedAssets) {
      const list = byPack.get(asset.packId) || [];
      list.push(asset);
      byPack.set(asset.packId, list);
    }
    const packs: SamplePack[] = packMetas
      .filter((p) => p && typeof p.id === "string")
      .map((p) => ({
        ...p,
        schemaVersion: 1,
        builtin: false,
        assets: byPack.get(p.id) || [],
      }));
    return { packs, assets: storedAssets };
  } catch (err) {
    if (err instanceof LibraryStorageError && err.code === "unavailable") {
      return { packs: [], assets: [] };
    }
    throw asStorageError(err, "Loading imported packs");
  }
}

export async function getUserAsset(id: string): Promise<StoredAsset | null> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_ASSETS, "readonly");
    const done = txDone(tx);
    const res = (await requestToPromise(tx.objectStore(STORE_ASSETS).get(id))) as StoredAsset | undefined;
    await done;
    return res || null;
  } catch {
    return null;
  }
}

export async function deleteUserPack(packId: string): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_PACKS, STORE_ASSETS, STORE_META], "readwrite");
    const done = txDone(tx);
    tx.objectStore(STORE_PACKS).delete(packId);
    const assetStore = tx.objectStore(STORE_ASSETS);
    const metaStore = tx.objectStore(STORE_META);
    const index = assetStore.index("packId");
    const cursorReq = index.openKeyCursor(IDBKeyRange.only(packId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        const assetId = String(cursor.primaryKey);
        assetStore.delete(cursor.primaryKey);
        metaStore.delete(`peaks:${assetId}`);
        cursor.continue();
      }
    };
    await done;
  } catch (err) {
    throw asStorageError(err, "Deleting the imported pack");
  }
}

export async function updateStoredAssetPeaks(assetId: string, peaks: number[]): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_ASSETS, "readwrite");
    const done = txDone(tx);
    const store = tx.objectStore(STORE_ASSETS);
    const req = store.get(assetId);
    req.onsuccess = () => {
      const existing = req.result as StoredAsset | undefined;
      if (existing) store.put({ ...existing, waveformPeaks: peaks });
    };
    await done;
  } catch {
    // Peaks are a cache; failing to persist them must never break playback.
  }
}

// --- Meta store: favorites + peaks cache --------------------------------

async function getMeta<T>(key: string): Promise<T | null> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_META, "readonly");
    const done = txDone(tx);
    const res = (await requestToPromise(tx.objectStore(STORE_META).get(key))) as
      | { key: string; value: T }
      | undefined;
    await done;
    return res ? res.value : null;
  } catch {
    return null;
  }
}

async function setMeta<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_META, "readwrite");
    const done = txDone(tx);
    tx.objectStore(STORE_META).put({ key, value });
    await done;
  } catch (err) {
    throw asStorageError(err, "Saving library preferences");
  }
}

export async function loadFavoriteIds(): Promise<string[]> {
  const value = await getMeta<unknown>("favorites");
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

export async function saveFavoriteIds(ids: string[]): Promise<void> {
  await setMeta("favorites", Array.from(new Set(ids)));
}

export async function cachePeaks(assetId: string, peaks: number[]): Promise<void> {
  try {
    await setMeta(`peaks:${assetId}`, peaks);
  } catch {
    // Cache only.
  }
}

export async function readCachedPeaks(assetId: string): Promise<number[] | null> {
  const value = await getMeta<unknown>(`peaks:${assetId}`);
  if (!Array.isArray(value) || value.length < 8) return null;
  return value.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
}

// --- Maintenance --------------------------------------------------------

export interface StorageEstimate {
  usageBytes?: number;
  quotaBytes?: number;
  supported: boolean;
}

export async function estimateLibraryStorage(): Promise<StorageEstimate> {
  try {
    if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      return {
        usageBytes: est.usage,
        quotaBytes: est.quota,
        supported: true,
      };
    }
  } catch {
    // Fall through to unsupported.
  }
  return { supported: false };
}

/** Removes every imported pack, favorite and cached peak. Built-ins are untouched. */
export async function clearLibraryStore(): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_PACKS, STORE_ASSETS, STORE_META], "readwrite");
    const done = txDone(tx);
    tx.objectStore(STORE_PACKS).clear();
    tx.objectStore(STORE_ASSETS).clear();
    tx.objectStore(STORE_META).clear();
    await done;
  } catch (err) {
    throw asStorageError(err, "Resetting local library storage");
  }
}

/** Test/debug helper: resets the memoized connection after `clearLibraryStore`. */
export function resetLibraryDbConnection(): void {
  dbPromise = null;
  unavailableReason = null;
}

// ---------------------------------------------------------------------------
// Sample-intelligence analysis cache
// ---------------------------------------------------------------------------

export interface StoredAnalysis {
  /** Library asset id. */
  assetId: string;
  /** Content hash, so re-imports of the same audio reuse the record. */
  contentHash: string;
  /** Serialised SampleAnalysis record. */
  analysis: unknown;
  savedAt: number;
  /** Schema version of the stored analysis. */
  analysisVersion: number;
}

/** Persists one analysis record (best effort: failures are non-fatal). */
export async function saveAnalysis(record: StoredAnalysis): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_ANALYSIS, "readwrite");
    const done = txDone(tx);
    tx.objectStore(STORE_ANALYSIS).put(record);
    await done;
  } catch (err) {
    throw asStorageError(err, "Saving the analysis");
  }
}

export async function loadAnalyses(): Promise<StoredAnalysis[]> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_ANALYSIS, "readonly");
    const done = txDone(tx);
    const result = (await requestToPromise(
      tx.objectStore(STORE_ANALYSIS).getAll()
    )) as StoredAnalysis[];
    await done;
    return result;
  } catch (err) {
    if (err instanceof LibraryStorageError && err.code === "unavailable") return [];
    throw asStorageError(err, "Loading analyses");
  }
}

export async function deleteAnalysis(assetId: string): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_ANALYSIS, "readwrite");
    const done = txDone(tx);
    tx.objectStore(STORE_ANALYSIS).delete(assetId);
    await done;
  } catch (err) {
    throw asStorageError(err, "Deleting the analysis");
  }
}

export async function clearAnalyses(): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_ANALYSIS, "readwrite");
    const done = txDone(tx);
    tx.objectStore(STORE_ANALYSIS).clear();
    await done;
  } catch (err) {
    throw asStorageError(err, "Clearing analyses");
  }
}
