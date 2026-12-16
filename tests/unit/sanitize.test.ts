import test from "node:test";
import assert from "node:assert/strict";
import {
  clampBars,
  clampPlaybackSpeed,
  clampProjectBpm,
  sanitizeLoadedArrangement,
} from "../../src/arrangement/sanitize";
import { resolveEffectiveFxBusId } from "../../src/audio/MixerEngine";
import { inferDrumLaneFromName } from "../../src/library/manifest";
import { validateProjectState } from "../../src/agent/validation";
import { createSlice } from "../../src/audio/SlicerEngine";
import { AutomationLane, DawTrack, ModController } from "../../src/types";

test("clampProjectBpm keeps tempo inside 40..240 and rejects non-finite", () => {
  assert.equal(clampProjectBpm(12012), 240);
  assert.equal(clampProjectBpm(-5), 40);
  assert.equal(clampProjectBpm(96), 96);
  assert.equal(clampProjectBpm("140"), 140);
  assert.equal(clampProjectBpm(Number.NaN, 94), 94);
  assert.equal(clampProjectBpm(undefined, 110), 110);
  assert.equal(clampBars(0), 1);
  assert.equal(clampBars(56), 56);
  assert.equal(clampBars(200), 128);
});

test("clampPlaybackSpeed keeps varispeed inside 0.5..1.5", () => {
  assert.equal(clampPlaybackSpeed(0.1), 0.5);
  assert.equal(clampPlaybackSpeed(2.5), 1.5);
  assert.equal(clampPlaybackSpeed(0.85), 0.85);
  assert.equal(clampPlaybackSpeed(Number.NaN, 1), 1);
});

test("sanitizeLoadedArrangement removes stale automation, controllers and markers", () => {
  const tracks: DawTrack[] = [
    {
      id: "kept",
      name: "Kept",
      type: "sampler",
      color: "#fff",
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: true,
      fxBusId: "fx-ghost",
      slices: [createSlice(0, 0, 1)],
    },
    {
      id: "other",
      name: "Other",
      type: "synth",
      color: "#fff",
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: false,
    },
  ];
  const automation: AutomationLane[] = [
    {
      id: "stale-lane",
      trackId: "deleted-track",
      param: "volume",
      enabled: true,
      points: [{ id: "p", beat: 0, value: 0.5, curve: "linear" }],
    },
    {
      id: "valid-lane",
      trackId: "kept",
      param: "volume",
      enabled: true,
      points: [
        { id: "p1", beat: 0, value: 0.5, curve: "linear" },
        { id: "p2", beat: 999, value: 0.8, curve: "linear" },
      ],
    },
  ];
  const controllers: ModController[] = [
    {
      id: "stale-ctrl",
      name: "Stale",
      enabled: true,
      wave: "sine",
      rateBeats: 4,
      depth: 0.3,
      targetTrackId: "deleted-track",
      targetParam: "pan",
    },
    {
      id: "valid-ctrl",
      name: "Valid",
      enabled: true,
      wave: "pump",
      rateBeats: 4,
      depth: 0.5,
      targetTrackId: "kept",
      targetParam: "volume",
    },
  ];
  const out = sanitizeLoadedArrangement({
    bpm: 12012,
    playbackSpeed: 9,
    bars: 4,
    timeSignature: { numerator: 4, denominator: 4 },
    tracks,
    fxBuses: [{ id: "fx-1" }],
    automation,
    controllers,
    markers: [
      { id: "inside", beat: 4, name: "In", kind: "marker" },
      { id: "outside", beat: 99, name: "Out", kind: "marker" },
    ],
    loopRegion: { enabled: true, startBeat: 0, endBeat: 999 },
  });
  assert.equal(out.bpm, 240);
  assert.equal(out.playbackSpeed, 1.5);
  assert.equal(out.automation.length, 1);
  assert.equal(out.automation[0].id, "valid-lane");
  assert.equal(out.automation[0].points[1].beat, 16);
  assert.equal(out.controllers.length, 1);
  assert.equal(out.controllers[0].id, "valid-ctrl");
  assert.deepEqual(out.markers.map((m) => m.id), ["inside"]);
  assert.equal(out.tracks[0].fxBusId, "fx-1");
  assert.equal(out.loopRegion.endBeat, 16);
  const validation = validateProjectState({
    bpm: out.bpm,
    bars: out.bars,
    slices: out.tracks[0].slices ?? [],
    tracks: out.tracks,
    fxBuses: [{ id: "fx-1", name: "Main", color: "#fff", volume: 1, muted: false, graph: { nodes: [], connections: [] } }],
    controllers: out.controllers,
    automation: out.automation,
    markers: out.markers,
    loopRegion: out.loopRegion,
    hasAudio: true,
  });
  assert.equal(validation.errors.length, 0, JSON.stringify(validation.errors));
});

test("validateProjectState reports automation lanes targeting deleted tracks", () => {
  const result = validateProjectState({
    bpm: 94,
    bars: 4,
    slices: [],
    tracks: [
      {
        id: "t1",
        name: "T1",
        type: "synth",
        color: "#fff",
        volume: 1,
        pan: 0,
        muted: false,
        solo: false,
        sendToFx: false,
        synthVoice: "moog808",
        synthSteps: [],
      },
    ],
    fxBuses: [{ id: "fx-1", name: "Main", color: "#fff", volume: 1, muted: false, graph: { nodes: [], connections: [] } }],
    controllers: [],
    automation: [
      {
        id: "lane-x",
        trackId: "deleted-track",
        param: "volume",
        enabled: true,
        points: [{ id: "p", beat: 0, value: 0.5, curve: "linear" }],
      },
    ],
  });
  assert.ok(result.errors.some((e) => e.code === "AUTOMATION_TRACK_MISSING"));
});

test("resolveEffectiveFxBusId reports the real bus for sendToFx tracks", () => {
  const buses = [{ id: "fx-1" }, { id: "fx-2" }];
  assert.equal(resolveEffectiveFxBusId({ sendToFx: true }, buses), "fx-1");
  assert.equal(resolveEffectiveFxBusId({ sendToFx: true, fxBusId: "fx-2" }, buses), "fx-2");
  assert.equal(resolveEffectiveFxBusId({ sendToFx: false, fxBusId: "fx-2" }, buses), "fx-2");
  assert.equal(resolveEffectiveFxBusId({ sendToFx: false }, buses), "dry");
  assert.equal(resolveEffectiveFxBusId({ sendToFx: true, fxBusId: "dry" }, buses), "fx-1");
  assert.equal(resolveEffectiveFxBusId({ sendToFx: true }, []), "fx-1");
});

test("inferDrumLaneFromName distinguishes open and closed hats and other lanes", () => {
  assert.equal(inferDrumLaneFromName("Open Hat 01.wav", "hat"), "hatOpen");
  assert.equal(inferDrumLaneFromName("open-hat-02.wav", "hat"), "hatOpen");
  assert.equal(inferDrumLaneFromName("hat_open_03.wav", "hat"), "hatOpen");
  assert.equal(inferDrumLaneFromName("Closed Hat 01.wav", "hat"), "hatClosed");
  assert.equal(inferDrumLaneFromName("hi-hat-closed-01.wav", "hat"), "hatClosed");
  assert.equal(inferDrumLaneFromName("808-bass-dist.wav", "808"), "sub808");
  assert.equal(inferDrumLaneFromName("hard-kick-02.wav", "kick"), "kick");
  assert.equal(inferDrumLaneFromName("clap-01.wav", "snare"), "snare");
  assert.equal(inferDrumLaneFromName("dark-choir-01.mp3", "pad"), undefined);
});
