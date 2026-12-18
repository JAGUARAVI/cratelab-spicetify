import test from "node:test";
import assert from "node:assert/strict";

import {
  createMappingFromSlices,
  createRoundRobinState,
  createSamplerPad,
  createSamplerZone,
  resolvePadPerformance,
  sanitizeSamplerMapping,
  selectPadZones,
  selectZones,
  createEmptyMapping,
} from "./mappingModel";
import { buildCrossfadeLoopPcm } from "./crossfade";
import { resolveZonePlay, filterEnvelopePoints, lfoTargetRange } from "./zonePlayback";
import {
  exportMappingJson,
  exportMappingSfz,
  importMapping,
  importMappingSfz,
  MappingIOError,
} from "./mappingIO";
import { resolveMappedEvent, resolveMappedPad, applyMappedChokeCuts } from "./mappedEvent";
import { createSamplerZone as zone } from "./mappingModel";
import { sanitizeLoadedArrangement } from "../arrangement/sanitize";
import type { Slice } from "../types";

function slice(index: number, start = index, end = index + 1): Slice {
  return {
    id: `slice-${index}`,
    index,
    ordinal: index + 1,
    name: `Chop ${index + 1}`,
    start,
    end,
    color: "#fff",
    pitchSemitones: 0,
    detuneCents: 0,
    reverse: false,
    gain: 1,
    pan: 0,
    attack: 0.002,
    decay: 0.05,
    sustain: 1,
    release: 0.03,
    triggerMode: "oneshot",
    chokeGroup: 0,
    keyBinding: "1",
  };
}

// ---------------------------------------------------------------------------
// Key / velocity zones, layers, round robin
// ---------------------------------------------------------------------------

test("velocity layers select exactly one matching layer", () => {
  const soft = zone({ id: "soft", name: "Soft", velMin: 0, velMax: 0.49, keyMin: 0, keyMax: 127 });
  const hard = zone({ id: "hard", name: "Hard", velMin: 0.5, velMax: 1, keyMin: 0, keyMax: 127 });
  const mapping = createEmptyMapping({ zones: [soft, hard] });
  const state = createRoundRobinState();
  assert.deepEqual(selectZones(mapping, { key: 60, velocity: 0.2 }, state).map((z) => z.id), ["soft"]);
  assert.deepEqual(selectZones(mapping, { key: 60, velocity: 0.5 }, state).map((z) => z.id), ["hard"]);
  assert.deepEqual(selectZones(mapping, { key: 60, velocity: 1 }, state).map((z) => z.id), ["hard"]);
  assert.deepEqual(selectZones(mapping, { key: 60, velocity: 0.49 }, state).map((z) => z.id), ["soft"]);
});

test("key zones follow the played key range and ignore unrelated zones", () => {
  const low = zone({ id: "low", keyMin: 36, keyMax: 47 });
  const high = zone({ id: "high", keyMin: 48, keyMax: 59 });
  const mapping = createEmptyMapping({ zones: [low, high] });
  const state = createRoundRobinState();
  assert.deepEqual(selectZones(mapping, { key: 40, velocity: 1 }, state).map((z) => z.id), ["low"]);
  assert.deepEqual(selectZones(mapping, { key: 55, velocity: 1 }, state).map((z) => z.id), ["high"]);
  assert.deepEqual(selectZones(mapping, { key: 70, velocity: 1 }, state), []);
});

test("round robin cycles deterministically and random uses a repeatable seed", () => {
  const variants = [0, 1, 2].map((i) =>
    zone({
      id: `rr-${i}`,
      name: `RR ${i}`,
      keyMin: 0,
      keyMax: 127,
      roundRobinGroup: "hats",
      roundRobinMode: "cycle",
      roundRobinIndex: i,
    })
  );
  const mapping = createEmptyMapping({ zones: variants });
  const state = createRoundRobinState();
  const picks = [0, 1, 2, 3, 4].map(
    () => selectZones(mapping, { key: 40, velocity: 1 }, state)[0].id
  );
  assert.deepEqual(picks, ["rr-0", "rr-1", "rr-2", "rr-0", "rr-1"]);

  const randomZones = variants.map((z, i) => ({ ...z, id: `rand-${i}`, roundRobinMode: "random" as const }));
  const randomMapping = createEmptyMapping({ zones: randomZones });
  const a = createRoundRobinState(12345);
  const b = createRoundRobinState(12345);
  const seqA = Array.from({ length: 8 }, () => selectZones(randomMapping, { key: 40, velocity: 1 }, a)[0].id);
  const seqB = Array.from({ length: 8 }, () => selectZones(randomMapping, { key: 40, velocity: 1 }, b)[0].id);
  assert.deepEqual(seqA, seqB, "same seed -> same random round robin order");
  assert.ok(new Set(seqA).size > 1, "random round robin actually varies");
});

test("overlapping zones in different layer groups stack (drum layering)", () => {
  const kick = zone({ id: "kick", layerGroup: "body", keyMin: 36, keyMax: 36 });
  const sub = zone({ id: "sub", layerGroup: "sub", keyMin: 36, keyMax: 36 });
  const mapping = createEmptyMapping({ zones: [kick, sub] });
  assert.deepEqual(
    selectZones(mapping, { key: 36, velocity: 0.9 }, createRoundRobinState()).map((z) => z.id),
    ["kick", "sub"]
  );
});

test("slice selection only matches zones for that slice", () => {
  const a = zone({ id: "a", sliceIndex: 0 });
  const b = zone({ id: "b", sliceIndex: 1 });
  const mapping = createEmptyMapping({ zones: [a, b] });
  assert.deepEqual(
    selectZones(mapping, { sliceIndex: 1, velocity: 1 }, createRoundRobinState()).map((z) => z.id),
    ["b"]
  );
});

// ---------------------------------------------------------------------------
// Pads, choke groups, chord sets, slice-to-pad
// ---------------------------------------------------------------------------

test("pad performance expands chord sets with semitone offsets", () => {
  const mapping = createEmptyMapping({
    zones: [
      zone({ id: "z0", keyMin: 0, keyMax: 127 }),
      zone({ id: "z1", keyMin: 0, keyMax: 127 }),
      zone({ id: "z2", keyMin: 0, keyMax: 127 }),
    ],
    pads: [
      createSamplerPad({ index: 0, key: 36, zoneIds: ["z0"] }),
      createSamplerPad({ index: 2, key: 40, zoneIds: ["z1"] }),
      createSamplerPad({ index: 4, key: 45, zoneIds: ["z2"] }),
    ],
    chordSets: [
      { id: "minor7", name: "Minor 7", padIndices: [0, 2, 4], offsets: [0, 4, 7] },
    ],
    activeChordSetId: "minor7",
  });
  const hits = resolvePadPerformance(mapping, 0, { velocity: 0.8 });
  assert.deepEqual(hits.map((h) => h.key), [36, 44, 52]);
  assert.deepEqual(hits.map((h) => h.padIndex), [0, 2, 4]);
  // A pad outside the set plays alone.
  const outside = resolvePadPerformance(mapping, 6, { velocity: 0.8 });
  assert.deepEqual(outside.map((h) => h.key), [66]);
});

test("slice-to-pad falls back to synthetic zones before mapping is authored", () => {
  const mapping = createEmptyMapping();
  const selected = selectPadZones(mapping, 1, { velocity: 1 }, createRoundRobinState());
  assert.equal(selected.length, 1);
  assert.equal(selected[0].sliceIndex, 1);
  const fromSlices = createMappingFromSlices([slice(0), slice(1), slice(2)]);
  assert.equal(fromSlices.zones[1].sliceIndex, 1);
  assert.equal(fromSlices.pads[1].sliceIndex, 1);
});

test("chord pads carry their own choke groups", () => {
  const mapping = createEmptyMapping({
    pads: [
      createSamplerPad({ index: 0, key: 36, chokeGroup: 1 }),
      createSamplerPad({ index: 1, key: 37, chokeGroup: 2 }),
    ],
    chordSets: [{ id: "set", name: "Set", padIndices: [0, 1], offsets: [0, 0] }],
    activeChordSetId: "set",
  });
  const hits = resolvePadPerformance(mapping, 0, { velocity: 1 });
  assert.deepEqual(hits.map((h) => h.chokeGroup), [1, 2]);
});

// ---------------------------------------------------------------------------
// Loop / crossfade
// ---------------------------------------------------------------------------

test("zone loop points resolve inside the sampled window and clamp crossfade", () => {
  const z = zone({
    id: "loop",
    sourceStartSec: 0.5,
    sourceEndSec: 2.5,
    loop: { enabled: true, startSec: 1, endSec: 2, crossfadeSec: 0.02, crossfadeCurve: "equal-power" },
  });
  const play = resolveZonePlay(z, { key: z.rootKey, velocity: 1, assetDurationSec: 3 });
  assert.ok(play);
  assert.equal(play!.loopEnabled, true);
  assert.equal(play!.loopStartSec, 1);
  assert.equal(play!.loopEndSec, 2);
  assert.equal(play!.crossfadeSec, 0.02);
  const tooLong = resolveZonePlay(
    { ...z, loop: { ...z.loop, startSec: 1, endSec: 1.01, crossfadeSec: 0.5 } },
    { key: z.rootKey, velocity: 1, assetDurationSec: 3 }
  );
  assert.ok(tooLong!.crossfadeSec <= 0.009);
});

test("crossfade loop PCM is continuous for the loop period and keeps energy", () => {
  const sr = 1000;
  const frames = 2000;
  const data = new Float32Array(frames);
  for (let i = 0; i < frames; i++) data[i] = Math.sin((2 * Math.PI * 5 * i) / sr);
  const xf = 100;
  const out = buildCrossfadeLoopPcm({
    channels: [data],
    startFrame: 200,
    endFrame: 1200,
    crossfadeFrames: xf,
    curve: "equal-power",
  });
  const loopLen = 1000;
  const period = loopLen - xf;
  assert.equal(out[0].length, period);
  // Last frame is the frame immediately before the first frame: no seam jump.
  assert.ok(Math.abs(out[0][period - 1] - data[200 + period - 1]) < 1e-6);
  // The loop start mixes the tail (which follows the last frame) into the head.
  const expectedHead = data[200] * 0 + data[200 + period] * 1;
  assert.ok(Math.abs(out[0][0] - expectedHead) < 1e-5);
  // Energy through the crossfade stays close to the source (equal power).
  let seamEnergy = 0;
  for (let i = period - xf; i < period; i++) seamEnergy += out[0][i] * out[0][i];
  const seamRms = Math.sqrt(seamEnergy / xf);
  let srcEnergy = 0;
  for (let i = 200 + period - xf; i < 200 + period; i++) srcEnergy += data[i] * data[i];
  const srcRms = Math.sqrt(srcEnergy / xf);
  assert.ok(Math.abs(seamRms - srcRms) / srcRms < 0.2, `seam RMS ${seamRms} vs ${srcRms}`);
  // Zero crossfade copies the loop exactly.
  const copy = buildCrossfadeLoopPcm({
    channels: [data],
    startFrame: 200,
    endFrame: 1200,
    crossfadeFrames: 0,
    curve: "linear",
  });
  assert.equal(copy[0].length, 1000);
  assert.equal(copy[0][999], data[1199]);
  assert.equal(copy[0][0], data[200]);
});

test("loop mode without a gate gets a bounded sustain instead of stopping after one pass", () => {
  const z = zone({
    id: "sustain",
    triggerMode: "loop",
    loop: { enabled: true, startSec: 0, endSec: 0.5, crossfadeSec: 0, crossfadeCurve: "linear" },
  });
  const play = resolveZonePlay(z, { key: 60, velocity: 1, assetDurationSec: 1 });
  assert.ok(play!.durationSec >= 30);
  const gated = resolveZonePlay(z, { key: 60, velocity: 1, assetDurationSec: 1, gateSec: 2 });
  assert.equal(gated!.durationSec, 2);
});

// ---------------------------------------------------------------------------
// Sample start/end + filter/LFO modulation
// ---------------------------------------------------------------------------

test("sample start/end modulation follows velocity and key", () => {
  const z = zone({
    id: "mod",
    sourceStartSec: 0.1,
    sourceEndSec: 0.5,
    startMod: {
      startVelSec: 0.2,
      startKeySecPerSemi: 0.01,
      endVelSec: 0.1,
      endKeySecPerSemi: -0.01,
    },
  });
  const low = resolveZonePlay(z, { key: 60, velocity: 0, assetDurationSec: 1 })!;
  const high = resolveZonePlay(z, { key: 60, velocity: 1, assetDurationSec: 1 })!;
  assert.ok(Math.abs(high.startSec - low.startSec - 0.2) < 1e-6);
  assert.ok(high.endSec > low.endSec);

  const up = resolveZonePlay(z, { key: 72, velocity: 0.5, assetDurationSec: 1 })!;
  const down = resolveZonePlay(z, { key: 60, velocity: 0.5, assetDurationSec: 1 })!;
  assert.ok(up.startSec > down.startSec);
  assert.ok(up.endSec < down.endSec);
  // Window never leaves the asset.
  const clamped = resolveZonePlay(
    { ...z, startMod: { ...z.startMod, startVelSec: 10 } },
    { key: 60, velocity: 1, assetDurationSec: 1 }
  )!;
  assert.ok(clamped.startSec <= 0.999);
  assert.ok(clamped.endSec <= 1.0001);
});

test("pitch follows key/tuning and varispeed, filter tracks key and velocity", () => {
  const z = zone({
    rootKey: 60,
    tuningSemitones: 2,
    tuningCents: 50,
    filter: {
      enabled: true,
      type: "lowpass",
      cutoffHz: 1000,
      resonance: 1,
      keyTrack: 1,
      velocityAmount: 1,
      envAmount: 4000,
      attackSec: 0.01,
      decaySec: 0.1,
      sustain: 0.5,
      releaseSec: 0.1,
    },
  });
  const play = resolveZonePlay(z, {
    key: 72,
    velocity: 1,
    assetDurationSec: 2,
    playbackSpeed: 1,
  })!;
  const expectedRate = Math.pow(2, (12 + 2 + 0.5) / 12);
  assert.ok(Math.abs(play.playbackRate - expectedRate) < 1e-9);
  // +12 semitones key track doubles the cutoff, full velocity adds +3 octaves.
  assert.ok(play.filterCutoffHz > 1000 * 8);
  const points = filterEnvelopePoints(play);
  assert.ok(points.length >= 3);
  assert.ok(points[1].hz > points[0].hz, "positive filter envelope opens the filter");
});

test("LFO target ranges reflect depth and target parameter", () => {
  const z = zone({ filter: { ...zone().filter, enabled: true, cutoffHz: 2000 } });
  const play = resolveZonePlay(z, { key: 60, velocity: 1, assetDurationSec: 1 })!;
  const filter = lfoTargetRange(
    { enabled: true, wave: "sine", rateHz: 4, depth: 0.5, target: "filterCutoff", retrigger: true },
    play
  );
  assert.equal(filter.unit, "hz");
  assert.ok(filter.min < 2000 && filter.max > 2000);
  const pitch = lfoTargetRange(
    { enabled: true, wave: "sine", rateHz: 4, depth: 0.5, target: "pitch", retrigger: true },
    play
  );
  assert.equal(pitch.unit, "cents");
  assert.deepEqual([pitch.min, pitch.max], [-600, 600]);
});

// ---------------------------------------------------------------------------
// Import / export
// ---------------------------------------------------------------------------

test("JSON mapping round-trips zones, pads and chord sets", () => {
  const mapping = createMappingFromSlices([slice(0), slice(1)]);
  mapping.zones[0].granular = {
    enabled: true,
    mode: "cloud",
    grainMs: 64,
    overlap: 3.5,
    position: 0.4,
    spraySec: 0.12,
    pitchSemitones: 7,
    pitchSpraySemitones: 1.5,
    reverse: true,
    window: "tukey",
    panSpread: 0.75,
    scanSpeed: 2,
  };
  mapping.pads[0].zoneIds = mapping.pads[0].zoneIds;
  mapping.chordSets = [{ id: "c", name: "C", padIndices: [0, 1], offsets: [0, 7] }];
  mapping.activeChordSetId = "c";
  const json = exportMappingJson(mapping);
  const loaded = importMapping(json);
  assert.equal(loaded.zones.length, 2);
  assert.equal(loaded.pads.length, 2);
  assert.deepEqual(loaded.chordSets[0].padIndices, [0, 1]);
  assert.equal(loaded.activeChordSetId, "c");
  assert.deepEqual(loaded.zones[0].granular, mapping.zones[0].granular);
  const again = sanitizeSamplerMapping(JSON.parse(JSON.stringify(loaded)));
  assert.deepEqual(again!.zones.map((z) => z.sliceIndex), [0, 1]);
  assert.deepEqual(again!.zones[0].granular, mapping.zones[0].granular);
});

test("SFZ export/import preserves key, velocity, loop, crossfade, choke and round robin", () => {
  const z = zone({
    id: "sfz-zone",
    name: "Kick",
    assetId: "kick-01",
    keyMin: 36,
    keyMax: 40,
    velMin: 0.25,
    velMax: 0.75,
    rootKey: 38,
    tuningSemitones: -2,
    tuningCents: 12,
    gain: 0.5,
    pan: -0.25,
    sourceStartSec: 0.1,
    sourceEndSec: 0.8,
    chokeGroup: 3,
    loop: { enabled: true, startSec: 0.2, endSec: 0.6, crossfadeSec: 0.03, crossfadeCurve: "equal-power" },
    triggerMode: "loop",
    roundRobinGroup: "kick-rr",
    roundRobinIndex: 1,
    filter: {
      ...zone().filter,
      enabled: true,
      type: "highpass",
      cutoffHz: 120,
      resonance: 2,
    },
    amp: { attackSec: 0.01, decaySec: 0.2, sustain: 0.6, releaseSec: 0.3 },
  });
  const mapping = createEmptyMapping({ zones: [z] });
  const sfz = exportMappingSfz(mapping, { sampleRate: 1000 });
  const imported = importMappingSfz(sfz, { sampleRate: 1000 });
  assert.equal(imported.zones.length, 1);
  const parsed = imported.zones[0];
  assert.equal(parsed.assetId, "kick-01");
  assert.deepEqual([parsed.keyMin, parsed.keyMax], [36, 40]);
  assert.ok(Math.abs(parsed.velMin - 0.25) < 0.005);
  assert.ok(Math.abs(parsed.velMax - 0.75) < 0.005);
  assert.equal(parsed.rootKey, 38);
  assert.equal(parsed.tuningSemitones, -2);
  assert.equal(parsed.tuningCents, 12);
  assert.ok(Math.abs(parsed.gain - 0.5) < 1e-4);
  assert.ok(Math.abs(parsed.pan + 0.25) < 1e-6);
  assert.equal(parsed.chokeGroup, 3);
  assert.equal(parsed.loop.enabled, true);
  assert.ok(Math.abs(parsed.loop.startSec! - 0.2) < 1e-6);
  assert.ok(Math.abs(parsed.loop.crossfadeSec - 0.03) < 1e-6);
  assert.equal(parsed.filter.enabled, true);
  assert.equal(parsed.filter.type, "highpass");
  assert.ok(Math.abs(parsed.amp.attackSec - 0.01) < 1e-6);
  assert.equal(parsed.roundRobinGroup, "sfz-seq-1");
  assert.equal(parsed.roundRobinIndex, 1);
});

test("SFZ import rejects documents without regions instead of returning an empty mapping", () => {
  assert.throws(
    () => importMappingSfz("<group> cutoff=1000"),
    (err: unknown) => err instanceof MappingIOError && err.code === "NO_REGIONS"
  );
  assert.throws(
    () => importMapping("{ not json"),
    (err: unknown) => err instanceof MappingIOError && err.code === "INVALID_JSON"
  );
});

// ---------------------------------------------------------------------------
// Event + choke planning
// ---------------------------------------------------------------------------

function fakeBuffer(duration: number): AudioBuffer {
  return {
    duration,
    length: Math.round(duration * 48000),
    sampleRate: 48000,
    numberOfChannels: 1,
    getChannelData: () => new Float32Array(Math.round(duration * 48000)),
  } as unknown as AudioBuffer;
}

test("resolveMappedEvent selects velocity layers and uses the zone buffer", () => {
  const mapping = createEmptyMapping({
    zones: [
      zone({ id: "soft", sliceIndex: 0, velMin: 0, velMax: 0.49 }),
      zone({ id: "hard", sliceIndex: 0, velMin: 0.5, velMax: 1 }),
    ],
  });
  const buffer = fakeBuffer(2);
  const soft = resolveMappedEvent({
    mapping,
    sliceIndex: 0,
    key: 60,
    velocity: 0.3,
    slice: slice(0),
    defaultBuffer: buffer,
    resolveBuffer: () => null,
    roundRobin: createRoundRobinState(),
  });
  assert.deepEqual(soft.map((t) => t.zone.id), ["soft"]);
  const hard = resolveMappedEvent({
    mapping,
    sliceIndex: 0,
    key: 60,
    velocity: 0.9,
    slice: slice(0),
    defaultBuffer: buffer,
    resolveBuffer: () => null,
    roundRobin: createRoundRobinState(),
  });
  assert.deepEqual(hard.map((t) => t.zone.id), ["hard"]);
  assert.equal(hard[0].buffer, buffer);
});

test("resolveMappedPad stacks drum layers and applies pad gain/pan", () => {
  const mapping = createEmptyMapping({
    zones: [
      zone({ id: "body", sliceIndex: 0 }),
      zone({ id: "top", sliceIndex: 1 }),
    ],
    pads: [
      createSamplerPad({
        index: 0,
        key: 36,
        zoneIds: ["body", "top"],
        gain: 0.5,
        pan: 0.25,
        fixedVelocity: 1,
        chokeGroup: 4,
      }),
    ],
  });
  const ticks = resolveMappedPad({
    mapping,
    padIndex: 0,
    slices: [slice(0), slice(1)],
    defaultBuffer: fakeBuffer(2),
    resolveBuffer: () => null,
    roundRobin: createRoundRobinState(),
  });
  assert.equal(ticks.length, 2);
  assert.deepEqual(ticks.map((t) => t.zone.id), ["body", "top"]);
  for (const tick of ticks) {
    assert.equal(tick.chokeGroup, 4);
    assert.ok(Math.abs(tick.play.pan - 0.25) < 1e-9);
    assert.ok(Math.abs(tick.play.gain - 0.5) < 1e-9);
  }
});

test("choke planning shortens a voice at the next hit in the same group", () => {
  const mapping = createEmptyMapping({
    zones: [zone({ id: "open", sliceIndex: 0, chokeGroup: 2, triggerMode: "loop" })],
  });
  const buffer = fakeBuffer(2);
  const tickA = resolveMappedEvent({
    mapping,
    sliceIndex: 0,
    key: 60,
    velocity: 1,
    slice: slice(0),
    defaultBuffer: buffer,
    resolveBuffer: () => null,
    gateSec: 2,
    roundRobin: createRoundRobinState(),
  })[0];
  const tickB = { ...tickA, play: { ...tickA.play } };
  const voices = [
    { tick: { ...tickA, play: { ...tickA.play } }, startSec: 0 },
    { tick: { ...tickB, play: { ...tickB.play } }, startSec: 0.5 },
  ];
  applyMappedChokeCuts(voices);
  assert.ok(Math.abs(voices[0].tick.play.durationSec - 0.5) < 1e-9);
  assert.equal(voices[1].tick.play.durationSec, 2);
});

test("granular settings survive load sanitization with clamped ranges", () => {
  const base = createEmptyMapping({
    zones: [
      zone({
        id: "g",
        sliceIndex: 0,
        granular: {
          enabled: true,
          mode: "scan",
          grainMs: 9999,
          overlap: -2,
          position: 2,
          spraySec: -1,
          pitchSemitones: -99,
          pitchSpraySemitones: 99,
          reverse: true,
          window: "rect",
          panSpread: 4,
          scanSpeed: 99,
        },
      }),
    ],
  });
  const loaded = sanitizeLoadedArrangement({
    bpm: 94,
    bars: 4,
    tracks: [
      {
        id: "t1",
        name: "Granular",
        type: "sampler" as const,
        color: "#fff",
        volume: 1,
        pan: 0,
        muted: false,
        solo: false,
        sendToFx: false,
        samplerMapping: base,
      } as any,
    ],
  });
  const granular = loaded.tracks[0].samplerMapping!.zones[0].granular;
  assert.equal(granular.enabled, true);
  assert.equal(granular.mode, "scan");
  assert.equal(granular.grainMs, 500);
  assert.equal(granular.overlap, 1);
  assert.equal(granular.position, 1);
  assert.equal(granular.spraySec, 0);
  assert.equal(granular.pitchSemitones, -24);
  assert.equal(granular.pitchSpraySemitones, 12);
  assert.equal(granular.panSpread, 1);
  assert.equal(granular.scanSpeed, 8);
  assert.equal(granular.window, "rect");
});

test("loaded arrangements sanitize mappings and drop invalid ones", () => {
  const baseTrack = {
    id: "t1",
    name: "Mapped",
    type: "sampler" as const,
    color: "#fff",
    volume: 1,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    samplerMapping: createEmptyMapping({
      zones: [
        zone({ id: "z", sliceIndex: 0, keyMin: 120, keyMax: 20, gain: 9 }),
        zone({ id: "broken", sliceIndex: undefined, assetId: undefined }),
      ],
      pads: [createSamplerPad({ index: 0, zoneIds: ["z", "missing"] })],
    }),
  };
  const loaded = sanitizeLoadedArrangement({
    bpm: 94,
    bars: 4,
    tracks: [baseTrack as any, { ...baseTrack, id: "t2", samplerMapping: { zones: "nope" } as any } as any],
  });
  const mapping = loaded.tracks[0].samplerMapping!;
  assert.equal(mapping.zones.length, 1, "zone without slice/asset is dropped");
  assert.deepEqual([mapping.zones[0].keyMin, mapping.zones[0].keyMax], [20, 120], "key range is repaired");
  assert.equal(mapping.zones[0].gain, 4, "gain is clamped");
  assert.deepEqual(mapping.pads[0].zoneIds, ["z"], "dangling pad zone ids are dropped");
  assert.equal(loaded.tracks[1].samplerMapping, undefined, "unusable mapping is removed");
});
