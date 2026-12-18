import type { ProjectAsset } from "../samples/assetContract";
import type { VideoSessionState } from "../video/videoModel";
import { LEGACY_SESSION_DB_NAME } from "./brandMigration";
import {
  AutomationClip,
  AutomationLane,
  AutomationMode,
  ChordTrackState,
  DawTrack,
  DrumLaneId,
  FxBus,
  FxGraphState,
  GrooveTemplate,
  LoopRegion,
  MacroKnob,
  Marker,
  MixState,
  LauncherState,
  ModController,
  ModRoute,
  ParameterLink,
  ProjectMarker,
  SamplerProject,
  Slice,
  TempoMap,
  TimeSignature,
  TrackFolder,
  TrackMetadata,
} from "../types";

const STORAGE_KEY = "dawgify_projects_v1";
const CHAINS_KEY = "dawgify_user_fx_chains_v1";
const MIRROR_KEY = "dawgify_autosave_mirror_v1";

export interface SavedFxChain {
  id: string;
  name: string;
  graph: FxGraphState;
  savedAt: number;
}

/**
 * v4 adds the project asset registry + multi-sample clips, drawn automation,
 * arrangement markers, meter, count-in and the mix console. v5 adds per-track
 * pattern libraries, pattern clips and the scene launcher plus arrangement
 * folders, take lanes/comping, clip envelopes/crossfades and video-sync
 * metadata (the video blob itself lives in the dedicated local video store).
 * v3 and older sessions load unchanged through `migrateProjectSession` /
 * `migratePatternSession`.
 */
export const SESSION_SCHEMA_VERSION = 5;

export interface FullDawSession {
  /** Schema version of the serialized session (4 adds assets/clips/automation/meter). */
  schemaVersion?: number;
  id: string;
  name: string;
  savedAt: number;
  /**
   * Per-name revision number. Missing on records written before named-session
   * versioning existed and is read back as 1.
   */
  version?: number;
  /**
   * Normalized (`trim().toLowerCase()`) session name used to group versions of
   * the same named session. Missing on legacy records; derived from `name`.
   */
  versionGroup?: string;
  /** Id of the previous version in the same group, when one exists. */
  previousVersionId?: string;
  track: TrackMetadata;
  projectBpm?: number;
  /** Variable-BPM map (added with tempo-map support; optional for legacy). */
  tempoMap?: TempoMap;
  playbackSpeed: number;
  bars: number;
  loopRegion: LoopRegion;
  swing: number;
  drumKit: string;
  /** Library asset ids for custom per-lane drum kits ("custom" only). */
  drumKitLanes?: Partial<Record<DrumLaneId, string>>;
  slices: Slice[];
  tracks: DawTrack[];
  selectedTrackId?: string;
  fxGraph: FxGraphState;
  fxBuses: FxBus[];
  activeFxBusId: string;
  controllers: ModController[];
  /** Project asset metadata (decoded buffers live in the asset registry). */
  assets?: ProjectAsset[];
  /**
   * Decoded audio for project assets other than `legacy-main`, keyed by
   * assetId. This is what makes multi-sample sessions restore their sound after
   * a reload (legacy-main keeps using `audioWav` for backwards compatibility).
   */
  assetAudio?: Record<string, ArrayBuffer>;
  /** Drawn breakpoint automation (added in schema 4). */
  automation?: AutomationLane[];
  /** Automation record mode (read/write/latch/touch/trim). */
  automationMode?: AutomationMode;
  /** Self-contained repeating automation blocks. */
  automationClips?: AutomationClip[];
  /** Macro knobs and their parameter targets. */
  macros?: MacroKnob[];
  /** Modulation-matrix routes (LFO/macro → parameter). */
  modRoutes?: ModRoute[];
  /** One-way parameter links. */
  parameterLinks?: ParameterLink[];
  /** Chord track + reusable chord sets. */
  chordTrack?: ChordTrackState;
  /** User-extracted groove templates. */
  grooveTemplates?: GrooveTemplate[];
  /** Arrangement markers/sections (added in schema 4). */
  markers?: Marker[];
  /** Project meter (added in schema 4, defaults to 4/4). */
  timeSignature?: TimeSignature;
  /** Metronome count-in bars (added in schema 4). */
  countInBars?: number;
  /** Mix console state (channel strips, master strip, returns, A/B snapshots). */
  mix?: MixState;
  /** Scene launcher scenes, quantum and performance mode (schema 5). */
  launcher?: LauncherState;
  /** Arrangement folders (added in schema 5). */
  folders?: TrackFolder[];
  /** Video-sync metadata (clip blob lives in the local video store). */
  video?: VideoSessionState;
  audioWav?: ArrayBuffer | null; // Full captured / AI-isolated WAV recording!
}

export interface SavedSessionMeta {
  id: string;
  name: string;
  savedAt: number;
  trackName: string;
  bpm: number;
  bars: number;
  hasAudio: boolean;
  /** Revision number within `versionGroup` (legacy records are 1). */
  version: number;
  /** Normalized name shared by every version of the same session. */
  versionGroup: string;
  /** Id of the previous version in this group, when one exists. */
  previousVersionId?: string;
}

/**
 * Deterministic metadata for the next save of a named session.
 *
 * This is pure so the UI can decide *when* to save while the store owns *how*
 * versions are numbered. It never deletes older versions — retention is a UI
 * policy.
 */
export interface SessionVersionPlan {
  id: string;
  name: string;
  version: number;
  versionGroup: string;
  savedAt: number;
  previousVersionId?: string;
}

/** Normalized key used to group versions of the same named session. */
export function sessionVersionGroup(name: string): string {
  return typeof name === "string" ? name.trim().toLowerCase() : "";
}

function normalizedVersion(version: unknown): number {
  return typeof version === "number" && Number.isFinite(version) && version >= 1
    ? Math.floor(version)
    : 1;
}

/** Effective group of an existing record: explicit group, else its name. */
function metaGroup(meta: SavedSessionMeta): string {
  return sessionVersionGroup(meta.versionGroup || meta.name);
}

/**
 * Plans the next version of a named session.
 *
 * Matching is case-insensitive on the trimmed name, the version is the highest
 * existing version in the group plus one (legacy records count as 1), and the
 * generated id is collision-safe even when several saves share a millisecond.
 */
export function planSessionVersion(
  existing: SavedSessionMeta[],
  name: string,
  now: number = Date.now()
): SessionVersionPlan {
  const trimmedName = typeof name === "string" ? name.trim() : "";
  const versionGroup = sessionVersionGroup(trimmedName);
  const savedAt = typeof now === "number" && Number.isFinite(now) ? now : Date.now();

  const inGroup = (existing || [])
    .filter((meta) => meta && meta.id !== AUTOSAVE_SESSION_ID && metaGroup(meta) === versionGroup)
    .sort((a, b) => normalizedVersion(b.version) - normalizedVersion(a.version) || b.savedAt - a.savedAt);

  const version = (inGroup.length > 0 ? normalizedVersion(inGroup[0].version) : 0) + 1;
  const previousVersionId = inGroup.length > 0 ? inGroup[0].id : undefined;

  const usedIds = new Set((existing || []).map((meta) => meta?.id).filter(Boolean));
  const base = `sess-${savedAt.toString(36)}-v${version}`;
  let id = base;
  let suffix = 2;
  while (usedIds.has(id)) {
    // Two different names saved in the same millisecond both want v1; the
    // suffix keeps the keyPath unique without relying on randomness.
    id = `${base}-${suffix++}`;
  }

  return {
    id,
    name: trimmedName,
    version,
    versionGroup,
    savedAt,
    ...(previousVersionId ? { previousVersionId } : {}),
  };
}

export interface SavedSessionGroup {
  /** `versionGroup` key (normalized name). */
  key: string;
  /** Display name of the newest version. */
  name: string;
  /** Newest version, by version then savedAt. */
  latest: SavedSessionMeta;
  /** All versions, newest first. */
  versions: SavedSessionMeta[];
}

/** Groups session metadata into version stacks for the session browser. */
export function groupSavedSessions(sessions: SavedSessionMeta[]): SavedSessionGroup[] {
  const byKey = new Map<string, SavedSessionMeta[]>();
  for (const meta of sessions || []) {
    if (!meta || meta.id === AUTOSAVE_SESSION_ID) continue;
    const key = metaGroup(meta);
    const bucket = byKey.get(key);
    if (bucket) bucket.push(meta);
    else byKey.set(key, [meta]);
  }

  const groups: SavedSessionGroup[] = [];
  for (const [key, bucket] of byKey) {
    const versions = [...bucket].sort(
      (a, b) => normalizedVersion(b.version) - normalizedVersion(a.version) || b.savedAt - a.savedAt
    );
    groups.push({ key, name: versions[0].name, latest: versions[0], versions });
  }

  return groups.sort(
    (a, b) => b.latest.savedAt - a.latest.savedAt || a.key.localeCompare(b.key)
  );
}

export interface SessionVersionRecord {
  id: string;
  name: string;
  savedAt: number;
  version?: number;
  versionGroup?: string;
  previousVersionId?: string;
}

/**
 * Normalizes legacy and duplicate session metadata into a deterministic version
 * stack. Records without explicit versions get the smallest free version in
 * their group, oldest-first, so two pre-versioning saves with the same name
 * become v1 and v2 instead of both appearing as v1.
 */
export function normalizeSessionVersions<T extends SessionVersionRecord>(
  records: T[]
): Array<T & { version: number; versionGroup: string; previousVersionId?: string }> {
  const groups = new Map<string, T[]>();
  for (const record of records || []) {
    if (!record || record.id === AUTOSAVE_SESSION_ID) continue;
    const group = sessionVersionGroup(record.versionGroup || record.name);
    const bucket = groups.get(group);
    if (bucket) bucket.push(record);
    else groups.set(group, [record]);
  }

  const result: Array<T & { version: number; versionGroup: string; previousVersionId?: string }> = [];
  for (const [group, bucket] of groups) {
    const ordered = [...bucket].sort(
      (a, b) => (Number.isFinite(a.savedAt) ? a.savedAt : 0) - (Number.isFinite(b.savedAt) ? b.savedAt : 0) ||
        a.id.localeCompare(b.id)
    );
    const used = new Set<number>();
    const assigned = new Map<string, number>();

    // Preserve explicit versions first; collisions are resolved in the second
    // pass by assigning the next free number in chronological order.
    for (const record of ordered) {
      const explicit = normalizedVersion(record.version);
      const hasExplicit = typeof record.version === "number" && Number.isFinite(record.version);
      if (hasExplicit && !used.has(explicit)) {
        assigned.set(record.id, explicit);
        used.add(explicit);
      }
    }
    let next = 1;
    for (const record of ordered) {
      if (assigned.has(record.id)) continue;
      while (used.has(next)) next++;
      assigned.set(record.id, next);
      used.add(next);
      next++;
    }

    const byVersion = [...ordered].sort(
      (a, b) => (assigned.get(a.id) || 1) - (assigned.get(b.id) || 1) || a.id.localeCompare(b.id)
    );
    let previous: string | undefined;
    for (const record of byVersion) {
      result.push({
        ...record,
        version: assigned.get(record.id) || 1,
        versionGroup: group,
        ...(previous ? { previousVersionId: previous } : {}),
      });
      previous = record.id;
    }
  }
  return result;
}

export const AUTOSAVE_SESSION_ID = "__autosave__";
const DEFAULT_SESSION_API_URL = "http://127.0.0.1:47891";
const LEGACY_IDB_MIGRATED_KEY = "dawgify_legacy_idb_exported_v1";

/**
 * Base URL of the local DAWgify Hub that owns the filesystem session store.
 * Production always uses the loopback hub (port 47891); tests can point this
 * at an ephemeral local server.
 */
const runtimeSessionApiUrl =
  typeof window !== "undefined" && typeof (window as any).__DAWGIFY_SESSION_API__ === "string"
    ? String((window as any).__DAWGIFY_SESSION_API__)
    : "";
let sessionApiBaseUrl = (runtimeSessionApiUrl || DEFAULT_SESSION_API_URL).replace(/\/+$/, "");
export function setSessionStorageApiBaseUrl(url: string): void {
  const clean = String(url || "").replace(/\/+$/, "");
  sessionApiBaseUrl = clean || DEFAULT_SESSION_API_URL;
}
export function getSessionStorageApiBaseUrl(): string {
  return sessionApiBaseUrl;
}

export interface SessionStorageInfo {
  ok: boolean;
  backend?: string;
  dir?: string;
  defaultDir?: string;
  envOverride?: boolean;
  configPath?: string;
  sessions?: number;
  blobs?: number;
  error?: string;
}

export async function getSessionStorageInfo(): Promise<SessionStorageInfo | null> {
  try {
    const res = await fetch(`${sessionApiBaseUrl}/sessions/info`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as SessionStorageInfo;
  } catch {
    return null;
  }
}

/** Changes the persistent session directory (copies existing data by default). */
export async function setSessionStorageDir(
  dir: string,
  opts: { copyExisting?: boolean } = {}
): Promise<SessionStorageInfo> {
  const res = await fetch(`${sessionApiBaseUrl}/sessions/config`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dir, copyExisting: opts.copyExisting !== false }),
  });
  const payload = (await res.json().catch(() => null)) as SessionStorageInfo | null;
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error || `Could not change session storage directory (HTTP ${res.status}).`);
  }
  return payload;
}

// Per-session high-water mark so an older autosave that finishes late cannot
// overwrite a newer record of the same session.
const lastSavedAtById = new Map<string, number>();

interface BlobRef {
  sha256: string;
  bytes: number;
}

interface SessionManifest {
  formatVersion: number;
  id: string;
  savedAt: number;
  session: Record<string, unknown>;
  assetAudio: Record<string, BlobRef>;
  audioWav: BlobRef | null;
}

// WAV buffers are cached per AudioBuffer in AppShell, so the same ArrayBuffer
// object is re-used on every autosave. Caching its digest makes subsequent
// autosaves skip hashing/re-uploading all 100+ audio assets.
const bufferRefCache = new WeakMap<ArrayBuffer, BlobRef>();
const bufferByHash = new Map<string, ArrayBuffer>();

function toExactArrayBuffer(value: unknown): ArrayBuffer | null {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
  }
  return null;
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("SHA-256 hashing is unavailable in this environment.");
  const digest = await subtle.digest("SHA-256", buffer);
  const bytes = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

async function refForBuffer(value: unknown): Promise<BlobRef> {
  const buffer = toExactArrayBuffer(value);
  if (!buffer) throw new Error("Expected an ArrayBuffer for audio data.");
  const cached = bufferRefCache.get(buffer);
  if (cached && cached.bytes === buffer.byteLength) {
    bufferByHash.set(cached.sha256, buffer);
    return cached;
  }
  const ref: BlobRef = { sha256: await sha256Hex(buffer), bytes: buffer.byteLength };
  bufferRefCache.set(buffer, ref);
  bufferByHash.set(ref.sha256, buffer);
  return ref;
}

async function mapPool<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      await worker(items[index], index);
    }
  });
  await Promise.all(runners);
}

async function buildSessionManifest(session: FullDawSession): Promise<SessionManifest | null> {
  const savedAt =
    typeof session.savedAt === "number" && Number.isFinite(session.savedAt) && session.savedAt > 0
      ? session.savedAt
      : Date.now();
  const { assetAudio = {}, audioWav, ...metaRest } = session;
  const assetEntries = Object.entries(assetAudio || {}).filter(([, value]) => value != null);
  try {
    const [refs, audioRef] = await Promise.all([
      Promise.all(assetEntries.map(async ([assetId, value]) => [assetId, await refForBuffer(value)] as const)),
      audioWav ? refForBuffer(audioWav) : Promise.resolve(null),
    ]);
    const assetRefs: Record<string, BlobRef> = {};
    for (const [assetId, ref] of refs) assetRefs[assetId] = ref;
    return {
      formatVersion: 1,
      id: session.id,
      savedAt,
      session: { ...(metaRest as Record<string, unknown>), id: session.id, savedAt },
      assetAudio: assetRefs,
      audioWav: audioRef,
    };
  } catch {
    return null;
  }
}

async function uploadMissingBlobs(missing: BlobRef[]): Promise<void> {
  const unique = new Map<string, BlobRef>();
  for (const ref of missing || []) {
    if (ref && typeof ref.sha256 === "string" && !unique.has(ref.sha256)) unique.set(ref.sha256, ref);
  }
  const list = Array.from(unique.values());
  await mapPool(list, 4, async (ref) => {
    const buffer = bufferByHash.get(ref.sha256);
    if (!buffer) throw new Error(`Audio blob ${ref.sha256.slice(0, 12)}… is not available to upload.`);
    const res = await fetch(`${sessionApiBaseUrl}/blobs/${ref.sha256}`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: buffer,
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => null);
      throw new Error(payload?.error || `Blob upload failed (HTTP ${res.status}).`);
    }
  });
}

/**
 * Saves a session to the persistent filesystem store via the local hub.
 * Audio is uploaded once per content hash and deduplicated across sessions.
 */
export async function saveSessionRecord(session: FullDawSession): Promise<boolean> {
  const savedAt = session.savedAt || Date.now();
  if ((lastSavedAtById.get(session.id) || 0) > savedAt) {
    // A newer snapshot already landed; dropping this stale write keeps the
    // persistent store in sync with the newest arrangement.
    return false;
  }
  const manifest = await buildSessionManifest(session);
  if (!manifest) return false;
  try {
    const url = `${sessionApiBaseUrl}/sessions/${encodeURIComponent(session.id)}`;
    const putManifest = () =>
      fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(manifest),
      });
    let res = await putManifest();
    let payload: any = await res.json().catch(() => null);
    if (res.status === 409 && payload?.code === "MISSING_BLOBS") {
      await uploadMissingBlobs(Array.isArray(payload.missing) ? payload.missing : []);
      res = await putManifest();
      payload = await res.json().catch(() => null);
    }
    if (!res.ok || !payload?.ok) return false;
    if (payload.stale || payload.saved === false) return false;
    lastSavedAtById.set(session.id, savedAt);
    return true;
  } catch {
    // Hub offline / unreachable — caller surfaces the failure.
    return false;
  }
}

async function fetchBlob(ref: BlobRef): Promise<ArrayBuffer> {
  if (!ref || typeof ref.sha256 !== "string") throw new Error("Invalid blob reference.");
  const res = await fetch(`${sessionApiBaseUrl}/blobs/${ref.sha256}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Audio blob ${ref.sha256.slice(0, 12)}… could not be loaded (HTTP ${res.status}).`);
  const buffer = await res.arrayBuffer();
  if (Number.isFinite(ref.bytes) && ref.bytes >= 0 && buffer.byteLength !== ref.bytes) {
    throw new Error(`Audio blob ${ref.sha256.slice(0, 12)}… is truncated (${buffer.byteLength}/${ref.bytes} bytes).`);
  }
  bufferRefCache.set(buffer, { sha256: ref.sha256, bytes: buffer.byteLength });
  bufferByHash.set(ref.sha256, buffer);
  return buffer;
}

export async function loadSessionRecord(id: string): Promise<FullDawSession | null> {
  try {
    const res = await fetch(`${sessionApiBaseUrl}/sessions/${encodeURIComponent(id)}`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const manifest = (await res.json()) as SessionManifest | null;
    if (!manifest || !manifest.session) return null;
    const assetAudio: Record<string, ArrayBuffer> = {};
    const entries = Object.entries(manifest.assetAudio || {});
    await mapPool(entries, 6, async ([assetId, ref]) => {
      assetAudio[assetId] = await fetchBlob(ref);
    });
    let audioWav: ArrayBuffer | null = null;
    if (manifest.audioWav) audioWav = await fetchBlob(manifest.audioWav);
    const meta = manifest.session as unknown as FullDawSession;
    return {
      ...meta,
      id: manifest.id || meta.id,
      savedAt:
        typeof manifest.savedAt === "number" && Number.isFinite(manifest.savedAt)
          ? manifest.savedAt
          : meta.savedAt,
      assetAudio,
      audioWav,
    };
  } catch {
    return null;
  }
}

async function fetchRawStoredSessions(): Promise<Array<Record<string, any>>> {
  try {
    const res = await fetch(`${sessionApiBaseUrl}/sessions`, { cache: "no-store" });
    if (!res.ok) return [];
    const payload = await res.json();
    return Array.isArray(payload?.sessions) ? payload.sessions : [];
  } catch {
    return [];
  }
}

export async function listSavedSessions(): Promise<SavedSessionMeta[]> {
  try {
    const raw = await fetchRawStoredSessions();
    if (raw.length === 0) return [];
    type NormalizedSession = SavedSessionMeta & SessionVersionRecord & {
      version: number;
      versionGroup: string;
    };
    const normalized = new Map<string, NormalizedSession>(
      normalizeSessionVersions(raw as Array<SessionVersionRecord & SavedSessionMeta>).map((record) => [
        record.id,
        record as NormalizedSession,
      ])
    );
    return raw
      .filter((s) => s && s.id !== AUTOSAVE_SESSION_ID)
      .map((s) => normalized.get(s.id))
      .filter((s): s is NormalizedSession => Boolean(s))
      .sort(
        (a, b) =>
          b.savedAt - a.savedAt ||
          b.version - a.version ||
          a.id.localeCompare(b.id)
      )
      .map((s) => ({
        id: s.id,
        name: s.name,
        savedAt: s.savedAt,
        trackName: s.trackName || "Untitled",
        // Session metadata is the project tempo, not the sampled track's source BPM.
        bpm: s.bpm ?? 94,
        bars: s.bars || 4,
        hasAudio: Boolean(s.hasAudio),
        version: s.version,
        versionGroup: s.versionGroup,
        ...(s.previousVersionId ? { previousVersionId: s.previousVersionId } : {}),
      }));
  } catch {
    return [];
  }
}

export async function deleteSessionRecord(id: string): Promise<void> {
  try {
    await fetch(`${sessionApiBaseUrl}/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch {}
  lastSavedAtById.delete(id);
}

// ---------------------------------------------------------------------------
// One-time read-only import of legacy IndexedDB sessions into the filesystem
// store. We never write to IndexedDB again; the old database is left intact as
// a cold backup until the user decides to remove it.
// ---------------------------------------------------------------------------

function openLegacySessionDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(LEGACY_SESSION_DB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains("sessions")) {
            db.createObjectStore("sessions", { keyPath: "id" });
          }
        } catch {}
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbGetAllKeys(db: IDBDatabase): Promise<string[]> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction("sessions", "readonly");
      const store = tx.objectStore("sessions");
      if (typeof (store as any).getAllKeys === "function") {
        const req = (store as any).getAllKeys();
        req.onsuccess = () => resolve((req.result as string[]) || []);
        req.onerror = () => resolve([]);
      } else {
        const req = store.getAll();
        req.onsuccess = () =>
          resolve(((req.result as FullDawSession[]) || []).map((s) => s.id).filter(Boolean));
        req.onerror = () => resolve([]);
      }
    } catch {
      resolve([]);
    }
  });
}

function idbGetRecord(db: IDBDatabase, id: string): Promise<FullDawSession | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction("sessions", "readonly");
      const req = tx.objectStore("sessions").get(id);
      req.onsuccess = () => resolve((req.result as FullDawSession) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Imports any IndexedDB-only sessions into the filesystem store. Existing disk
 * sessions are never overwritten. Returns the number of records imported.
 */
export async function migrateLegacyIndexedDbSessions(): Promise<number> {
  try {
    if (typeof localStorage !== "undefined" && localStorage.getItem(LEGACY_IDB_MIGRATED_KEY) === "1") {
      return 0;
    }
  } catch {}
  const db = await openLegacySessionDb();
  if (!db) return 0;
  let imported = 0;
  let complete = true;
  try {
    const keys = await idbGetAllKeys(db);
    if (keys.length === 0) {
      complete = true;
    } else {
      const disk = await fetchRawStoredSessions();
      const diskIds = new Set(disk.map((s) => s.id));
      for (const id of keys) {
        if (diskIds.has(id)) continue;
        const record = await idbGetRecord(db, id);
        if (!record) continue;
        const saved = await saveSessionRecord(record);
        if (saved) imported++;
        else complete = false;
      }
    }
  } catch {
    complete = false;
  } finally {
    try { db.close(); } catch {}
  }
  if (complete) {
    try {
      localStorage.setItem(LEGACY_IDB_MIGRATED_KEY, "1");
    } catch {}
  }
  return imported;
}

/**
 * Normalizes legacy same-name session metadata into explicit version stacks in
 * the persistent store. Also performs the one-time read-only legacy IDB import
 * so older saved sessions survive the storage migration.
 */
export async function migrateSessionVersionMetadata(): Promise<number> {
  let migrated = 0;
  try {
    migrated = await migrateLegacyIndexedDbSessions();
  } catch {}
  let normalized = 0;
  try {
    const res = await fetch(`${sessionApiBaseUrl}/sessions/normalize-versions`, { method: "POST" });
    if (res.ok) {
      const payload = await res.json().catch(() => null);
      normalized = Number(payload?.changed) || 0;
    }
  } catch {}
  // `migrateLegacyIndexedDbSessions` runs first; normalization includes any
  // freshly imported legacy records, so count sessions rather than operations.
  void migrated;
  return normalized;
}

/**
 * Synchronous localStorage mirror of the auto-saved session (without the audio
 * buffer). IndexedDB can stall or fail on some Chromium reloads; this guarantees
 * the arrangement, FX chains and synth patches always survive a restart.
 */
export function saveSessionMirror(session: FullDawSession): boolean {
  try {
    // The localStorage mirror stays arrangement-only: audio blobs live in
    // IndexedDB (`audioWav` + `assetAudio`) and would blow the 5 MB quota.
    const { audioWav: _audio, assetAudio: _assetAudio, ...rest } = session;
    localStorage.setItem(
      MIRROR_KEY,
      JSON.stringify({ ...rest, schemaVersion: SESSION_SCHEMA_VERSION })
    );
    return true;
  } catch {
    // Quota / private-mode failure: the caller surfaces this because the mirror
    // is the authoritative restore path.
    return false;
  }
}

export function loadSessionMirror(): FullDawSession | null {
  try {
    const raw = localStorage.getItem(MIRROR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FullDawSession;
    if (!parsed || !Array.isArray(parsed.tracks) || parsed.tracks.length === 0) return null;
    return {
      ...parsed,
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
      audioWav: null,
    };
  } catch {
    return null;
  }
}

export function loadAllProjects(): Record<string, SamplerProject> {  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveProject(project: SamplerProject) {
  try {
    const all = loadAllProjects();
    all[project.trackUri] = { ...project, savedAt: Date.now() };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadProject(trackUri: string): SamplerProject | null {
  const all = loadAllProjects();
  return all[trackUri] || null;
}

export function loadUserFxChains(): SavedFxChain[] {
  try {
    const raw = localStorage.getItem(CHAINS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveUserFxChain(name: string, graph: FxGraphState): SavedFxChain {
  const chains = loadUserFxChains();
  const entry: SavedFxChain = {
    id: `user-${Date.now().toString(36)}`,
    name: name.trim() || `Chain ${chains.length + 1}`,
    graph: JSON.parse(JSON.stringify(graph)),
    savedAt: Date.now(),
  };
  const next = [...chains, entry];
  try {
    localStorage.setItem(CHAINS_KEY, JSON.stringify(next));
  } catch {}
  return entry;
}

export function deleteUserFxChain(id: string): SavedFxChain[] {
  const next = loadUserFxChains().filter((c) => c.id !== id);
  try {
    localStorage.setItem(CHAINS_KEY, JSON.stringify(next));
  } catch {}
  return next;
}
