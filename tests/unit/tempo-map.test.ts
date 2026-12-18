import test from "node:test";
import assert from "node:assert/strict";
import {
  beatAtSeconds,
  buildTempoSegments,
  normalizeTempoMap,
  secondsAtBeat,
  secondsPerBeatAtBeat,
  tempoAtBeat,
  tempoMapDurationSeconds,
  tempoMapRange,
  tempoMapSignature,
} from "../../src/arrangement/tempoMap";

test("constant tempo map is exact and reversible", () => {
  const map = normalizeTempoMap([], 120);
  assert.equal(map.length, 1);
  assert.equal(map[0].beat, 0);
  assert.equal(map[0].bpm, 120);
  assert.equal(tempoAtBeat(map, 0), 120);
  assert.equal(secondsAtBeat(map, 8, 32), 4);
  assert.ok(Math.abs(beatAtSeconds(map, 4, 32) - 8) < 1e-9);
  assert.equal(secondsPerBeatAtBeat(map, 10), 0.5);
  assert.equal(tempoMapDurationSeconds(map, 32), 16);
});

test("step tempo changes hold until the next point", () => {
  const map = normalizeTempoMap(
    [
      { beat: 0, bpm: 120, curve: "step" },
      { beat: 4, bpm: 60, curve: "step" },
    ],
    120
  );
  assert.equal(tempoAtBeat(map, 0), 120);
  assert.equal(tempoAtBeat(map, 3.999), 120);
  assert.equal(tempoAtBeat(map, 4), 60);
  assert.equal(tempoAtBeat(map, 8), 60);
  assert.equal(secondsAtBeat(map, 8, 16), 6); // 4 beats @120 = 2s, 4 @60 = 4s
  assert.ok(Math.abs(beatAtSeconds(map, 2, 16) - 4) < 1e-9);
  assert.ok(Math.abs(beatAtSeconds(map, 6, 16) - 8) < 1e-9);
});

test("linear tempo ramps integrate and invert correctly", () => {
  const map = normalizeTempoMap(
    [
      { beat: 0, bpm: 60, curve: "step" },
      { beat: 8, bpm: 120, curve: "linear" },
    ],
    60
  );
  assert.equal(tempoAtBeat(map, 0), 60);
  assert.equal(tempoAtBeat(map, 4), 90);
  assert.equal(tempoAtBeat(map, 8), 120);
  // ∫0..8 60/bpm(x) dx with bpm=60+7.5x => 8 ln 2
  assert.ok(Math.abs(secondsAtBeat(map, 8, 16) - 8 * Math.LN2) < 1e-6);
  for (const beat of [0, 1, 2.5, 4, 6.5, 8, 12]) {
    const sec = secondsAtBeat(map, beat, 16);
    assert.ok(Math.abs(beatAtSeconds(map, sec, 16) - beat) < 1e-5, `${beat} round-trip`);
  }
  assert.equal(tempoMapRange(map).min, 60);
  assert.equal(tempoMapRange(map).max, 120);
});

test("multiple tempo points and total duration are cumulative", () => {
  const map = normalizeTempoMap(
    [
      { beat: 0, bpm: 100, curve: "step" },
      { beat: 8, bpm: 140, curve: "linear" },
      { beat: 16, bpm: 80, curve: "step" },
    ],
    100
  );
  const segments = buildTempoSegments(map, 32);
  assert.equal(segments.length, 3); // two ramps + final hold
  assert.ok(segments[segments.length - 1].endSeconds > 0);
  assert.ok(Math.abs(tempoMapDurationSeconds(map, 32) - secondsAtBeat(map, 32, 32)) < 1e-6);
  assert.ok(tempoMapSignature(map, 100).includes("16:80.0000:step"));
});

test("normalization clamps bpm, sorts and guarantees beat zero", () => {
  const map = normalizeTempoMap(
    [
      { beat: 8, bpm: 999, curve: "linear" },
      { beat: 2, bpm: 10, curve: "step" },
      { beat: 2, bpm: 90, curve: "step" },
    ],
    120
  );
  assert.deepEqual(
    map.map((p) => p.beat),
    [0, 2, 8]
  );
  assert.equal(map[0].bpm, 120);
  assert.equal(map[1].bpm, 90, "last point at a duplicate beat wins");
  assert.equal(map[2].bpm, 240);
});
