import { clampFps, clampVideoOffset, VideoClipInfo } from "./videoSync";

/** Persisted metadata for one imported video clip. Blob lives in IndexedDB. */
export interface VideoClip {
  id: string;
  name: string;
  fileName: string;
  mime: string;
  sizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  /** Positive: video starts after the song. */
  offsetSec: number;
  muted: boolean;
  volume: number;
  createdAt: number;
}

export interface VideoSessionState {
  clip: VideoClip | null;
}

export const EMPTY_VIDEO_SESSION: VideoSessionState = { clip: null };

export class VideoStorageError extends Error {
  readonly code: "unavailable" | "quota" | "blocked" | "not-found" | "unknown";

  constructor(message: string, code: VideoStorageError["code"] = "unknown", cause?: unknown) {
    super(message);
    this.name = "VideoStorageError";
    this.code = code;
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }
}

export function isVideoStorageAvailable(): boolean {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

const DB_NAME = "cratelab_video_v1";
const DB_VERSION = 1;
const STORE_CLIPS = "clips";
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!isVideoStorageAvailable()) {
    return Promise.reject(new VideoStorageError("Video storage is unavailable in this environment.", "unavailable"));
  }
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CLIPS)) {
        db.createObjectStore(STORE_CLIPS, { keyPath: "id" });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(new VideoStorageError("Could not open video storage.", "unknown", req.error));
    };
    req.onblocked = () => {
      dbPromise = null;
      reject(new VideoStorageError("Video storage is blocked by another tab.", "blocked"));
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
    tx.onabort = () => reject(tx.error || new Error("Video storage transaction aborted."));
  });
}

function asVideoError(err: unknown, context: string): VideoStorageError {
  if (err instanceof VideoStorageError) return err;
  const name = (err as DOMException)?.name;
  if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED") {
    return new VideoStorageError(`${context}: browser storage is full. Delete a video and try again.`, "quota", err);
  }
  if (name === "InvalidStateError" || name === "VersionError") {
    return new VideoStorageError(`${context}: video storage is busy. Reload and try again.`, "blocked", err);
  }
  return new VideoStorageError(`${context}: ${String((err as Error)?.message || err)}`, "unknown", err);
}

export async function saveVideoBlob(id: string, blob: Blob): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_CLIPS, "readwrite");
    tx.objectStore(STORE_CLIPS).put({ id, blob });
    await txDone(tx);
  } catch (err) {
    throw asVideoError(err, "Saving the video");
  }
}

export async function loadVideoBlob(id: string): Promise<Blob | null> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_CLIPS, "readonly");
    const record = (await requestToPromise(tx.objectStore(STORE_CLIPS).get(id))) as
      | { id: string; blob: Blob }
      | undefined;
    return record?.blob instanceof Blob ? record.blob : null;
  } catch (err) {
    throw asVideoError(err, "Loading the video");
  }
}

export async function deleteVideoBlob(id: string): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_CLIPS, "readwrite");
    tx.objectStore(STORE_CLIPS).delete(id);
    await txDone(tx);
  } catch (err) {
    throw asVideoError(err, "Deleting the video");
  }
}

export async function listVideoBlobIds(): Promise<string[]> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_CLIPS, "readonly");
    const keys = await requestToPromise(tx.objectStore(STORE_CLIPS).getAllKeys());
    return keys.map(String);
  } catch {
    return [];
  }
}

function makeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `vid-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `vid-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function createVideoClip(file: File, info: VideoClipInfo): VideoClip {
  return {
    id: makeId(),
    name: file.name.replace(/\.[^.]+$/, "") || file.name,
    fileName: file.name,
    mime: file.type || "video/mp4",
    sizeBytes: file.size,
    durationSec: Math.max(0, Number(info.durationSec) || 0),
    width: Math.max(0, Math.round(info.width) || 0),
    height: Math.max(0, Math.round(info.height) || 0),
    fps: clampFps(info.fps),
    hasAudio: Boolean(info.hasAudio),
    offsetSec: 0,
    muted: false,
    volume: 1,
    createdAt: Date.now(),
  };
}

export function sanitizeVideoClip(input: unknown): VideoClip | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  if (typeof raw.id !== "string" || raw.id.length === 0) return null;
  const fileName = typeof raw.fileName === "string" ? raw.fileName : "video.mp4";
  return {
    id: raw.id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : fileName.replace(/\.[^.]+$/, ""),
    fileName,
    mime: typeof raw.mime === "string" && raw.mime ? raw.mime : "video/mp4",
    sizeBytes: Math.max(0, Number(raw.sizeBytes) || 0),
    durationSec: Math.max(0, Number(raw.durationSec) || 0),
    width: Math.max(0, Math.round(Number(raw.width) || 0)),
    height: Math.max(0, Math.round(Number(raw.height) || 0)),
    fps: clampFps(Number(raw.fps) || 30),
    hasAudio: Boolean(raw.hasAudio),
    offsetSec: clampVideoOffset(Number(raw.offsetSec) || 0, Number(raw.durationSec) || undefined),
    muted: Boolean(raw.muted),
    volume: Math.max(0, Math.min(1.5, Number.isFinite(Number(raw.volume)) ? Number(raw.volume) : 1)),
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now(),
  };
}

export function sanitizeVideoSession(input: unknown): VideoSessionState {
  if (!input || typeof input !== "object") return { clip: null };
  const raw = input as Record<string, unknown>;
  return { clip: sanitizeVideoClip(raw.clip) };
}

export function videoResolutionLabel(clip: VideoClip): string {
  if (!clip.width || !clip.height) return "Unknown resolution";
  return `${clip.width}×${clip.height}`;
}

export function videoDurationLabel(clip: VideoClip): string {
  const total = Math.max(0, Math.floor(clip.durationSec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}
