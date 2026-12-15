import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  barIndexAtBeat,
  beatInBar,
  beatsPerBar,
  isSwungStep,
  labelTimeSignature,
  normalizeTimeSignature,
  patternStepFor,
  stepInBar,
  stepsPerBar,
  totalBeats,
} from "./meter";

describe("meter helpers", () => {
  it("defaults to 4/4", () => {
    assert.deepEqual(normalizeTimeSignature(), { numerator: 4, denominator: 4 });
    assert.equal(beatsPerBar(), 4);
    assert.equal(stepsPerBar(), 16);
    assert.equal(totalBeats(8), 32);
  });

  it("computes beats and 16th steps per bar for common meters", () => {
    assert.equal(beatsPerBar({ numerator: 3, denominator: 4 }), 3);
    assert.equal(stepsPerBar({ numerator: 3, denominator: 4 }), 12);
    assert.equal(beatsPerBar({ numerator: 6, denominator: 8 }), 3);
    assert.equal(stepsPerBar({ numerator: 6, denominator: 8 }), 12);
    assert.equal(beatsPerBar({ numerator: 7, denominator: 8 }), 3.5);
    assert.equal(stepsPerBar({ numerator: 7, denominator: 8 }), 14);
    assert.equal(beatsPerBar({ numerator: 12, denominator: 8 }), 6);
    assert.equal(stepsPerBar({ numerator: 12, denominator: 8 }), 24);
  });

  it("locates beats inside bars", () => {
    const sig = { numerator: 3, denominator: 4 };
    assert.equal(barIndexAtBeat(0, sig), 0);
    assert.equal(barIndexAtBeat(2.9, sig), 0);
    assert.equal(barIndexAtBeat(3, sig), 1);
    assert.equal(barIndexAtBeat(7.5, sig), 2);
    assert.equal(beatInBar(4, sig), 1);
    assert.equal(beatInBar(3, sig), 0);
    assert.equal(stepInBar(3.25, sig), 1);
    assert.equal(stepInBar(2.99, sig), 11);
  });

  it("wraps patterns to bar boundaries rather than absolute steps", () => {
    const sig = { numerator: 3, denominator: 4 };
    // A 12-step (one-bar) pattern is bar-aligned in 3/4.
    assert.equal(patternStepFor(0, 12, sig), 0);
    assert.equal(patternStepFor(3, 12, sig), 0);
    assert.equal(patternStepFor(4.5, 12, sig), 6);
    // A 24-step (two-bar) pattern advances across bar 2 then wraps.
    assert.equal(patternStepFor(3, 24, sig), 12);
    assert.equal(patternStepFor(6, 24, sig), 0);
  });

  it("marks swung (odd) 16ths per bar", () => {
    assert.equal(isSwungStep(0.25), true);
    assert.equal(isSwungStep(0.5), false);
    assert.equal(isSwungStep(1.25), true);
    const sig = { numerator: 3, denominator: 4 };
    // In 3/4 the 13th 16th is the downbeat of bar 2, not swung.
    assert.equal(isSwungStep(3, sig), false);
    assert.equal(isSwungStep(3.25, sig), true);
  });

  it("labels signatures and clamps invalid ones", () => {
    assert.equal(labelTimeSignature({ numerator: 7, denominator: 8 }), "7/8");
    assert.deepEqual(normalizeTimeSignature({ numerator: 0, denominator: 3 }), {
      numerator: 1,
      denominator: 4,
    });
    assert.deepEqual(normalizeTimeSignature({ numerator: 100, denominator: 32 }), {
      numerator: 16,
      denominator: 4,
    });
  });
});
