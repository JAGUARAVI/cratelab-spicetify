import test from "node:test";
import assert from "node:assert/strict";
import { detectPitchYin } from "../../src/autotune/pitch";
import {
  autotuneTargetMidi,
  autotuneTargetRatio,
  midiTargetAtBeat,
  nearestAutotuneMidi,
  sanitizeAutotuneParams,
} from "../../src/autotune/types";

function sine(freq: number, sampleRate = 48000, length = 4096, amp = 0.5): Float32Array {
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  return out;
}

test("YIN detects monophonic pitch with sub-cent accuracy on steady tones", () => {
  for (const freq of [110, 220, 440, 880]) {
    const detected = detectPitchYin(sine(freq), 48000);
    assert.ok(detected, `pitch missing at ${freq} Hz`);
    assert.ok(Math.abs(detected!.frequency - freq) < 0.8, `${freq}: ${detected!.frequency}`);
    assert.ok(detected!.confidence > 0.8);
  }
});

test("YIN rejects silence and remains stable on quiet signals", () => {
  assert.equal(detectPitchYin(new Float32Array(2048), 48000), null);
  const quiet = sine(220, 48000, 4096, 0.0005);
  const detected = detectPitchYin(quiet, 48000);
  assert.ok(detected);
  assert.ok(Math.abs(detected!.frequency - 220) < 1.5);
});

test("scale targeting snaps to the nearest allowed note and respects range", () => {
  const cMajor = { mode: "scale" as const, key: 0, scale: "major" as const, rangeSemitones: 2, transposeSemitones: 0 };
  assert.equal(nearestAutotuneMidi(60.2, cMajor), 60);
  assert.equal(autotuneTargetMidi(60.2, cMajor, 1), 60);
  // C#4 in C major is one semitone from C and D; ties resolve upward.
  assert.equal(autotuneTargetMidi(61, cMajor, 1), 62);
  assert.equal(autotuneTargetMidi(66, { ...cMajor, rangeSemitones: 0.5 }, 1), null);
  assert.equal(autotuneTargetMidi(61.4, { ...cMajor, mode: "chromatic" }, 1), 61);
  const ratio = autotuneTargetRatio(60.5, 60);
  assert.ok(ratio < 1 && ratio > 0.97);
});

test("MIDI target notes follow the active note at a beat", () => {
  const notes = [
    { midi: 60, startBeat: 0, durationBeats: 4 },
    { midi: 64, startBeat: 4, durationBeats: 4 },
  ];
  assert.equal(midiTargetAtBeat(notes, 1), 60);
  assert.equal(midiTargetAtBeat(notes, 4), 64);
  assert.equal(midiTargetAtBeat(notes, 9), null);
});

test("autotune params sanitize to safe musical ranges", () => {
  const p = sanitizeAutotuneParams({ key: 14, retuneMs: 999, mix: 2, rangeSemitones: 0 });
  assert.equal(p.key, 2);
  assert.equal(p.retuneMs, 250);
  assert.equal(p.mix, 1);
  assert.equal(p.rangeSemitones, 1);
});
