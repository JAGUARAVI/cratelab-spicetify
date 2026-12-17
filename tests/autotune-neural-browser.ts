/**
 * Real-browser harness for the neural Auto-Tune research path.
 *
 * Runs in headless Chromium (the engine Spotify Desktop uses) and exercises:
 *   1. SwiftF0 ONNX Runtime Web inference on an owned vocal fixture,
 *   2. the same model inside a module Worker (off the main/audio thread),
 *   3. a note-level target prediction,
 *   4. the Chiaki Apache-2.0 vocoder copy-synthesis and corrected resynthesis.
 *
 * All audio comes from owned CrateLab fixtures or the CC0 recording declared
 * in `research/neural-autotune/fixtures/manifest.json`. No synthetic product
 * audio is generated here. The harness posts measured JSON back to the runner.
 */

import * as ort from "onnxruntime-web";
import { decodeWav } from "./multisample/wav";
import { loadSwiftF0, detectPitchSwiftF0 } from "../src/autotune/neural/swiftf0";
import { detectPitchYinFrames } from "../src/autotune/neural/yinFallback";
import { predictNoteTargets } from "../src/autotune/neural/notes";
import { evaluateAgainstNotes, evaluateF0, measureRender } from "../src/autotune/neural/metrics";
import { extractLogMel } from "../src/autotune/neural/mel";
import {
  loadVocoder,
  resynthesizeWithVocoder,
} from "../src/autotune/neural/vocoder";
import { CHIAKI_VOCODER } from "../src/autotune/neural/models";
import { NeuralPitchWorkerClient } from "../src/autotune/neural/workerClient";
import { estimateFormants } from "../src/autotune/neural/metrics";

declare const window: Window & { __RESULT__?: unknown };

const ORT_WASM_PATH = "/ort/";
ort.env.wasm.wasmPaths = ORT_WASM_PATH;
ort.env.wasm.numThreads = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2));
ort.env.logLevel = "error";

interface HarnessResult {
  ok: boolean;
  error?: string;
  browser: string;
  crossOriginIsolated: boolean;
  wasmSimd: boolean;
  webgpuAvailable: boolean;
  modelLoadMs: number;
  f0: {
    frames: number;
    voiced: number;
    medianHz: number;
    analysisMs: number;
    rtf: number;
    stableCents: number;
    stableFrames: number;
    yinAgreementMedianCents: number;
  };
  worker: {
    used: boolean;
    loadMs: number;
    analysisMs: number;
    frameDelta: number;
    medianCentsDelta: number;
  };
  notes: Array<{ startSec: number; endSec: number; sourceMidi: number; targetMidi: number }>;
  vocoder: {
    loadMs: number;
    copyRtf: number;
    correctedRtf: number;
    frames: number;
    stableCents: number;
    formantHz: number;
    mcdDb: number;
    levelDb: number;
    outputLength: number;
  } | null;
  memoryMB: number | null;
  webgpu: {
    available: boolean;
    used: boolean;
    loadMs: number;
    rtf: number;
    error: string | null;
  };
}

function now(): number {
  return performance.now();
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`fetch ${url}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function run(): Promise<HarnessResult> {
  const result: HarnessResult = {
    ok: false,
    browser: navigator.userAgent,
    crossOriginIsolated: (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true,
    wasmSimd: await hasWasmSimd(),
    webgpuAvailable: !!(navigator as { gpu?: unknown }).gpu,
    modelLoadMs: 0,
    f0: {
      frames: 0,
      voiced: 0,
      medianHz: 0,
      analysisMs: 0,
      rtf: 0,
      stableCents: 0,
      stableFrames: 0,
      yinAgreementMedianCents: 0,
    },
    worker: { used: false, loadMs: 0, analysisMs: 0, frameDelta: 0, medianCentsDelta: 0 },
    notes: [],
    vocoder: null,
    memoryMB:
      (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize
        ? (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize /
          (1024 * 1024)
        : null,
    webgpu: { available: !!(navigator as { gpu?: unknown }).gpu, used: false, loadMs: 0, rtf: 0, error: null },
  };

  const modelBytes = await fetchBytes("/models/swiftf0-model.onnx");
  const loadStart = now();
  const session = await loadSwiftF0({
    ort: ort as never,
    model: modelBytes,
    executionProviders: ["wasm"],
    intraOpNumThreads: 1,
  });
  result.modelLoadMs = session.loadMs || now() - loadStart;

  const wavBytes = await fetchBytes("/fixtures/riff-amin-detuned40.wav");
  const wav = decodeWav(wavBytes);
  const duration = wav.channels[0].length / wav.sampleRate;

  const track = await detectPitchSwiftF0(session, wav.channels, wav.sampleRate);
  const voiced = track.frames.filter((frame) => frame.voiced);
  const freqs = voiced.map((frame) => frame.frequencyHz).sort((a, b) => a - b);
  result.f0.frames = track.frames.length;
  result.f0.voiced = voiced.length;
  result.f0.medianHz = freqs.length ? freqs[freqs.length >> 1] : 0;
  result.f0.analysisMs = track.analysisMs;
  result.f0.rtf = track.analysisMs / 1000 / duration;

  const yin = detectPitchYinFrames(wav.channels, wav.sampleRate);
  const agreement = evaluateF0(track, yin);
  result.f0.yinAgreementMedianCents = agreement.medianAbsCents ?? 0;

  const annotations = [
    { startSec: 0.02, endSec: 0.34, midi: 57 },
    { startSec: 0.35, endSec: 0.69, midi: 60 },
    { startSec: 0.78, endSec: 1.06, midi: 64 },
  ];
  const stable = evaluateAgainstNotes(track, annotations);
  result.f0.stableCents = stable.meanAbsCents ?? 0;
  result.f0.stableFrames = stable.stableFrames;

  const prediction = predictNoteTargets(track, {
    key: 9,
    scale: "minor",
    mode: "scale",
    maxCorrectionSemitones: 2,
  });
  result.notes = prediction.notes.map((note) => ({
    startSec: note.startSec,
    endSec: note.endSec,
    sourceMidi: note.sourceMidi,
    targetMidi: note.targetMidi,
  }));

  // Worker path: same model, off the main thread.
  try {
    const worker = new Worker("/neural-worker.js", { type: "module" });
    const client = new NeuralPitchWorkerClient({
      worker,
      ortUrl: "/ort-bundle.mjs",
      modelUrl: "/models/swiftf0-model.onnx",
      executionProviders: ["wasm"],
      intraOpNumThreads: 1,
      timeoutMs: 30000,
    });
    const workerTrack = await client.analyze(wav.channels.map((channel) => channel.slice()), wav.sampleRate);
    result.worker.used = true;
    result.worker.loadMs = client.loadMs;
    result.worker.analysisMs = workerTrack.analysisMs;
    result.worker.frameDelta = Math.abs(workerTrack.frames.length - track.frames.length);
    const workerAgreement = evaluateF0(track, workerTrack);
    result.worker.medianCentsDelta = workerAgreement.medianAbsCents ?? Number.NaN;
    client.dispose();
  } catch (error) {
    result.worker.used = false;
    result.worker.loadMs = -1;
    console.warn("Worker path failed:", error);
  }

  // Vocoder: Apache-2.0 Chiaki, 56.8 MB ONNX. Run copy-synthesis and one
  // corrected render on the 1.7 s owned riff.
  try {
    const vocoderBytes = await fetchBytes("/models/chiaki_vocoder_2026.12.1.onnx");
    const vocoder = await loadVocoder({
      ort: ort as never,
      model: vocoderBytes,
      descriptor: CHIAKI_VOCODER,
      executionProviders: ["wasm"],
      intraOpNumThreads: Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2)),
    });
    const copy = await resynthesizeWithVocoder(vocoder, wav.channels, {
      sampleRate: wav.sampleRate,
      sourceTrack: track,
      warmup: true,
      levelMatch: true,
    });
    const corrected = await resynthesizeWithVocoder(vocoder, wav.channels, {
      sampleRate: wav.sampleRate,
      targetFrames: prediction.frames,
      warmup: false,
      levelMatch: true,
    });
    const correctedTrack = await detectPitchSwiftF0(session, [corrected.audio], wav.sampleRate);
    const sourceMel = extractLogMel(wav.channels[0], wav.sampleRate);
    const sourceFormants = estimateFormants(wav.channels[0], wav.sampleRate);
    const referenceTrack = {
      ...track,
      frames: prediction.frames.map((frame, index) => ({
        ...(track.frames[index] ?? {
          timeSec: frame.timeSec,
          confidence: 0,
          loudnessDb: Number.NaN,
        }),
        timeSec: frame.timeSec,
        frequencyHz: frame.voiced ? 440 * Math.pow(2, (frame.targetMidi - 69) / 12) : 0,
        midi: frame.targetMidi,
        voiced: frame.voiced,
      })),
      source: "neural" as const,
    };
    const metrics = measureRender(
      wav.channels[0],
      sourceMel,
      sourceFormants,
      corrected.audio,
      wav.sampleRate,
      correctedTrack,
      referenceTrack,
      annotations,
      corrected.vocode.inferenceMs
    );
    result.vocoder = {
      loadMs: vocoder.loadMs,
      copyRtf: copy.vocode.rtf,
      correctedRtf: corrected.vocode.rtf,
      frames: corrected.vocode.frames,
      stableCents: metrics.stableF0.meanAbsCents ?? Number.NaN,
      formantHz: metrics.formants.meanAbsFormantHz ?? Number.NaN,
      mcdDb: metrics.mcd.mcdDb ?? Number.NaN,
      levelDb: metrics.level.deltaDb ?? Number.NaN,
      outputLength: corrected.audio.length,
    };
  } catch (error) {
    result.vocoder = null;
    console.warn("Vocoder path failed:", error);
  }

  // Optional WebGPU backend probe. If WebGPU is unavailable or an operator is
  // unsupported, the WASM result above remains the measured path.
  if (result.webgpu.available) {
    try {
      const gpuBytes = await fetchBytes("/models/chiaki_vocoder_2026.12.1.onnx");
      const gpuVocoder = await loadVocoder({
        ort: ort as never,
        model: gpuBytes,
        descriptor: CHIAKI_VOCODER,
        executionProviders: ["webgpu"],
        intraOpNumThreads: 1,
      });
      const gpuRender = await resynthesizeWithVocoder(gpuVocoder, wav.channels, {
        sampleRate: wav.sampleRate,
        targetFrames: prediction.frames,
        warmup: true,
        levelMatch: true,
      });
      result.webgpu.used = true;
      result.webgpu.loadMs = gpuVocoder.loadMs;
      result.webgpu.rtf = gpuRender.vocode.rtf;
    } catch (error) {
      result.webgpu.error = error instanceof Error ? error.message : String(error);
    }
  }

  if (typeof (performance as unknown as { measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }> }).measureUserAgentSpecificMemory === "function") {
    try {
      const memory = await (performance as unknown as { measureUserAgentSpecificMemory: () => Promise<{ bytes: number }> }).measureUserAgentSpecificMemory();
      result.memoryMB = memory.bytes / (1024 * 1024);
    } catch {
      // Cross-origin isolation is required; keep the performance.memory value.
    }
  }

  result.ok = true;
  return result;
}

async function hasWasmSimd(): Promise<boolean> {
  try {
    // A 16-byte SIMD module is the smallest portable feature probe.
    const bytes = new Uint8Array([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0,
      253, 15, 253, 98, 11,
    ]);
    return WebAssembly.validate(bytes);
  } catch {
    return false;
  }
}

run()
  .then((result) => {
    window.__RESULT__ = result;
    return fetch("/result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(result),
    });
  })
  .catch((error) => {
    const failure = {
      ok: false,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      browser: navigator.userAgent,
    };
    return fetch("/result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(failure),
    });
  });
