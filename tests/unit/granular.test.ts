import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MAX_GRAINS,
  buildGranularSchedule,
  createGranularRandom,
  granularNaturalDuration,
  granularSeed,
  granularWindowCurve,
  granularWindowValue,
} from "../../src/sampler/granular";
import {
  DEFAULT_GRANULAR_SETTINGS,
  createSamplerZone,
  sanitizeGranular,
} from "../../src/sampler/mappingModel";
import { resolveZonePlay } from "../../src/sampler/zonePlayback";
import { resolveMappedEvent } from "../../src/sampler/mappedEvent";
import { createEmptyMapping, createRoundRobinState } from "../../src/sampler/mappingModel";

const settings = (patch: Partial<typeof DEFAULT_GRANULAR_SETTINGS> = {}) => ({
  ...DEFAULT_GRANULAR_SETTINGS,
  enabled: true,
  ...patch,
});

test("granular grain timing follows grain size and overlap", () => {
  const schedule = buildGranularSchedule({
    durationSec: 2,
    regionStartSec: 0.25,
    regionEndSec: 1.25,
    settings: settings({ grainMs: 100, overlap: 2, mode: "fixed" }),
  });
  assert.equal(schedule.grainSec, 0.1);
  assert.ok(Math.abs(schedule.spacingSec - 0.05) < 1e-9);
  assert.equal(schedule.grains.length, 40);
  for (let i = 0; i < schedule.grains.length; i++) {
    assert.ok(Math.abs(schedule.grains[i].timeSec - i * 0.05) < 1e-9);
    // Output length is the configured grain length even when pitch changes.
    assert.ok(Math.abs(schedule.grains[i].outputLenSec - 0.1) < 1e-6);
  }
});

test("fixed position and spray stay inside the region", () => {
  const regionStart = 0.5;
  const regionEnd = 1.5;
  const schedule = buildGranularSchedule({
    durationSec: 1,
    regionStartSec: regionStart,
    regionEndSec: regionEnd,
    settings: settings({ grainMs: 80, overlap: 1, position: 0.5, spraySec: 0.4, mode: "fixed" }),
    seed: 7,
  });
  for (const grain of schedule.grains) {
    assert.ok(grain.sourceStartSec >= regionStart - 1e-9);
    assert.ok(grain.sourceStartSec + grain.sourceLenSec <= regionEnd + 1e-9);
  }
  // Spray actually moves grains off the base position.
  const starts = new Set(schedule.grains.map((g) => g.sourceStartSec.toFixed(5)));
  assert.ok(starts.size > 3);
});

test("scan mode advances the read head across the note", () => {
  const schedule = buildGranularSchedule({
    durationSec: 1,
    regionStartSec: 0,
    regionEndSec: 1,
    settings: settings({ grainMs: 50, overlap: 2, position: 0, spraySec: 0, mode: "scan", scanSpeed: 1 }),
  });
  // Scan speed 1 traverses the 1s region over the 1s note; it wraps at the end,
  // so compare positions before the wrap point.
  const first = schedule.grains[0].sourceStartSec;
  const quarter = schedule.grains[Math.floor(schedule.grains.length / 4)].sourceStartSec;
  const middle = schedule.grains[Math.floor(schedule.grains.length / 2)].sourceStartSec;
  assert.ok(quarter > first + 0.15);
  assert.ok(middle > quarter + 0.15);
});

test("cloud mode is deterministic per seed and differs across seeds", () => {
  const input = {
    durationSec: 1,
    regionStartSec: 0,
    regionEndSec: 1,
    settings: settings({ grainMs: 60, overlap: 2, spraySec: 0.2, mode: "cloud" }),
  };
  const a = buildGranularSchedule({ ...input, seed: 123 });
  const b = buildGranularSchedule({ ...input, seed: 123 });
  const c = buildGranularSchedule({ ...input, seed: 124 });
  assert.deepEqual(
    a.grains.map((g) => g.sourceStartSec),
    b.grains.map((g) => g.sourceStartSec)
  );
  assert.notDeepEqual(
    a.grains.map((g) => g.sourceStartSec),
    c.grains.map((g) => g.sourceStartSec)
  );
});

test("pitch, pitch spray, reverse and pan spread are applied per grain", () => {
  const schedule = buildGranularSchedule({
    durationSec: 1,
    regionStartSec: 0,
    regionEndSec: 1,
    settings: settings({
      grainMs: 80,
      overlap: 1,
      pitchSemitones: 12,
      pitchSpraySemitones: 0,
      reverse: true,
      panSpread: 0.8,
    }),
    seed: 9,
  });
  for (const grain of schedule.grains) {
    assert.ok(Math.abs(grain.rate - 2) < 1e-9);
    assert.equal(grain.reversed, true);
    assert.ok(grain.pan >= -0.8 - 1e-9 && grain.pan <= 0.8 + 1e-9);
  }
  const pans = new Set(schedule.grains.map((g) => g.pan.toFixed(4)));
  assert.ok(pans.size > 4);
});

test("window curves are bounded and zero-edged where expected", () => {
  for (const shape of ["hann", "hamming", "triangle", "tukey", "rect"] as const) {
    const curve = granularWindowCurve(shape, 0.05, 32);
    for (const value of curve) {
      assert.ok(value >= 0 && value <= 1.0001);
    }
    if (shape === "hann" || shape === "triangle" || shape === "tukey") {
      assert.equal(curve[0], 0);
      assert.equal(curve[curve.length - 1], 0);
    }
  }
  assert.ok(Math.abs(granularWindowValue("hann", 0.5) - 1) < 1e-9);
  assert.ok(Math.abs(granularWindowValue("triangle", 0.5) - 1) < 1e-9);
  assert.equal(granularWindowValue("rect", 0.1), 1);
});

test("grain count is capped with a documented widening of spacing", () => {
  const schedule = buildGranularSchedule({
    durationSec: 60,
    regionStartSec: 0,
    regionEndSec: 1,
    settings: settings({ grainMs: 1, overlap: 8 }),
    maxGrains: 500,
  });
  assert.equal(schedule.grains.length, 500);
  assert.equal(schedule.truncated, true);
  assert.ok(schedule.spacingSec >= 60 / 500 - 1e-9);
});

test("granular natural duration is region-based for fixed and scan-based for scan", () => {
  assert.equal(
    granularNaturalDuration(settings({ mode: "fixed", grainMs: 50 }), 2),
    2
  );
  const scan = granularNaturalDuration(settings({ mode: "scan", scanSpeed: 2, grainMs: 50 }), 2);
  assert.ok(Math.abs(scan - 1) < 1e-9);
});

test("sanitizeGranular clamps malformed settings", () => {
  const clean = sanitizeGranular({
    enabled: true,
    mode: "nope",
    grainMs: 9999,
    overlap: -4,
    position: 4,
    spraySec: 99,
    pitchSemitones: 99,
    pitchSpraySemitones: 99,
    window: "nope",
    panSpread: 9,
    scanSpeed: 0,
  });
  assert.equal(clean.mode, "fixed");
  assert.equal(clean.grainMs, 500);
  assert.equal(clean.overlap, 1);
  assert.equal(clean.position, 1);
  assert.equal(clean.spraySec, 2);
  assert.equal(clean.pitchSemitones, 24);
  assert.equal(clean.pitchSpraySemitones, 12);
  assert.equal(clean.window, "hann");
  assert.equal(clean.panSpread, 1);
  assert.equal(clean.scanSpeed, 0.1);
});

test("zone playback exposes granular settings and a region-scaled duration", () => {
  const zone = createSamplerZone({
    id: "gran-zone",
    sliceIndex: 0,
    granular: settings({ mode: "fixed", grainMs: 100, overlap: 2 }),
  });
  const play = resolveZonePlay(zone, {
    key: 60,
    velocity: 0.9,
    assetDurationSec: 4,
    slice: null,
    gateSec: 1.5,
  });
  assert.ok(play);
  assert.equal(play!.granular.enabled, true);
  assert.equal(play!.durationSec, 1.5);
});

test("resolveMappedEvent carries granular settings into scheduled ticks", () => {
  const zone = createSamplerZone({
    id: "gran-zone",
    sliceIndex: 0,
    granular: settings({ mode: "cloud", grainMs: 40, pitchSemitones: 7 }),
  });
  const mapping = createEmptyMapping({ zones: [zone] });
  const buffer = { duration: 2 } as AudioBuffer;
  const ticks = resolveMappedEvent({
    mapping,
    sliceIndex: 0,
    key: 60,
    velocity: 0.8,
    slice: {
      id: "s",
      index: 0,
      name: "s",
      start: 0,
      end: 1,
      color: "#fff",
      pitchSemitones: 0,
      detuneCents: 0,
      reverse: false,
      gain: 1,
      pan: 0,
      attack: 0.002,
      decay: 0.1,
      sustain: 1,
      release: 0.1,
      triggerMode: "oneshot",
      chokeGroup: 0,
      keyBinding: "1",
    },
    defaultBuffer: buffer,
    resolveBuffer: () => null,
    roundRobin: createRoundRobinState(),
  });
  assert.equal(ticks.length, 1);
  assert.equal(ticks[0].play.granular.enabled, true);
  assert.equal(ticks[0].play.granular.mode, "cloud");
  assert.equal(ticks[0].play.granular.pitchSemitones, 7);
});

test("granular RNG and seed helpers are stable", () => {
  const random = createGranularRandom(42);
  const values = [random(), random(), random()];
  const again = createGranularRandom(42);
  assert.deepEqual(values, [again(), again(), again()]);
  assert.equal(granularSeed("zone-a"), granularSeed("zone-a"));
  assert.notEqual(granularSeed("zone-a"), granularSeed("zone-b"));
});

test("DEFAULT_MAX_GRAINS is a real safety bound", () => {
  assert.ok(DEFAULT_MAX_GRAINS >= 1000 && DEFAULT_MAX_GRAINS <= 50000);
});
