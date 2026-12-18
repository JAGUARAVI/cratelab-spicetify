import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CORE_PACKS, getCoreKitLaneMap } from "../../src/library/packs/core/manifest";
import { ARRANGEMENT_TEMPLATES } from "../../src/arrangement/templates";
import { validateProjectState } from "../../src/agent/validation";
import { AGENT_CAPABILITIES, capabilitySnapshot } from "../../src/agent/capabilities";
import { AgentFeatureUnavailableError, featureUnavailable } from "../../src/agent/errors";
import { createDefaultDawTracks } from "../../src/audio/DawTransport";
import { Slice } from "../../src/types";

function slice(index: number): Slice {
  return {
    id: `s${index}`,
    index,
    ordinal: index + 1,
    name: `Slice ${index}`,
    start: index,
    end: index + 1,
    color: "#fff",
    pitchSemitones: 0,
    detuneCents: 0,
    reverse: false,
    gain: 1,
    pan: 0,
    attack: 0.01,
    decay: 0.2,
    sustain: 1,
    release: 0.1,
    triggerMode: "oneshot",
    chokeGroup: 0,
    keyBinding: "1",
  };
}

function healthyInput() {
  return {
    bpm: 96,
    bars: 4,
    slices: [slice(0), slice(1)],
    tracks: createDefaultDawTracks(),
    fxBuses: [
      { id: "fx-1", name: "Main", color: "#fff", volume: 1, muted: false, graph: { nodes: [], connections: [] } },
    ],
    controllers: [],
    markers: [],
    loopRegion: { enabled: false, startBeat: 0, endBeat: 16 },
    hasAudio: true,
  };
}

test("built-in catalogue is internally consistent and licensed", () => {
  const assets = CORE_PACKS.flatMap((pack) => pack.assets);
  assert.ok(assets.length >= 120);
  assert.equal(new Set(assets.map((a) => a.id)).size, assets.length, "asset ids must be unique");
  const allowed = new Set(["original", "CC0-1.0", "public-domain", "CC-BY-3.0", "CC-BY-4.0", "mixed"]);
  for (const asset of assets) {
    assert.ok(asset.name, `${asset.id} has a name`);
    assert.ok(allowed.has(asset.license), `${asset.id} has a supported licence`);
    assert.ok(asset.source, `${asset.id} has a source`);
    assert.ok(asset.author, `${asset.id} has an author`);
    assert.ok(Array.isArray(asset.tags) && asset.tags.length > 0, `${asset.id} has tags`);
    assert.ok(asset.packId, `${asset.id} is attached to a pack`);
    if (asset.license === "CC-BY-3.0" || asset.license === "CC-BY-4.0") {
      assert.ok(asset.attribution, `${asset.id} has CC-BY attribution`);
      assert.ok(asset.licenseUrl, `${asset.id} has a CC-BY licence URL`);
    }
  }
  assert.equal(CORE_PACKS.length, 5);
  assert.equal(assets.filter((a) => a.type === "drumkit").length, 6);
});

test("pack summaries expose counts, audio and licence metadata", () => {
  const drums = CORE_PACKS.find((p) => p.id === "dawgify-core-drums");
  assert.ok(drums);
  assert.ok(["original", "mixed"].includes(drums!.license));
  assert.equal(drums!.author, "DAWgify");
  assert.equal(drums!.assets.length, 42); // 6 kits + 36 one-shots
  assert.equal(Object.keys(drums!.audio || {}).length, 36);
  assert.equal(drums!.builtin, true);
  assert.ok(drums!.description.length > 20);
});

test("kit lane maps resolve only to their own generated one-shots", () => {
  const drums = CORE_PACKS.find((p) => p.id === "dawgify-core-drums")!;
  const kit = drums.assets.find((a) => a.type === "drumkit");
  assert.ok(kit);
  const lanes = getCoreKitLaneMap(kit!.id);
  assert.deepEqual(Object.keys(lanes).sort(), ["hatClosed", "hatOpen", "kick", "perc", "snare", "sub808"]);
  const ids = new Set(drums.assets.map((a) => a.id));
  for (const assetId of Object.values(lanes)) assert.ok(ids.has(assetId as string));
  assert.deepEqual(getCoreKitLaneMap("missing-kit"), {});
});

test("documentation audio is declared non-redistributable", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "docs", "audio-manifest.json"), "utf8")
  );
  const demo = manifest.files.filter((f: any) => f.license === "documentation-demo");
  assert.ok(demo.length >= 1);
  for (const file of demo) {
    assert.ok(file.path);
    assert.ok(file.source);
    assert.ok(file.author);
    assert.equal(file.redistributable, false);
  }
});

test("templates are unique, valid and build shipping track types", () => {
  const ids = ARRANGEMENT_TEMPLATES.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ARRANGEMENT_TEMPLATES.length >= 5);
  for (const template of ARRANGEMENT_TEMPLATES) {
    assert.ok(template.bpm >= 40 && template.bpm <= 240);
    assert.ok(template.bars >= 1 && template.bars <= 32);
    assert.ok(template.description.length > 10);
    const tracks = template.build();
    assert.ok(tracks.length > 0);
    for (const track of tracks) {
      assert.ok(["sampler", "drums", "synth"].includes(track.type));
      for (const note of track.synthSteps || []) {
        assert.ok(note.midi >= 0 && note.midi <= 127, `${template.id} midi in range`);
        assert.ok(Number.isFinite(note.step) && note.step >= 0);
      }
    }
  }
});

test("capabilities are explicit and featureUnavailable throws a structured error", () => {
  assert.equal(AGENT_CAPABILITIES.multiSampleClips.available, true);
  assert.equal(AGENT_CAPABILITIES.midiExport.available, true);
  assert.equal(capabilitySnapshot().version, "2.1.0");
  assert.throws(
    () => featureUnavailable("Test feature", "Use the fallback"),
    (err: any) => {
      assert.ok(err instanceof AgentFeatureUnavailableError);
      assert.equal(err.code, "FEATURE_UNAVAILABLE");
      assert.equal(err.feature, "Test feature");
      assert.equal(err.hint, "Use the fallback");
      assert.match(err.message, /not available in this build/);
      return true;
    }
  );
});

test("validation accepts a healthy project and reports counts", () => {
  const result = validateProjectState(healthyInput());
  assert.equal(result.ok, true);
  assert.equal(result.errors.length, 0);
  assert.equal(result.stats.tracks, 4);
  assert.equal(result.stats.samplerTracks, 1);
  assert.equal(result.stats.drumTracks, 1);
  assert.equal(result.stats.synthTracks, 2);
  assert.equal(result.stats.fxBuses, 1);
  assert.ok(result.warnings.some((w) => w.code === "EMPTY_SAMPLER_TRACK"));
});

test("validation catches stale slice indices, dangling buses and bad ranges", () => {
  const input = healthyInput();
  input.tracks[0].events = [
    { id: "e1", sliceIndex: 99, beatStart: 0, durationBeats: 0.5, chromaticOffset: 0, velocity: 1 },
  ];
  input.tracks[1].fxBusId = "fx-ghost";
  input.bpm = 999;
  input.bars = 200;
  input.loopRegion = { enabled: true, startBeat: 10, endBeat: 5 };
  const result = validateProjectState(input);
  assert.equal(result.ok, false);
  const codes = result.errors.map((e) => e.code);
  for (const code of [
    "SLICE_INDEX_OUT_OF_RANGE",
    "FX_BUS_MISSING",
    "BPM_OUT_OF_RANGE",
    "BARS_OUT_OF_RANGE",
    "LOOP_REGION_INVALID",
  ]) {
    assert.ok(codes.includes(code), `expected ${code} in ${codes.join(",")}`);
  }
});

test("validation catches missing controller targets and out-of-song markers", () => {
  const input = healthyInput();
  input.controllers = [
    {
      id: "c1",
      name: "Pump",
      enabled: true,
      wave: "pump",
      rateBeats: 4,
      depth: 0.5,
      targetTrackId: "trk-missing",
      targetParam: "volume",
    },
  ];
  input.markers = [{ id: "m1", name: "Drop", beat: 999 }];
  input.tracks[0].events = [
    { id: "e1", sliceIndex: 0, beatStart: 100, durationBeats: 0.5, chromaticOffset: 0, velocity: 1 },
  ];
  const result = validateProjectState(input);
  const codes = result.errors.map((e) => e.code);
  assert.ok(codes.includes("CONTROLLER_TARGET_MISSING"));
  assert.ok(result.warnings.some((w) => w.code === "MARKER_OUTSIDE_SONG"));
  assert.ok(result.warnings.some((w) => w.code === "EVENT_OUTSIDE_ARRANGEMENT"));
});
