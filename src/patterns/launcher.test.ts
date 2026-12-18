import test from "node:test";
import assert from "node:assert/strict";
import { createScene, makePatternId } from "./model";
import {
  SceneLauncherRuntime,
  planLaunchBoundary,
} from "./launcher";
import { DawTrack } from "../types";

function tracks(): DawTrack[] {
  return ["a", "b"].map((name) => ({
    id: `trk-${name}`,
    name: name.toUpperCase(),
    type: "drums" as const,
    color: "#fff",
    volume: 1,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    patterns: [],
    patternClips: [],
  }));
}

function scenesFor(trackList: DawTrack[]) {
  const s1 = createScene("Scene 1", trackList, 0);
  const s2 = createScene("Scene 2", trackList, 1);
  s1.slots[trackList[0].id] = { patternId: "p-a1" };
  s1.slots[trackList[1].id] = { patternId: "p-b1" };
  s2.slots[trackList[0].id] = { patternId: "p-a2" };
  s2.slots[trackList[1].id] = { patternId: "p-b2" };
  return [s1, s2];
}

test("launch boundary snaps forward to the quantum grid", () => {
  const plan = planLaunchBoundary({
    currentElapsed: 10,
    currentBeat: 1.2,
    quantumBeats: 4,
    loopStart: 0,
    loopEnd: 32,
  });
  assert.equal(plan.targetBeat, 4);
  assert.equal(plan.targetElapsed, 12.8);
});

test("a launch exactly on the boundary waits for the next boundary", () => {
  const plan = planLaunchBoundary({
    currentElapsed: 4,
    currentBeat: 4,
    quantumBeats: 4,
    loopStart: 0,
    loopEnd: 32,
  });
  assert.equal(plan.targetBeat, 8);
  assert.equal(plan.targetElapsed, 8);
});

test("launch boundaries wrap at the loop brace without drifting", () => {
  const plan = planLaunchBoundary({
    currentElapsed: 14,
    currentBeat: 14,
    quantumBeats: 4,
    loopStart: 0,
    loopEnd: 16,
  });
  assert.equal(plan.targetBeat, 0);
  assert.equal(plan.targetElapsed, 16);

  const late = planLaunchBoundary({
    currentElapsed: 15.5,
    currentBeat: 15.5,
    quantumBeats: 4,
    loopStart: 0,
    loopEnd: 16,
  });
  assert.equal(late.targetBeat, 0);
  assert.equal(late.targetElapsed, 16);
});

test("scene launch queues every cell at the same boundary and stops empty cells", () => {
  const trackList = tracks();
  const scenes = scenesFor(trackList);
  scenes[1].slots[trackList[1].id] = { patternId: null };
  const runtime = new SceneLauncherRuntime({ scenes, quantizeBeats: 4, performanceMode: false });
  runtime.launchScene(scenes[0].id, { targetBeat: 4, targetElapsed: 12 });
  const pending = runtime.getPending();
  assert.equal(pending.length, 2);
  assert.ok(pending.every((entry) => entry.targetBeat === 4));

  const result = runtime.tick({
    nowElapsed: 11.5,
    currentBeat: 3.5,
    loopStart: 0,
    loopEnd: 32,
    totalBeats: 32,
  });
  assert.equal(result.changed, false, "nothing fires before the boundary");
  assert.equal(runtime.getActive().length, 0);

  const fired = runtime.tick({
    nowElapsed: 12.01,
    currentBeat: 4.01,
    loopStart: 0,
    loopEnd: 32,
    totalBeats: 32,
  });
  assert.equal(fired.changed, true);
  assert.equal(runtime.getActive().length, 2);
  assert.equal(fired.events.length, 2);
  assert.ok(fired.events.every((event) => event.atBeat === 4));
});

test("stopping a track clears only that slot", () => {
  const trackList = tracks();
  const scenes = scenesFor(trackList);
  const runtime = new SceneLauncherRuntime({ scenes, quantizeBeats: 1 });
  runtime.launchScene(scenes[0].id, { targetBeat: 1, targetElapsed: 1 });
  runtime.tick({ nowElapsed: 1, currentBeat: 1, loopStart: 0, loopEnd: 32, totalBeats: 32 });
  assert.equal(runtime.getActive().length, 2);
  runtime.stopTrack(trackList[0].id, { targetBeat: 2, targetElapsed: 2 });
  runtime.tick({ nowElapsed: 2, currentBeat: 2, loopStart: 0, loopEnd: 32, totalBeats: 32 });
  const active = runtime.getActive();
  assert.equal(active.length, 1);
  assert.equal(active[0].trackId, trackList[1].id);
});

test("follow actions advance to the next scene after the configured bars", () => {
  const trackList = tracks();
  const scenes = scenesFor(trackList);
  scenes[0].slots[trackList[0].id] = {
    patternId: "p-a1",
    follow: { action: "next", afterBars: 1 },
  };
  const runtime = new SceneLauncherRuntime({
    scenes,
    quantizeBeats: 4,
    performanceMode: true,
    beatsPerBar: 4,
  });
  runtime.launchScene(scenes[0].id, { targetBeat: 4, targetElapsed: 4 });
  runtime.tick({ nowElapsed: 4.01, currentBeat: 4.01, loopStart: 0, loopEnd: 32, totalBeats: 32 });
  const before = runtime.getPending().filter((entry) => entry.reason === "follow");
  assert.equal(before.length, 0);

  const afterOneBar = runtime.tick({
    nowElapsed: 8.01,
    currentBeat: 8.01,
    loopStart: 0,
    loopEnd: 32,
    totalBeats: 32,
  });
  assert.equal(afterOneBar.changed, true);
  const follow = runtime.getPending().filter((entry) => entry.reason === "follow");
  assert.equal(follow.length, 1);
  assert.equal(follow[0].kind, "launch");
  assert.equal(follow[0].targetBeat, 12);

  runtime.tick({ nowElapsed: 12.01, currentBeat: 12.01, loopStart: 0, loopEnd: 32, totalBeats: 32 });
  const slotA = runtime.getActive().find((slot) => slot.trackId === trackList[0].id)!;
  assert.equal(slotA.sceneId, scenes[1].id);
  assert.equal(slotA.patternId, "p-a2");
});

test("performance snapshot and recorded timeline reflect fired launches", () => {
  const trackList = tracks();
  const scenes = scenesFor(trackList);
  const runtime = new SceneLauncherRuntime({ scenes, quantizeBeats: 2, performanceMode: true });
  runtime.launchScene(scenes[0].id, { targetBeat: 2, targetElapsed: 2 });
  runtime.tick({ nowElapsed: 2.01, currentBeat: 2.01, loopStart: 0, loopEnd: 32, totalBeats: 32 });
  runtime.stopAll({ targetBeat: 4, targetElapsed: 4 });
  runtime.tick({ nowElapsed: 4.01, currentBeat: 4.01, loopStart: 0, loopEnd: 32, totalBeats: 32 });
  const snapshot = runtime.getSnapshot();
  assert.equal(snapshot.active.length, 0);
  assert.equal(snapshot.performanceMode, true);
  const performance = runtime.getPerformance();
  assert.equal(performance.events.filter((event) => event.kind === "launch").length, 2);
  assert.equal(performance.events.filter((event) => event.kind === "stop").length, 2);
});

test("immediate activation works before the transport clock starts", () => {
  const trackList = tracks();
  const scenes = scenesFor(trackList);
  const runtime = new SceneLauncherRuntime({ scenes, quantizeBeats: 4 });
  assert.equal(runtime.activateNow(trackList[0].id, scenes[0].id, 0, 0), true);
  assert.equal(runtime.getActive().length, 1);
  assert.equal(runtime.activateNow(trackList[1].id, "missing", 0, 0), false);
  assert.equal(runtime.getPerformance().events.length, 1);
});

test("scene launch rejects an unknown scene", () => {
  const runtime = new SceneLauncherRuntime({ scenes: [], quantizeBeats: 4 });
  assert.throws(
    () => runtime.launchScene("nope", { targetBeat: 0, targetElapsed: 0 }),
    /Unknown scene/
  );
});

test("pattern/scene ids are unique", () => {
  const ids = new Set(Array.from({ length: 100 }, () => makePatternId()));
  assert.equal(ids.size, 100);
});
