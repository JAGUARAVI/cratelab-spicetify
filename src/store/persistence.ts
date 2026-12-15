import {
  DawTrack,
  FxBus,
  FxGraphState,
  LoopRegion,
  ModController,
  SamplerProject,
  Slice,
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

export interface FullDawSession {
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
  fxGraph: FxGraphState;
  fxBuses: FxBus[];
  activeFxBusId: string;
  controllers: ModController[];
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

export async function saveSessionRecord(session: FullDawSession): Promise<void> {
  try {
    const db = await openSessionDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put({ ...session, savedAt: session.savedAt || Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // Fallback silently if IndexedDB unavailable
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
        bpm: s.track?.bpm || 94,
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
    db.close();
  } catch {}
}

/**
 * Synchronous localStorage mirror of the auto-saved session (without the audio
 * buffer). IndexedDB can stall or fail on some Chromium reloads; this guarantees
 * the arrangement, FX chains and synth patches always survive a restart.
 */
export function saveSessionMirror(session: FullDawSession): void {
  try {
    const { audioWav: _audio, ...rest } = session;
    localStorage.setItem(MIRROR_KEY, JSON.stringify(rest));
  } catch {}
}

export function loadSessionMirror(): FullDawSession | null {
  try {
    const raw = localStorage.getItem(MIRROR_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FullDawSession;
    if (!parsed || !Array.isArray(parsed.tracks)) return null;
    return { ...parsed, audioWav: null };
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
