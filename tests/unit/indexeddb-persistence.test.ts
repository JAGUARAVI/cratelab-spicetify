import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  AUTOSAVE_SESSION_ID,
  deleteSessionRecord,
  getSessionStorageInfo,
  groupSavedSessions,
  listSavedSessions,
  loadSessionRecord,
  migrateLegacyIndexedDbSessions,
  migrateSessionVersionMetadata,
  planSessionVersion,
  saveSessionRecord,
  setSessionStorageApiBaseUrl,
  setSessionStorageDir,
  FullDawSession,
  SavedSessionMeta,
} from "../../src/store/persistence";
import { createDefaultDawTracks } from "../../src/audio/DawTransport";
import { LEGACY_SESSION_DB_NAME } from "../../src/store/brandMigration";

let hub: ChildProcess | null = null;
let hubUrl = "";
let storeDir = "";
const previousBaseUrl = "http://127.0.0.1:47891";
let originalIndexedDB: any;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      const port = typeof address === "object" && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHub(url: string, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Test hub did not start at ${url}`);
}

function makeLocalStorage() {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
      key: (i: number) => Array.from(map.keys())[i] ?? null,
      get length() {
        return map.size;
      },
    },
  };
}

class MockRequest<T = any> {
  result: T | null = null;
  error: any = null;
  onsuccess: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onupgradeneeded: (() => void) | null = null;
}

class MockStore {
  map = new Map<string, any>();
  constructor(public keyPath: string) {}
  put(value: any) {
    this.map.set(value[this.keyPath], structuredClone(value));
  }
  get(key: string) {
    return this.map.has(key) ? structuredClone(this.map.get(key)) : undefined;
  }
  getAll() {
    return Array.from(this.map.values()).map((v) => structuredClone(v));
  }
  getAllKeys() {
    return Array.from(this.map.keys());
  }
  delete(key: string) {
    this.map.delete(key);
  }
}

class MockObjectStore {
  constructor(private store: MockStore) {}
  put(value: any) {
    const req = new MockRequest();
    this.store.put(value);
    req.result = value;
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
  get(key: string) {
    const req = new MockRequest();
    const value = this.store.get(key);
    req.result = value ?? null;
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
  getAll() {
    const req = new MockRequest();
    req.result = this.store.getAll();
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
  getAllKeys() {
    const req = new MockRequest<string[]>();
    req.result = this.store.getAllKeys();
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
  delete(key: string) {
    const req = new MockRequest();
    this.store.delete(key);
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
}

class MockTransaction {
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor(private store: MockStore) {
    queueMicrotask(() => queueMicrotask(() => this.oncomplete?.()));
  }
  objectStore() {
    return new MockObjectStore(this.store);
  }
}

class MockDatabase {
  stores = new Map<string, MockStore>();
  objectStoreNames = { contains: (name: string) => this.stores.has(name) };
  onversionchange: (() => void) | null = null;
  createObjectStore(name: string, opts: { keyPath: string }) {
    if (!this.stores.has(name)) this.stores.set(name, new MockStore(opts.keyPath));
    return this.stores.get(name);
  }
  transaction(name: string) {
    const store = this.stores.get(name);
    if (!store) throw new Error(`No object store '${name}'`);
    return new MockTransaction(store);
  }
  close() {}
}

class MockIndexedDB {
  dbs = new Map<string, MockDatabase>();
  open(name: string) {
    const req = new MockRequest<MockDatabase>();
    queueMicrotask(() => {
      let db = this.dbs.get(name);
      const upgrade = !db;
      if (!db) {
        db = new MockDatabase();
        this.dbs.set(name, db);
      }
      req.result = db;
      if (upgrade) req.onupgradeneeded?.();
      req.onsuccess?.();
    });
    return req;
  }
}

function session(id: string, savedAt: number, name = "Session"): FullDawSession {
  return {
    schemaVersion: 4,
    id,
    name,
    savedAt,
    track: {
      uri: "dawgify:demo",
      name: "Demo",
      artist: "DAWgify",
      bpm: 96,
      key: "F Minor",
      durationSec: 8,
      beats: [],
      bars: [],
    },
    projectBpm: 96,
    playbackSpeed: 1,
    bars: 4,
    loopRegion: { enabled: false, startBeat: 0, endBeat: 16 },
    swing: 0,
    drumKit: "trap-808",
    slices: [],
    tracks: createDefaultDawTracks(),
    selectedTrackId: "trk-sampler-1",
    fxGraph: { nodes: [], connections: [] },
    fxBuses: [
      { id: "fx-1", name: "Main", color: "#fff", volume: 1, muted: false, graph: { nodes: [], connections: [] } },
    ],
    activeFxBusId: "fx-1",
    controllers: [],
    markers: [{ id: "m1", name: "Drop", beat: 16 } as any],
    assetAudio: {
      "asset.one": new Uint8Array([1, 2, 3, 4]).buffer,
      "asset.two": new Uint8Array([5, 6, 7, 8, 9]).buffer,
    },
    audioWav: new Uint8Array(64).buffer,
  };
}

before(async () => {
  originalIndexedDB = (globalThis as any).indexedDB;
  storeDir = fs.mkdtempSync(path.join(os.tmpdir(), "dawgify-store-test-"));
  const port = await freePort();
  hubUrl = `http://127.0.0.1:${port}`;
  hub = spawn(process.execPath, [path.join(process.cwd(), "src", "bridge", "audio-capture-server.mjs")], {
    env: {
      ...process.env,
      DAWGIFY_PORT: String(port),
      DAWGIFY_SESSION_DIR: storeDir,
      DAWGIFY_CONFIG_PATH: path.join(storeDir, "test-config.json"),
      DAWGIFY_ALLOW_LOCAL_ORIGINS: "1",
    },
    stdio: "ignore",
  });
  await waitForHub(hubUrl);
  setSessionStorageApiBaseUrl(hubUrl);
});

after(() => {
  setSessionStorageApiBaseUrl(previousBaseUrl);
  (globalThis as any).indexedDB = originalIndexedDB;
  try {
    hub?.kill("SIGKILL");
  } catch {}
  try {
    fs.rmSync(storeDir, { recursive: true, force: true });
  } catch {}
});

test("filesystem store round-trip preserves audio, markers and metadata without touching IndexedDB", async () => {
  // Any accidental legacy IDB access would throw here; saves must only use disk.
  (globalThis as any).indexedDB = {
    open() {
      throw new Error("IndexedDB must not be used for session writes");
    },
  };
  try {
    assert.equal(await saveSessionRecord(session("s1", 100, "First")), true);
    assert.equal(await saveSessionRecord(session("s2", 200, "Second")), true);
    assert.equal(await saveSessionRecord(session(AUTOSAVE_SESSION_ID, 300, "Auto-Save")), true);
  } finally {
    (globalThis as any).indexedDB = originalIndexedDB;
  }

  const loaded = await loadSessionRecord("s1");
  assert.ok(loaded);
  assert.equal(loaded!.name, "First");
  assert.equal(loaded!.audioWav!.byteLength, 64);
  assert.equal(loaded!.assetAudio!["asset.one"].byteLength, 4);
  assert.deepEqual(Array.from(new Uint8Array(loaded!.assetAudio!["asset.two"])), [5, 6, 7, 8, 9]);
  assert.deepEqual(loaded!.markers, [{ id: "m1", name: "Drop", beat: 16 }]);
  assert.equal(loaded!.tracks.length, 4);

  const list = await listSavedSessions();
  assert.deepEqual(
    list.map((s) => [s.id, s.name, s.hasAudio]),
    [
      ["s2", "Second", true],
      ["s1", "First", true],
    ]
  );

  // Canonical files live on disk, with content-addressed deduplicated blobs.
  assert.ok(fs.existsSync(path.join(storeDir, "sessions", "s1.json")));
  const record = JSON.parse(fs.readFileSync(path.join(storeDir, "sessions", "s1.json"), "utf8"));
  assert.equal(record.meta.id, "s1");
  assert.equal(record.assetAudio["asset.one"].bytes, 4);
  assert.ok(fs.existsSync(path.join(storeDir, "blobs", `${record.assetAudio["asset.one"].sha256}.bin`)));
  const blobCountAfterTwo = fs.readdirSync(path.join(storeDir, "blobs")).length;
  // Saving identical audio again must dedupe rather than duplicate blobs.
  assert.equal(await saveSessionRecord(session("s2b", 210, "Second Copy")), true);
  assert.equal(fs.readdirSync(path.join(storeDir, "blobs")).length, blobCountAfterTwo);

  const info = await getSessionStorageInfo();
  assert.equal(info?.backend, "filesystem");
  assert.equal(info?.dir, storeDir);

  await deleteSessionRecord("s1");
  assert.equal(await loadSessionRecord("s1"), null);
  await deleteSessionRecord("s2b");
  await deleteSessionRecord("s2");
  await deleteSessionRecord(AUTOSAVE_SESSION_ID);
  assert.equal(await loadSessionRecord(AUTOSAVE_SESSION_ID), null);
});

test("session listing reports the project tempo, not the Spotify source BPM", async () => {
  const s = session("tempo", 100);
  s.track.bpm = 74;
  s.projectBpm = 128;
  assert.equal(await saveSessionRecord(s), true);
  const list = await listSavedSessions();
  const found = list.find((x) => x.id === "tempo");
  assert.equal(found?.bpm, 128);
  await deleteSessionRecord("tempo");
});

test("a stale autosave cannot overwrite a newer record of the same session", async () => {
  assert.equal(await saveSessionRecord(session("high", 500, "Newer")), true);
  assert.equal(await saveSessionRecord(session("high", 400, "Older")), false);
  const loaded = await loadSessionRecord("high");
  assert.equal(loaded!.name, "Newer");
  assert.equal(loaded!.savedAt, 500);
  await deleteSessionRecord("high");
});

test("storage failures return false and leave previous sessions readable", async () => {
  assert.equal(await saveSessionRecord(session("keep", 100, "Keep")), true);
  setSessionStorageApiBaseUrl("http://127.0.0.1:1");
  try {
    assert.equal(await saveSessionRecord(session("fail", 200, "Fail")), false);
    assert.equal(await loadSessionRecord("fail"), null);
    assert.deepEqual(await listSavedSessions(), []);
    await deleteSessionRecord("fail"); // must not throw
  } finally {
    setSessionStorageApiBaseUrl(hubUrl);
  }
  assert.equal((await loadSessionRecord("keep"))!.name, "Keep");
  await deleteSessionRecord("keep");
});

test("three saves of one name become versions 1-3 on disk and list as such", async () => {
  const metas: SavedSessionMeta[] = [];
  for (const [name, now] of [
    ["Night Drive", 11_000],
    ["  NIGHT DRIVE ", 12_000],
    ["night drive", 13_000],
  ] as const) {
    const plan = planSessionVersion(metas, name, now);
    metas.push({ ...plan, trackName: "Demo", bpm: 96, bars: 4, hasAudio: true } as SavedSessionMeta);
    assert.equal(
      await saveSessionRecord({
        ...session(plan.id, plan.savedAt, plan.name),
        version: plan.version,
        versionGroup: plan.versionGroup,
        previousVersionId: plan.previousVersionId,
      }),
      true
    );
  }

  const loaded = await loadSessionRecord(metas[1].id);
  assert.ok(loaded);
  assert.equal(loaded!.version, 2);
  assert.equal(loaded!.versionGroup, "night drive");
  assert.equal(loaded!.previousVersionId, metas[0].id);

  const list = await listSavedSessions();
  assert.deepEqual(list.map((s) => s.version), [3, 2, 1]);
  assert.deepEqual(list.map((s) => s.id), [metas[2].id, metas[1].id, metas[0].id]);
  assert.ok(list.every((s) => s.versionGroup === "night drive"));
  assert.equal(list[0].previousVersionId, metas[1].id);
  assert.equal(list[1].previousVersionId, metas[0].id);
  assert.equal(list[2].previousVersionId, undefined);

  const groups = groupSavedSessions(list);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].latest.id, metas[2].id);
  assert.deepEqual(groups[0].versions.map((v) => v.version), [3, 2, 1]);
  for (const meta of metas) await deleteSessionRecord(meta.id);
});

test("legacy records without version fields list as v1 and plan the next version", async () => {
  assert.equal(await saveSessionRecord(session("legacy-1", 1_000, "Legacy Beat")), true);
  const list = await listSavedSessions();
  const found = list.find((s) => s.id === "legacy-1");
  assert.ok(found);
  assert.equal(found!.version, 1);
  assert.equal(found!.versionGroup, "legacy beat");
  assert.equal("previousVersionId" in found!, false);
  const plan = planSessionVersion([found!], "legacy beat", 2_000);
  assert.equal(plan.version, 2);
  assert.equal(plan.previousVersionId, "legacy-1");
  await deleteSessionRecord("legacy-1");
});

test("custom drum lane asset ids survive session save and reload", async () => {
  const id = "drum-lanes-roundtrip";
  const drumKitLanes = {
    kick: "asset-kick",
    snare: "asset-snare",
    hatClosed: "asset-hat",
  };
  assert.equal(
    await saveSessionRecord({
      ...session(id, 9_000, "Drum Lanes"),
      drumKit: "custom",
      drumKitLanes,
    }),
    true
  );
  const loaded = await loadSessionRecord(id);
  assert.equal(loaded?.drumKit, "custom");
  assert.deepEqual(loaded?.drumKitLanes, drumKitLanes);
  await deleteSessionRecord(id);
});

test("session listing sorts by savedAt desc, then version desc, across names", async () => {
  const records = [
    { id: "sort-v1", name: "Sort Test", version: 1, savedAt: 5_000 },
    { id: "sort-v2", name: "Sort Test", version: 2, savedAt: 5_000 },
    { id: "sort-v3", name: "Sort Test", version: 3, savedAt: 9_000 },
    { id: "other-v1", name: "Other", version: 1, savedAt: 7_000 },
  ];
  for (const record of records) {
    assert.equal(
      await saveSessionRecord({
        ...session(record.id, record.savedAt, record.name),
        version: record.version,
        versionGroup: record.name.toLowerCase(),
      }),
      true
    );
  }
  const all = await listSavedSessions();
  const list = all.filter((s) => ["sort-v1", "sort-v2", "sort-v3", "other-v1"].includes(s.id));
  assert.deepEqual(
    list.map((s) => s.id),
    ["sort-v3", "other-v1", "sort-v2", "sort-v1"]
  );
  const groups = groupSavedSessions(list);
  assert.deepEqual(groups.map((g) => g.key), ["sort test", "other"]);
  assert.equal(groups[0].latest.id, "sort-v3");
  for (const r of records) await deleteSessionRecord(r.id);
});

test("legacy IndexedDB-only sessions import read-only and normalize versions on disk", async () => {
  const { storage } = makeLocalStorage();
  (globalThis as any).localStorage = storage;
  const mock = new MockIndexedDB();
  (globalThis as any).indexedDB = mock;
  const dbReq = mock.open(LEGACY_SESSION_DB_NAME);
  dbReq.onupgradeneeded = () => {
    dbReq.result!.createObjectStore("sessions", { keyPath: "id" });
  };
  const db = await new Promise<MockDatabase>((resolve) => {
    dbReq.onsuccess = () => resolve(dbReq.result!);
  });
  const store = db.stores.get("sessions")!;
  const older = { ...session("legacy-a", 1_000, "Hard Work"), audioWav: new Uint8Array(128).buffer };
  const newer = { ...session("legacy-b", 2_500, "hard work"), audioWav: new Uint8Array(96).buffer };
  store.put(older);
  store.put(newer);

  const imported = await migrateLegacyIndexedDbSessions();
  assert.equal(imported, 2);

  const listed = (await listSavedSessions()).filter((s) => s.id === "legacy-a" || s.id === "legacy-b");
  assert.deepEqual(
    listed.map((s) => [s.id, s.version, s.versionGroup, s.previousVersionId]),
    [
      ["legacy-b", 2, "hard work", "legacy-a"],
      ["legacy-a", 1, "hard work", undefined],
    ]
  );

  const changed = await migrateSessionVersionMetadata();
  assert.equal(changed, 2);
  const a = await loadSessionRecord("legacy-a");
  const b = await loadSessionRecord("legacy-b");
  assert.equal(a?.version, 1);
  assert.equal(a?.versionGroup, "hard work");
  assert.equal(b?.version, 2);
  assert.equal(b?.previousVersionId, "legacy-a");
  assert.equal(a?.audioWav?.byteLength, 128);
  assert.equal(b?.audioWav?.byteLength, 96);
  assert.equal(await migrateSessionVersionMetadata(), 0);
  const next = planSessionVersion(await listSavedSessions(), "Hard Work", 9_000);
  assert.equal(next.version, 3);
  assert.equal(next.previousVersionId, "legacy-b");
  await deleteSessionRecord("legacy-a");
  await deleteSessionRecord("legacy-b");
  (globalThis as any).indexedDB = originalIndexedDB;
});

test("changing storage folder copies existing sessions without deleting the old folder", async () => {
  assert.equal(await saveSessionRecord(session("move-me", 1_000, "Move Me")), true);
  const oldDir = storeDir;
  const nextDir = fs.mkdtempSync(path.join(os.tmpdir(), "dawgify-store-next-"));
  try {
    const info = await setSessionStorageDir(nextDir, { copyExisting: true });
    assert.equal(info.dir, nextDir);
    assert.ok(fs.existsSync(path.join(oldDir, "sessions", "move-me.json")));
    assert.ok(fs.existsSync(path.join(nextDir, "sessions", "move-me.json")));
    const moved = await loadSessionRecord("move-me");
    assert.equal(moved?.name, "Move Me");
    // Normal operation continues in the new directory.
    assert.equal(await saveSessionRecord(session("after-move", 2_000, "After Move")), true);
    assert.ok(fs.existsSync(path.join(nextDir, "sessions", "after-move.json")));
    await deleteSessionRecord("move-me");
    await deleteSessionRecord("after-move");
  } finally {
    // Point back to the remaining temp dir before cleanup; original storeDir is cleaned in after().
    try {
      await setSessionStorageDir(oldDir, { copyExisting: true });
    } catch {}
    try {
      fs.rmSync(nextDir, { recursive: true, force: true });
    } catch {}
  }
});
