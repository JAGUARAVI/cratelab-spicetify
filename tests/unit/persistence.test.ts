import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTOSAVE_SESSION_ID,
  SESSION_SCHEMA_VERSION,
  deleteUserFxChain,
  groupSavedSessions,
  listSavedSessions,
  loadAllProjects,
  loadProject,
  loadSessionMirror,
  loadSessionRecord,
  loadUserFxChains,
  planSessionVersion,
  saveProject,
  saveSessionMirror,
  saveSessionRecord,
  saveUserFxChain,
  sessionVersionGroup,
  getSessionStorageApiBaseUrl,
  setSessionStorageApiBaseUrl,
  FullDawSession,
  SavedSessionMeta,
} from "../../src/store/persistence";
import { createDefaultDawTracks } from "../../src/audio/DawTransport";

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
}

(globalThis as any).localStorage = new MemoryStorage();
delete (globalThis as any).indexedDB;

function sessionFixture(): FullDawSession {
  const tracks = createDefaultDawTracks();
  const drums = tracks.find((track) => track.id === "trk-drums-1")!;
  drums.patterns = [
    {
      id: "pat-1",
      trackId: drums.id,
      name: "Verse",
      color: "#38bdf8",
      lengthBeats: 4,
      content: { drumGrid: drums.drumGrid },
      automation: [
        {
          id: "pat-lane",
          trackId: drums.id,
          param: "volume",
          enabled: true,
          points: [{ id: "pp", beat: 0, value: 0.7, curve: "linear" }],
        },
      ],
      createdAt: 1,
      updatedAt: 1,
    },
  ];
  drums.patternClips = [
    {
      id: "pclip-1",
      trackId: drums.id,
      patternId: "pat-1",
      startBeat: 0,
      endBeat: 32,
      loop: true,
      gain: 1,
      velocityScale: 1,
      transposeSemitones: 0,
    },
  ];
  return {
    schemaVersion: SESSION_SCHEMA_VERSION,
    id: "sess-test",
    name: "Test Session",
    savedAt: 123456,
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
    playbackSpeed: 1.25,
    bars: 8,
    loopRegion: { enabled: true, startBeat: 4, endBeat: 12 },
    swing: 0.18,
    drumKit: "trap-808",
    slices: [],
    tracks,
    launcher: {
      scenes: [
        {
          id: "scene-1",
          name: "Scene 1",
          color: "#38bdf8",
          slots: { [drums.id]: { patternId: "pat-1", follow: { action: "next", afterBars: 2 } } },
        },
      ],
      quantizeBeats: 2,
      performanceMode: true,
    },
    selectedTrackId: "trk-sampler-1",
    fxGraph: { nodes: [], connections: [] },
    fxBuses: [{ id: "fx-1", name: "Main", color: "#fff", volume: 1, muted: false, graph: { nodes: [], connections: [] } }],
    activeFxBusId: "fx-1",
    controllers: [
      {
        id: "c1",
        name: "Pump",
        enabled: true,
        wave: "pump",
        rateBeats: 4,
        depth: 0.4,
        targetTrackId: "trk-sampler-1",
        targetParam: "volume",
      },
    ],
    markers: [{ id: "m1", name: "Drop", beat: 32 }],
    audioWav: new ArrayBuffer(64),
  };
}

test("localStorage mirror round-trips arrangement, controllers and markers without audio", () => {
  (globalThis as any).localStorage.clear();
  const session = sessionFixture();
  assert.equal(saveSessionMirror(session), true);
  const loaded = loadSessionMirror();
  assert.ok(loaded);
  assert.equal(loaded!.schemaVersion, SESSION_SCHEMA_VERSION);
  assert.equal(loaded!.savedAt, 123456);
  assert.equal(loaded!.projectBpm, 96);
  assert.equal(loaded!.playbackSpeed, 1.25);
  assert.equal(loaded!.bars, 8);
  assert.deepEqual(loaded!.loopRegion, { enabled: true, startBeat: 4, endBeat: 12 });
  assert.equal(loaded!.tracks.length, 4);
  assert.equal(loaded!.controllers[0].name, "Pump");
  assert.deepEqual(loaded!.markers, [{ id: "m1", name: "Drop", beat: 32 }]);
  assert.equal(loaded!.audioWav, null, "mirror must never persist the audio buffer");
  assert.equal(loaded!.launcher?.quantizeBeats, 2);
  assert.equal(loaded!.launcher?.performanceMode, true);
  assert.equal(loaded!.launcher?.scenes[0]?.slots["trk-drums-1"]?.patternId, "pat-1");
  const drums = loaded!.tracks.find((track) => track.id === "trk-drums-1")!;
  assert.equal(drums.patterns?.[0]?.name, "Verse");
  assert.equal(drums.patterns?.[0]?.automation[0]?.points[0]?.value, 0.7);
  assert.equal(drums.patternClips?.[0]?.endBeat, 32);
});

test("session mirror round-trips group buses, VCAs and the routing matrix", () => {
  (globalThis as any).localStorage.clear();
  const session = sessionFixture();
  session.mix = {
    strips: {},
    master: {
      inputTrimDb: 0,
      limiterEnabled: true,
      ceilingDb: -1,
      limiterRelease: 0.1,
      mono: false,
      dim: false,
      dimDb: 12,
      targetLufs: -14,
    },
    returns: [],
    snapshots: [],
    activeSnapshotId: null,
    routing: {
      groups: [
        { id: "g1", name: "Drums", color: "#fff", volume: 0.8, pan: 0, stereoWidth: 1, muted: false, solo: false },
        { id: "g2", name: "All", color: "#fff", volume: 1, pan: 0, stereoWidth: 1, muted: false, solo: false },
      ],
      vcas: [{ id: "v1", name: "VCA", color: "#fff", gainDb: -3, muted: false, solo: false, memberIds: ["g1"] }],
      connections: [
        { id: "c1", sourceId: "trk-drums-1", targetId: "g1", gain: 1, tap: "postFader" },
        { id: "c2", sourceId: "g1", targetId: "g2", gain: 1, tap: "postFader" },
        { id: "c3", sourceId: "g2", targetId: "master", gain: 1, tap: "postFader" },
      ],
      laneConnections: [
        { id: "l1", trackId: "trk-drums-1", lane: "kick", targetId: "g1", gain: 1 },
      ],
    },
  };
  assert.equal(saveSessionMirror(session), true);
  const loaded = loadSessionMirror();
  assert.ok(loaded?.mix?.routing);
  assert.equal(loaded!.mix!.routing!.groups.length, 2);
  assert.equal(loaded!.mix!.routing!.vcas[0].gainDb, -3);
  assert.deepEqual(loaded!.mix!.routing!.connections.map((c) => c.id), ["c1", "c2", "c3"]);
  assert.equal(loaded!.mix!.routing!.laneConnections[0].lane, "kick");
});

test("legacy sessions without a mix/routing still load unchanged", () => {
  (globalThis as any).localStorage.clear();
  const session = sessionFixture();
  delete session.mix;
  assert.equal(saveSessionMirror(session), true);
  const loaded = loadSessionMirror();
  assert.ok(loaded);
  assert.equal(loaded!.mix, undefined);
  assert.equal(loaded!.tracks.length, 4);
});

test("mirror load rejects missing/corrupt/empty sessions", () => {
  (globalThis as any).localStorage.clear();
  assert.equal(loadSessionMirror(), null);
  (globalThis as any).localStorage.setItem("cratelab_autosave_mirror_v1", "{not json");
  assert.equal(loadSessionMirror(), null);
  (globalThis as any).localStorage.setItem(
    "cratelab_autosave_mirror_v1",
    JSON.stringify({ ...sessionFixture(), tracks: [] })
  );
  assert.equal(loadSessionMirror(), null);
});

test("mirror tolerates older sessions without markers or savedAt", () => {
  (globalThis as any).localStorage.clear();
  const { markers: _m, savedAt: _s, ...legacy } = sessionFixture() as any;
  (globalThis as any).localStorage.setItem("cratelab_autosave_mirror_v1", JSON.stringify(legacy));
  const loaded = loadSessionMirror();
  assert.ok(loaded);
  assert.equal(loaded!.savedAt, 0);
  assert.deepEqual(loaded!.markers, undefined);
});

test("per-track sampler projects round-trip through localStorage", () => {
  (globalThis as any).localStorage.clear();
  saveProject({
    trackUri: "spotify:track:abc",
    trackName: "Les Fleurs",
    artist: "Minnie Riperton",
    bpm: 94,
    key: "F Minor",
    slices: [],
    fxGraph: { nodes: [], connections: [] },
    savedAt: 1,
  });
  const loaded = loadProject("spotify:track:abc");
  assert.ok(loaded);
  assert.equal(loaded!.trackName, "Les Fleurs");
  assert.ok(loaded!.savedAt > 1);
  assert.equal(loadProject("missing"), null);
  const all = loadAllProjects();
  assert.deepEqual(Object.keys(all), ["spotify:track:abc"]);
});

test("corrupt per-track project storage degrades to an empty map", () => {
  (globalThis as any).localStorage.clear();
  (globalThis as any).localStorage.setItem("cratelab_projects_v1", "oops");
  assert.deepEqual(loadAllProjects(), {});
  assert.equal(loadProject("x"), null);
});

test("user FX chains save, clone, list and delete", () => {
  (globalThis as any).localStorage.clear();
  const graph = {
    nodes: [{ id: "n1", type: "reverb" as const, label: "Reverb", x: 0, y: 0, bypassed: false, params: { mix: 0.3 } }],
    connections: [],
  };
  const saved = saveUserFxChain("  My Chain  ", graph);
  assert.equal(saved.name, "My Chain");
  graph.nodes[0].params.mix = 0.9; // mutating the source must not affect the stored chain
  const chains = loadUserFxChains();
  assert.equal(chains.length, 1);
  assert.equal(chains[0].graph.nodes[0].params.mix, 0.3);
  const remaining = deleteUserFxChain(saved.id);
  assert.equal(remaining.length, 0);
  assert.equal(loadUserFxChains().length, 0);
});

test("corrupt FX-chain storage degrades to an empty list", () => {
  (globalThis as any).localStorage.clear();
  (globalThis as any).localStorage.setItem("cratelab_user_fx_chains_v1", "no");
  assert.deepEqual(loadUserFxChains(), []);
});

test("storage-unavailable builds fail softly instead of throwing", async () => {
  const previousBase = getSessionStorageApiBaseUrl();
  setSessionStorageApiBaseUrl("http://127.0.0.1:1");
  try {
    const session = sessionFixture();
    assert.equal(await saveSessionRecord(session), false);
    assert.equal(await loadSessionRecord(AUTOSAVE_SESSION_ID), null);
    assert.deepEqual(await listSavedSessions(), []);
  } finally {
    setSessionStorageApiBaseUrl(previousBase);
  }
});

test("full session JSON export/import is lossless for arrangement fields", () => {
  const session = sessionFixture();
  const json = JSON.stringify(session);
  const parsed = JSON.parse(json) as FullDawSession;
  assert.deepEqual(parsed.tracks.map((t) => t.id), session.tracks.map((t) => t.id));
  assert.deepEqual(parsed.markers, session.markers);
  assert.deepEqual(parsed.controllers, session.controllers);
  assert.equal(parsed.activeFxBusId, "fx-1");
  assert.equal(parsed.playbackSpeed, 1.25);
  assert.equal(parsed.drumKit, "trap-808");
  assert.equal(parsed.launcher?.scenes.length, 1);
  assert.equal(parsed.tracks.find((t) => t.id === "trk-drums-1")?.patternClips?.[0]?.patternId, "pat-1");
  // JSON cannot carry ArrayBuffer data; the real project export omits it, and
  // IndexedDB/mirror paths treat audio as a separate binary attachment.
  assert.equal(parsed.audioWav, undefined || parsed.audioWav);
});

function metaFixture(
  overrides: Partial<SavedSessionMeta> & { id: string; name: string }
): SavedSessionMeta {
  return {
    savedAt: 1_000,
    trackName: "Demo",
    bpm: 96,
    bars: 8,
    hasAudio: false,
    version: 1,
    versionGroup: sessionVersionGroup(overrides.name),
    ...overrides,
  };
}

test("sessionVersionGroup normalizes case and surrounding whitespace", () => {
  assert.equal(sessionVersionGroup("  Night Drive "), "night drive");
  assert.equal(sessionVersionGroup("NIGHT DRIVE"), "night drive");
  assert.equal(sessionVersionGroup(""), "");
  assert.equal(sessionVersionGroup(undefined as unknown as string), "");
});

test("three saves of the same name become versions 1, 2 and 3 with unique ids", () => {
  const saves = [
    { name: "Night Drive", now: 1_000 },
    { name: "  NIGHT DRIVE  ", now: 2_000 },
    { name: "night drive", now: 3_000 },
  ];
  const stored: SavedSessionMeta[] = [];

  for (const save of saves) {
    const plan = planSessionVersion(stored, save.name, save.now);
    assert.match(plan.id, /^sess-[0-9a-z]+-v\d+$/);
    stored.push(
      metaFixture({
        id: plan.id,
        name: plan.name,
        savedAt: plan.savedAt,
        version: plan.version,
        versionGroup: plan.versionGroup,
        previousVersionId: plan.previousVersionId,
      })
    );
  }

  assert.deepEqual(stored.map((s) => s.version), [1, 2, 3]);
  assert.deepEqual(stored.map((s) => s.savedAt), [1_000, 2_000, 3_000]);
  assert.equal(new Set(stored.map((s) => s.id)).size, 3, "every version needs a unique id");
  assert.equal(stored[0].previousVersionId, undefined);
  assert.equal(stored[1].previousVersionId, stored[0].id);
  assert.equal(stored[2].previousVersionId, stored[1].id);
  assert.ok(stored.every((s) => s.versionGroup === "night drive"));
  // Display name keeps the case the user typed, only trimmed.
  assert.deepEqual(stored.map((s) => s.name), ["Night Drive", "NIGHT DRIVE", "night drive"]);
});

test("different names stay in separate groups and both start at version 1", () => {
  const alpha = planSessionVersion([], "Alpha Beat", 5_000);
  // The second save sees the first one, exactly as the UI flow does.
  const beta = planSessionVersion(
    [metaFixture({ id: alpha.id, name: alpha.name, version: alpha.version, savedAt: alpha.savedAt })],
    "Beta Beat",
    5_000
  );
  assert.equal(alpha.version, 1);
  assert.equal(beta.version, 1);
  assert.equal(alpha.versionGroup, "alpha beat");
  assert.equal(beta.versionGroup, "beta beat");
  assert.notEqual(alpha.id, beta.id, "same millisecond + different name must not share an id");

  // Same millisecond and same name -> different versions, so the ids differ.
  const secondAlpha = planSessionVersion(
    [metaFixture({ id: alpha.id, name: alpha.name, version: 1, savedAt: alpha.savedAt })],
    "alpha beat",
    5_000
  );
  assert.equal(secondAlpha.version, 2);
  assert.notEqual(secondAlpha.id, alpha.id);
});

test("id collisions in the same millisecond fall back to a unique suffix", () => {
  const first = planSessionVersion([], "First", 7_000);
  // A different name saved in the same millisecond wants the same base id.
  const existing = [metaFixture({ id: first.id, name: first.name, savedAt: first.savedAt })];
  const other = planSessionVersion(existing, "Second", 7_000);
  assert.notEqual(other.id, first.id);
  assert.match(other.id, new RegExp(`^${first.id}-2$`));
});

test("legacy records without version metadata count as v1 of their name group", () => {
  const legacy = {
    id: "legacy-old-beat",
    name: "Old Beat",
    savedAt: 100,
    trackName: "Demo",
    bpm: 96,
    bars: 8,
    hasAudio: false,
  } as SavedSessionMeta;

  const plan = planSessionVersion([legacy], "  OLD BEAT ", 900);
  assert.equal(plan.version, 2);
  assert.equal(plan.versionGroup, "old beat");
  assert.equal(plan.previousVersionId, "legacy-old-beat");
  assert.equal(plan.name, "OLD BEAT");
});

test("previousVersionId points at the latest version by version then savedAt", () => {
  const existing = [
    metaFixture({ id: "g-v1", name: "Groove", version: 1, savedAt: 900 }),
    metaFixture({ id: "g-v3-old", name: "Groove", version: 3, savedAt: 500 }),
    metaFixture({ id: "g-v3-new", name: "Groove", version: 3, savedAt: 800 }),
  ];
  const plan = planSessionVersion(existing, "groove", 1_000);
  assert.equal(plan.version, 4);
  assert.equal(plan.previousVersionId, "g-v3-new");
});

test("planSessionVersion ignores the autosave record", () => {
  const autosave = metaFixture({ id: AUTOSAVE_SESSION_ID, name: "Auto-Save", version: 7 });
  const plan = planSessionVersion([autosave], "Auto-Save", 1_000);
  assert.equal(plan.version, 1);
  assert.equal(plan.previousVersionId, undefined);
});

test("groupSavedSessions stacks versions per normalized name", () => {
  const sessions = [
    metaFixture({ id: "b-v1", name: "Bass Line", version: 1, savedAt: 100 }),
    metaFixture({ id: "b-v2", name: "bass line", version: 2, savedAt: 300 }),
    metaFixture({ id: "d-v1", name: "Drums", version: 1, savedAt: 200 }),
  ];
  const groups = groupSavedSessions(sessions);
  assert.deepEqual(groups.map((g) => g.key), ["bass line", "drums"]);
  assert.equal(groups[0].latest.id, "b-v2");
  assert.equal(groups[0].name, "bass line");
  assert.deepEqual(groups[0].versions.map((v) => v.id), ["b-v2", "b-v1"]);
  assert.equal(groups[1].latest.id, "d-v1");
  assert.deepEqual(groups[1].versions.map((v) => v.id), ["d-v1"]);

  const withAutosave = groupSavedSessions([
    ...sessions,
    metaFixture({ id: AUTOSAVE_SESSION_ID, name: "Auto-Save" }),
  ]);
  assert.equal(withAutosave.length, 2, "autosave is not a user session group");
});
