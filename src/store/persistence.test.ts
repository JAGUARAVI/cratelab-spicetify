import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AUTOSAVE_SESSION_ID,
  FullDawSession,
  loadSessionMirror,
  SESSION_SCHEMA_VERSION,
  saveSessionMirror,
} from "./persistence";

/** Minimal localStorage stub so the synchronous mirror can be tested in Node. */
function installLocalStorage() {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  };
  return store;
}

function session(): FullDawSession {
  return {
    schemaVersion: SESSION_SCHEMA_VERSION,
    id: AUTOSAVE_SESSION_ID,
    name: "Auto-Save",
    savedAt: 1234,
    track: {
      uri: "cratelab:demo",
      name: "Demo",
      artist: "CrateLab",
      bpm: 94,
      key: "F Minor",
      durationSec: 8,
      beats: [],
      bars: [],
    },
    projectBpm: 94,
    tempoMap: [
      { beat: 0, bpm: 94, curve: "step" },
      { beat: 8, bpm: 120, curve: "linear" },
    ],
    playbackSpeed: 1,
    bars: 8,
    loopRegion: { enabled: true, startBeat: 4, endBeat: 12 },
    swing: 0.12,
    drumKit: "trap-808",
    slices: [],
    tracks: [
      {
        id: "t1",
        name: "Synth",
        type: "synth",
        color: "#fff",
        volume: 0.6,
        pan: 0,
        muted: false,
        solo: false,
        sendToFx: false,
        synthSteps: [{ step: 0, midi: 60, velocity: 0.8, lengthSteps: 4 }],
      },
    ],
    selectedTrackId: "t1",
    fxGraph: { nodes: [], connections: [] },
    fxBuses: [],
    activeFxBusId: "fx-1",
    controllers: [],
    automation: [
      {
        id: "lane-1",
        trackId: "t1",
        param: "volume",
        enabled: true,
        points: [
          { id: "p1", beat: 0, value: 0.2, curve: "ease" },
          { id: "p2", beat: 8, value: 1, curve: "linear" },
        ],
      },
      {
        id: "lane-2",
        trackId: "t1",
        param: "filterCutoff",
        enabled: true,
        points: [{ id: "p3", beat: 0, value: 400, curve: "linear" }],
      },
    ],
    markers: [
      { id: "m1", beat: 0, name: "Intro", kind: "section", color: "#38bdf8" },
      { id: "m2", beat: 4, name: "Drop", kind: "marker" },
    ],
    timeSignature: { numerator: 3, denominator: 4 },
    countInBars: 2,
  };
}

describe("session persistence (schema 4)", () => {
  it("mirrors automation, markers, meter and count-in without the audio buffer", () => {
    installLocalStorage();
    const source = { ...session(), audioWav: new ArrayBuffer(100) };
    assert.equal(saveSessionMirror(source), true);
    const loaded = loadSessionMirror();
    assert.ok(loaded);
    assert.equal(loaded!.audioWav, null);
    assert.deepEqual(loaded!.automation, source.automation);
    assert.deepEqual(loaded!.markers, source.markers);
    assert.deepEqual(loaded!.tempoMap, source.tempoMap);
    assert.deepEqual(loaded!.timeSignature, { numerator: 3, denominator: 4 });
    assert.equal(loaded!.countInBars, 2);
    assert.equal(loaded!.bars, 8);
    assert.deepEqual(loaded!.loopRegion, { enabled: true, startBeat: 4, endBeat: 12 });
  });

  it("returns null for missing or malformed mirrors", () => {
    const store = installLocalStorage();
    assert.equal(loadSessionMirror(), null);
    store.set("cratelab_autosave_mirror_v1", "{not json");
    assert.equal(loadSessionMirror(), null);
    store.set("cratelab_autosave_mirror_v1", JSON.stringify({ tracks: [] }));
    assert.equal(loadSessionMirror(), null);
  });

  it("keeps loading legacy sessions without the new fields", () => {
    const store = installLocalStorage();
    const legacy = session() as any;
    delete legacy.automation;
    delete legacy.markers;
    delete legacy.timeSignature;
    delete legacy.countInBars;
    delete legacy.audioWav;
    store.set("cratelab_autosave_mirror_v1", JSON.stringify(legacy));
    const loaded = loadSessionMirror();
    assert.ok(loaded);
    assert.equal(loaded!.automation, undefined);
    assert.equal(loaded!.markers, undefined);
    assert.equal(loaded!.timeSignature, undefined);
    assert.equal(loaded!.countInBars, undefined);
    // Consumers default these fields; the core arrangement must still be intact.
    assert.equal(loaded!.tracks.length, 1);
    assert.equal(loaded!.tracks[0].synthSteps?.length, 1);
  });
});
