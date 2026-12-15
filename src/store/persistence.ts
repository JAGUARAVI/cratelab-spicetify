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
    return all
      .filter((s) => s.id !== AUTOSAVE_SESSION_ID)
      .sort((a, b) => b.savedAt - a.savedAt)
      .map((s) => ({
        id: s.id,
        name: s.name,
        savedAt: s.savedAt,
        trackName: s.track?.name || "Untitled",
        // Session metadata is the project tempo, not the sampled track's source BPM.
        bpm: s.projectBpm ?? s.track?.bpm ?? 94,
        bars: s.bars || 4,
        hasAudio: Boolean(s.audioWav && s.audioWav.byteLength > 44),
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
