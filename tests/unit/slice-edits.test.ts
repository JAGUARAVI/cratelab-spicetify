import test from "node:test";
import assert from "node:assert/strict";
import { sliceEqual } from "../../src/audio/SlicerEngine";
import { applySlicePatch, sanitizeTriggerKey } from "../../src/audio/sliceEdits";

test("sanitizeTriggerKey normalizes to a single lowercase trigger or clears", () => {
  assert.equal(sanitizeTriggerKey(" Q "), "q");
  assert.equal(sanitizeTriggerKey("Z"), "z");
  assert.equal(sanitizeTriggerKey(""), "");
  assert.equal(sanitizeTriggerKey(undefined), "");
  assert.equal(sanitizeTriggerKey("   "), "");
});

test("applySlicePatch swaps stable ordinals when assigning a used number", () => {
  const slices = sliceEqual(4, 4);
  slices[1].ordinal = 7;
  // Assigning slice 3's ordinal (3) to slice 1 swaps their numbers.
  const next = applySlicePatch(slices, slices[0].id, { ordinal: 3 });
  assert.equal(next[0].ordinal, 3);
  assert.equal(next[2].ordinal, 1);
  assert.equal(next[1].ordinal, 7);
  // Original input is not mutated.
  assert.equal(slices[0].ordinal, 1);
  // Stable array indexes never change.
  assert.deepEqual(next.map((s) => s.index), [0, 1, 2, 3]);
  // Duplicate-free labels.
  assert.equal(new Set(next.map((s) => s.ordinal)).size, next.length);
});

test("applySlicePatch swaps trigger keys and clears keys safely", () => {
  const slices = sliceEqual(2, 4);
  // Slice 0 has key '1', slice 2 has key '3'. Give slice 2 key '1'.
  const swapped = applySlicePatch(slices, slices[2].id, { keyBinding: "1" });
  assert.equal(swapped[2].keyBinding, "1");
  assert.equal(swapped[0].keyBinding, "3");
  assert.equal(swapped[1].keyBinding, "2");
  // Assigning the same key is a no-op for other slices.
  const same = applySlicePatch(slices, slices[0].id, { keyBinding: "1" });
  assert.deepEqual(same.map((s) => s.keyBinding), ["1", "2", "3", "4"]);
  // Clearing a key leaves it empty and does not steal anyone's key.
  const cleared = applySlicePatch(slices, slices[1].id, { keyBinding: "" });
  assert.equal(cleared[1].keyBinding, "");
  assert.deepEqual(cleared.map((s) => s.keyBinding), ["1", "", "3", "4"]);
  // Giving an unbound slice a fresh key leaves existing owners untouched.
  const fresh = applySlicePatch(cleared, cleared[1].id, { keyBinding: "Q" });
  assert.equal(fresh[1].keyBinding, "q");
  assert.equal(fresh[0].keyBinding, "1");
  // Assigning a used key swaps with the owner's old key; when the destination
  // had no key, the previous owner is cleared instead.
  const owner = sliceEqual(2, 2);
  owner[1].keyBinding = "";
  const steal = applySlicePatch(owner, owner[1].id, { keyBinding: owner[0].keyBinding });
  assert.equal(steal[1].keyBinding, "1");
  assert.equal(steal[0].keyBinding, "");
});

test("applySlicePatch clamps slice bounds to the buffer and ignores unknown ids", () => {
  const slices = sliceEqual(4, 4); // 0..1, 1..2, 2..3, 3..4
  const id = slices[0].id;
  const moved = applySlicePatch(slices, id, { end: 9 }, 4);
  assert.equal(moved[0].start, 0);
  assert.equal(moved[0].end, 4);
  const inverted = applySlicePatch(slices, id, { start: 10 }, 4);
  assert.equal(inverted[0].start, 0.99);
  assert.ok(inverted[0].end > inverted[0].start);
  assert.equal(applySlicePatch(slices, "missing", { gain: 0.5 }), slices);
  // Invalid ordinals are ignored instead of dropping the label.
  const invalid = applySlicePatch(slices, id, { ordinal: 0 });
  assert.equal(invalid[0].ordinal, 1);
});
