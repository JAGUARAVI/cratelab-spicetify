import test from "node:test";
import assert from "node:assert/strict";
import {
  BUILTIN_CATALOG_VERSION,
  BUNDLED_FILES,
  allAssets,
  catalogStats,
  getSampleInfo,
  kitLanes,
  listPacks,
  searchSamples,
} from "../../src/agent/builtinLibrary";
import { PROJECT_TEMPLATES, getTemplate, templateSummaries } from "../../src/agent/templates";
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

test("built-in catalog is internally consistent and licensed", () => {
  const assets = allAssets();
  assert.ok(assets.length >= 20);
  assert.equal(new Set(assets.map((a) => a.id)).size, assets.length, "asset ids must be unique");
  for (const asset of assets) {
    assert.ok(asset.name, `${asset.id} has a name`);
    assert.ok(asset.license, `${asset.id} has a license`);
    assert.ok(asset.source, `${asset.id} has a source`);
    assert.ok(asset.author, `${asset.id} has an author`);
    assert.ok(Array.isArray(asset.tags) && asset.tags.length > 0, `${asset.id} has tags`);
    assert.ok(asset.packId, `${asset.id} is attached to a pack`);
  }
  const stats = catalogStats();
  assert.equal(stats.packs, 2);
  assert.equal(stats.kits, 3);
  assert.equal(stats.assets, assets.length);
  assert.ok(stats.licenses.includes("original"));
  assert.ok(stats.licenses.includes("user-import"));
  assert.match(BUILTIN_CATALOG_VERSION, /^\d{4}-\d{2}-\d{2}$/);
});

test("pack summaries expose counts and license unions", () => {
  const packs = listPacks();
  assert.equal(packs.length, 2);
  const drums = packs.find((p) => p.id === "cratelab-drums");
  assert.ok(drums);
  assert.equal(drums!.author, "CrateLab / local install");
  assert.equal(drums!.assetCount, 21); // 3 kits + 18 lanes
  assert.deepEqual(drums!.licenses, ["user-import"]);
});

test("search is deterministic, ranked, filterable and bounded", () => {
  assert.ok(searchSamples("").length > 0);
  const kicks = searchSamples("kick");
  assert.ok(kicks.length >= 3);
  assert.ok(kicks.every((a) => /kick/i.test(a.name) || a.tags.includes("kick")));
  assert.equal(kicks[0].name.includes("Kick"), true);
  assert.ok(searchSamples("", { limit: 5 }).length <= 5);
  const onlyHats = searchSamples("", { type: "hat" });
  assert.ok(onlyHats.length > 0);
  assert.ok(onlyHats.every((a) => a.type === "hat"));
  const originals = searchSamples("", { packId: "cratelab-originals" });
  assert.deepEqual(originals.map((a) => a.id), ["demo-fm9-loop"]);
  assert.equal(searchSamples("", { license: "original" }).length, 1);
  assert.equal(searchSamples("zzzz-not-a-sample").length, 0);
});

test("getSampleInfo and kitLanes resolve catalog entries", () => {
  assert.equal(getSampleInfo("kit:trap-808")?.kitId, "trap-808");
  assert.equal(getSampleInfo("demo-fm9-loop")?.generated, true);
  assert.equal(getSampleInfo("nope"), null);
  const lanes = kitLanes("boombap-mpc");
  assert.equal(lanes.length, 6);
  assert.deepEqual(lanes.map((l) => l.drumLane).sort(), ["hatClosed", "hatOpen", "kick", "perc", "snare", "sub808"]);
  assert.equal(kitLanes("missing").length, 0);
});

test("bundled documentation audio is declared non-redistributable", () => {
  assert.ok(BUNDLED_FILES.length >= 1);
  for (const file of BUNDLED_FILES) {
    assert.ok(file.path);
    assert.ok(file.license);
    assert.ok(file.source);
    assert.equal(file.redistributable, false);
  }
});

test("templates are unique, valid and use only shipping track types", () => {
  const ids = PROJECT_TEMPLATES.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(PROJECT_TEMPLATES.length >= 5);
  for (const template of PROJECT_TEMPLATES) {
    assert.ok(template.bpm >= 40 && template.bpm <= 240);
    assert.ok(template.bars >= 1 && template.bars <= 32);
    assert.ok(template.tracks.length > 0);
    for (const track of template.tracks) {
      assert.ok(["sampler", "drums", "synth"].includes(track.type));
      if (track.drumPreset) assert.ok(["graduation", "dontoliver", "boombap", "empty"].includes(track.drumPreset));
      for (const note of track.synthNotes || []) {
        assert.ok(note.step < template.bars * 16, `${template.id} note inside the arrangement`);
        assert.ok(note.midi >= 0 && note.midi <= 127);
      }
    }
  }
  assert.equal(getTemplate("nope"), null);
  assert.equal(templateSummaries().length, PROJECT_TEMPLATES.length);
});

test("capabilities are explicit and featureUnavailable throws a structured error", () => {
  assert.equal(AGENT_CAPABILITIES.multiSampleClips.available, false);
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
  input.bars = 100;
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
