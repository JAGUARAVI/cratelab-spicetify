import type { ProjectAsset } from "../samples/assetContract";
import {
  AutomationLane,
  DawTrack,
  FxBus,
  FxGraphState,
  LoopRegion,
  Marker,
  MixState,
  ModController,
  ProjectMarker,
  SamplerProject,
  Slice,
  TimeSignature,
  TrackMetadata,
} from "../types";

const STORAGE_KEY = "cratelab_projects_v1";
const CHAINS_KEY = "cratelab_user_fx_chains_v1";
const MIRROR_KEY = "cratelab_autosave_mirror_v1";

export interface SavedFxChain {
  id: string;
  name: string;
  graph: FxGraphState;
  savedAt: number;
}

/**
 * v4 adds the project asset registry + multi-sample clips, drawn automation,
 * arrangement markers, meter, count-in and the mix console. v3 and older
 * sessions load unchanged through `migrateProjectSession`.
 */
export const SESSION_SCHEMA_VERSION = 4;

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
  playbackSpeed: number;
  bars: number;
  loopRegion: LoopRegion;
  swing: number;
  drumKit: string;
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
  /** Arrangement markers/sections (added in schema 4). */
  markers?: Marker[];
  /** Project meter (added in schema 4, defaults to 4/4). */
  timeSignature?: TimeSignature;
  /** Metronome count-in bars (added in schema 4). */
  countInBars?: number;
  /** Mix console state (channel strips, master strip, returns, A/B snapshots). */
  mix?: MixState;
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

/** One-time migration of legacy session metadata in IndexedDB (audio preserved). */
export async function migrateSessionVersionMetadata(): Promise<number> {
  let db: IDBDatabase | null = null;
  try {
    db = await openSessionDb();
    const all = await new Promise<FullDawSession[]>((resolve, reject) => {
      const tx = db!.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve((req.result as FullDawSession[]) || []);
      req.onerror = () => reject(req.error);
    });
    const normalized = normalizeSessionVersions(all as Array<SessionVersionRecord & FullDawSession>);
    const byId = new Map(normalized.map((record) => [record.id, record]));
    let changed = 0;
    const tx = db.transaction(IDB_STORE, "readwrite");
    for (const record of all) {
      if (record.id === AUTOSAVE_SESSION_ID) continue;
      const next = byId.get(record.id);
      if (!next) continue;
      if (
        record.version === next.version &&
        record.versionGroup === next.versionGroup &&
        record.previousVersionId === next.previousVersionId
      ) {
        continue;
      }
      const updated: FullDawSession = { ...record, version: next.version, versionGroup: next.versionGroup };
      if (next.previousVersionId) updated.previousVersionId = next.previousVersionId;
      else delete updated.previousVersionId;
      tx.objectStore(IDB_STORE).put(updated);
      lastSavedAtById.set(record.id, record.savedAt || Date.now());
      changed++;
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    return changed;
  } catch {
    return 0;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

export const AUTOSAVE_SESSION_ID = "__autosave__";
const IDB_NAME = "cratelab_studio_db_v1";
const IDB_STORE = "sessions";

// Per-session high-water mark so an older autosave that finishes late cannot
// overwrite a newer record of the same session.
const lastSavedAtById = new Map<string, number>();

function openSessionDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // Close promptly if another tab needs to upgrade, instead of blocking it.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveSessionRecord(session: FullDawSession): Promise<boolean> {
  const savedAt = session.savedAt || Date.now();
  if ((lastSavedAtById.get(session.id) || 0) > savedAt) {
    // A newer snapshot already landed; dropping this stale write keeps
    // IndexedDB's audio recovery in sync with the newer arrangement.
    return false;
  }
  let db: IDBDatabase | null = null;
  try {
    db = await openSessionDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db!.transaction(IDB_STORE, "readwrite");
      // Spreading the session keeps `version`, `versionGroup` and
      // `previousVersionId` intact; only `savedAt` is normalized here.
      tx.objectStore(IDB_STORE).put({ ...session, savedAt });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    lastSavedAtById.set(session.id, savedAt);
    return true;
  } catch {
    // IndexedDB unavailable or quota exceeded — caller decides whether to warn.
    return false;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

export async function loadSessionRecord(id: string): Promise<FullDawSession | null> {
  try {
    const db = await openSessionDb();
    const res = await new Promise<FullDawSession | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(id);
      req.onsuccess = () => resolve((req.result as FullDawSession) || null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return res;
  } catch {
    return null;
  }
}

export async function listSavedSessions(): Promise<SavedSessionMeta[]> {
  try {
    const db = await openSessionDb();
    const all = await new Promise<FullDawSession[]>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve((req.result as FullDawSession[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    type NormalizedSession = FullDawSession & SessionVersionRecord & {
      version: number;
      versionGroup: string;
    };
    const normalized = new Map<string, NormalizedSession>(
      normalizeSessionVersions(all as Array<SessionVersionRecord & FullDawSession>).map((record) => [
        record.id,
        record as NormalizedSession,
      ])
    );
    return all
      .filter((s) => s.id !== AUTOSAVE_SESSION_ID)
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
        trackName: s.track?.name || "Untitled",
        // Session metadata is the project tempo, not the sampled track's source BPM.
        bpm: s.projectBpm ?? s.track?.bpm ?? 94,
        bars: s.bars || 4,
        hasAudio: Boolean(s.audioWav && s.audioWav.byteLength > 44),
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
    const db = await openSessionDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    lastSavedAtById.delete(id);
    db.close();
  } catch {}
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
