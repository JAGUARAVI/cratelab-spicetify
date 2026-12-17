/**
 * F0 detector benchmark: SwiftF0 ONNX vs the shipping YIN detector.
 *
 * Run:
 *   node research/neural-autotune/run-ts.mjs scripts/bench-f0.ts
 *
 * Outputs `research/neural-autotune/results/f0.json`.
 */

import * as ort from "onnxruntime-node";
import fs from "node:fs";
import path from "node:path";
import { decodeWav } from "../../../tests/multisample/wav";
import { loadSwiftF0, detectPitchSwiftF0 } from "../../../src/autotune/neural/swiftf0";
import { detectPitchYinFrames } from "../../../src/autotune/neural/yinFallback";
import { evaluateAgainstNotes, evaluateF0, evaluateNoteRegions, F0Metrics, F0Point } from "../../../src/autotune/neural/metrics";

const root = process.cwd();
const research = path.join(root, "research", "neural-autotune");
const modelPath = path.join(research, "models", "swiftf0-model.onnx");
if (!fs.existsSync(modelPath)) {
  console.error("SwiftF0 model missing. Run: node research/neural-autotune/fetch-models.mjs");
  process.exit(2);
}

const rssBefore = process.memoryUsage().rss;
const modelBytes = fs.readFileSync(modelPath);
const loadStart = performance.now();
const session = await loadSwiftF0({
  ort: ort as never,
  model: modelBytes,
  executionProviders: ["cpu"],
});
const coldModelLoadMs = performance.now() - loadStart;

interface CaseResult {
  name: string;
  kind: "controlled" | "owned" | "public-domain";
  durationSec: number;
  sampleRate: number;
  neural: {
    frames: number;
    voiced: number;
    analysisMs: number;
    rtf: number;
    cpuRatio: number;
    metrics: F0Metrics | null;
    stable: (F0Metrics & { stableFrames: number }) | null;
    region: (F0Metrics & { noteFrames: number }) | null;
    notes: number;
  };
  yin: {
    frames: number;
    voiced: number;
    analysisMs: number;
    rtf: number;
    cpuRatio: number;
    metrics: F0Metrics | null;
    stable: (F0Metrics & { stableFrames: number }) | null;
    region: (F0Metrics & { noteFrames: number }) | null;
    notes: number;
  };
  agreement: F0Metrics;
  notes: Array<{ startSec: number; endSec: number; midi: number }>;
  note?: string;
}

function cpuRatio(startUsage: NodeJS.CpuUsage, wallMs: number): number {
  const usage = process.cpuUsage(startUsage);
  return (usage.user + usage.system) / 1000 / Math.max(1e-6, wallMs);
}

function loadWavFile(file: string) {
  const decoded = decodeWav(fs.readFileSync(file));
  return { channels: decoded.channels, sampleRate: decoded.sampleRate };
}

function harmonicSignal(
  frequency: number,
  seconds: number,
  sampleRate: number,
  vibratoCents = 25,
  harmonicCount = 10,
  amplitude = 0.25
) {
  const length = Math.round(seconds * sampleRate);
  const audio = new Float32Array(length);
  const reference: F0Point[] = [];
  const hop = 0.016;
  const frames = Math.floor(seconds / hop);
  let phase = 0;
  for (let i = 0; i < length; i++) {
    const time = i / sampleRate;
    const cents = vibratoCents * Math.sin(2 * Math.PI * 5.5 * time);
    const f0 = frequency * Math.pow(2, cents / 1200);
    phase += (2 * Math.PI * f0) / sampleRate;
    let value = 0;
    for (let h = 1; h <= harmonicCount; h++) value += Math.sin(phase * h) / h;
    audio[i] = value * amplitude * Math.min(1, time / 0.01);
  }
  for (let frame = 0; frame < frames; frame++) {
    const time = frame * hop;
    const cents = vibratoCents * Math.sin(2 * Math.PI * 5.5 * time);
    reference.push({ timeSec: time, midi: 69 + 12 * Math.log2((frequency * Math.pow(2, cents / 1200)) / 440), voiced: true });
  }
  return { audio, reference };
}

function noisySignal(audio: Float32Array, snrDb: number) {
  let energy = 0;
  for (let i = 0; i < audio.length; i++) energy += audio[i] * audio[i];
  const signalPower = energy / Math.max(1, audio.length);
  const noisePower = signalPower / Math.pow(10, snrDb / 10);
  const out = new Float32Array(audio.length);
  // Deterministic LCG noise: repeatable across runs.
  let state = 0x12345678;
  for (let i = 0; i < audio.length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const noise = (state / 0xffffffff) * 2 - 1;
    out[i] = audio[i] + noise * Math.sqrt(noisePower);
  }
  return out;
}

async function runCase(
  name: string,
  kind: CaseResult["kind"],
  channels: Float32Array[],
  sampleRate: number,
  reference: F0Point[] | null,
  annotations: Array<{ startSec: number; endSec: number; midi: number }>,
  note?: string
): Promise<CaseResult> {
  const duration = channels[0].length / sampleRate;
  const neuralStart = process.cpuUsage();
  const neuralWall = performance.now();
  const neural = await detectPitchSwiftF0(session, channels, sampleRate);
  const neuralWallMs = performance.now() - neuralWall;
  const neuralCpu = cpuRatio(neuralStart, neuralWallMs);

  const yinStart = process.cpuUsage();
  const yinWall = performance.now();
  const yin = detectPitchYinFrames(channels, sampleRate);
  const yinWallMs = performance.now() - yinWall;
  const yinCpu = cpuRatio(yinStart, yinWallMs);

  const neuralMetrics = reference ? evaluateF0(reference, neural) : null;
  const yinMetrics = reference ? evaluateF0(reference, yin) : null;
  const neuralStable = annotations.length ? evaluateAgainstNotes(neural, annotations) : null;
  const yinStable = annotations.length ? evaluateAgainstNotes(yin, annotations) : null;
  const neuralRegion = annotations.length ? evaluateNoteRegions(neural, annotations) : null;
  const yinRegion = annotations.length ? evaluateNoteRegions(yin, annotations) : null;
  return {
    name,
    kind,
    durationSec: duration,
    sampleRate,
    neural: {
      frames: neural.frames.length,
      voiced: neural.frames.filter((frame) => frame.voiced).length,
      analysisMs: neural.analysisMs,
      rtf: neural.analysisMs / 1000 / duration,
      cpuRatio: neuralCpu,
      metrics: neuralMetrics,
      stable: neuralStable,
      region: neuralRegion,
      notes: 0,
    },
    yin: {
      frames: yin.frames.length,
      voiced: yin.frames.filter((frame) => frame.voiced).length,
      analysisMs: yin.analysisMs,
      rtf: yin.analysisMs / 1000 / duration,
      cpuRatio: yinCpu,
      metrics: yinMetrics,
      stable: yinStable,
      region: yinRegion,
      notes: 0,
    },
    agreement: evaluateF0(neural, yin),
    notes: annotations,
    note,
  };
}

const results: CaseResult[] = [];

// Controlled signals: exact frame-level ground truth.
for (const frequency of [82.4069, 110, 220, 440, 880, 1046.5]) {
  const { audio, reference } = harmonicSignal(frequency, 2.0, 44100);
  results.push(
    await runCase(
      `controlled-${frequency.toFixed(2)}Hz-vibrato`,
      "controlled",
      [audio],
      44100,
      reference,
      []
    )
  );
}

// Noisy controlled signal: the same 220 Hz voice with white noise at 10 dB SNR.
{
  const { audio, reference } = harmonicSignal(220, 2.0, 44100);
  results.push(
    await runCase("controlled-220Hz-10dB-noise", "controlled", [noisySignal(audio, 10)], 44100, reference, [])
  );
}

// Owned CrateLab vocal fixtures with known score notes.
const owned: Array<{
  name: string;
  file: string;
  annotations: Array<{ startSec: number; endSec: number; midi: number }>;
}> = [
  {
    name: "owned-aah-c3",
    file: "src/library/packs/core/audio/vocals/aah-c3.wav",
    annotations: [{ startSec: 0.02, endSec: 1.55, midi: 48 }],
  },
  {
    name: "owned-breathy-ah-c4",
    file: "src/library/packs/core/audio/vocals/breathy-ah-c4.wav",
    annotations: [{ startSec: 0.02, endSec: 1.55, midi: 60 }],
  },
  {
    name: "owned-riff-amin",
    file: "src/library/packs/core/audio/vocals/riff-amin.wav",
    annotations: [
      { startSec: 0.02, endSec: 0.34, midi: 57 },
      { startSec: 0.35, endSec: 0.69, midi: 60 },
      { startSec: 0.78, endSec: 1.06, midi: 64 },
    ],
  },
  {
    name: "owned-riff-fmin",
    file: "src/library/packs/core/audio/vocals/riff-fmin.wav",
    annotations: [
      { startSec: 0.02, endSec: 0.34, midi: 53 },
      { startSec: 0.35, endSec: 0.64, midi: 56 },
      { startSec: 0.69, endSec: 1.06, midi: 60 },
    ],
  },
];
for (const item of owned) {
  const wav = loadWavFile(path.join(root, item.file));
  results.push(await runCase(item.name, "owned", wav.channels, wav.sampleRate, null, item.annotations));
}

// Public-domain real singing (CC0). No score annotation is claimed: this case
// measures detector agreement and voicing on real, unconstrained singing.
const twinkle = path.join(research, "fixtures", "twinkle-cc0-12s.wav");
if (fs.existsSync(twinkle)) {
  const wav = loadWavFile(twinkle);
  results.push(
    await runCase(
      "public-domain-twinkle-cc0",
      "public-domain",
      wav.channels,
      wav.sampleRate,
      null,
      [],
      "CC0 recording by Dcoetzee, Wikimedia Commons; 12 s excerpt, 44.1 kHz mono."
    )
  );
}

const summary = {
  generatedAt: new Date().toISOString(),
  hardware: {
    platform: process.platform,
    arch: process.arch,
    cpus: (await import("node:os")).cpus().length,
    cpuModel: (await import("node:os")).cpus()[0]?.model ?? "unknown",
    node: process.version,
  },
  models: {
    swiftf0: {
      id: "swiftf0",
      sha256: "6385e8c2ebc3872e82c9ff5946228de44cd3be77a750ea53698b7dbfe94b0a22",
      bytes: modelBytes.length,
      licence: "MIT",
      coldModelLoadMs,
    },
  },
  rssBeforeMB: rssBefore / (1024 * 1024),
  rssAfterMB: null,
  cases: results,
};

const memory = process.memoryUsage();
summary.rssAfterMB = memory.rss / (1024 * 1024);
const outDir = path.join(research, "results");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "f0.json"), JSON.stringify(summary, null, 2));

// Console table for quick review.
for (const item of results) {
  const region = (value: CaseResult["neural"]) =>
    value.region
      ? `${value.region.meanAbsCents.toFixed(1)}c rpa=${value.region.rawPitchAccuracy50.toFixed(2)} oct=${value.region.octaveErrorRate.toFixed(2)}`
      : "";
  const metric = item.neural.metrics
    ? `n=${item.neural.metrics.meanAbsCents.toFixed(1)}c rpa=${item.neural.metrics.rawPitchAccuracy50.toFixed(2)} oct=${item.neural.metrics.octaveErrorRate.toFixed(2)}`
    : item.neural.region
      ? `n-region ${region(item.neural)}`
      : item.neural.stable
        ? `n=${item.neural.stable.meanAbsCents.toFixed(1)}c stable=${item.neural.stable.stableFrames}`
        : `n=${item.neural.voiced}/${item.neural.frames}`;
  const yinMetric = item.yin.metrics
    ? `y=${item.yin.metrics.meanAbsCents.toFixed(1)}c rpa=${item.yin.metrics.rawPitchAccuracy50.toFixed(2)} oct=${item.yin.metrics.octaveErrorRate.toFixed(2)}`
    : item.yin.region
      ? `y-region ${region(item.yin)}`
      : item.yin.stable
        ? `y=${item.yin.stable.meanAbsCents.toFixed(1)}c stable=${item.yin.stable.stableFrames}`
        : `y=${item.yin.voiced}/${item.yin.frames}`;
  console.log(
    `${item.name.padEnd(34)} ${metric.padEnd(44)} ${yinMetric.padEnd(44)} rtf n=${item.neural.rtf.toFixed(3)} y=${item.yin.rtf.toFixed(3)}`
  );
}
console.log(`wrote ${path.join(outDir, "f0.json")}`);
