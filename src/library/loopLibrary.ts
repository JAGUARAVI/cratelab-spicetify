/**
 * Local loop library: import a folder of loops, tag/BPM/key metadata, search,
 * audition and drag/load into the project. Everything stays on this machine —
 * there is no marketplace, account or network sync.
 */

export interface LoopEntry {
  id: string;
  name: string;
  fileName: string;
  mime: string;
  sizeBytes: number;
  durationSec: number;
  sampleRate: number;
  channels: number;
  bpm?: number;
  key?: string;
  tags: string[];
  favorite: boolean;
  createdAt: number;
  updatedAt: number;
  /** Content hash, used to skip duplicate imports. */
  sha256: string;
}

export interface LoopAudioInfo {
  durationSec: number;
  sampleRate: number;
  channels: number;
}

export type LoopSort = "recent" | "name" | "bpm" | "duration";

export interface LoopFilter {
  query?: string;
  tag?: string;
  key?: string;
  bpmMin?: number;
  bpmMax?: number;
  favoritesOnly?: boolean;
  sort?: LoopSort;
  limit?: number;
}

export class LoopLibraryError extends Error {
  readonly code: "unavailable" | "quota" | "blocked" | "duplicate" | "unknown";

  constructor(message: string, code: LoopLibraryError["code"] = "unknown", cause?: unknown) {
    super(message);
    this.name = "LoopLibraryError";
    this.code = code;
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

export const LOOP_MARKETPLACE_NOTE = "Local loop library only — no cloud marketplace or account.";
export const LOOP_TAGS = [
  "loop",
  "one-shot",
  "drum",
  "kick",
  "snare",
  "hat",
  "perc",
  "bass",
  "808",
  "keys",
  "pad",
  "pluck",
  "vocal",
  "melody",
  "chord",
  "fx",
  "riser",
  "fill",
  "break",
  "texture",
] as const;

const BPM_TAG = /^(?:bpm)?(\d{2,3})$/i;

export interface InferredLoopMetadata {
  name: string;
  bpm?: number;
  key?: string;
  tags: string[];
}

function titleFromFileName(fileName: string): string {
  return (
    fileName
      .replace(/\.[^.]+$/, "")
      .replace(/[_-]+/g, " ")
      .replace(/\s+/g, " ")
      .replace(/\b(?:bpm|loop|wav|aiff?)\b/gi, "")
      .replace(/\b\d{2,3}\b/g, "")
      .replace(/\b([a-g])(?:maj|min|major|minor|m)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim() || fileName
  );
}

/** Infers BPM, key and tags from a loop's filename (common library naming). */
export function inferLoopMetadata(fileName: string): InferredLoopMetadata {
  const base = fileName.replace(/\.[^.]+$/, "");
  const tokens = base.split(/[^a-z0-9#]+/i).filter(Boolean);
  let bpm: number | undefined;
  let key: string | undefined;
  const tags = new Set<string>();

  for (const token of tokens) {
    const bpmMatch = token.match(BPM_TAG);
    if (bpmMatch) {
      const value = Number(bpmMatch[1]);
      if (value >= 40 && value <= 240 && (bpm === undefined || /bpm/i.test(base))) {
        if (bpm === undefined || token.toLowerCase().includes("bpm")) bpm = value;
      }
    }
  }
  // Explicit `124bpm` / `bpm=124` style wins over a bare number.
  const explicit = base.match(/(\d{2,3})\s*bpm/i) || base.match(/bpm[\s_-]*(\d{2,3})/i);
  if (explicit && Number(explicit[1]) >= 40 && Number(explicit[1]) <= 240) {
    bpm = Number(explicit[1]);
  }

  for (const token of tokens) {
    const match = token.match(/^([a-g])([#b]?)(maj|min|major|minor|m)$/i);
    if (!match) continue;
    const letters = match[1].toUpperCase();
    const accidental = match[2] || "";
    const mode = match[3].toLowerCase();
    const minor = mode === "min" || mode === "minor" || mode === "m";
    key = `${letters}${accidental} ${minor ? "minor" : "major"}`;
    break;
  }

  const lower = base.toLowerCase();
  for (const tag of LOOP_TAGS) {
    if (tag === "one-shot" ? /one.?shot/.test(lower) : new RegExp(`(^|[^a-z])${tag}([^a-z]|$)`, "i").test(lower)) {
      tags.add(tag);
    }
  }
  if (/\b(hi.?hat|hat)\b/i.test(base) && !tags.has("hat")) tags.add("hat");
  if (bpm !== undefined) tags.add(`${bpm} bpm`);
  if (key) tags.add(key);

  return { name: titleFromFileName(fileName), bpm, key, tags: Array.from(tags) };
}

export function normalizeLoopTags(input: string[] | string | undefined): string[] {
  const raw = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(/[,\n]/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of raw) {
    const cleaned = String(value).trim().toLowerCase().replace(/\s+/g, " ");
    if (!cleaned) continue;
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out.slice(0, 32);
}

export function sanitizeLoopEntry(input: unknown): LoopEntry | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  if (typeof raw.id !== "string" || !raw.id) return null;
  const fileName = typeof raw.fileName === "string" && raw.fileName ? raw.fileName : `${raw.id}.wav`;
  const duration = Math.max(0, Number(raw.durationSec) || 0);
  return {
    id: raw.id,
    name:
      typeof raw.name === "string" && raw.name.trim()
        ? raw.name.trim().slice(0, 120)
        : titleFromFileName(fileName),
    fileName,
    mime: typeof raw.mime === "string" && raw.mime ? raw.mime : "audio/wav",
    sizeBytes: Math.max(0, Number(raw.sizeBytes) || 0),
    durationSec: duration,
    sampleRate: Math.max(0, Math.round(Number(raw.sampleRate) || 0)),
    channels: Math.max(0, Math.round(Number(raw.channels) || 0)),
    bpm:
      Number.isFinite(Number(raw.bpm)) && Number(raw.bpm) >= 40 && Number(raw.bpm) <= 300
        ? Math.round(Number(raw.bpm) * 100) / 100
        : undefined,
    key: typeof raw.key === "string" && raw.key.trim() ? raw.key.trim().slice(0, 24) : undefined,
    tags: normalizeLoopTags(raw.tags as string[] | string | undefined),
    favorite: Boolean(raw.favorite),
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now(),
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : Date.now(),
    sha256: typeof raw.sha256 === "string" ? raw.sha256 : "",
  };
}

function makeLoopId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `loop-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `loop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function createLoopEntry(
  file: File,
  info: LoopAudioInfo,
  sha256 = "",
  now = Date.now()
): LoopEntry {
  const inferred = inferLoopMetadata(file.name);
  return {
    id: makeLoopId(),
    name: inferred.name,
    fileName: file.name,
    mime: file.type || "audio/wav",
    sizeBytes: file.size,
    durationSec: Math.max(0, info.durationSec || 0),
    sampleRate: Math.max(0, Math.round(info.sampleRate || 0)),
    channels: Math.max(0, Math.round(info.channels || 0)),
    bpm: inferred.bpm,
    key: inferred.key,
    tags: inferred.tags,
    favorite: false,
    createdAt: now,
    updatedAt: now,
    sha256,
  };
}

/** Case-insensitive search across name, filename, key and tags. */
export function filterLoops(entries: LoopEntry[], filter: LoopFilter = {}): LoopEntry[] {
  const query = (filter.query || "").trim().toLowerCase();
  const terms = query.split(/\s+/).filter(Boolean);
  const tag = filter.tag ? filter.tag.trim().toLowerCase() : "";
  const key = filter.key ? filter.key.trim().toLowerCase() : "";
  let list = (entries || []).filter((entry) => {
    if (filter.favoritesOnly && !entry.favorite) return false;
    if (tag && !entry.tags.includes(tag)) return false;
    if (key) {
      const entryKey = (entry.key || "").toLowerCase();
      if (entryKey !== key && !entryKey.includes(key)) return false;
    }
    if (filter.bpmMin !== undefined && (!entry.bpm || entry.bpm < filter.bpmMin)) return false;
    if (filter.bpmMax !== undefined && (!entry.bpm || entry.bpm > filter.bpmMax)) return false;
    if (terms.length > 0) {
      const haystack = `${entry.name} ${entry.fileName} ${entry.key || ""} ${entry.tags.join(" ")}`.toLowerCase();
      if (!terms.every((term) => haystack.includes(term))) return false;
    }
    return true;
  });
  const sort = filter.sort || "recent";
  list = list.slice().sort((a, b) => {
    if (sort === "name") return a.name.localeCompare(b.name);
    if (sort === "bpm") return (a.bpm || 0) - (b.bpm || 0) || a.name.localeCompare(b.name);
    if (sort === "duration") return a.durationSec - b.durationSec || a.name.localeCompare(b.name);
    return b.createdAt - a.createdAt || a.name.localeCompare(b.name);
  });
  return filter.limit ? list.slice(0, Math.max(1, filter.limit)) : list;
}

export function allLoopTags(entries: LoopEntry[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    for (const tag of entry.tags) counts.set(tag, (counts.get(tag) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

// ---------------------------------------------------------------------------
// IndexedDB persistence
// ---------------------------------------------------------------------------

export function isLoopStorageAvailable(): boolean {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

const DB_NAME = "cratelab_loops_v1";
const DB_VERSION = 1;
const STORE_ENTRIES = "entries";
const STORE_AUDIO = "audio";
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!isLoopStorageAvailable()) {
    return Promise.reject(new LoopLibraryError("Local loop storage is unavailable in this environment.", "unavailable"));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_ENTRIES)) {
        db.createObjectStore(STORE_ENTRIES, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_AUDIO)) {
        db.createObjectStore(STORE_AUDIO, { keyPath: "id" });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(new LoopLibraryError("Could not open local loop storage.", "unknown", req.error));
    };
    req.onblocked = () => {
      dbPromise = null;
      reject(new LoopLibraryError("Loop storage is blocked by another tab.", "blocked"));
    };
  });
  return dbPromise;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Loop storage transaction aborted."));
  });
}

function asLoopError(err: unknown, context: string): LoopLibraryError {
  if (err instanceof LoopLibraryError) return err;
  const name = (err as DOMException)?.name;
  if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED") {
    return new LoopLibraryError(`${context}: storage is full. Delete a loop and try again.`, "quota", err);
  }
  if (name === "InvalidStateError" || name === "VersionError") {
    return new LoopLibraryError(`${context}: loop storage is busy. Reload and try again.`, "blocked", err);
  }
  return new LoopLibraryError(`${context}: ${String((err as Error)?.message || err)}`, "unknown", err);
}

export async function hashLoopBytes(buffer: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return "";
  const digest = await subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface LoopImportResult {
  imported: LoopEntry[];
  skipped: Array<{ fileName: string; reason: string }>;
}

/**
 * Imports files into the local library. `decodeInfo` must decode the real
 * audio (the caller owns the AudioContext); duplicate content is skipped by
 * SHA-256 rather than filename.
 */
export async function importLoopFiles(
  files: File[],
  decodeInfo: (file: File) => Promise<LoopAudioInfo>,
  options: { now?: number } = {}
): Promise<LoopImportResult> {
  const imported: LoopEntry[] = [];
  const skipped: Array<{ fileName: string; reason: string }> = [];
  let db: IDBDatabase;
  try {
    db = await openDb();
  } catch (err) {
    throw asLoopError(err, "Importing loops");
  }
  const existing = await requestToPromise(
    db.transaction(STORE_ENTRIES, "readonly").objectStore(STORE_ENTRIES).getAll()
  ) as LoopEntry[];
  const hashes = new Set(existing.map((entry) => entry.sha256).filter(Boolean));
  for (const file of files) {
    if (!/^audio\//.test(file.type) && !/\.(wav|aif|aiff|flac|mp3|ogg|m4a|opus)$/i.test(file.name)) {
      skipped.push({ fileName: file.name, reason: "not an audio file" });
      continue;
    }
    try {
      const bytes = await file.arrayBuffer();
      const sha256 = await hashLoopBytes(bytes);
      if (sha256 && hashes.has(sha256)) {
        skipped.push({ fileName: file.name, reason: "duplicate content already in the library" });
        continue;
      }
      const info = await decodeInfo(file);
      const entry = createLoopEntry(
        file,
        { durationSec: info.durationSec, sampleRate: info.sampleRate, channels: info.channels },
        sha256,
        (options.now ?? Date.now()) + imported.length
      );
      const tx = db.transaction([STORE_ENTRIES, STORE_AUDIO], "readwrite");
      tx.objectStore(STORE_ENTRIES).put(entry);
      tx.objectStore(STORE_AUDIO).put({ id: entry.id, blob: file });
      await txDone(tx);
      if (sha256) hashes.add(sha256);
      imported.push(entry);
    } catch (err) {
      skipped.push({ fileName: file.name, reason: String((err as Error)?.message || err) });
    }
  }
  return { imported, skipped };
}

export async function listLoops(): Promise<LoopEntry[]> {
  try {
    const db = await openDb();
    const rows = (await requestToPromise(
      db.transaction(STORE_ENTRIES, "readonly").objectStore(STORE_ENTRIES).getAll()
    )) as LoopEntry[];
    return rows.map(sanitizeLoopEntry).filter((entry): entry is LoopEntry => entry !== null);
  } catch {
    return [];
  }
}

export async function getLoopBlob(id: string): Promise<Blob | null> {
  try {
    const db = await openDb();
    const record = (await requestToPromise(
      db.transaction(STORE_AUDIO, "readonly").objectStore(STORE_AUDIO).get(id)
    )) as { id: string; blob: Blob } | undefined;
    return record?.blob instanceof Blob ? record.blob : null;
  } catch (err) {
    throw asLoopError(err, "Reading the loop audio");
  }
}

export async function updateLoop(
  id: string,
  patch: Partial<Pick<LoopEntry, "name" | "bpm" | "key" | "favorite">> & {
    tags?: string[] | string;
  }
): Promise<LoopEntry | null> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_ENTRIES, "readwrite");
    const store = tx.objectStore(STORE_ENTRIES);
    const existing = (await requestToPromise(store.get(id))) as LoopEntry | undefined;
    if (!existing) {
      await txDone(tx);
      return null;
    }
    const merged = sanitizeLoopEntry({
      ...existing,
      ...patch,
      tags: patch.tags !== undefined ? normalizeLoopTags(patch.tags) : existing.tags,
      updatedAt: Date.now(),
    });
    if (!merged) return null;
    store.put(merged);
    await txDone(tx);
    return merged;
  } catch (err) {
    throw asLoopError(err, "Updating the loop");
  }
}

export async function deleteLoop(id: string): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_ENTRIES, STORE_AUDIO], "readwrite");
    tx.objectStore(STORE_ENTRIES).delete(id);
    tx.objectStore(STORE_AUDIO).delete(id);
    await txDone(tx);
  } catch (err) {
    throw asLoopError(err, "Deleting the loop");
  }
}

export function formatLoopDuration(seconds: number): string {
  const value = Math.max(0, Number(seconds) || 0);
  if (value < 10) return `${value.toFixed(2)}s`;
  const m = Math.floor(value / 60);
  const s = Math.round(value % 60);
  return m > 0 ? `${m}:${String(s).padStart(2, "0")}` : `${Math.round(value)}s`;
}
