/**
 * Multi-sample clip engine verification harness (Node, no Web Audio runtime).
 *
 * It proves the parts of the engine that decide what you hear:
 *   - two different WAV assets on two sampler tracks render distinct audio,
 *   - the same shared scheduling/envelope code used by live + offline bounce
 *     produces sample-accurate onsets, trims, loops, reverses, fades and gains,
 *   - legacy projects migrate to `legacy-main` without changing their data,
 *   - asset caching/eviction keeps memory bounded.
 *
 * The WAV fixtures are generated on every run (no binary assets committed).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  beatsForAsset,
  clipGainPoints,
  clipsInFlightAt,
  clipsStartingInWindow,
  eventDeltaBeats,
  resolveClipPlay,
} from "../../src/samples/clipScheduler";
import {
  LEGACY_ASSET_ID,
  makeSampleClip,
  sanitizeSampleClip,
  resolveAssetRef,
} from "../../src/samples/clipModel";
import { AudioAssetRegistry, referencedAssetIds } from "../../src/samples/assetRegistry";
import { migrateProjectSession } from "../../src/samples/migration";
import { decodeWav, encodeWavPcm16 } from "./wav";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const FIXTURES = path.join(ROOT, "tests", "fixtures");
const SR = 48000;

let checks = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    checks++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

function sine(freq: number, seconds: number, amplitude = 0.5): Float32Array {
  const frames = Math.round(seconds * SR);
  const data = new Float32Array(frames);
  const fadeFrames = Math.round(SR * 0.005);
  for (let i = 0; i < frames; i++) {
    const edge = Math.min(1, i / fadeFrames, (frames - 1 - i) / fadeFrames);
    data[i] = Math.sin((2 * Math.PI * freq * i) / SR) * amplitude * Math.max(0, edge);
  }
  return data;
}

function reversed(data: Float32Array): Float32Array {
  const out = new Float32Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[data.length - 1 - i];
  return out;
}

function gainAt(points: Array<{ timeSec: number; gain: number }>, t: number): number {
  if (t <= points[0].timeSec) return points[0].gain;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (t <= b.timeSec) {
      const span = Math.max(1e-9, b.timeSec - a.timeSec);
      const f = Math.max(0, Math.min(1, (t - a.timeSec) / span));
      return a.gain + (b.gain - a.gain) * f;
    }
  }
  return points[points.length - 1].gain;
}

interface RenderContext {
  bpm: number;
  playbackSpeed: number;
  sr: number;
  frames: number;
  buffers: Map<string, { pcm: Float32Array; sr: number }>;
}

/**
 * Mirror of the Web Audio graph used by ClipVoice: source offset + playback
 * rate + loop points, envelope from `clipGainPoints`. Output is mono (fixtures
 * are mono) so spectral assertions are simple.
 */
function renderClips(
  clips: Array<ReturnType<typeof makeSampleClip>>,
  ctx: RenderContext
): Float32Array {
  const out = new Float32Array(ctx.frames);
  const spb = 60 / ctx.bpm;
  for (const clip of clips) {
    const asset = ctx.buffers.get(clip.assetId);
    if (!asset) continue;
    const assetDurationSec = asset.pcm.length / asset.sr;
    const play = resolveClipPlay(clip, {
      bpm: ctx.bpm,
      playbackSpeed: ctx.playbackSpeed,
      assetDurationSec,
    });
    if (!play) continue;
    const data = clip.reverse ? reversed(asset.pcm) : asset.pcm;
    const points = clipGainPoints(play);
    const startFrame = Math.round(clip.startBeat * spb * ctx.sr);
    const frames = Math.round(play.durationSec * ctx.sr);
    const rate = play.playbackRate;
    let pos = play.readOffsetSec * asset.sr;
    const loopStart = play.loopStartSec * asset.sr;
    const loopEnd = play.loopEndSec * asset.sr;
    for (let i = 0; i < frames; i++) {
      const target = startFrame + i;
      if (target < 0) continue;
      if (target >= out.length) break;
      if (play.loop && loopEnd - loopStart > 1) {
        while (pos >= loopEnd) pos -= loopEnd - loopStart;
        if (pos < loopStart) pos = loopStart;
      }
      if (pos >= data.length) break;
      const i0 = Math.max(0, Math.floor(pos));
      const i1 = Math.min(data.length - 1, i0 + 1);
      const frac = pos - i0;
      const sample = data[i0] * (1 - frac) + data[i1] * frac;
      out[target] += sample * gainAt(points, i / ctx.sr);
      pos += rate;
    }
  }
  return out;
}

function goertzelPower(samples: Float32Array, freq: number, sr: number): number {
  const n = samples.length;
  if (n === 0) return 0;
  const k = Math.round((n * freq) / sr) % n;
  const w = (2 * Math.PI * k) / n;
  const coeff = 2 * Math.cos(w);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    s0 = samples[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

function peak(samples: Float32Array): number {
  let p = 0;
  for (const v of samples) p = Math.max(p, Math.abs(v));
  return p;
}

function rms(samples: Float32Array, start = 0, end = samples.length): number {
  let sum = 0;
  let n = 0;
  for (let i = Math.max(0, start); i < Math.min(samples.length, end); i++) {
    sum += samples[i] * samples[i];
    n++;
  }
  return n > 0 ? Math.sqrt(sum / n) : 0;
}

function firstAudibleFrame(samples: Float32Array, threshold = 1e-4): number {
  for (let i = 0; i < samples.length; i++) if (Math.abs(samples[i]) > threshold) return i;
  return -1;
}

function correlation(a: Float32Array, b: Float32Array, start: number, length: number): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < length; i++) {
    const x = a[start + i] || 0;
    const y = b[start + i] || 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return dot / Math.sqrt(na * nb || 1);
}

function main() {
  fs.mkdirSync(FIXTURES, { recursive: true });
  const wav220 = encodeWavPcm16([sine(220, 1.0)], SR);
  const wav660 = encodeWavPcm16([sine(660, 1.0)], SR);
  const p220 = path.join(FIXTURES, "multisample-220hz.wav");
  const p660 = path.join(FIXTURES, "multisample-660hz.wav");
  fs.writeFileSync(p220, wav220);
  fs.writeFileSync(p660, wav660);
  console.log(
    `Generated fixtures: ${path.relative(ROOT, p220)} (${wav220.length} B), ` +
      `${path.relative(ROOT, p660)} (${wav660.length} B)`
  );

  const a220 = decodeWav(fs.readFileSync(p220));
  const a660 = decodeWav(fs.readFileSync(p660));
  assert.equal(a220.sampleRate, SR);
  assert.equal(a220.length, SR);

  const buffers = new Map([
    ["asset-220", { pcm: a220.channels[0], sr: SR }],
    ["asset-660", { pcm: a660.channels[0], sr: SR }],
  ]);

  console.log("\n[1] Two sampler tracks / two independent assets");
  const bpm = 120;
  const totalBeats = 16;
  const render: RenderContext = {
    bpm,
    playbackSpeed: 1,
    sr: SR,
    frames: Math.ceil((totalBeats * 60) / bpm * SR + SR * 0.5),
    buffers,
  };

  const clipA = makeSampleClip({
    id: "clip-a",
    trackId: "trk-a",
    assetId: "asset-220",
    startBeat: 0,
    endBeat: 2,
    offsetSec: 0,
    gain: 1,
  });
  const clipB = makeSampleClip({
    id: "clip-b",
    trackId: "trk-b",
    assetId: "asset-660",
    startBeat: 0,
    endBeat: 2,
    offsetSec: 0,
    gain: 1,
  });

  const stemA = renderClips([clipA], render);
  const stemB = renderClips([clipB], render);
  const mix = renderClips([clipA, clipB], render);

  check("track A stem is 220 Hz (energy at 660 is negligible)", () => {
    const p220 = goertzelPower(stemA, 220, SR);
    const p660 = goertzelPower(stemA, 660, SR);
    assert.ok(p220 > 1e6, `220 power too low: ${p220}`);
    assert.ok(p220 / Math.max(1, p660) > 100, `ratio ${p220 / Math.max(1, p660)}`);
  });
  check("track B stem is 660 Hz (energy at 220 is negligible)", () => {
    const p660 = goertzelPower(stemB, 660, SR);
    const p220 = goertzelPower(stemB, 220, SR);
    assert.ok(p660 > 1e6, `660 power too low: ${p660}`);
    assert.ok(p660 / Math.max(1, p220) > 100, `ratio ${p660 / Math.max(1, p220)}`);
  });
  check("bounce mix contains both tracks simultaneously", () => {
    assert.ok(goertzelPower(mix, 220, SR) > 1e6);
    assert.ok(goertzelPower(mix, 660, SR) > 1e6);
    assert.ok(correlation(stemA, stemB, 0, SR) < 0.2, "stems should be distinct audio");
    assert.ok(peak(mix) > peak(stemA) * 0.99);
  });
  check("clip tail stops at its trimmed end (no bleed after 2 beats)", () => {
    const endFrame = Math.round(2 * 0.5 * SR);
    assert.ok(peak(stemA.subarray(endFrame + Math.round(0.01 * SR))) < 1e-3);
  });

  console.log("\n[2] Sample-accurate scheduling and trims");
  check("onset lands exactly on the scheduled beat frame", () => {
    const late = makeSampleClip({
      id: "clip-late",
      trackId: "trk-a",
      assetId: "asset-220",
      startBeat: 2.25,
      endBeat: 2.75,
      offsetSec: 0,
      gain: 1,
    });
    const out = renderClips([late], render);
    const expected = Math.round(2.25 * 0.5 * SR);
    // Nothing may sound before the scheduled frame; the first positive sample
    // follows within one cycle of the fixture (zero-crossing at t=0).
    assert.equal(peak(out.subarray(0, expected)), 0);
    const onset = firstAudibleFrame(out, 1e-4);
    assert.ok(onset >= expected && onset < expected + SR / 220, `onset ${onset} vs ${expected}`);
    assert.ok(rms(out, expected, expected + 480) > 0.01);
  });
  check("trim offset reads from inside the asset", () => {
    const trimmed = makeSampleClip({
      id: "clip-trim",
      trackId: "trk-a",
      assetId: "asset-220",
      startBeat: 0,
      endBeat: 1,
      offsetSec: 0.25,
      gain: 1,
    });
    const out = renderClips([trimmed], render);
    const start = Math.round(0.01 * SR);
    const len = Math.round(0.1 * SR);
    const corr = correlation(out, a220.channels[0], start, len);
    assert.ok(corr > 0.98, `correlation ${corr}`);
  });
  check("reverse clip plays the mirrored source", () => {
    const rev = makeSampleClip({
      id: "clip-rev",
      trackId: "trk-a",
      assetId: "asset-220",
      startBeat: 0,
      endBeat: 1,
      offsetSec: 0,
      gain: 1,
      reverse: true,
    });
    const out = renderClips([rev], render);
    const start = Math.round(0.01 * SR);
    const len = Math.round(0.1 * SR);
    assert.ok(correlation(out, reversed(a220.channels[0]), start, len) > 0.98);
  });
  check("loop clip keeps sounding past the asset length", () => {
    const looped = makeSampleClip({
      id: "clip-loop",
      trackId: "trk-a",
      assetId: "asset-220",
      startBeat: 0,
      endBeat: 8,
      offsetSec: 0,
      gain: 1,
      loop: true,
    });
    const out = renderClips([looped], render);
    const window = out.subarray(Math.round(1.25 * SR), Math.round(1.45 * SR));
    assert.ok(rms(window) > 0.15, `loop tail rms ${rms(window)}`);
    assert.ok(goertzelPower(out.subarray(0, SR), 220, SR) > 1e6);
  });
  check("fades shape the head and tail without touching the middle", () => {
    const faded = makeSampleClip({
      id: "clip-fade",
      trackId: "trk-a",
      assetId: "asset-220",
      startBeat: 0,
      endBeat: 2,
      offsetSec: 0,
      gain: 1,
      fadeInSec: 0.25,
      fadeOutSec: 0.25,
    });
    const out = renderClips([faded], render);
    const head = rms(out, 0, Math.round(0.01 * SR));
    const mid = rms(out, Math.round(0.5 * SR), Math.round(0.7 * SR));
    const tail = rms(out, Math.round(0.99 * SR), Math.round(1.0 * SR));
    assert.ok(head < mid * 0.2, `head ${head} mid ${mid}`);
    assert.ok(tail < mid * 0.2, `tail ${tail} mid ${mid}`);
    const pts = clipGainPoints(
      resolveClipPlay(faded, { bpm, assetDurationSec: 1 })!
    );
    assert.ok(pts[0].gain < 0.01);
    assert.ok(pts[pts.length - 1].gain < 0.01);
    for (let i = 1; i < pts.length; i++) {
      assert.ok(pts[i].timeSec >= pts[i - 1].timeSec);
    }
  });
  check("clip gain scales amplitude proportionally", () => {
    const half = makeSampleClip({
      id: "clip-half",
      trackId: "trk-a",
      assetId: "asset-220",
      startBeat: 0,
      endBeat: 2,
      offsetSec: 0,
      gain: 0.5,
    });
    const out = renderClips([half], render);
    const mid = rms(out, Math.round(0.4 * SR), Math.round(0.6 * SR));
    const ref = rms(stemA, Math.round(0.4 * SR), Math.round(0.6 * SR));
    assert.ok(Math.abs(mid / ref - 0.5) < 0.02, `ratio ${mid / ref}`);
  });
  check("missing asset is silent instead of substituting another sample", () => {
    const ghost = makeSampleClip({
      id: "clip-ghost",
      trackId: "trk-a",
      assetId: "asset-does-not-exist",
      startBeat: 0,
      endBeat: 2,
      offsetSec: 0,
      gain: 1,
    });
    const out = renderClips([ghost], render);
    assert.equal(peak(out), 0);
    assert.equal(resolveClipPlay(ghost, { bpm, assetDurationSec: 0 }), null);
  });
  check("same asset on two tracks uses one buffer but independent voices", () => {
    const twin = makeSampleClip({
      id: "clip-a-twin",
      trackId: "trk-c",
      assetId: "asset-220",
      startBeat: 0,
      endBeat: 2,
      offsetSec: 0,
      gain: 1,
    });
    const doubled = renderClips([clipA, twin], render);
    const mid = rms(doubled, Math.round(0.4 * SR), Math.round(0.6 * SR));
    const single = rms(stemA, Math.round(0.4 * SR), Math.round(0.6 * SR));
    assert.ok(Math.abs(mid / single - 2) < 0.05, `ratio ${mid / single}`);
  });
  check("seek into a clip resumes with the correct source offset", () => {
    const play = resolveClipPlay(clipA, {
      bpm,
      assetDurationSec: 1,
      atBeat: 1,
    });
    assert.ok(play);
    assert.ok(Math.abs(play!.skippedSec - 0.5) < 1e-6);
    assert.ok(Math.abs(play!.readOffsetSec - 0.5) < 1e-6);
    assert.ok(Math.abs(play!.durationSec - 0.5) < 1e-6);
  });

  console.log("\n[3] Scheduler window math (live lookahead / loop brace)");
  check("eventDeltaBeats handles normal, out-of-window and loop-wrap cases", () => {
    assert.equal(eventDeltaBeats(2, 1, 1.1, 0.1, 0, 16), null);
    assert.ok(Math.abs((eventDeltaBeats(1.05, 1, 1.1, 0.1, 0, 16) || 0) - 0.05) < 1e-9);
    assert.ok(Math.abs((eventDeltaBeats(0.02, 3.95, 0.05, 0.1, 0, 4) || 0) - 0.07) < 1e-9);
    assert.ok(Math.abs((eventDeltaBeats(3.98, 3.95, 0.05, 0.1, 0, 4) || 0) - 0.03) < 1e-9);
  });
  check("clipsStartingInWindow includes wrapped loop-start clips in time order", () => {
    const clips = [
      makeSampleClip({ id: "late", trackId: "t", assetId: "a", startBeat: 3.98, endBeat: 4.5 }),
      makeSampleClip({ id: "wrapped", trackId: "t", assetId: "a", startBeat: 0.02, endBeat: 0.5 }),
      makeSampleClip({ id: "outside", trackId: "t", assetId: "a", startBeat: 2, endBeat: 2.5 }),
    ];
    const found = clipsStartingInWindow(clips, 3.95, 0.05, 0.1, 0, 4);
    assert.deepEqual(
      found.map((f) => f.clip.id),
      ["late", "wrapped"]
    );
  });
  check("clipsInFlightAt finds only clips under the playhead", () => {
    assert.deepEqual(clipsInFlightAt([clipA], 0).map((c) => c.id), []);
    assert.deepEqual(clipsInFlightAt([clipA], 1).map((c) => c.id), ["clip-a"]);
    assert.deepEqual(clipsInFlightAt([clipA], 2).map((c) => c.id), []);
  });
  check("beatsForAsset maps seconds to tempo-relative beats", () => {
    assert.ok(Math.abs(beatsForAsset(2, 120) - 4) < 1e-9);
    assert.ok(Math.abs(beatsForAsset(1, 120, 2) - 1) < 1e-9);
  });

  console.log("\n[4] Clip model validation");
  check("makeSampleClip clamps gain/fades and enforces a minimum length", () => {
    const c = makeSampleClip({
      trackId: "t",
      assetId: "a",
      startBeat: 4,
      endBeat: 4,
      gain: 9,
      fadeInSec: -3,
      fadeOutSec: 999,
    });
    assert.equal(c.gain, 2);
    assert.equal(c.fadeInSec, 0);
    assert.ok(c.endBeat > c.startBeat);
  });
  check("sanitizeSampleClip rejects unusable data and keeps valid clips", () => {
    assert.equal(sanitizeSampleClip(null), null);
    assert.equal(sanitizeSampleClip({ assetId: "", trackId: "t" }), null);
    assert.equal(sanitizeSampleClip({ assetId: "a" }), null);
    const ok = sanitizeSampleClip({ assetId: "a", trackId: " t " });
    assert.ok(ok && ok.assetId === "a");
  });
  check("resolveAssetRef falls back to track asset then legacy-main", () => {
    const has = (id: string) => id === "track-a" || id === "legacy-main";
    assert.equal(resolveAssetRef("missing", "track-a", has), "track-a");
    assert.equal(resolveAssetRef("missing", undefined, has), "legacy-main");
    assert.equal(resolveAssetRef("track-a", undefined, has), "track-a");
  });

  console.log("\n[5] Legacy project migration");
  const legacyEvents = [{ id: "ev1", sliceIndex: 0, beatStart: 0, durationBeats: 1, chromaticOffset: 0, velocity: 1 }];
  const legacy = {
    schemaVersion: 3,
    savedAt: 1000,
    track: { uri: "spotify:track:1", name: "Legacy Song" },
    audioWav: new ArrayBuffer(100),
    slices: [{ id: "s0", index: 0 }],
    tracks: [
      { id: "trk-sampler-1", type: "sampler", events: legacyEvents, volume: 1 },
      { id: "trk-drums-1", type: "drums", drumGrid: { kick: [true] } },
    ],
    controllers: [],
  };
  const migrated = migrateProjectSession(legacy);
  check("v3 project migrates to the current schema with a legacy-main asset", () => {
    assert.equal(migrated.session.schemaVersion, 5);
    assert.ok(migrated.legacyAudio);
    assert.deepEqual(
      migrated.assets.map((a) => a.assetId),
      [LEGACY_ASSET_ID]
    );
    assert.equal(migrated.assets[0].kind, "legacy");
  });
  check("v3 sampler events survive unchanged (no clips added)", () => {
    const tracks = migrated.session.tracks as any[];
    assert.deepEqual(tracks[0].events, legacyEvents);
    assert.equal(tracks[0].clips, undefined);
    assert.equal(tracks[0].assetId, undefined);
    assert.deepEqual(tracks[1], legacy.tracks[1]);
  });

  const modern = {
    schemaVersion: 4,
    assets: [],
    tracks: [
      {
        id: "t1",
        type: "sampler",
        assetId: "asset-a",
        clips: [
          { assetId: "asset-b", trackId: "t1", startBeat: 0, endBeat: 2, gain: 1 },
          { startBeat: 1 },
        ],
      },
      {
        id: "t2",
        type: "sampler",
        clips: [{ assetId: "asset-c", trackId: "t2", startBeat: 4, endBeat: 6 }],
      },
    ],
  };
  const modernMigrated = migrateProjectSession(modern);
  check("v4 project keeps valid clips and drops only unusable ones", () => {
    const tracks = modernMigrated.session.tracks as any[];
    assert.equal(tracks[0].clips.length, 1);
    assert.equal(tracks[0].clips[0].assetId, "asset-b");
    assert.equal(tracks[1].clips.length, 1);
    assert.ok(modernMigrated.notes.some((n) => n.includes("unusable")));
    const ids = modernMigrated.assets.map((a) => a.assetId).sort();
    assert.deepEqual(ids, ["asset-a", "asset-b", "asset-c"]);
  });
  check("migration is idempotent", () => {
    const again = migrateProjectSession(modernMigrated.session);
    const tracks = again.session.tracks as any[];
    assert.equal(tracks[0].clips.length, 1);
    assert.equal(again.assets.length, 3);
  });

  console.log("\n[6] Asset registry memory management");
  const fakeBuffer = (frames: number) =>
    ({
      length: frames,
      numberOfChannels: 1,
      sampleRate: SR,
      duration: frames / SR,
      getChannelData: () => {
        const data = new Float32Array(frames);
        data.fill(0.25);
        return data;
      },
    }) as unknown as AudioBuffer;

  const registry = new AudioAssetRegistry(2400); // 600 float frames
  registry.registerBuffer({ assetId: LEGACY_ASSET_ID, name: "Main" }, fakeBuffer(100));
  for (const id of ["a", "b", "c", "d", "e"]) {
    registry.registerBuffer({ assetId: id, name: id.toUpperCase() }, fakeBuffer(200));
  }
  check("budget evicts least-recently-used buffers but protects legacy-main", () => {
    assert.ok(registry.memoryBytes() <= 2400, `memory ${registry.memoryBytes()}`);
    assert.ok(registry.hasAudio(LEGACY_ASSET_ID));
    assert.ok(registry.cachedBufferCount() < 6);
  });
  check("pinned arrangement assets are never LRU-evicted", () => {
    const reg = new AudioAssetRegistry(1600); // 400 float frames
    reg.registerBuffer({ assetId: LEGACY_ASSET_ID, name: "Main" }, fakeBuffer(100));
    reg.registerBuffer({ assetId: "used-a", name: "Used A" }, fakeBuffer(200));
    // The app pins assets as soon as a track/clip references them.
    reg.setPinnedAssets(["used-a"]);
    reg.registerBuffer({ assetId: "used-b", name: "Used B" }, fakeBuffer(200));
    reg.setPinnedAssets(["used-a", "used-b"]);
    for (let i = 0; i < 6; i++) {
      reg.registerBuffer({ assetId: `scratch-${i}`, name: `Scratch ${i}` }, fakeBuffer(200));
    }
    assert.ok(reg.hasAudio("used-a"));
    assert.ok(reg.hasAudio("used-b"));
    assert.ok(reg.hasAudio(LEGACY_ASSET_ID));
    assert.ok(reg.isPinned("used-a"));
    assert.ok(!reg.hasAudio("scratch-0"), "unreferenced early scratch buffer should be evicted");
    // legacy + two pinned assets + the most recently registered scratch buffer
    assert.ok(reg.cachedBufferCount() <= 4, `cached ${reg.cachedBufferCount()}`);
  });
  check("metadata survives buffer eviction and releaseBuffers", () => {
    assert.equal(registry.get("a")?.name, "A");
    registry.releaseBuffers(["b"]);
    assert.ok(registry.hasAudio(LEGACY_ASSET_ID));
    assert.ok(!registry.hasAudio("a"));
    assert.equal(registry.get("a")?.name, "A");
  });
  check("waveform peaks are cached per asset", () => {
    const peaks = registry.getPeaks(LEGACY_ASSET_ID, 8);
    assert.equal(peaks.length, 8);
    assert.ok(peaks.every((p) => p >= 0 && p <= 1));
    assert.equal(registry.getPeaks(LEGACY_ASSET_ID, 8), peaks);
  });
  check("re-registering a buffer preserves richer metadata", () => {
    const reg = new AudioAssetRegistry();
    const buf = fakeBuffer(64);
    const first = reg.registerBuffer(
      { assetId: "meta", name: "Meta", license: "CC0-1.0", sourceUrl: "https://example.test/meta" },
      buf
    );
    const second = reg.registerBuffer({ assetId: "meta", name: "Meta Renamed" }, buf);
    assert.equal(second.name, "Meta Renamed");
    assert.equal(second.license, "CC0-1.0");
    assert.equal(second.sourceUrl, "https://example.test/meta");
    assert.equal(second.createdAt, first.createdAt);
  });
  check("referencedAssetIds always includes legacy-main + track/clip assets", () => {
    const ids = referencedAssetIds([
      { assetId: "x", clips: [{ assetId: "y" }] },
      { clips: [{ assetId: "z" }] },
    ]);
    assert.deepEqual(Array.from(ids).sort(), [LEGACY_ASSET_ID, "x", "y", "z"].sort());
  });

  console.log(`\nAll ${checks} checks passed.`);
}

try {
  main();
} catch (err) {
  console.error("\nMULTI-SAMPLE HARNESS FAILED");
  console.error(err);
  process.exit(1);
}
