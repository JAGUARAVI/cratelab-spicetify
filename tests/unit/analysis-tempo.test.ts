import test from "node:test";
import assert from "node:assert/strict";
import { computeOnsetEnvelope, detectOnsets, sampleEnvelopeArray } from "../../src/analysis/onsets";
import { detectBeatGrid, estimateTempo, fitGridToOnsets } from "../../src/analysis/tempo";
import { extractGroove, applyGrooveToBeats } from "../../src/analysis/groove";
import { makeGrooveFixture } from "../fixtures/analysisSignals";

test("BPM detection: steady grooves across the tempo range", () => {
  const cases: Array<{ bpm: number; tolerance: number }> = [
    { bpm: 84, tolerance: 0.5 },
    { bpm: 100, tolerance: 0.5 },
    { bpm: 120, tolerance: 0.5 },
    { bpm: 140, tolerance: 0.5 },
    { bpm: 174, tolerance: 0.5 },
  ];
  for (const { bpm, tolerance } of cases) {
    const fixture = makeGrooveFixture({ bpm, bars: 8, seed: 500 + bpm });
    const env = computeOnsetEnvelope(fixture.signals, fixture.sampleRate);
    const grid = detectBeatGrid(env, fixture.signals.length / fixture.sampleRate);
    assert.ok(
      Math.abs(grid.bpm - bpm) <= tolerance,
      `expected ~${bpm} BPM, got ${grid.bpm.toFixed(3)}`
    );
    assert.ok(grid.confidence > 0.4, `low confidence ${grid.confidence} at ${bpm} BPM`);
    assert.equal(grid.beatsPerBar, 4, "4/4 groove should be detected as 4/4");
    assert.ok(grid.downbeatSec < 0.06, `bar 1 should start near 0 s, got ${grid.downbeatSec}`);
    // Beat spacing must be consistent with the tempo.
    const spacing = grid.secondsPerBeat;
    assert.ok(Math.abs(spacing - 60 / bpm) < 0.004, "beat period should match tempo");
  }
});

test("BPM detection: syncopated trap-style groove keeps the beat without a half-time error", () => {
  const fixture = makeGrooveFixture({ bpm: 140, bars: 8, seed: 777, syncopated: true });
  const env = computeOnsetEnvelope(fixture.signals, fixture.sampleRate);
  const grid = detectBeatGrid(env, fixture.signals.length / fixture.sampleRate);
  assert.ok(Math.abs(grid.bpm - 140) <= 1, `expected ~140 BPM, got ${grid.bpm.toFixed(2)}`);
  assert.ok(grid.confidence > 0.35, `confidence ${grid.confidence}`);
});

test("tempo candidates expose alternatives for ambiguous material", () => {
  const fixture = makeGrooveFixture({ bpm: 120, bars: 6, seed: 4242 });
  const env = computeOnsetEnvelope(fixture.signals, fixture.sampleRate);
  const tempo = estimateTempo(env, fixture.signals.length / fixture.sampleRate);
  assert.ok(Math.abs(tempo.bpm - 120) <= 1.2, `got ${tempo.bpm.toFixed(2)}`);
  assert.ok(tempo.candidates.length >= 2, "should list alternatives");
  for (const candidate of tempo.candidates) {
    assert.ok(candidate.bpm >= 50 && candidate.bpm <= 210, `candidate ${candidate.bpm} in range`);
    assert.ok(Number.isFinite(candidate.score));
  }
});

test("beat grid: phase refinement lands on the true first transient", () => {
  const fixture = makeGrooveFixture({ bpm: 100, bars: 4, seed: 9001 });
  const env = computeOnsetEnvelope(fixture.signals, fixture.sampleRate);
  const onsets = detectOnsets(env);
  const fit = fitGridToOnsets(onsets, 0.6, fixture.signals.length / fixture.sampleRate, env);
  assert.ok(Math.abs(fit.period - 0.6) < 0.002, `period ${fit.period}`);
  // Phase is reported in [0, period); near-zero can also appear near the end.
  const phaseDistance = Math.min(fit.phase, Math.abs(fit.phase - fit.period));
  assert.ok(phaseDistance < 0.03, `phase should be near zero, got ${fit.phase}`);
  assert.ok(fit.residual < 0.035, `residual ${fit.residual}`);
});

test("onset detection finds the start attack and hats without duplicates", () => {
  const fixture = makeGrooveFixture({ bpm: 120, bars: 2, seed: 31337 });
  const env = computeOnsetEnvelope(fixture.signals, fixture.sampleRate);
  const onsets = detectOnsets(env);
  // 2 bars * (4 beats + 4 hats) = 16 hits; allow a small margin for merges.
  assert.ok(onsets.length >= 12 && onsets.length <= 20, `unexpected onset count ${onsets.length}`);
  assert.ok(onsets[0].timeSec < 0.03, "first onset at the start attack");
  // No two onsets closer than 40 ms.
  for (let i = 1; i < onsets.length; i++) {
    assert.ok(onsets[i].timeSec - onsets[i - 1].timeSec >= 0.04, "onsets should respect min gap");
  }
  // Envelope values stay in 0..1.
  for (const value of env.values) assert.ok(value >= 0 && value <= 1.0001);
  // Accent view is max-filtered: the strongest hits stay strong a few ms away.
  let accentPeak = 0;
  for (const onset of onsets.slice(0, 6)) {
    accentPeak = Math.max(accentPeak, sampleEnvelopeArray(env, env.valuesRaw, onset.timeSec));
  }
  assert.ok(accentPeak > 0.2, "accent view should reflect strong transients");
});

test("groove extraction: straight 8ths report ~50% swing", () => {
  const fixture = makeGrooveFixture({ bpm: 100, bars: 8, seed: 6006 });
  const env = computeOnsetEnvelope(fixture.signals, fixture.sampleRate);
  const grid = detectBeatGrid(env, fixture.signals.length / fixture.sampleRate);
  const onsets = detectOnsets(env);
  const groove = extractGroove(grid, onsets);
  assert.ok(Math.abs(groove.swingPercent - 50) <= 3, `straight swing ${groove.swingPercent.toFixed(1)}%`);
  assert.ok(groove.confidence > 0.5, `groove confidence ${groove.confidence.toFixed(2)}`);
  assert.ok(groove.sampleCount >= 8, `groove samples ${groove.sampleCount}`);
});

test("groove extraction: swung 8ths recover the swing ratio and shape", () => {
  // Off-beat 8ths delayed by 0.5 -> wait: swing=0.5 of an 8th means the offbeat
  // lands at 75% of the beat instead of 50% (classic 66.7% triplet feel is 1/3).
  const swingDelay = 0.2; // fraction of a beat added to the off-beat 8th
  const fixture = makeGrooveFixture({ bpm: 96, bars: 8, seed: 8888, swing: swingDelay });
  const env = computeOnsetEnvelope(fixture.signals, fixture.sampleRate);
  const grid = detectBeatGrid(env, fixture.signals.length / fixture.sampleRate);
  assert.ok(Math.abs(grid.bpm - 96) <= 0.8, `bpm ${grid.bpm.toFixed(2)}`);
  const onsets = detectOnsets(env);
  const groove = extractGroove(grid, onsets);
  // Off-beat 8th position = 0.5 + 0.5 * swingDelay beats -> ratio 0.5..0.75.
  const expectedRatio = 0.5 + 0.5 * swingDelay;
  assert.ok(
    Math.abs(groove.swingRatio - expectedRatio) <= 0.035,
    `expected swing ratio ~${expectedRatio.toFixed(3)}, got ${groove.swingRatio.toFixed(3)}`
  );
  assert.ok(groove.offsetsBeats[2] > 0.02, "8th off-beat should be late");
  assert.ok(Math.abs(groove.offsetsBeats[0]) < 0.01, "on-beat should stay on the grid");

  // Applying the groove shifts an off-beat note later and leaves on-beats alone.
  const gridObj = { ...grid, phaseSec: 0 };
  const shifted = applyGrooveToBeats([0, 0.5, 1, 1.5], gridObj, groove, { amount: 1 });
  assert.ok(Math.abs(shifted[0] - 0) < 0.005, "on-beat unchanged");
  assert.ok(shifted[1] - 0.5 > 0.02, "off-beat delayed");
  const straight = applyGrooveToBeats([0, 0.5], gridObj, groove, { amount: 0 });
  assert.deepEqual(straight, [0, 0.5]);
});

test("groove: insufficient onsets yields a low-confidence template instead of invented swing", () => {
  const env = computeOnsetEnvelope(
    makeGrooveFixture({ bpm: 120, bars: 1, seed: 1 }).signals,
    44100
  );
  const grid = detectBeatGrid(env, 2);
  const groove = extractGroove(grid, []);
  assert.equal(groove.sampleCount, 0);
  assert.ok(groove.offsetsBeats.every((offset) => offset === 0));
  assert.ok(groove.confidence < 0.4);
});
