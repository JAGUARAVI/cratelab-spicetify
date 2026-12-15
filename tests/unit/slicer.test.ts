import test from "node:test";
import assert from "node:assert/strict";
import {
  MPC_16_KEYS,
  QWERTY_32_KEYS,
  createSlice,
  getKeysForLayout,
  reassignKeyBindings,
  sliceByBpm,
  sliceEqual,
} from "../../src/audio/SlicerEngine";
import { DRUM_LANES, getDrumPresetGrid } from "../../src/audio/DrumSynth";

test("keyboard layouts expose the documented slice counts", () => {
  assert.equal(getKeysForLayout("qwerty32").length, 32);
  assert.equal(getKeysForLayout("mpc16").length, 16);
  assert.equal(QWERTY_32_KEYS.length, 32);
  assert.equal(MPC_16_KEYS.length, 16);
});

test("equal slicing covers the buffer with contiguous, ordered slices", () => {
  const slices = sliceEqual(8, 16, "qwerty32");
  assert.equal(slices.length, 16);
  assert.equal(slices[0].start, 0);
  assert.equal(slices[15].end, 8);
  for (let i = 0; i < slices.length; i++) {
    assert.equal(slices[i].index, i);
    assert.equal(slices[i].ordinal, i + 1);
    assert.ok(slices[i].end > slices[i].start);
    if (i > 0) assert.equal(slices[i].start, slices[i - 1].end);
  }
  // Count is clamped to the 32-slice engine limit.
  assert.equal(sliceEqual(8, 999).length, 32);
  assert.equal(sliceEqual(8, 0).length, 1);
});

test("BPM slicing aligns beat lengths, caps at 32 and handles tiny buffers", () => {
  const slices = sliceByBpm(8, 120, 1);
  assert.equal(slices.length, 16); // 8s / 0.5s per beat
  assert.equal(slices[0].end - slices[0].start, 0.5);
  assert.equal(slices[15].end, 8);
  assert.equal(sliceByBpm(8, 120, 4).length, 4); // one bar per slice
  assert.equal(sliceByBpm(60, 60, 1).length, 32); // engine cap
  // A buffer shorter than one slice still yields the fallback equal slices.
  const tiny = sliceByBpm(0.01, 120, 1);
  assert.ok(tiny.length >= 1);
  // Invalid tempo falls back to 120 rather than producing NaN bounds.
  for (const slice of sliceByBpm(2, Number.NaN, 1)) {
    assert.ok(Number.isFinite(slice.start) && Number.isFinite(slice.end));
  }
});

test("createSlice clamps and defaults modulation fields", () => {
  const slice = createSlice(3, 1, 2, "mpc16");
  assert.equal(slice.index, 3);
  assert.equal(slice.start, 1);
  assert.equal(slice.end, 2);
  assert.equal(slice.triggerMode, "oneshot");
  assert.equal(slice.chokeGroup, 1);
  assert.equal(slice.gain, 1);
  assert.equal(slice.keyBinding, MPC_16_KEYS[3]);
});

test("createSlice never produces inverted or negative bounds", () => {
  const negative = createSlice(0, -2, -1);
  assert.equal(negative.start, 0);
  assert.ok(negative.end > negative.start);
  const inverted = createSlice(1, 5, 1);
  assert.equal(inverted.start, 5);
  assert.equal(inverted.end, 5.02);
  const nan = createSlice(2, Number.NaN, Number.NaN);
  assert.equal(nan.start, 0);
  assert.equal(nan.end, 0.02);
});

test("equal slicing tolerates zero/negative/NaN durations without inverted bounds", () => {
  for (const duration of [0, -4, Number.NaN]) {
    const slices = sliceEqual(duration, 4);
    assert.equal(slices.length, 4);
    for (const slice of slices) {
      assert.ok(slice.start >= 0);
      assert.ok(slice.end > slice.start);
    }
  }
});

test("reassignKeyBindings remaps layout without renumbering stable ordinals", () => {
  const original = sliceEqual(2, 4);
  original[1].ordinal = 9;
  const remapped = reassignKeyBindings(original, "mpc16");
  assert.deepEqual(
    remapped.map((s) => s.index),
    [0, 1, 2, 3]
  );
  assert.equal(remapped[1].ordinal, 9);
  assert.deepEqual(
    remapped.map((s) => s.keyBinding),
    MPC_16_KEYS.slice(0, 4)
  );
});

test("drum presets have six lanes of one bar and sane hit counts", () => {
  for (const preset of ["empty", "graduation", "dontoliver", "boombap"] as const) {
    const grid = getDrumPresetGrid(preset);
    assert.equal(Object.keys(grid).length, 6);
    for (const lane of DRUM_LANES) {
      assert.equal(grid[lane.id].length, 16, `${preset}/${lane.id}`);
    }
  }
  const empty = getDrumPresetGrid("empty");
  assert.equal(Object.values(empty).flat().filter(Boolean).length, 0);
  for (const preset of ["graduation", "dontoliver", "boombap"] as const) {
    const grid = getDrumPresetGrid(preset);
    assert.ok(Object.values(grid).flat().filter(Boolean).length >= 6, preset);
    assert.ok(grid.kick[0], `${preset} has a downbeat kick`);
  }
});
