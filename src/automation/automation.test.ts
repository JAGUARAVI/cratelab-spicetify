import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DawTrack, ModController } from "../types";
import {
  addAutomationPoint,
  clampParamValue,
  defaultParamValue,
  evalAutomationLane,
  evalModController,
  formatParamValue,
  makeAutomationLane,
  makeAutomationPoint,
  normToParamValue,
  paramValueToNorm,
  removeAutomationPoint,
  resolveTrackParams,
  setAutomationLane,
  updateAutomationPoint,
} from "./automation";

function track(overrides: Partial<DawTrack> = {}): DawTrack {
  return {
    id: "t1",
    name: "Test",
    type: "synth",
    color: "#fff",
    volume: 0.8,
    pan: 0.2,
    muted: false,
    solo: false,
    sendToFx: false,
    ...overrides,
  };
}

describe("automation envelope evaluation", () => {
  it("interpolates linearly, holds ends, and respects disabled/empty lanes", () => {
    const lane = makeAutomationLane("t1", "volume");
    lane.points = [
      makeAutomationPoint(0, 0, "volume"),
      makeAutomationPoint(4, 1, "volume"),
    ];
    assert.equal(evalAutomationLane(lane, -2), 0);
    assert.equal(evalAutomationLane(lane, 0), 0);
    assert.equal(evalAutomationLane(lane, 2), 0.5);
    assert.equal(evalAutomationLane(lane, 4), 1);
    assert.equal(evalAutomationLane(lane, 99), 1);
    lane.enabled = false;
    assert.equal(evalAutomationLane(lane, 2), null);
    lane.enabled = true;
    lane.points = [];
    assert.equal(evalAutomationLane(lane, 2), null);
  });

  it("supports ease (smoothstep) and hold segments", () => {
    const lane = makeAutomationLane("t1", "pan");
    lane.points = [
      makeAutomationPoint(0, -1, "pan", "ease"),
      makeAutomationPoint(4, 1, "pan", "hold"),
      makeAutomationPoint(8, 0, "pan", "hold"),
      makeAutomationPoint(12, 1, "pan", "linear"),
    ];
    // smoothstep at t=0.5 -> 0.5, same midpoint but different derivative
    assert.ok(Math.abs((evalAutomationLane(lane, 2) ?? 0) - 0) < 1e-9);
    const quarter = evalAutomationLane(lane, 1) ?? 0;
    // smoothstep(0.25) = 0.15625 -> -1 + 2*0.15625 = -0.6875
    assert.ok(Math.abs(quarter - -0.6875) < 1e-6);
    // hold from beat 4 to 8 stays at the beat-4 point value (1)
    assert.equal(evalAutomationLane(lane, 6), 1);
    assert.equal(evalAutomationLane(lane, 9), 0);
  });

  it("keeps points sorted and dedupes same-beat points on set", () => {
    let lanes = setAutomationLane([], "t1", "volume", [
      makeAutomationPoint(8, 0.5, "volume"),
      makeAutomationPoint(0, 0.1, "volume"),
      makeAutomationPoint(8, 0.9, "volume"),
    ]);
    const lane = lanes[0];
    assert.equal(lane.points.length, 2);
    assert.deepEqual(lane.points.map((p) => p.beat), [0, 8]);
    lanes = updateAutomationPoint(lanes, lane.id, lane.points[1].id, { beat: -4, value: 1.4 });
    assert.deepEqual(lanes[0].points.map((p) => p.beat), [0, 0]);
    lanes = removeAutomationPoint(lanes, lane.id, lanes[0].points[0].id);
    assert.equal(lanes[0].points.length, 1);
  });

  it("adds points, creating lanes as needed", () => {
    const first = addAutomationPoint([], "t1", "filterCutoff", 4, 2000);
    assert.equal(first.lanes.length, 1);
    assert.equal(first.lanes[0].param, "filterCutoff");
    assert.equal(first.lanes[0].points.length, 1);
    const second = addAutomationPoint(first.lanes, "t1", "filterCutoff", 4, 4000);
    assert.equal(second.lanes[0].points.length, 1);
    assert.equal(second.lanes[0].points[0].value, 4000);
  });
});

describe("parameter mapping", () => {
  it("clamps and formats parameter values", () => {
    assert.equal(clampParamValue("volume", 99), 1.4);
    assert.equal(clampParamValue("pan", -9), -1);
    assert.equal(clampParamValue("filterCutoff", 0), 40);
    assert.equal(clampParamValue("send", 2), 1);
    assert.equal(formatParamValue("pan", 0), "C");
    assert.equal(formatParamValue("pan", -0.5), "L50");
    assert.equal(formatParamValue("volume", 0.5), "50%");
    assert.equal(formatParamValue("filterCutoff", 1234.4), "1234 Hz");
  });

  it("maps log-scaled cutoff both ways", () => {
    const norm = paramValueToNorm("filterCutoff", 1200);
    assert.ok(norm > 0 && norm < 1);
    const back = normToParamValue("filterCutoff", norm);
    assert.ok(Math.abs(back - 1200) < 0.01);
  });

  it("uses sensible defaults per parameter", () => {
    const t = track({ volume: 0.64, pan: -0.3, fxSendLevel: 0.4, synthPatch: { filterCutoff: 900 } as any });
    assert.equal(defaultParamValue("volume", t), 0.64);
    assert.equal(defaultParamValue("pan", t), -0.3);
    assert.equal(defaultParamValue("send", t), 0.4);
    assert.equal(defaultParamValue("filterCutoff", t), 900);
  });
});

describe("resolveTrackParams (live/offline parity contract)", () => {
  it("returns static mixer values with no automation or controllers", () => {
    const t = track({ volume: 0.75, pan: -0.4, fxSendLevel: 0.6 });
    const p = resolveTrackParams(t, 3, [], []);
    assert.equal(p.volume, 0.75);
    assert.equal(p.pan, -0.4);
    assert.equal(p.send, 0.6);
    assert.equal(p.filterCutoffMult, 1);
    assert.equal(p.volumeAutomated, false);
  });

  it("lets drawn automation replace the base value and suppress the same controller", () => {
    const t = track({ volume: 0.5 });
    const ctrl: ModController = {
      id: "c1",
      name: "pump",
      enabled: true,
      wave: "pump",
      rateBeats: 4,
      depth: 1,
      targetTrackId: "t1",
      targetParam: "volume",
    };
    const lane = makeAutomationLane("t1", "volume");
    lane.points = [makeAutomationPoint(0, 0.2, "volume"), makeAutomationPoint(8, 1, "volume")];
    const withLane = resolveTrackParams(t, 4, [ctrl], [lane]);
    assert.equal(withLane.volumeAutomated, true);
    assert.ok(Math.abs(withLane.volume - 0.6) < 1e-6);
    const withoutLane = resolveTrackParams(t, 4, [ctrl], []);
    assert.notEqual(withoutLane.volume, 0.6);
  });

  it("applies filter automation as absolute Hz and controllers as a multiplier", () => {
    const t = track({ synthPatch: { filterCutoff: 1000 } as any });
    const ctrl: ModController = {
      id: "c2",
      name: "sweep",
      enabled: true,
      wave: "sine",
      rateBeats: 4,
      depth: 1,
      targetTrackId: "t1",
      targetParam: "filterCutoff",
    };
    const lane = makeAutomationLane("t1", "filterCutoff");
    lane.points = [makeAutomationPoint(0, 300, "filterCutoff"), makeAutomationPoint(8, 6000, "filterCutoff")];
    const automated = resolveTrackParams(t, 4, [ctrl], [lane]);
    assert.equal(automated.filterCutoffHz, 3150);
    assert.equal(automated.filterCutoffMult, 1);
    const modded = resolveTrackParams(t, 1, [ctrl], []);
    assert.equal(modded.filterCutoffHz, undefined);
    assert.notEqual(modded.filterCutoffMult, 1);
  });

  it("keeps send automation clamped to 0..1", () => {
    const t = track({ fxSendLevel: 1 });
    const lane = makeAutomationLane("t1", "send");
    lane.points = [makeAutomationPoint(0, 0, "send"), makeAutomationPoint(4, 0.5, "send")];
    assert.equal(resolveTrackParams(t, 2, [], [lane]).send, 0.25);
    assert.equal(resolveTrackParams(t, 99, [], [lane]).send, 0.5);
  });

  it("renders the same volume fade curve used by the 32-sample/beat bounce pass", () => {
    const t = track({ volume: 0.9 });
    const lane = makeAutomationLane("t1", "volume");
    lane.points = [
      makeAutomationPoint(0, 0.1, "volume", "ease"),
      makeAutomationPoint(8, 1, "volume", "linear"),
    ];
    const beats = 8;
    const samplesPerBeat = 32;
    const values: number[] = [];
    for (let i = 0; i <= beats * samplesPerBeat; i++) {
      const beat = (i / (beats * samplesPerBeat)) * beats;
      values.push(resolveTrackParams(t, beat, [], [lane]).volume);
    }
    assert.ok(Math.abs(values[0] - 0.1) < 1e-6);
    assert.ok(Math.abs(values[values.length - 1] - 1) < 1e-6);
    for (let i = 1; i < values.length; i++) {
      assert.ok(values[i] + 1e-9 >= values[i - 1]);
    }
    const midpoint = values[Math.floor(values.length / 2)];
    assert.ok(Math.abs(midpoint - 0.55) < 1e-6); // smoothstep(0.5) = 0.5
  });

  it("evaluates legacy LFO curves deterministically", () => {
    const ctrl: ModController = {
      id: "c3",
      name: "sine",
      enabled: true,
      wave: "sine",
      rateBeats: 4,
      depth: 1,
      targetTrackId: "t1",
      targetParam: "pan",
    };
    assert.ok(Math.abs(evalModController(ctrl, 0) - 0.5) < 1e-9);
    assert.ok(Math.abs(evalModController(ctrl, 1) - 1) < 1e-9);
    assert.ok(Math.abs(evalModController(ctrl, 3) - 0) < 1e-9);
  });
});
