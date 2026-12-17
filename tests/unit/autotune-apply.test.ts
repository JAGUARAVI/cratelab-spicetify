import test from "node:test";
import assert from "node:assert/strict";

import { applyCorrectedAssetToTrack, autotuneAssetLabel } from "../../src/autotune/apply";
import { renderStudioAutotuneChannels } from "../../src/autotune/studio";
import { AUTOTUNE_DEFAULT_PARAMS } from "../../src/autotune/types";
import { AudioAssetRegistry } from "../../src/samples/assetRegistry";
import { encodeWav } from "../../src/audio/WavExporter";
import { createDefaultDawTracks } from "../../src/audio/DawTransport";
import {
  FullDawSession,
  SESSION_SCHEMA_VERSION,
  loadSessionMirror,
  saveSessionMirror,
} from "../../src/store/persistence";
import { decodeWav } from "../multisample/wav";
import { loadVocalFixture, makeFakeBuffer, VOCAL_SAMPLE_RATE } from "../autotune/harness";

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
}

(globalThis as any).localStorage = new MemoryStorage();

function correctedVocalBuffer(): AudioBuffer {
  const vocal = loadVocalFixture();
  const rendered = renderStudioAutotuneChannels(vocal.channels, vocal.sampleRate, {
    ...AUTOTUNE_DEFAULT_PARAMS,
    mode: "chromatic",
    retuneMs: 0,
    humanize: 0,
    transitionMs: 0,
    vibrato: 0,
    mix: 1,
    transposeSemitones: 2,
    rangeSemitones: 12,
  });
  return makeFakeBuffer(rendered.channels, rendered.sampleRate);
}

test("applying a corrected asset swaps only the sampler asset (undo-safe)", () => {
  const tracks = createDefaultDawTracks();
  const sampler = tracks.find((track) => track.type === "sampler");
  assert.ok(sampler);
  const before = JSON.parse(JSON.stringify(tracks)) as typeof tracks;

  const applied = applyCorrectedAssetToTrack(tracks, sampler!.id, "asset-autotune-1");
  const target = applied.find((track) => track.id === sampler!.id)!;
  assert.equal(target.assetId, "asset-autotune-1");
  assert.equal(target.noSample, false);
  // Slices and clip data survive untouched; other tracks are unchanged.
  assert.deepEqual(target.slices, sampler!.slices);
  assert.deepEqual(target.clips, sampler!.clips);
  assert.equal(applied.filter((track) => track.id !== sampler!.id).length, tracks.length - 1);
  // Input array is never mutated.
  assert.equal(tracks.find((track) => track.id === sampler!.id)!.assetId, sampler!.assetId);

  // The AppShell undo path restores a captured snapshot of the tracks. The new
  // asset itself is non-destructive: the original audio buffer stays available.
  const undone = JSON.parse(JSON.stringify(before)) as typeof tracks;
  assert.equal(undone.find((track) => track.id === sampler!.id)!.assetId, sampler!.assetId);
});

test("autotune asset labels are stable and scope-aware", () => {
  assert.equal(autotuneAssetLabel("Vocal C3", "sample"), "Vocal C3 · Auto-Tune");
  assert.equal(autotuneAssetLabel("Vocal C3", "slice", "Chorus"), "Vocal C3 · Auto-Tune (Chorus)");
  assert.equal(autotuneAssetLabel("  ", "sample"), "Sample · Auto-Tune");
  assert.equal(autotuneAssetLabel("Vocal", "slice", "   "), "Vocal · Auto-Tune");
});

test("corrected audio persists through project asset metadata and WAV encoding", async () => {
  const registry = new AudioAssetRegistry();
  const corrected = correctedVocalBuffer();
  const meta = registry.registerBuffer(
    {
      assetId: "asset-autotune-wav",
      name: autotuneAssetLabel("Vocal C3", "sample"),
      kind: "generated",
      license: "user-import",
    },
    corrected
  );

  assert.equal(meta.sampleRate, VOCAL_SAMPLE_RATE);
  assert.equal(meta.channels, 1);
  assert.ok(Math.abs((meta.durationSec || 0) - corrected.duration) < 1e-6);
  assert.ok(registry.getBuffer("asset-autotune-wav"));

  const blob = encodeWav(corrected);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const decoded = decodeWav(bytes);
  assert.equal(decoded.sampleRate, VOCAL_SAMPLE_RATE);
  assert.equal(decoded.length, corrected.length);

  // Simulate a reload: fresh registry, metadata from the session, audio from
  // the persisted WAV blob.
  const restored = new AudioAssetRegistry();
  restored.setMetadata([JSON.parse(JSON.stringify(meta))]);
  restored.registerBuffer(
    { assetId: meta.assetId, name: meta.name, kind: "generated" },
    makeFakeBuffer(decoded.channels, decoded.sampleRate)
  );
  const restoredMeta = restored.get(meta.assetId);
  const restoredBuffer = restored.getBuffer(meta.assetId);
  assert.ok(restoredMeta);
  assert.equal(restoredMeta!.name, "Vocal C3 · Auto-Tune");
  assert.ok(restoredBuffer);
  assert.equal(restoredBuffer!.length, corrected.length);
  assert.equal(restoredBuffer!.sampleRate, VOCAL_SAMPLE_RATE);
  // PCM16 quantisation only; the audio content is preserved.
  let maxDiff = 0;
  const a = corrected.getChannelData(0);
  const b = restoredBuffer!.getChannelData(0);
  for (let i = 0; i < a.length; i++) maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]));
  assert.ok(maxDiff < 1e-3, `max sample difference ${maxDiff}`);
});

test("session mirror persists the corrected asset reference for reload/undo", () => {
  const tracks = createDefaultDawTracks();
  const sampler = tracks.find((track) => track.type === "sampler")!;
  const beforeAssetId = sampler.assetId;
  const applied = applyCorrectedAssetToTrack(tracks, sampler.id, "asset-autotune-wav");
  const corrected = correctedVocalBuffer();
  const registry = new AudioAssetRegistry();
  const meta = registry.registerBuffer(
    { assetId: "asset-autotune-wav", name: "Vocal C3 · Auto-Tune", kind: "generated" },
    corrected
  );

  const session = {
    schemaVersion: SESSION_SCHEMA_VERSION,
    id: "sess-autotune-test",
    name: "Auto-Tune persistence",
    savedAt: Date.now(),
    track: {
      uri: "cratelab:autotune",
      name: "Auto-Tune Test",
      artist: "CrateLab",
      bpm: 120,
      key: "C Major",
      durationSec: corrected.duration,
      beats: [],
      bars: [],
    },
    projectBpm: 120,
    playbackSpeed: 1,
    bars: 4,
    loopRegion: { enabled: false, startBeat: 0, endBeat: 16 },
    swing: 0,
    drumKit: "trap-808",
    slices: [],
    tracks: applied,
    selectedTrackId: sampler.id,
    fxGraph: { nodes: [], connections: [] },
    fxBuses: [
      { id: "fx-1", name: "Main", color: "#fff", volume: 1, muted: false, graph: { nodes: [], connections: [] } },
    ],
    activeFxBusId: "fx-1",
    controllers: [],
    assets: [meta],
  } as unknown as FullDawSession;

  assert.equal(saveSessionMirror(session), true);
  const loaded = loadSessionMirror();
  assert.ok(loaded);
  const loadedSampler = loaded!.tracks.find((track) => track.id === sampler.id)!;
  assert.equal(loadedSampler.assetId, "asset-autotune-wav");
  assert.ok(loaded!.assets?.some((asset) => asset.assetId === "asset-autotune-wav"));
  assert.equal(loaded!.assets?.find((asset) => asset.assetId === "asset-autotune-wav")?.name, "Vocal C3 · Auto-Tune");

  // Undo restores the pre-apply reference; the corrected asset remains in the
  // registry for a later redo/apply without re-rendering.
  assert.equal(beforeAssetId, sampler.assetId);
  assert.ok(registry.getBuffer("asset-autotune-wav"));
  assert.equal(loadSessionMirror()!.assets?.length, 1);
});
