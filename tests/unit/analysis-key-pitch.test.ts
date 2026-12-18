import test from "node:test";
import assert from "node:assert/strict";
import { computeChroma, detectKey, keyName } from "../../src/analysis/chroma";
import { trackPitch, detectNotes, medianPitchInRange } from "../../src/analysis/pitch";
import { prepareAnalysisSignal } from "../../src/analysis/audio";
import { makeChordFixture, makeMelodyFixture, makeProgressionFixture, makeSine } from "../fixtures/analysisSignals";

test("pitch tracking: sines from 55 Hz to 880 Hz are accurate within 0.5%", () => {
  for (const freq of [55, 110, 220, 261.63, 440, 880]) {
    const signal = makeSine(freq, 0.6, { sampleRate: 22050 }).channels[0];
    const track = trackPitch(signal, 22050, { windowSize: 1024, hopSize: 256, minHz: 35, maxHz: 1800 });
    const voiced = track.frames.filter((frame) => frame.frequency > 0);
    assert.ok(voiced.length > track.frames.length * 0.8, `${freq} Hz should be voiced`);
    const frequencies = voiced.map((frame) => frame.frequency).sort((a, b) => a - b);
    const median = frequencies[frequencies.length >> 1];
    const errorPct = Math.abs(median - freq) / freq * 100;
    assert.ok(errorPct <= 0.5, `${freq} Hz measured ${median.toFixed(2)} Hz (${errorPct.toFixed(2)}%)`);
  }
});

test("audio-to-MIDI: monophonic melody notes, timing and pitch are recovered", () => {
  const bpm = 100;
  const expectedNotes: Array<[number, number]> = [
    [60, 1],
    [64, 1],
    [67, 1],
    [72, 1],
    [71, 0.5],
    [67, 1.5],
    [64, 2],
    [60, 2],
  ];
  const fixture = makeMelodyFixture(expectedNotes, bpm);
  const { signal, sampleRate } = prepareAnalysisSignal(
    { sampleRate: fixture.sampleRate, channels: fixture.channels },
    22050
  );
  const track = trackPitch(signal, sampleRate, { windowSize: 1024, hopSize: 256, minHz: 35, maxHz: 1800 });
  const notes = detectNotes(track);

  assert.equal(notes.length, fixture.expected.length, `detected ${notes.map((n) => n.name).join(",")}`);
  const expectedSorted = [...fixture.expected].sort((a, b) => a.startSec - b.startSec);
  let pitchCorrect = 0;
  let timingWithin60ms = 0;
  for (let i = 0; i < expectedSorted.length; i++) {
    const expected = expectedSorted[i];
    const detected = notes[i];
    if (detected.midi === expected.midi) pitchCorrect++;
    if (Math.abs(detected.startSec - expected.startSec) <= 0.06) timingWithin60ms++;
    assert.equal(detected.midi, expected.midi, `note ${i}: expected ${expected.midi}, got ${detected.midi}`);
    assert.ok(Number.isFinite(detected.velocity) && detected.velocity > 0 && detected.velocity <= 127);
  }
  assert.equal(pitchCorrect, expectedSorted.length);
  assert.ok(timingWithin60ms >= expectedSorted.length - 1, `timing matched ${timingWithin60ms}/${expectedSorted.length}`);
  // Overall transcription accuracy.
  assert.ok(pitchCorrect / expectedSorted.length >= 0.99);
});

test("pitch: medianPitchInRange measures a note region", () => {
  const signal = makeSine(330, 1).channels[0];
  const track = trackPitch(signal, 44100, { windowSize: 1024, hopSize: 256, minHz: 35, maxHz: 1800 });
  const result = medianPitchInRange(track, 0.2, 0.7);
  assert.ok(Math.abs(result.frequency - 330) / 330 < 0.01, `measured ${result.frequency.toFixed(2)} Hz`);
  assert.ok(result.confidence > 0.8);
});

test("key detection: static triads across major/minor keys", () => {
  const cases: Array<{ pcs: number[]; expected: string }> = [
    { pcs: [0, 4, 7], expected: "C Major" },
    { pcs: [9, 0, 4], expected: "A Minor" },
    { pcs: [5, 8, 0], expected: "F Minor" },
    { pcs: [2, 5, 9], expected: "D Minor" },
    { pcs: [3, 7, 10], expected: "Eb Major" },
    { pcs: [10, 1, 5], expected: "Bb Minor" },
  ];
  for (const { pcs, expected } of cases) {
    const fixture = makeChordFixture(pcs);
    const chroma = computeChroma(fixture.channels[0], fixture.sampleRate);
    const key = detectKey(chroma.chroma, chroma.tuningCents, {
      bassChroma: chroma.bassChroma,
      rootChroma: chroma.rootChroma,
    });
    assert.equal(key.name, expected, `expected ${expected}, got ${key.name}`);
    assert.ok(key.correlation > 0.7, `correlation ${key.correlation}`);
    assert.ok(key.confidence > 0.45, `confidence ${key.confidence}`);
    assert.ok(key.camelot.length === 2 || key.camelot.length === 3);
  }
});

test("key detection: a four-chord progression resolves to its key", () => {
  // C — G — Am — F in C major: the classic I–V–vi–IV progression.
  const fixture = makeProgressionFixture(
    [
      [0, 4, 7],
      [7, 11, 2],
      [9, 0, 4],
      [5, 9, 0],
    ],
    1.6
  );
  const chroma = computeChroma(fixture.channels[0], fixture.sampleRate);
  const key = detectKey(chroma.chroma, chroma.tuningCents, {
    bassChroma: chroma.bassChroma,
    rootChroma: chroma.rootChroma,
  });
  assert.equal(key.name, "C Major", `got ${key.name}`);
  assert.ok(key.confidence > 0.5, `confidence ${key.confidence}`);
});

test("key detection: tuning estimate resolves a detuned chord to cents", () => {
  for (const cents of [-25, 0, 18]) {
    const fixture = makeChordFixture([0, 4, 7], { detuneCents: cents, octave: 4 });
    const chroma = computeChroma(fixture.channels[0], fixture.sampleRate);
    const error = Math.abs(chroma.tuningCents - cents);
    assert.ok(error <= 4, `expected ${cents} cents, measured ${chroma.tuningCents.toFixed(2)}`);
    const key = detectKey(chroma.chroma, chroma.tuningCents, {
      bassChroma: chroma.bassChroma,
      rootChroma: chroma.rootChroma,
    });
    assert.equal(key.name, "C Major", `detuned ${cents} cents still C major, got ${key.name}`);
  }
});

test("key detection: keyName helper uses flats for tonal keys", () => {
  assert.equal(keyName(3, "major"), "Eb Major");
  assert.equal(keyName(8, "minor"), "Ab Minor");
  assert.equal(keyName(0, "major"), "C Major");
});
