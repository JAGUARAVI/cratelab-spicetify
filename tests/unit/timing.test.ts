import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_BARS,
  MIN_BARS,
  barIndexForBeat,
  beatsToSeconds,
  bpmFromBarSeconds,
  clampBeatToArrangement,
  clampStartBeatToLoop,
  clampBpm,
  getLoopBounds,
  mapElapsedToSongBeat,
  quantizeBeat,
  secondsPerBeat,
  secondsToBeats,
  snapBeat,
  step16ForBeat,
  stepTimeSeconds,
  swingOffsetBeats,
  totalBeatsForBars,
  wrapBeat,
} from "../../src/audio/timing";
import { evalModController, quantizeBeat as transportQuantizeBeat } from "../../src/audio/DawTransport";

test("bar/beat length is clamped to the supported 1..128 bars", () => {
  assert.equal(totalBeatsForBars(1), 4);
  assert.equal(totalBeatsForBars(4), 16);
  assert.equal(totalBeatsForBars(32), 128);
  assert.equal(totalBeatsForBars(56), 224);
  assert.equal(totalBeatsForBars(128), 512);
  assert.equal(totalBeatsForBars(0), 4);
  assert.equal(totalBeatsForBars(MIN_BARS), 4);
  assert.equal(totalBeatsForBars(MAX_BARS + 10), MAX_BARS * 4);
  assert.equal(totalBeatsForBars(Number.NaN), 4);
});

test("tempo conversion is exact and clamped", () => {
  assert.equal(clampBpm(120), 120);
  assert.equal(clampBpm(10), 40);
  assert.equal(clampBpm(400), 240);
  assert.equal(clampBpm(Number.NaN), 94);
  assert.equal(secondsPerBeat(120), 0.5);
  assert.equal(beatsToSeconds(4, 120), 2);
  assert.equal(secondsToBeats(2, 120), 4);
  assert.equal(bpmFromBarSeconds(2), 120);
  assert.equal(bpmFromBarSeconds(1.6, 4), 150);
  assert.equal(bpmFromBarSeconds(0), 94);
});

test("wrap/snap helpers handle negatives and zero totals", () => {
  assert.equal(wrapBeat(-1, 16), 15);
  assert.equal(wrapBeat(17, 16), 1);
  assert.equal(wrapBeat(3, 0), 0);
  assert.equal(snapBeat(1.13, 0.25), 1.25);
  assert.equal(snapBeat(-0.13, 0.25), -0.25);
  assert.equal(barIndexForBeat(0), 0);
  assert.equal(barIndexForBeat(4), 1);
  assert.equal(barIndexForBeat(15.9), 3);
  assert.equal(step16ForBeat(0), 0);
  assert.equal(step16ForBeat(1.25), 5);
  assert.equal(step16ForBeat(4), 0);
});

test("quantize follows the selected grid and wraps inside the arrangement", () => {
  assert.equal(quantizeBeat(0.13, "1/16", 16), 0.25);
  assert.equal(quantizeBeat(0.13, "1/8", 16), 0);
  assert.equal(quantizeBeat(0.74, "1/4", 16), 1);
  assert.equal(quantizeBeat(15.9, "1/4", 16), 0);
  assert.equal(quantizeBeat(-0.1, "1/16", 16), 0);
  assert.equal(quantizeBeat(3.7, "off", 16), 3.7);
  // The transport re-export and the pure module must never drift.
  assert.equal(transportQuantizeBeat, quantizeBeat);
});

test("loop bounds normalize disabled, tiny and out-of-range regions", () => {
  assert.deepEqual(getLoopBounds(4), { loopStart: 0, loopEnd: 16, loopLen: 16, totalBeats: 16 });
  assert.deepEqual(getLoopBounds(4, { enabled: false, startBeat: 2, endBeat: 6 }), {
    loopStart: 0,
    loopEnd: 16,
    loopLen: 16,
    totalBeats: 16,
  });
  assert.deepEqual(getLoopBounds(4, { enabled: true, startBeat: 2, endBeat: 2.1 }), {
    loopStart: 0,
    loopEnd: 16,
    loopLen: 16,
    totalBeats: 16,
  });
  assert.deepEqual(getLoopBounds(4, { enabled: true, startBeat: 4, endBeat: 12 }), {
    loopStart: 4,
    loopEnd: 12,
    loopLen: 8,
    totalBeats: 16,
  });
  // start clamps to total-0.5 and end clamps to total.
  assert.deepEqual(getLoopBounds(4, { enabled: true, startBeat: 99, endBeat: 200 }), {
    loopStart: 15.5,
    loopEnd: 16,
    loopLen: 0.5,
    totalBeats: 16,
  });
});

test("elapsed beats map into the loop and wrap without drifting", () => {
  const loop = { enabled: true, startBeat: 4, endBeat: 8 };
  assert.equal(mapElapsedToSongBeat(4, 0, 4, loop), 4);
  assert.equal(mapElapsedToSongBeat(4, 3.5, 4, loop), 7.5);
  assert.equal(mapElapsedToSongBeat(4, 4, 4, loop), 4); // exactly at loop end wraps
  assert.equal(mapElapsedToSongBeat(4, 5, 4, loop), 5);
  assert.equal(mapElapsedToSongBeat(4, 12, 4, loop), 4);
  // No loop: wraps over the whole song.
  assert.equal(mapElapsedToSongBeat(0, 16, 4), 0);
  assert.equal(mapElapsedToSongBeat(0, 17.5, 4), 1.5);
  assert.equal(mapElapsedToSongBeat(0, -1, 4), 15);
});

test("swing only delays odd 16th steps and matches live/offline", () => {
  assert.equal(swingOffsetBeats(0, 0.5), 0);
  assert.equal(swingOffsetBeats(1, 0.5), 0.0625);
  assert.equal(swingOffsetBeats(2, 0.5), 0);
  assert.equal(swingOffsetBeats(3, 0.5), 0.0625);
  assert.equal(swingOffsetBeats(1, 2), 0.08125); // clamped to 0.65
  assert.equal(swingOffsetBeats(-1, 0.2), 0.025);
  const bpm = 120;
  assert.equal(stepTimeSeconds(0, bpm, 0.3), 0);
  assert.equal(stepTimeSeconds(1, bpm, 0), 0.125);
  assert.equal(stepTimeSeconds(1, bpm, 0.3), 0.125 + 0.0375 * 0.5);
});

test("playback start snaps into the active loop instead of jumping on frame 1", () => {
  const loop = { enabled: true, startBeat: 4, endBeat: 8 };
  assert.equal(clampStartBeatToLoop(0, 4, loop), 4);
  assert.equal(clampStartBeatToLoop(2, 4, loop), 4); // seek before the loop
  assert.equal(clampStartBeatToLoop(6, 4, loop), 6);
  assert.equal(clampStartBeatToLoop(8, 4, loop), 4); // loop end wraps
  assert.equal(clampStartBeatToLoop(20, 4, loop), 4);
  assert.equal(clampStartBeatToLoop(Number.NaN, 4, loop), 4);
  assert.equal(clampStartBeatToLoop(20, 4, undefined), 0); // outside the song
  assert.equal(clampStartBeatToLoop(6, 4, undefined), 6);
  assert.equal(clampStartBeatToLoop(20, 4, { enabled: false, startBeat: 4, endBeat: 8 }), 0);
});

test("event clamp keeps events inside the song", () => {
  assert.equal(clampBeatToArrangement(-2, 4), 0);
  assert.equal(clampBeatToArrangement(100, 4), 15.9999);
  assert.equal(clampBeatToArrangement(Number.NaN, 4), 0);
});

test("MOD controller evaluation is deterministic and bounded", () => {
  const base = {
    id: "c1",
    name: "LFO",
    enabled: true,
    rateBeats: 4,
    depth: 1,
    targetTrackId: "t",
    targetParam: "volume" as const,
  };
  assert.equal(evalModController({ ...base, wave: "sine" }, 0), 0.5);
  assert.equal(evalModController({ ...base, wave: "triangle" }, 0), 0);
  assert.equal(evalModController({ ...base, wave: "saw" }, 2), 0.5);
  assert.equal(evalModController({ ...base, wave: "square" }, 1), 1);
  assert.equal(evalModController({ ...base, wave: "pump" }, 0), 0);
  assert.equal(evalModController({ ...base, wave: "custom", curve: [0, 1] }, 2), 0.5);
  assert.equal(evalModController({ ...base, wave: "custom", curve: [0, 1] }, 4), 0);
  // One cycle later is identical (phase wrapping, no drift).
  for (const wave of ["sine", "triangle", "saw", "square", "pump"] as const) {
    assert.ok(Math.abs(evalModController({ ...base, wave }, 1.234) - evalModController({ ...base, wave }, 5.234)) < 1e-9);
  }
});
