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
    automationMode: "touch",
    automationClips: [
      {
        id: "aclip-1",
        trackId: "t1",
        param: "volume",
        startBeat: 4,
        lengthBeats: 4,
        repeats: 2,
        enabled: true,
        points: [
          { id: "ap1", beat: 0, value: 0.2, curve: "linear" },
          { id: "ap2", beat: 4, value: 1, curve: "ease" },
        ],
      },
    ],
    macros: [
      {
        id: "macro-1",
        name: "Tone",
        value: 0.4,
        targets: [{ trackId: "t1", param: "filterCutoff", min: 300, max: 6000, curve: "log" }],
      },
    ],
    modRoutes: [
      {
        id: "route-1",
        enabled: true,
        source: { type: "lfo", wave: "pump", rateBeats: 4 },
        targetTrackId: "t1",
        targetParam: "volume",
        amount: 0.5,
        mode: "multiply",
      },
    ],
    parameterLinks: [
      {
        id: "link-1",
        enabled: true,
        sourceTrackId: "t1",
        sourceParam: "volume",
        targetTrackId: "t1",
        targetParam: "send",
        amount: 0.3,
      },
    ],
    chordTrack: {
      enabled: true,
      key: 0,
      scale: "major",
      padMode: "degrees",
      activeSetId: "set-pop-c",
      sets: [
        {
          id: "set-pop-c",
          name: "Pop in C",
          key: 0,
          scale: "major",
          events: [
            { id: "c1", beat: 0, durationBeats: 4, root: 0, quality: "maj", inversion: 0, octave: 3 },
          ],
        },
      ],
      events: [
        { id: "c1", beat: 0, durationBeats: 4, root: 0, quality: "maj", inversion: 0, octave: 3 },
        { id: "c2", beat: 4, durationBeats: 4, root: 7, quality: "dom7", inversion: 1, octave: 3 },
      ],
    },
    grooveTemplates: [
      {
        id: "groove-test",
        name: "Test groove",
        sizeCells: 16,
        cells: Array.from({ length: 16 }, () => ({ offsetSteps: 0.02, velocity: 0.8, hits: 1 })),
        source: "extract",
        createdAt: 42,
      },
    ],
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
    assert.equal(loaded!.automationMode, "touch");
    assert.deepEqual(loaded!.automationClips, source.automationClips);
    assert.deepEqual(loaded!.macros, source.macros);
    assert.deepEqual(loaded!.modRoutes, source.modRoutes);
    assert.deepEqual(loaded!.parameterLinks, source.parameterLinks);
    assert.deepEqual(loaded!.chordTrack, source.chordTrack);
    assert.deepEqual(loaded!.grooveTemplates, source.grooveTemplates);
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
    delete legacy.automationMode;
    delete legacy.automationClips;
    delete legacy.macros;
    delete legacy.modRoutes;
    delete legacy.parameterLinks;
    delete legacy.chordTrack;
    delete legacy.grooveTemplates;
    delete legacy.audioWav;
    store.set("cratelab_autosave_mirror_v1", JSON.stringify(legacy));
    const loaded = loadSessionMirror();
    assert.ok(loaded);
    assert.equal(loaded!.automation, undefined);
    assert.equal(loaded!.markers, undefined);
    assert.equal(loaded!.timeSignature, undefined);
    assert.equal(loaded!.countInBars, undefined);
    assert.equal(loaded!.automationMode, undefined);
    assert.equal(loaded!.automationClips, undefined);
    assert.equal(loaded!.macros, undefined);
    assert.equal(loaded!.modRoutes, undefined);
    assert.equal(loaded!.parameterLinks, undefined);
    assert.equal(loaded!.chordTrack, undefined);
    assert.equal(loaded!.grooveTemplates, undefined);
    // Consumers default these fields; the core arrangement must still be intact.
    assert.equal(loaded!.tracks.length, 1);
    assert.equal(loaded!.tracks[0].synthSteps?.length, 1);
  });
});
