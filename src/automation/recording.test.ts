import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AutomationLane, DawTrack, MacroKnob, ModRoute } from "../types";
import {
  evalAutomationClip,
  evalAutomationLane,
  makeAutomationClip,
  makeAutomationPoint,
  makeMacroKnob,
  makeModRoute,
  makeParameterLink,
  resolveTrackParams,
  setAutomationLane,
} from "./automation";
import { AutomationRecorder } from "./recording";

function track(overrides: Partial<DawTrack> = {}): DawTrack {
  return {
    id: "t1",
    name: "Test",
    type: "synth",
    color: "#fff",
    volume: 0.8,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    synthPatch: { filterCutoff: 1000 } as any,
    ...overrides,
  };
}

describe("automation recording", () => {
  it("write recording reproduces the moved control as a drawn envelope", () => {
    const recorder = new AutomationRecorder([], "write");
    recorder.beginTouch("t1", "volume", 0, 0.2);
    const source = (beat: number) => 0.2 + (0.8 * beat) / 8;
    for (let beat = 0; beat <= 8; beat += 0.25) {
      recorder.write("t1", "volume", beat, source(beat));
    }
    const lanes = recorder.stop(8);
    const lane = lanes.find((l) => l.param === "volume");
    assert.ok(lane);
    assert.equal(lane!.points.length, 33);
    for (let beat = 0; beat <= 8; beat += 0.25) {
      const drawn = evalAutomationLane(lane!, beat)!;
      assert.ok(Math.abs(drawn - source(beat)) < 1e-9, `beat ${beat}: ${drawn} != ${source(beat)}`);
    }
    // The resolver sees exactly the recorded curve.
    assert.ok(Math.abs(resolveTrackParams(track(), 4, [], lanes).volume - 0.6) < 1e-9);
  });

  it("write recording replaces points after the gesture but keeps earlier history", () => {
    let lanes: AutomationLane[] = [];
    lanes = setAutomationLane(lanes, "t1", "volume", [
      makeAutomationPoint(0, 0.1, "volume"),
      makeAutomationPoint(4, 0.4, "volume"),
      makeAutomationPoint(8, 1, "volume"),
    ]);
    const recorder = new AutomationRecorder(lanes, "write");
    recorder.beginTouch("t1", "volume", 4, 0.9);
    recorder.write("t1", "volume", 4, 0.9);
    recorder.write("t1", "volume", 6, 0.95);
    const result = recorder.stop(6);
    const lane = result.find((l) => l.param === "volume")!;
    assert.deepEqual(lane.points.map((p) => p.beat), [0, 4, 6]);
    assert.ok(Math.abs(evalAutomationLane(lane, 5)! - 0.925) < 1e-9);
    assert.ok(Math.abs(evalAutomationLane(lane, 8)! - 0.95) < 1e-9);
  });

  it("latch keeps writing the last value until the transport stops", () => {
    const recorder = new AutomationRecorder([], "latch");
    recorder.beginTouch("t1", "pan", 0, -0.5);
    recorder.write("t1", "pan", 1, 0.5);
    recorder.endTouch("t1", "pan", 1);
    recorder.tick(2);
    recorder.tick(3);
    const lane = recorder.stop(3).find((l) => l.param === "pan")!;
    assert.ok(Math.abs(evalAutomationLane(lane, 3)! - 0.5) < 1e-9);
    assert.deepEqual(lane.points.map((p) => p.beat), [0, 1, 2, 3]);
  });

  it("touch returns to the pre-existing envelope after release", () => {
    const original = setAutomationLane([], "t1", "volume", [
      makeAutomationPoint(0, 0.2, "volume"),
      makeAutomationPoint(8, 0.6, "volume"),
    ]);
    const before = evalAutomationLane(original[0], 8)!;
    const recorder = new AutomationRecorder(original, "touch");
    recorder.beginTouch("t1", "volume", 2, 0.2);
    recorder.write("t1", "volume", 2, 0.4);
    recorder.write("t1", "volume", 4, 1.0);
    recorder.endTouch("t1", "volume", 5);
    const lane = recorder.stop(5).find((l) => l.param === "volume")!;
    // During the touch the gesture wins; after release the original curve rules.
    assert.ok(Math.abs(evalAutomationLane(lane, 4)! - 1.0) < 1e-9);
    assert.ok(Math.abs(evalAutomationLane(lane, 6)! - (0.2 + (0.4 * 6) / 8)) < 1e-9);
    assert.ok(Math.abs(evalAutomationLane(lane, 8)! - before) < 1e-9);
    // Original points after the gesture are preserved.
    assert.ok(lane.points.some((p) => Math.abs(p.beat - 8) < 1e-9));
  });

  it("trim offsets the envelope without deleting points", () => {
    const original = setAutomationLane([], "t1", "volume", [
      makeAutomationPoint(0, 0.2, "volume"),
      makeAutomationPoint(8, 0.6, "volume"),
    ]);
    const recorder = new AutomationRecorder(original, "trim");
    recorder.beginTouch("t1", "volume", 4, 0.6);
    recorder.write("t1", "volume", 4, 0.9);
    const lane = recorder.stop(4).find((l) => l.param === "volume")!;
    assert.equal(lane.points.length, 2);
    assert.ok((lane.trim ?? 0) > 0);
    const t = track();
    assert.ok(resolveTrackParams(t, 4, [], [lane]).volume > 0.6);
  });

  it("read mode never mutates automation", () => {
    const recorder = new AutomationRecorder([], "read");
    recorder.beginTouch("t1", "volume", 0, 0.5);
    recorder.write("t1", "volume", 1, 1);
    assert.deepEqual(recorder.stop(1), []);
  });
});

describe("automation clips and modulation", () => {
  it("evaluates local clip points, repeats and boundaries", () => {
    const clip = makeAutomationClip("t1", "volume", 4, 2, [
      makeAutomationPoint(0, 0, "volume"),
      makeAutomationPoint(2, 1, "volume"),
    ]);
    clip.repeats = 2;
    assert.equal(evalAutomationClip(clip, 3.9), null);
    assert.ok(Math.abs(evalAutomationClip(clip, 5)! - 0.5) < 1e-9);
    assert.ok(Math.abs(evalAutomationClip(clip, 7)! - 0.5) < 1e-9);
    assert.equal(evalAutomationClip(clip, 8), null);
    clip.enabled = false;
    assert.equal(evalAutomationClip(clip, 5), null);
  });

  it("clips override the lane inside their range", () => {
    const lanes = setAutomationLane([], "t1", "volume", [
      makeAutomationPoint(0, 0.2, "volume"),
      makeAutomationPoint(8, 0.8, "volume"),
    ]);
    const clip = makeAutomationClip("t1", "volume", 2, 2, [
      makeAutomationPoint(0, 0.1, "volume"),
      makeAutomationPoint(2, 0.3, "volume"),
    ]);
    assert.ok(Math.abs(resolveTrackParams(track(), 3, [], lanes, { clips: [clip] }).volume - 0.2) < 1e-9);
    // Outside the clip the lane value is used.
    assert.ok(Math.abs(resolveTrackParams(track(), 6, [], lanes, { clips: [clip] }).volume - 0.65) < 1e-9);
  });

  it("applies macro knobs with linear and log targets", () => {
    const macro = makeMacroKnob("Tone", [
      { trackId: "t1", param: "volume", min: 0.2, max: 1.0 },
      { trackId: "t1", param: "filterCutoff", min: 200, max: 8000, curve: "log" },
    ]);
    macro.value = 0.5;
    const p = resolveTrackParams(track(), 0, [], [], { macros: [macro] });
    assert.ok(Math.abs(p.volume - 0.6) < 1e-9);
    assert.ok(Math.abs((p.filterCutoffHz ?? 0) - 200 * Math.sqrt(40)) < 1e-6);
    // Drawn automation wins over the macro for its parameter.
    const lane = setAutomationLane([], "t1", "volume", [makeAutomationPoint(0, 0.9, "volume")])[0];
    assert.ok(Math.abs(resolveTrackParams(track(), 0, [], [lane], { macros: [macro] }).volume - 0.9) < 1e-9);
  });

  it("links one parameter to another in normalized space", () => {
    const source = track({ id: "t2", volume: 1.4 });
    const target = track({ id: "t1", pan: 0 });
    const link = makeParameterLink("t2", "volume", "t1", "pan", 0.5);
    const p = resolveTrackParams(target, 0, [], [], { links: [link], tracks: [source, target] });
    // source norm = 1 -> +0.5 normalized pan shift -> pan 0 + 0.5*2 = 1
    assert.ok(Math.abs(p.pan - 1) < 1e-9);
    source.volume = 0;
    const low = resolveTrackParams(target, 0, [], [], { links: [link], tracks: [source, target] });
    assert.ok(Math.abs(low.pan + 1) < 1e-9);
  });

  it("applies modulation matrix routes to the resolved value", () => {
    const macro = makeMacroKnob("Pump");
    macro.value = 1;
    const route: ModRoute = makeModRoute(
      { type: "macro", macroId: macro.id },
      "t1",
      "volume",
      1,
      "replace"
    );
    assert.ok(Math.abs(resolveTrackParams(track(), 0, [], [], { macros: [macro], routes: [route] }).volume - 1.4) < 1e-9);
    macro.value = 0;
    assert.ok(Math.abs(resolveTrackParams(track(), 0, [], [], { macros: [macro], routes: [route] }).volume) < 1e-9);
    const duck = makeModRoute({ type: "lfo", wave: "pump", rateBeats: 4 }, "t1", "volume", 1, "multiply");
    const ducked = resolveTrackParams(track({ volume: 1 }), 0, [], [], { routes: [duck] }).volume;
    assert.ok(ducked < 1);
  });
});
