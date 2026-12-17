/**
 * SwiftF0 ONNX front-end and inference wrapper.
 *
 * Model: https://github.com/lars76/swift-f0 (MIT, 135 090 bytes).
 * Contract: 16 kHz mono float32 in, 16 ms frames out, pitch + calibrated
 * confidence. The model performs its own spectrogram; this module only owns
 * resampling, chunking, the silence gate, and result assembly. Pre/post
 * processing follows the upstream `swift_f0/core.py` implementation.
 */

import {
  NeuralModelDescriptor,
  NeuralPitchFrame,
  NeuralPitchOptions,
  NeuralPitchTrack,
  OrtModuleLike,
  OrtSessionLike,
} from "./types";
import { SWIFTF0_MODEL } from "./models";
import { mixToMono, resampleSinc } from "./resample";

export const SWIFTF0_SAMPLE_RATE = 16000;
export const SWIFTF0_HOP = 256;
export const SWIFTF0_FRAME_SECONDS = SWIFTF0_HOP / SWIFTF0_SAMPLE_RATE;
export const SWIFTF0_FMIN = 46.875;
export const SWIFTF0_FMAX = 2093.75;
export const SWIFTF0_SILENCE_PEAK = 1e-3;
const LOOKAHEAD_FRAMES = 10;
const LEFT_FRAMES = 11;
const WINDOW_FRAMES = 1875;

export type NeuralModelErrorCode =
  | "MODEL_MISSING"
  | "MODEL_HASH_MISMATCH"
  | "RUNTIME_MISSING"
  | "SESSION_FAILED"
  | "INFERENCE_FAILED"
  | "INPUT_INVALID";

export class NeuralModelError extends Error {
  readonly code: NeuralModelErrorCode;

  constructor(code: NeuralModelErrorCode, message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = "NeuralModelError";
    this.code = code;
    if (options?.cause !== undefined) (this as { cause?: unknown }).cause = options.cause;
  }
}

export interface SwiftF0LoadOptions {
  /** Imported `onnxruntime-web` module. The caller owns the import. */
  ort: OrtModuleLike;
  /** Model URL, bytes or ArrayBuffer. */
  model: string | Uint8Array | ArrayBuffer;
  /** Verified against the audited SHA-256 by default. */
  verifyHash?: boolean;
  executionProviders?: string[];
  intraOpNumThreads?: number;
  /** Injected for tests; defaults to Web Crypto (`globalThis.crypto.subtle`). */
  digest?: (algorithm: "SHA-256", data: Uint8Array) => Promise<ArrayBuffer>;
}

export interface SwiftF0Session {
  session: OrtSessionLike;
  /** Kept so inference can construct tensors without importing ORT again. */
  ort: OrtModuleLike;
  descriptor: NeuralModelDescriptor;
  modelBytes: number;
  loadMs: number;
  executionProviders: string[];
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256Hex(bytes: Uint8Array, injected?: SwiftF0LoadOptions["digest"]): Promise<string> {
  if (injected) return toHex(await injected("SHA-256", bytes));
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (!subtle) {
    throw new NeuralModelError(
      "RUNTIME_MISSING",
      "Web Crypto is unavailable; cannot verify the SwiftF0 model hash."
    );
  }
  const copy = bytes.slice();
  return toHex(await subtle.digest("SHA-256", copy));
}

async function readModelBytes(
  model: string | Uint8Array | ArrayBuffer
): Promise<Uint8Array> {
  if (typeof model === "string") {
    let response: Response;
    try {
      response = await fetch(model);
    } catch (error) {
      throw new NeuralModelError("MODEL_MISSING", `Could not fetch model: ${model}`, {
        cause: error,
      });
    }
    if (!response.ok) {
      throw new NeuralModelError(
        "MODEL_MISSING",
        `Model fetch failed (${response.status}): ${model}`
      );
    }
    return new Uint8Array(await response.arrayBuffer());
  }
  if (model instanceof ArrayBuffer) return new Uint8Array(model.slice(0));
  return model;
}

/** Loads and verifies the SwiftF0 ONNX session. */
export async function loadSwiftF0(options: SwiftF0LoadOptions): Promise<SwiftF0Session> {
  const started = nowMs();
  const bytes = await readModelBytes(options.model);
  const verify = options.verifyHash !== false;
  if (verify) {
    const digest = await sha256Hex(bytes, options.digest);
    if (digest !== SWIFTF0_MODEL.sha256) {
      throw new NeuralModelError(
        "MODEL_HASH_MISMATCH",
        `SwiftF0 SHA-256 mismatch: expected ${SWIFTF0_MODEL.sha256}, got ${digest}`
      );
    }
  }

  const providers = options.executionProviders?.length
    ? options.executionProviders
    : ["wasm"];
  let session: OrtSessionLike;
  try {
    session = await options.ort.InferenceSession.create(bytes, {
      executionProviders: providers,
      graphOptimizationLevel: "all",
      intraOpNumThreads: options.intraOpNumThreads ?? 2,
    });
  } catch (error) {
    throw new NeuralModelError("SESSION_FAILED", "SwiftF0 ONNX session creation failed.", {
      cause: error,
    });
  }

  return {
    session,
    ort: options.ort,
    descriptor: SWIFTF0_MODEL,
    modelBytes: bytes.byteLength,
    loadMs: nowMs() - started,
    executionProviders: providers,
  };
}

export function nowMs(): number {
  const perf = (globalThis as { performance?: { now(): number } }).performance;
  return perf && typeof perf.now === "function" ? perf.now() : Date.now();
}

export interface SwiftF0AudioPrep {
  audio: Float32Array;
  sampleRate: number;
  gain: number;
  warnings: string[];
}

/**
 * Mono 16 kHz copy with the upstream quiet-signal guard. Pitch detection is
 * amplitude-sensitive, so files below ~-35 dBFS are peak-normalised to 0.5.
 */
export function prepareSwiftF0Audio(
  channels: Float32Array[],
  sampleRate: number,
  startSec = 0,
  endSec?: number
): SwiftF0AudioPrep {
  const warnings: string[] = [];
  if (!(sampleRate > 0) || channels.length === 0) {
    throw new NeuralModelError("INPUT_INVALID", "No audio channels or invalid sample rate.");
  }
  const sourceLength = channels[0].length;
  const start = Math.max(0, Math.min(sourceLength, Math.round(startSec * sampleRate)));
  const end = Math.max(
    start,
    Math.min(sourceLength, Math.round((endSec ?? sourceLength / sampleRate) * sampleRate))
  );
  const mono = mixToMono(channels.map((channel) => channel.subarray(start, end)));
  let peak = 0;
  for (let i = 0; i < mono.length; i++) {
    const value = Math.abs(mono[i]);
    if (value > peak) peak = value;
  }
  let gain = 1;
  if (peak > 1e-8 && peak < 0.02) {
    gain = 0.5 / peak;
    warnings.push(
      "Quiet input was peak-normalised before neural pitch detection (SwiftF0 is level-sensitive)."
    );
  }
  const scaled = gain === 1 ? mono : mono.map((value) => value * gain);
  const resampled =
    sampleRate === SWIFTF0_SAMPLE_RATE
      ? scaled
      : resampleSinc(scaled, sampleRate, SWIFTF0_SAMPLE_RATE);
  return { audio: resampled, sampleRate: SWIFTF0_SAMPLE_RATE, gain, warnings };
}

interface RawPitch {
  pitch: Float64Array;
  confidence: Float32Array;
}

/**
 * Runs the model with the upstream 30 s chunking and 11/10 frame context, so
 * long files match the reference Python implementation frame-for-frame.
 */
export async function runSwiftF0(
  session: SwiftF0Session,
  audio: Float32Array,
  options: Pick<NeuralPitchOptions, "fmin" | "fmax" | "silencePeak" | "onProgress"> = {}
): Promise<RawPitch> {
  const ort = session.session;
  const length = audio.length;
  if (length === 0) {
    return { pitch: new Float64Array(0), confidence: new Float32Array(0) };
  }
  const fmin = clamp(options.fmin ?? SWIFTF0_FMIN, SWIFTF0_FMIN, SWIFTF0_FMAX);
  const fmax = clamp(options.fmax ?? SWIFTF0_FMAX, SWIFTF0_FMIN, SWIFTF0_FMAX);
  if (!(fmin < fmax)) {
    throw new NeuralModelError("INPUT_INVALID", `Invalid F0 range ${fmin}..${fmax} Hz.`);
  }
  const frames = Math.max(1, Math.floor(length / SWIFTF0_HOP));
  const pitchParts: Float64Array[] = [];
  const confidenceParts: Float32Array[] = [];
  const tensorFactory = session.ort;

  for (let start = 0; start < frames; start += WINDOW_FRAMES) {
    const end = Math.min(start + WINDOW_FRAMES, frames);
    const left = Math.max(0, start - LEFT_FRAMES);
    const windowEnd =
      end < frames ? (end + LOOKAHEAD_FRAMES) * SWIFTF0_HOP : length;
    const windowStart = left * SWIFTF0_HOP;
    const window = audio.subarray(windowStart, Math.min(length, windowEnd));
    const audioTensor = new tensorFactory.Tensor("float32", window, [1, window.length]);
    const fminTensor = new tensorFactory.Tensor("float32", new Float32Array([fmin]), []);
    const fmaxTensor = new tensorFactory.Tensor("float32", new Float32Array([fmax]), []);
    let result: Record<string, { data: Float32Array | Float64Array; dims: readonly number[] }>;
    try {
      result = (await session.session.run(
        { audio: audioTensor, fmin: fminTensor, fmax: fmaxTensor },
        ["pitch", "confidence"]
      )) as typeof result;
    } catch (error) {
      throw new NeuralModelError("INFERENCE_FAILED", "SwiftF0 inference failed.", {
        cause: error,
      });
    }
    const pitch = new Float64Array(result.pitch.data as Float64Array);
    const confidence = new Float32Array(result.confidence.data as Float32Array);
    const offsetStart = start - left;
    const offsetEnd = end - left;
    pitchParts.push(pitch.subarray(offsetStart, offsetEnd).slice());
    confidenceParts.push(confidence.subarray(offsetStart, offsetEnd).slice());
    options.onProgress?.((end / frames) * 0.5);
  }

  const total = pitchParts.reduce((sum, part) => sum + part.length, 0);
  const pitch = new Float64Array(total);
  const confidence = new Float32Array(total);
  let cursor = 0;
  for (let i = 0; i < pitchParts.length; i++) {
    pitch.set(pitchParts[i], cursor);
    confidence.set(confidenceParts[i], cursor);
    cursor += pitchParts[i].length;
  }

  // Upstream silence gate: digital silence produces random voiced frames.
  const silencePeak = options.silencePeak ?? SWIFTF0_SILENCE_PEAK;
  for (let index = 0; index < confidence.length; index++) {
    const from = index * SWIFTF0_HOP;
    const to = Math.min(length, from + SWIFTF0_HOP);
    let peak = 0;
    for (let i = from; i < to; i++) {
      const value = Math.abs(audio[i]);
      if (value > peak) peak = value;
    }
    if (peak < silencePeak) confidence[index] = 0;
  }
  return { pitch, confidence };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Converts raw model output into the shared per-frame track contract. */
export function buildSwiftF0Track(
  raw: RawPitch,
  options: NeuralPitchOptions,
  sampleRate: number,
  analysisMs: number,
  warnings: string[] = []
): NeuralPitchTrack {
  const threshold = options.voicedThreshold ?? 0.5;
  const frames: NeuralPitchFrame[] = [];
  const count = Math.min(raw.pitch.length, raw.confidence.length);
  for (let index = 0; index < count; index++) {
    const confidence = raw.confidence[index];
    const frequency = raw.pitch[index];
    const voiced = confidence >= threshold && frequency > 0 && Number.isFinite(frequency);
    const midi = voiced ? 69 + 12 * Math.log2(frequency / 440) : Number.NaN;
    frames.push({
      timeSec: index * SWIFTF0_FRAME_SECONDS,
      frequencyHz: voiced ? frequency : 0,
      midi,
      confidence,
      voiced,
      loudnessDb: Number.NaN,
    });
  }
  return {
    frames,
    hopSec: SWIFTF0_FRAME_SECONDS,
    sampleRate,
    source: "neural",
    modelId: SWIFTF0_MODEL.id,
    warnings,
    analysisMs,
  };
}

export interface SwiftF0DetectOptions extends NeuralPitchOptions {
  /** Prepared 16 kHz audio. If omitted, `channels`/`sampleRate` are used. */
  audio16k?: Float32Array;
}

/** Full detection over PCM channels. */
export async function detectPitchSwiftF0(
  session: SwiftF0Session,
  channels: Float32Array[],
  sampleRate: number,
  options: SwiftF0DetectOptions = {}
): Promise<NeuralPitchTrack> {
  const started = nowMs();
  const prep =
    options.audio16k !== undefined
      ? { audio: options.audio16k, sampleRate: SWIFTF0_SAMPLE_RATE, gain: 1, warnings: [] }
      : prepareSwiftF0Audio(channels, sampleRate, options.startSec ?? 0, options.endSec);
  const raw = await runSwiftF0(session, prep.audio, options);
  const analysisMs = nowMs() - started;
  return buildSwiftF0Track(raw, options, sampleRate, analysisMs, prep.warnings);
}

/**
 * Convenience wrapper used by the worker and research harness. The loader
 * attaches the ORT module to the session, so no global import is needed.
 */
export async function detectPitchSwiftF0WithModule(
  ort: OrtModuleLike,
  model: string | Uint8Array | ArrayBuffer,
  channels: Float32Array[],
  sampleRate: number,
  options: SwiftF0DetectOptions & Omit<SwiftF0LoadOptions, "ort" | "model"> = {}
): Promise<{ track: NeuralPitchTrack; loadMs: number; executionProviders: string[] }> {
  const session = await loadSwiftF0({ ...options, ort, model });
  const track = await detectPitchSwiftF0(session, channels, sampleRate, options);
  return {
    track,
    loadMs: session.loadMs,
    executionProviders: session.executionProviders,
  };
}
