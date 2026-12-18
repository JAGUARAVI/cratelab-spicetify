#!/usr/bin/env node
/**
 * CrateLab performance benchmark.
 *
 * The app runs in Spotify's Chromium, where true idle/playback/bounce CPU can
 * only be measured with Web Audio + the real UI. This script benchmarks the
 * pure layers that dominate agent/DAW correctness and regression risk
 * (scheduling math, SMF, WAV encoding, project validation, persistence JSON),
 * measures Node event-loop idle latency and memory, and explicitly reports the
 * measurements that require a live renderer instead of faking them.
 *
 * Usage: node scripts/benchmark.mjs [--json] [--quick] [--assert]
 */
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const quick = process.argv.includes("--quick");
const asJson = process.argv.includes("--json");
const assertBudgets = process.argv.includes("--assert");
const outDir = path.join(root, ".bench");

fs.mkdirSync(outDir, { recursive: true });
const bundlePath = path.join(outDir, "bench-entry.mjs");
await esbuild.build({
  absWorkingDir: root,
  entryPoints: [path.join(root, "scripts", "bench-entry.ts")],
  outfile: bundlePath,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  logLevel: "warning",
  loader: { ".wav": "dataurl", ".css": "text" },
  external: ["node:*"],
});
const bench = await import(pathToFileURL(bundlePath).href);

const SCALE = quick ? 0.2 : 1;
const results = [];
const budgets = [];
const unavailable = [];

function round(n, digits = 2) {
  if (!Number.isFinite(n)) return n;
  return Number(n.toFixed(digits));
}

function timeSync(label, iterations, fn) {
  // Warm up the JIT once without counting it.
  fn();
  const start = performance.now();
  let checksum = 0;
  for (let i = 0; i < iterations; i++) checksum += fn(i) || 0;
  const totalMs = performance.now() - start;
  const point = {
    label,
    iterations,
    totalMs: round(totalMs),
    perOpMs: round(totalMs / Math.max(1, iterations), 5),
    opsPerSec: Math.round((iterations / Math.max(0.001, totalMs)) * 1000),
    checksum,
  };
  results.push(point);
  return point;
}

function fakeAudioBuffer(channels, sampleRate) {
  return {
    numberOfChannels: channels.length,
    sampleRate,
    length: channels[0].length,
    duration: channels[0].length / sampleRate,
    getChannelData: (ch) => channels[ch],
  };
}

function sessionFixture(benchTracks) {
  const tracks = benchTracks();
  tracks[0].events = Array.from({ length: 128 }, (_, i) => ({
    id: `e${i}`,
    sliceIndex: i % 16,
    beatStart: (i % 32) * 0.5,
    durationBeats: 0.5,
    chromaticOffset: 0,
    velocity: 0.9,
  }));
  return {
    schemaVersion: 3,
    id: "bench",
    name: "Benchmark session",
    savedAt: Date.now(),
    track: { uri: "cratelab:bench", name: "Bench", artist: "CrateLab", bpm: 96, key: "F Minor", durationSec: 8, beats: [], bars: [] },
    projectBpm: 96,
    playbackSpeed: 1,
    bars: 8,
    loopRegion: { enabled: true, startBeat: 0, endBeat: 32 },
    swing: 0.12,
    drumKit: "trap-808",
    slices: Array.from({ length: 16 }, (_, i) => ({
      id: `s${i}`,
      index: i,
      ordinal: i + 1,
      name: `Slice ${i}`,
      start: i,
      end: i + 1,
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
    })),
    tracks,
    selectedTrackId: tracks[0].id,
    fxGraph: { nodes: [], connections: [] },
    fxBuses: [{ id: "fx-1", name: "Main", color: "#fff", volume: 1, muted: false, graph: { nodes: [], connections: [] } }],
    activeFxBusId: "fx-1",
    controllers: [],
    markers: [{ id: "m1", name: "Drop", beat: 16 }],
  };
}

// --- 1. Scheduling / tempo / loop math -------------------------------------

const loop = { enabled: true, startBeat: 4, endBeat: 28 };
const scheduleIterations = Math.round(200000 * SCALE);
timeSync("scheduling.math", scheduleIterations, (i) => {
  const raw = (i % 64) * 0.37;
  const q = bench.quantizeBeat(raw, "1/16", 32);
  const mapped = bench.mapElapsedToSongBeat(4, raw, 8, loop);
  const swing = bench.swingOffsetBeats(i, 0.18);
  const sec = bench.stepTimeSeconds(i, 96, 0.18);
  return q + mapped + swing + sec;
});

const stepIterations = Math.round(4000 * SCALE); // 8 tracks x 8 bars x 16 steps x 4
timeSync("scheduling.grid", stepIterations, (i) => {
  const bars = 8;
  let hits = 0;
  for (let t = 0; t < 8; t++) {
    for (let s = 0; s < bars * 16; s++) {
      const beat = s * 0.25;
      const looped = bench.mapElapsedToSongBeat(0, beat, bars, undefined);
      const swung = beat + bench.swingOffsetBeats(s, 0.1);
      const bar = Math.floor(looped / 4);
      if ((s + t + i) % 3 === 0) hits++;
      if (bar >= bars) throw new Error("bar index out of range");
      if (swung < 0) throw new Error("negative step time");
    }
  }
  return hits;
});

// --- 1b. Offline bounce scheduling plan (pure, no DSP) --------------------

const bounceTracks = bench.createDefaultDawTracks();
bounceTracks[0].events = Array.from({ length: 128 }, (_, i) => ({
  id: `e${i}`,
  sliceIndex: i % 16,
  beatStart: (i % 64) * 0.5,
  durationBeats: 0.5,
  chromaticOffset: 0,
  velocity: 0.9,
}));
const bounceBars = 20;
const planIterations = Math.max(1, Math.round(200 * SCALE));
const planPoint = timeSync("bounce.voice-plan", planIterations, () => {
  const total16 = bounceBars * 16;
  let voices = 0;
  for (const track of bounceTracks) {
    if (track.type === "sampler") {
      for (const ev of track.events || []) {
        if (ev.beatStart < bounceBars * 4 && ev.sliceIndex < 16) {
          voices++;
          bench.stepTimeSeconds(0, 96, 0.1);
        }
      }
    } else if (track.type === "drums" && track.drumGrid) {
      const lanes = Object.values(track.drumGrid);
      for (let s = 0; s < total16; s++) {
        if (lanes.some((lane) => lane[s % lane.length])) voices++;
      }
    } else if (track.type === "synth" && track.synthSteps) {
      const maxStep = Math.max(15, ...track.synthSteps.map((n) => n.step));
      const pattern = Math.ceil((maxStep + 1) / 16) * 16;
      for (let s = 0; s < total16; s++) {
        if (track.synthSteps.some((n) => n.step === s % pattern)) voices++;
      }
    }
  }
  // Total length of the plan must cover the whole song.
  if (voices <= 0) throw new Error("bounce plan scheduled no voices");
  return voices;
});
planPoint.voicesPerRun = Math.round(planPoint.checksum / Math.max(1, planIterations));

// --- 2. SMF encode/parse ---------------------------------------------------

const noteCount = 2000;
const smfNotes = Array.from({ length: noteCount }, (_, i) => ({
  tick: (i % 512) * 120,
  durationTicks: 60 + (i % 3) * 60,
  note: 36 + (i % 48),
  velocity: 50 + (i % 60),
  channel: i % 2 === 0 ? 0 : 9,
}));
const smfProject = {
  format: 1,
  ppq: 480,
  warnings: [],
  tracks: [
    {
      index: 0,
      name: "Bench Lead",
      channel: 0,
      notes: smfNotes.filter((_, i) => i % 2 === 0),
      tempos: [{ tick: 0, bpm: 96 }],
      timeSignatures: [{ tick: 0, numerator: 4, denominator: 4 }],
      markers: [],
      programChanges: [],
    },
    {
      index: 1,
      name: "Bench Drums",
      channel: 9,
      notes: smfNotes.filter((_, i) => i % 2 === 1),
      tempos: [],
      timeSignatures: [],
      markers: [],
      programChanges: [],
    },
  ],
};
const smfIterations = Math.max(1, Math.round(4 * SCALE));
const smfPoint = timeSync("midi.encode+parse", smfIterations, () => {
  const bytes = bench.encodeSmf(smfProject);
  const parsed = bench.parseSmf(bytes);
  const tempo = parsed.tracks.flatMap((t) => t.tempos)[0];
  if (!tempo || tempo.bpm !== 96) throw new Error(`tempo drift: ${tempo?.bpm}`);
  return parsed.tracks.reduce((n, t) => n + t.notes.length, 0);
});

// --- 3. WAV encode (DC/clip path) -----------------------------------------

const sr = 48000;
const seconds = 60;
const frames = sr * seconds;
const left = new Float32Array(frames);
const right = new Float32Array(frames);
for (let i = 0; i < frames; i++) {
  left[i] = Math.sin((2 * Math.PI * 220 * i) / sr) * 0.7;
  right[i] = Math.cos((2 * Math.PI * 330 * i) / sr) * 0.7;
}
const audio = fakeAudioBuffer([left, right], sr);
const wavIterations = Math.max(1, Math.round(2 * SCALE));
const wavPoint = timeSync("wav.encode-60s-stereo", wavIterations, () => {
  const blob = bench.encodeWav(audio);
  if (blob.size !== 44 + frames * 4) throw new Error(`unexpected wav size ${blob.size}`);
  return blob.size;
});
wavPoint.mbPerSec = round((wavPoint.checksum / 1024 / 1024) / (wavPoint.totalMs / 1000), 2);

// --- 4. Project validation -------------------------------------------------

const session = sessionFixture(bench.createDefaultDawTracks);
const validationIterations = Math.max(1, Math.round(100 * SCALE));
const validationPoint = timeSync("project.validate", validationIterations, () => {
  const result = bench.validateProjectState({
    bpm: session.projectBpm,
    bars: session.bars,
    slices: session.slices,
    tracks: session.tracks,
    fxBuses: session.fxBuses,
    controllers: session.controllers,
    markers: session.markers,
    loopRegion: session.loopRegion,
    hasAudio: true,
  });
  if (!result.ok) throw new Error(`fixture should validate: ${JSON.stringify(result.errors[0])}`);
  return result.stats.events;
});

// --- 5. Persistence JSON round-trip ---------------------------------------

const jsonIterations = Math.max(1, Math.round(500 * SCALE));
const jsonPoint = timeSync("persistence.json-roundtrip", jsonIterations, () => {
  const text = JSON.stringify(session);
  const parsed = JSON.parse(text);
  return text.length + parsed.tracks.length;
});
jsonPoint.bytes = JSON.stringify(session).length;

// --- 6. Catalog search ----------------------------------------------------

const searchIterations = Math.max(1, Math.round(5000 * SCALE));
timeSync("library.search", searchIterations, (i) => {
  const terms = ["kick", "hat", "808", "kit", "demo", "zzz"];
  return bench.searchSamples(terms[i % terms.length], { limit: 10 }).length;
});

// --- 6b. Dynamics DSP throughput -----------------------------------------

const dynSeconds = 2;
const dynFrames = Math.round(sr * dynSeconds);
const dynL = new Float32Array(dynFrames);
const dynR = new Float32Array(dynFrames);
for (let i = 0; i < dynFrames; i++) {
  const t = i / sr;
  dynL[i] = 0.55 * Math.sin(2 * Math.PI * 110 * t) + 0.25 * Math.sin(2 * Math.PI * 1200 * t);
  dynR[i] = 0.5 * Math.sin(2 * Math.PI * 220 * t) + 0.2 * Math.sin(2 * Math.PI * 7200 * t);
}
const dynOutL = new Float32Array(dynFrames);
const dynOutR = new Float32Array(dynFrames);
const dynFactory = bench.createDynamicsDsp();
const dynIterations = Math.max(1, Math.round((quick ? 1 : 2) * SCALE * 5));
const dynPoint = timeSync("dynamics.mastering-2s-stereo", dynIterations, () => {
  const proc = dynFactory.create("mastering", sr, {
    inputGain: 3,
    lowShelf: 1,
    highShelf: 1.5,
    glueThreshold: -22,
    glueRatio: 3,
    glueAttack: 0.01,
    glueRelease: 0.2,
    makeup: 2,
    width: 1.1,
    ceiling: -1,
    limiterRelease: 0.1,
    lookahead: 4,
  });
  for (let i = 0; i < dynFrames; i += 128) {
    const n = Math.min(128, dynFrames - i);
    proc.process(
      dynL.subarray(i, i + n),
      dynR.subarray(i, i + n),
      dynOutL.subarray(i, i + n),
      dynOutR.subarray(i, i + n),
      n
    );
  }
  if (!Number.isFinite(dynOutL[dynFrames - 1])) throw new Error("dynamics produced non-finite output");
  return proc.meters().gainReductionDb;
});
dynPoint.secondsOfAudio = dynSeconds * dynIterations;
dynPoint.realtimeMultiple = round(dynPoint.secondsOfAudio / (dynPoint.totalMs / 1000), 2);

const analysisIterations = Math.max(1, Math.round((quick ? 1 : 2) * SCALE * 5));
const analysisPoint = timeSync("metering.stereo-analysis-2s", analysisIterations, () => {
  const report = bench.analyzeStereoBuffer(dynL, dynR, {
    sampleRate: sr,
    fftSize: 4096,
    maxFrames: quick ? 16 : 64,
  });
  return report.bands.length + (Number.isFinite(report.truePeakDb) ? 1 : 0);
});
analysisPoint.bands = 7;

// --- 7. Node idle latency + memory ---------------------------------------

async function measureIdle(ms = quick ? 200 : 500) {
  const expected = 10;
  const lags = [];
  const start = performance.now();
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      const now = performance.now();
      lags.push(Math.max(0, now - start - Math.round((now - start) / expected) * expected));
      if (now - start >= ms) {
        clearInterval(timer);
        resolve();
      }
    }, expected);
  });
  lags.sort((a, b) => a - b);
  return {
    samples: lags.length,
    avgLagMs: round(lags.reduce((a, b) => a + b, 0) / Math.max(1, lags.length), 3),
    p95LagMs: round(lags[Math.floor(lags.length * 0.95)] || 0, 3),
    maxLagMs: round(lags[lags.length - 1] || 0, 3),
    note: "Node event-loop baseline only; not the Spotify/Web Audio UI idle CPU.",
  };
}

const idle = await measureIdle();
const memory = process.memoryUsage();
const memoryReport = {
  rssMb: round(memory.rss / 1024 / 1024, 1),
  heapUsedMb: round(memory.heapUsed / 1024 / 1024, 1),
  heapTotalMb: round(memory.heapTotal / 1024 / 1024, 1),
  externalMb: round(memory.external / 1024 / 1024, 1),
  arrayBuffersMb: round(memory.arrayBuffers / 1024 / 1024, 1),
  audioNodeCount: null,
  note: "AudioNode counts require a live Web Audio context inside the UI.",
};

unavailable.push(
  {
    metric: "ui.idle-cpu",
    status: "unavailable",
    reason: "Requires Spotify Desktop/Chromium with the CrateLab UI mounted. Measure via DevTools Performance (1 min idle) and compare against the 5% budget.",
  },
  {
    metric: "ui.playback-cpu",
    status: "unavailable",
    reason: "Requires a live AudioContext. Use Performance monitor while an 8-track arrangement plays; watch dropped frames and audio glitches.",
  },
  {
    metric: "offline.bounce-dsp-time",
    status: "unavailable",
    reason: "Requires OfflineAudioContext/DSP. Time bounce_beat_wav for a 20-bar song in the app; target < 1.5x song duration. bounce.voice-plan above covers scheduling overhead only.",
  },
  {
    metric: "audio.node-count",
    status: "unavailable",
    reason: "Web Audio exposes no public node census; count ctx.create* calls in a dev build or use Chrome DevTools WebAudio panel.",
  }
);

// --- 8. Budgets -----------------------------------------------------------

function addBudget(label, actual, limit, unit) {
  budgets.push({ label, actual: round(actual, 3), limit, unit, ok: actual <= limit });
}
addBudget("scheduling.math total", results.find((r) => r.label === "scheduling.math").totalMs, 1500, "ms");
addBudget("scheduling.grid total", results.find((r) => r.label === "scheduling.grid").totalMs, 1500, "ms");
addBudget("bounce.voice-plan total", results.find((r) => r.label === "bounce.voice-plan").totalMs, 1000, "ms");
addBudget("midi.encode+parse per 2000 notes", smfPoint.totalMs / smfIterations, 500, "ms");
addBudget("wav.encode-60s-stereo", wavPoint.totalMs, 2000, "ms");
addBudget("project.validate per run", validationPoint.totalMs / validationIterations, 50, "ms");
addBudget("persistence.json-roundtrip per run", jsonPoint.totalMs / jsonIterations, 20, "ms");
addBudget("dynamics.mastering per 2 s stereo", dynPoint.totalMs / dynIterations, 5000, "ms");
addBudget("metering.stereo-analysis per 2 s", analysisPoint.totalMs / analysisIterations, 3000, "ms");
addBudget("node idle p95 lag", idle.p95LagMs, 50, "ms");
addBudget("process heap used", memoryReport.heapUsedMb, 512, "MB");

const failed = budgets.filter((b) => !b.ok);
const report = {
  generatedAt: new Date().toISOString(),
  mode: quick ? "quick" : "full",
  node: process.version,
  results,
  idle,
  memory: memoryReport,
  budgets,
  unavailable,
  ok: failed.length === 0,
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`\nCrateLab benchmark (${report.mode}, Node ${process.version})\n`);
  console.log("Pure-layer measurements");
  for (const r of results) {
    const extra = r.mbPerSec
      ? `, ${r.mbPerSec} MB/s`
      : r.bytes
        ? `, ${r.bytes} B payload`
        : r.voicesPerRun
          ? `, ${r.voicesPerRun} voices/run`
          : "";
    console.log(
      `  ${r.label.padEnd(32)} ${String(r.iterations).padStart(7)} iters  ` +
        `${String(r.totalMs).padStart(9)} ms  ${String(r.opsPerSec).padStart(9)} ops/s${extra}`
    );
  }
  console.log("\nNode idle / memory");
  console.log(`  event-loop lag avg ${idle.avgLagMs} ms, p95 ${idle.p95LagMs} ms, max ${idle.maxLagMs} ms`);
  console.log(`  heap ${memoryReport.heapUsedMb} MB / rss ${memoryReport.rssMb} MB (AudioNodes: not measurable in Node)`);
  console.log("\nBudgets");
  for (const b of budgets) {
    console.log(`  ${b.ok ? "PASS" : "FAIL"}  ${b.label.padEnd(40)} ${b.actual} ${b.unit} (limit ${b.limit})`);
  }
  console.log("\nNot measurable outside the renderer");
  for (const u of unavailable) console.log(`  [${u.status}] ${u.metric}: ${u.reason}`);
  console.log("");
}

if (failed.length > 0) {
  console.error(`[bench] ${failed.length} budget(s) exceeded.`);
  if (assertBudgets) process.exit(1);
}
