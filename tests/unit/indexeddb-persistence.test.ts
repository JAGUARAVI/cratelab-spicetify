import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTOSAVE_SESSION_ID,
  deleteSessionRecord,
  groupSavedSessions,
  listSavedSessions,
  loadSessionRecord,
  planSessionVersion,
  saveSessionRecord,
  FullDawSession,
  SavedSessionMeta,
  migrateSessionVersionMetadata,
} from "../../src/store/persistence";
import { createDefaultDawTracks } from "../../src/audio/DawTransport";

/**
 * Minimal in-memory IndexedDB implementation covering exactly the API the
 * persistence layer uses (open/upgrade, transaction, put/get/getAll/delete).
 * Node has no IndexedDB, so this exercises the real IDB code path instead of
 * leaving it untested.
 */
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
    if (value?.name?.includes("quota")) throw new Error("QuotaExceededError");
    this.map.set(value[this.keyPath], structuredClone(value));
  }
  get(key: string) {
    return this.map.has(key) ? structuredClone(this.map.get(key)) : undefined;
  }
  getAll() {
    return Array.from(this.map.values()).map((v) => structuredClone(v));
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
    // Complete after the synchronous request setup has queued its callbacks.
    queueMicrotask(() => queueMicrotask(() => this.oncomplete?.()));
  }
  objectStore() {
    return new MockObjectStore(this.store);
  }
}

class MockDatabase {
  stores = new Map<string, MockStore>();
  objectStoreNames = {
    contains: (name: string) => this.stores.has(name),
  };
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
    schemaVersion: 3,
    id,
    name,
    savedAt,
    track: {
      uri: "cratelab:demo",
      name: "Demo",
      artist: "CrateLab",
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
    fxBuses: [{ id: "fx-1", name: "Main", color: "#fff", volume: 1, muted: false, graph: { nodes: [], connections: [] } }],
    activeFxBusId: "fx-1",
    controllers: [],
    markers: [{ id: "m1", name: "Drop", beat: 16 }],
    audioWav: new ArrayBuffer(64),
  };
}

test("IndexedDB session save/load/list/delete round-trip preserves audio, markers and metadata", async () => {
  (globalThis as any).indexedDB = new MockIndexedDB();

  assert.equal(await saveSessionRecord(session("s1", 100, "First")), true);
  assert.equal(await saveSessionRecord(session("s2", 200, "Second")), true);
  assert.equal(await saveSessionRecord(session(AUTOSAVE_SESSION_ID, 300, "Auto-Save")), true);

  const loaded = await loadSessionRecord("s1");
  assert.ok(loaded);
  assert.equal(loaded!.name, "First");
  assert.equal(loaded!.audioWav!.byteLength, 64);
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

  await deleteSessionRecord("s1");
  assert.equal(await loadSessionRecord("s1"), null);

  await deleteSessionRecord(AUTOSAVE_SESSION_ID);
  assert.equal(await loadSessionRecord(AUTOSAVE_SESSION_ID), null);
});

test("session listing reports the project tempo, not the Spotify source BPM", async () => {
  (globalThis as any).indexedDB = new MockIndexedDB();
  const s = session("tempo", 100);
  s.track.bpm = 74; // sampled source
  s.projectBpm = 128; // DAW tempo
  assert.equal(await saveSessionRecord(s), true);
  const list = await listSavedSessions();
  assert.equal(list[0].bpm, 128);
});

test("a stale autosave cannot overwrite a newer record of the same session", async () => {
  (globalThis as any).indexedDB = new MockIndexedDB();
  assert.equal(await saveSessionRecord(session("high", 500, "Newer")), true);
  assert.equal(await saveSessionRecord(session("high", 400, "Older")), false);
  const loaded = await loadSessionRecord("high");
  assert.equal(loaded!.name, "Newer");
  assert.equal(loaded!.savedAt, 500);
});

test("quota/write failures return false and leave previous sessions readable", async () => {
  (globalThis as any).indexedDB = new MockIndexedDB();
  assert.equal(await saveSessionRecord(session("keep", 100, "Keep")), true);
  assert.equal(await saveSessionRecord(session("fail", 200, "quota")), false);
  assert.equal(await loadSessionRecord("fail"), null);
  assert.equal((await loadSessionRecord("keep"))!.name, "Keep");
});

test("missing stores and unopenable databases fail softly", async () => {
  (globalThis as any).indexedDB = {
    open() {
      const req = new MockRequest();
      queueMicrotask(() => {
        req.error = new Error("blocked");
        req.onerror?.();
      });
      return req;
    },
  };
  assert.equal(await saveSessionRecord(session("x", 1)), false);
  assert.equal(await loadSessionRecord("x"), null);
  assert.deepEqual(await listSavedSessions(), []);
  await deleteSessionRecord("x"); // must not throw
});

function toMeta(plan: {
  id: string;
  name: string;
  savedAt: number;
  version: number;
  versionGroup: string;
  previousVersionId?: string;
}): SavedSessionMeta {
  return {
    id: plan.id,
    name: plan.name,
    savedAt: plan.savedAt,
    trackName: "Demo",
    bpm: 96,
    bars: 4,
    hasAudio: true,
    version: plan.version,
    versionGroup: plan.versionGroup,
    previousVersionId: plan.previousVersionId,
  };
}

test("three saves of one name become versions 1-3 in IndexedDB and list as such", async () => {
  (globalThis as any).indexedDB = new MockIndexedDB();
  const metas: SavedSessionMeta[] = [];

  for (const [name, now] of [
    ["Night Drive", 11_000],
    ["  NIGHT DRIVE ", 12_000],
    ["night drive", 13_000],
  ] as const) {
    const plan = planSessionVersion(metas, name, now);
    metas.push(toMeta(plan));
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

  // saveSessionRecord spreads the session, so version metadata survives the round-trip.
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
});

test("legacy IndexedDB records without version fields list as v1 of their name group", async () => {
  (globalThis as any).indexedDB = new MockIndexedDB();
  // `session()` only sets legacy fields: no version/versionGroup/previousVersionId.
  assert.equal(await saveSessionRecord(session("legacy-1", 1_000, "Legacy Beat")), true);

  const list = await listSavedSessions();
  assert.equal(list.length, 1);
  assert.equal(list[0].version, 1);
  assert.equal(list[0].versionGroup, "legacy beat");
  assert.equal("previousVersionId" in list[0], false);

  // The next save of that name continues from the legacy v1.
  const plan = planSessionVersion(list, "legacy beat", 2_000);
  assert.equal(plan.version, 2);
  assert.equal(plan.previousVersionId, "legacy-1");
});

test("session listing sorts by savedAt desc, then version desc, across names", async () => {
  (globalThis as any).indexedDB = new MockIndexedDB();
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

  const list = await listSavedSessions();
  assert.deepEqual(
    list.map((s) => s.id),
    ["sort-v3", "other-v1", "sort-v2", "sort-v1"]
  );

  const groups = groupSavedSessions(list);
  assert.deepEqual(groups.map((g) => g.key), ["sort test", "other"]);
  assert.equal(groups[0].latest.id, "sort-v3");
});


test("legacy duplicate-name sessions normalize to version stack and migrate metadata safely", async () => {
  (globalThis as any).indexedDB = new MockIndexedDB();
  const older = { ...session("legacy-a", 1_000, "Hard Work"), audioWav: new Uint8Array(128).buffer };
  const newer = { ...session("legacy-b", 2_500, "hard work"), audioWav: new Uint8Array(96).buffer };
  assert.equal(await saveSessionRecord(older), true);
  assert.equal(await saveSessionRecord(newer), true);

  const listed = await listSavedSessions();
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
});
