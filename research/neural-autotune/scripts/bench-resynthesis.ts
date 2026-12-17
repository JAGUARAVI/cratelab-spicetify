/**
 * Neural resynthesis experiment: Chiaki (Apache-2.0), PC-NSF-HiFiGAN
 * (CC BY-NC-SA 4.0, research-only) and the shipping TD-PSOLA studio path on
 * real, owned/public-domain vocal fixtures.
 *
 * Run:
 *   node research/neural-autotune/run-ts.mjs scripts/bench-resynthesis.ts
 *
 * Outputs:
 *   research/neural-autotune/results/resynthesis.json
 *   research/neural-autotune/results/renders/*.wav
 */

import * as ort from "onnxruntime-node";
import fs from "node:fs";
import path from "node:path";
import { decodeWav, encodeWavPcm16 } from "../../../tests/multisample/wav";
import { loadSwiftF0, detectPitchSwiftF0 } from "../../../src/autotune/neural/swiftf0";
import { loadVocoder, resynthesizeWithVocoder } from "../../../src/autotune/neural/vocoder";
import { CHIAKI_VOCODER, PC_NSF_HIFIGAN } from "../../../src/autotune/neural/models";
import { predictNoteTargets } from "../../../src/autotune/neural/notes";
import {
  compareFormants,
  compareLevel,
  estimateFormants,
  evaluateF0,
  evaluateNoteRegions,
  measureContourRetention,
  melCepstralDistance,
} from "../../../src/autotune/neural/metrics";
import { extractLogMel } from "../../../src/autotune/neural/mel";
import { renderStudioAutotuneChannels } from "../../../src/autotune/studio";
import { sanitizeAutotuneParams } from "../../../src/autotune/types";

const root = process.cwd();
const research = path.join(root, "research", "neural-autotune");
const resultsDir = path.join(research, "results");
const rendersDir = path.join(resultsDir, "renders");
fs.mkdirSync(rendersDir, { recursive: true });

function requireFile(file: string): Buffer {
  if (!fs.existsSync(file)) {
    console.error(`Missing ${file}. Run: node research/neural-autotune/fetch-models.mjs`);
    process.exit(2);
  }
  return fs.readFileSync(file);
}

const rssBefore = process.memoryUsage().rss;
const f0Model = requireFile(path.join(research, "models", "swiftf0-model.onnx"));
const f0LoadStart = performance.now();
const f0 = await loadSwiftF0({ ort: ort as never, model: f0Model, executionProviders: ["cpu"] });
const f0LoadMs = performance.now() - f0LoadStart;
const rssAfterF0 = process.memoryUsage().rss;

const chiakiBytes = requireFile(path.join(research, "models", "chiaki_vocoder_2026.12.1.onnx"));
const chiakiStart = performance.now();
const chiaki = await loadVocoder({
  ort: ort as never,
  model: chiakiBytes,
  descriptor: CHIAKI_VOCODER,
  executionProviders: ["cpu"],
});
const chiakiLoadMs = performance.now() - chiakiStart;
const rssAfterChiaki = process.memoryUsage().rss;

const pcBytes = requireFile(
  path.join(research, "models", "pc_nsf_hifigan_44.1k_hop512_128bin_2025.02.onnx")
);
const pcStart = performance.now();
const pc = await loadVocoder({
  ort: ort as never,
  model: pcBytes,
  descriptor: PC_NSF_HIFIGAN,
  allowNonCommercial: true,
  executionProviders: ["cpu"],
});
const pcLoadMs = performance.now() - pcStart;
const rssAfterPc = process.memoryUsage().rss;

interface CaseSpec {
  name: string;
  file: string;
  key: number;
  scale: string;
  annotations: Array<{ startSec: number; endSec: number; midi: number }>;
  note: string;
}

const cases: CaseSpec[] = [
  {
    name: "owned-aah-c3-detuned40",
    file: "research/neural-autotune/fixtures/aah-c3-detuned40.wav",
    key: 0,
    scale: "major",
    annotations: [{ startSec: 0.05, endSec: 1.45, midi: 48 }],
    note: "Owned CrateLab formant-synth vocal, shifted +40 cents with ffmpeg rubberband (formant-preserving).",
  },
  {
    name: "owned-riff-amin-detuned40",
    file: "research/neural-autotune/fixtures/riff-amin-detuned40.wav",
    key: 9,
    scale: "minor",
    annotations: [
      { startSec: 0.02, endSec: 0.34, midi: 57 },
      { startSec: 0.35, endSec: 0.69, midi: 60 },
      { startSec: 0.78, endSec: 1.06, midi: 64 },
    ],
    note: "Owned CrateLab A-minor vocal riff, +40 cents. Two detuned voices in the source; YIN takes the subharmonic.",
  },
  {
    name: "public-domain-twinkle-detuned40",
    file: "research/neural-autotune/fixtures/twinkle-cc0-detuned40.wav",
    key: 1,
    scale: "major",
    annotations: [],
    note: "CC0 Wikimedia Commons recording by Dcoetzee, 12 s, +40 cents; no score annotation is claimed.",
  },
];

interface MethodResult {
  method: string;
  note: string;
  wallMs: number;
  inferenceMs: number;
  endToEndRtf: number;
  modelRtf: number;
  f0: ReturnType<typeof evaluateF0> | null;
  region: ReturnType<typeof evaluateNoteRegions> | null;
  formants: ReturnType<typeof compareFormants>;
  mcd: ReturnType<typeof melCepstralDistance>;
  level: ReturnType<typeof compareLevel>;
  contour: ReturnType<typeof measureContourRetention>;
  outputLength: number;
  outputBytes: number;
  renderFile?: string;
}

interface CaseResult {
  name: string;
  note: string;
  durationSec: number;
  sourceStableCents: number | null;
  sourceRegion: ReturnType<typeof evaluateNoteRegions> | null;
  notes: Array<{ startSec: number; endSec: number; sourceMidi: number; targetMidi: number }>;
  targetMidiErrorCents: number;
  copy: MethodResult[];
  methods: MethodResult[];
}

function writeWav(file: string, channels: Float32Array[], sampleRate: number) {
  fs.writeFileSync(file, encodeWavPcm16(channels, sampleRate));
}

const caseResults: CaseResult[] = [];

for (const spec of cases) {
  const decoded = decodeWav(fs.readFileSync(path.join(root, spec.file)));
  const channels = decoded.channels;
  const sampleRate = decoded.sampleRate;
  const duration = channels[0].length / sampleRate;
  const sourceTrack = await detectPitchSwiftF0(f0, channels, sampleRate);
  const prediction = predictNoteTargets(sourceTrack, {
    key: spec.key,
    scale: spec.scale,
    mode: "scale",
    maxCorrectionSemitones: 2,
  });
  const referenceTrack = {
    ...sourceTrack,
    frames: prediction.frames.map((frame, index) => ({
      ...(sourceTrack.frames[index] ?? {
        timeSec: frame.timeSec,
        confidence: 0,
        loudnessDb: Number.NaN,
      }),
      timeSec: frame.timeSec,
      frequencyHz: frame.voiced ? 440 * Math.pow(2, (frame.targetMidi - 69) / 12) : 0,
      midi: frame.targetMidi,
      voiced: frame.voiced,
    })),
  };
  const sourceMel = extractLogMel(channels[0], sampleRate);
  const sourceFormants = estimateFormants(channels[0], sampleRate);
  const sourceRegion = spec.annotations.length
    ? evaluateNoteRegions(sourceTrack, spec.annotations)
    : null;
  const sourceStable = spec.annotations.length
    ? evaluateNoteRegions(sourceTrack, spec.annotations).meanAbsCents
    : null;

  const renderCase = async (
    method: "source" | "chiaki" | "pcnsf" | "psola" | "psola-chromatic",
    audio: Float32Array,
    wallMs: number,
    inferenceMs: number
  ): Promise<MethodResult> => {
    const outputTrack = await detectPitchSwiftF0(f0, [audio], sampleRate);
    const metrics = {
      method,
      note: "",
      wallMs,
      inferenceMs,
      endToEndRtf: wallMs / 1000 / duration,
      modelRtf: inferenceMs / 1000 / duration,
      f0: evaluateF0(referenceTrack, outputTrack),
      region: spec.annotations.length ? evaluateNoteRegions(outputTrack, spec.annotations) : null,
      formants: compareFormants(sourceFormants, estimateFormants(audio, sampleRate)),
      mcd: melCepstralDistance(sourceMel, extractLogMel(audio, sampleRate)),
      level: compareLevel(channels[0], audio, sampleRate),
      contour: measureContourRetention(sourceTrack, outputTrack, prediction.notes as never),
      outputLength: audio.length,
      outputBytes: audio.length * 4,
    };
    const file = path.join(rendersDir, `${spec.name}-${method}.wav`);
    writeWav(file, [audio], sampleRate);
    return { ...metrics, renderFile: path.relative(root, file) };
  };

  const methods: MethodResult[] = [];
  // Uncoded source baseline for the same metrics.
  methods.push(await renderCase("source", channels[0], 0, 0));

  // TD-PSOLA baseline (shipping studio path).
  {
    const params = sanitizeAutotuneParams({
      mode: "scale",
      key: spec.key,
      scale: spec.scale,
      retuneMs: 22,
      humanize: 0.1,
      transitionMs: 35,
      vibrato: 0.3,
      rangeSemitones: 2,
      mix: 1,
    });
    const start = performance.now();
    const rendered = renderStudioAutotuneChannels(channels, sampleRate, params);
    const wall = performance.now() - start;
    methods.push(await renderCase("psola", rendered.channels[0], wall, wall));
  }

  // Chromatic PSOLA isolates the resynthesis engine from scale targeting:
  // the shipping scale path can flip a 40-cent-sharp C3 to D3 when vibrato
  // crosses the semitone midpoint. This variant shows what the PSOLA shifter
  // does when it is given the correct (rounded) note.
  {
    const params = sanitizeAutotuneParams({
      mode: "chromatic",
      key: spec.key,
      scale: "chromatic",
      retuneMs: 0,
      humanize: 0,
      transitionMs: 0,
      vibrato: 0,
      rangeSemitones: 12,
      mix: 1,
    });
    const start = performance.now();
    const rendered = renderStudioAutotuneChannels(channels, sampleRate, params);
    const wall = performance.now() - start;
    methods.push(await renderCase("psola-chromatic", rendered.channels[0], wall, wall));
  }

  // Neural vocoders.
  for (const [method, vocoder] of [
    ["chiaki", chiaki],
    ["pcnsf", pc],
  ] as const) {
    const start = performance.now();
    const rendered = await resynthesizeWithVocoder(vocoder, channels, {
      sampleRate,
      targetFrames: prediction.frames,
      warmup: false,
      levelMatch: true,
    });
    const wall = performance.now() - start;
    methods.push(await renderCase(method, rendered.audio, wall, rendered.vocode.inferenceMs));
  }

  // Copy-synthesis transparency check for both vocoders.
  const copy: MethodResult[] = [];
  for (const [method, vocoder] of [
    ["chiaki", chiaki],
    ["pcnsf", pc],
  ] as const) {
    const start = performance.now();
    const rendered = await resynthesizeWithVocoder(vocoder, channels, {
      sampleRate,
      sourceTrack,
      warmup: true,
      levelMatch: true,
    });
    const wall = performance.now() - start;
    const copyResult = await renderCase(method, rendered.audio, wall, rendered.vocode.inferenceMs);
    copy.push({ ...copyResult, note: "copy-synthesis (source pitch, source mel)" });
  }

  const targetError = prediction.notes
    .filter((note) => note.corrected)
    .map((note) => Math.abs(note.targetMidi - note.sourceMidi) * 100);
  caseResults.push({
    name: spec.name,
    note: spec.note,
    durationSec: duration,
    sourceStableCents: sourceStable,
    sourceRegion,
    notes: prediction.notes.map((note) => ({
      startSec: note.startSec,
      endSec: note.endSec,
      sourceMidi: note.sourceMidi,
      targetMidi: note.targetMidi,
    })),
    targetMidiErrorCents: targetError.length
      ? targetError.reduce((sum, value) => sum + value, 0) / targetError.length
      : 0,
    copy,
    methods,
  });

  console.log(`\n== ${spec.name} (${duration.toFixed(2)} s, ${prediction.notes.length} notes)`);
  for (const method of methods) {
    console.log(
      `${method.method.padEnd(7)} e2eRtf=${method.endToEndRtf.toFixed(2)} ` +
        `f0=${method.f0?.meanAbsCents?.toFixed(1)}c ` +
        `region=${method.region?.meanAbsCents?.toFixed(1)}c ` +
        `rpa=${method.region?.rawPitchAccuracy50?.toFixed(2)} ` +
        `oct=${method.region?.octaveErrorRate?.toFixed(2)} ` +
        `form=${method.formants.meanAbsFormantHz?.toFixed(0)}Hz ` +
        `mcd=${method.mcd.mcdDb?.toFixed(1)}dB ` +
        `logmel=${method.mcd.logMelRmseDb?.toFixed(2)}dB ` +
        `lvl=${method.level.deltaDb.toFixed(1)}dB ` +
        `contour=${method.contour.correlation?.toFixed(2)}`
    );
  }
}

const memory = process.memoryUsage();
const summary = {
  generatedAt: new Date().toISOString(),
  hardware: {
    platform: process.platform,
    arch: process.arch,
    cpuModel: (await import("node:os")).cpus()[0]?.model ?? "unknown",
    cpus: (await import("node:os")).cpus().length,
    node: process.version,
  },
  models: {
    swiftf0: {
      id: "swiftf0",
      sha256: "6385e8c2ebc3872e82c9ff5946228de44cd3be77a750ea53698b7dbfe94b0a22",
      bytes: f0Model.length,
      licence: "MIT",
      coldLoadMs: f0LoadMs,
    },
    chiaki: {
      id: CHIAKI_VOCODER.id,
      sha256: CHIAKI_VOCODER.sha256,
      bytes: chiakiBytes.length,
      licence: CHIAKI_VOCODER.licence.name,
      commercialUse: true,
      coldLoadMs: chiakiLoadMs,
    },
    pcNsf: {
      id: PC_NSF_HIFIGAN.id,
      sha256: PC_NSF_HIFIGAN.sha256,
      bytes: pcBytes.length,
      licence: PC_NSF_HIFIGAN.licence.name,
      commercialUse: false,
      coldLoadMs: pcLoadMs,
    },
  },
  memory: {
    rssBeforeMB: rssBefore / (1024 * 1024),
    rssAfterF0MB: rssAfterF0 / (1024 * 1024),
    rssAfterChiakiMB: rssAfterChiaki / (1024 * 1024),
    rssAfterPcMB: rssAfterPc / (1024 * 1024),
    rssPeakMB: memory.rss / (1024 * 1024),
    externalMB: memory.external / (1024 * 1024),
    arrayBuffersMB: memory.arrayBuffers / (1024 * 1024),
  },
  cases: caseResults,
};
fs.writeFileSync(path.join(resultsDir, "resynthesis.json"), JSON.stringify(summary, null, 2));
console.log(`\nwrote ${path.join(resultsDir, "resynthesis.json")}`);
