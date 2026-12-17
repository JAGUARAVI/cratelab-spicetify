/**
 * Neural resynthesis experiment: pitch-controllable vocoder harness.
 *
 * Contract (Chiaki/PC-NSF/OpenUtau):
 *   mel float32 [1, frames, 128] natural-log Slaney mel
 *   f0  float32 [1, frames] Hz, 0 = unvoiced
 *   ->  waveform float32 [1, frames * 512] at 44.1 kHz
 *
 * The vocoder is conditioned on the *source* mel and the *target* f0. That is
 * the published pitch-shift use of these models: the mel carries timbre and
 * formants, the f0 carries the corrected pitch. This is an offline research
 * path, not the shipping DSP renderer.
 */

import {
  NeuralModelDescriptor,
  NeuralPitchFrame,
  NeuralPitchTrack,
  OrtModuleLike,
  OrtSessionLike,
} from "./types";
import { NeuralModelError } from "./swiftf0";
import { nowMs } from "./swiftf0";
import {
  DEFAULT_MEL_CONFIG,
  MelConfig,
  extractLogMel,
  f0ToMelFrames,
  LogMelResult,
} from "./mel";
import { mixToMono, resampleSinc, rms, scaleToPeak } from "./resample";

export type VocoderErrorCode =
  | NeuralModelError["code"]
  | "LICENCE_BLOCKED"
  | "MODEL_CONTRACT"
  | "INFERENCE_FAILED";

export class VocoderError extends Error {
  readonly code: VocoderErrorCode;

  constructor(code: VocoderErrorCode, message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = "VocoderError";
    this.code = code;
    if (options?.cause !== undefined) (this as { cause?: unknown }).cause = options.cause;
  }
}

export interface VocoderLoadOptions {
  ort: OrtModuleLike;
  model: string | Uint8Array | ArrayBuffer;
  descriptor: NeuralModelDescriptor;
  verifyHash?: boolean;
  allowNonCommercial?: boolean;
  executionProviders?: string[];
  intraOpNumThreads?: number;
  digest?: (algorithm: "SHA-256", data: Uint8Array) => Promise<ArrayBuffer>;
}

export interface VocoderSession {
  session: OrtSessionLike;
  ort: OrtModuleLike;
  descriptor: NeuralModelDescriptor;
  modelBytes: number;
  loadMs: number;
  executionProviders: string[];
  melConfig: MelConfig;
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256Hex(
  bytes: Uint8Array,
  injected?: VocoderLoadOptions["digest"]
): Promise<string> {
  if (injected) return toHex(await injected("SHA-256", bytes));
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (!subtle) {
    throw new VocoderError(
      "RUNTIME_MISSING",
      "Web Crypto is unavailable; cannot verify the vocoder model hash."
    );
  }
  return toHex(await subtle.digest("SHA-256", bytes.slice()));
}

async function readModelBytes(
  model: string | Uint8Array | ArrayBuffer
): Promise<Uint8Array> {
  if (typeof model === "string") {
    let response: Response;
    try {
      response = await fetch(model);
    } catch (error) {
      throw new VocoderError("MODEL_MISSING", `Could not fetch model: ${model}`, {
        cause: error,
      });
    }
    if (!response.ok) {
      throw new VocoderError(
        "MODEL_MISSING",
        `Model fetch failed (${response.status}): ${model}`
      );
    }
    return new Uint8Array(await response.arrayBuffer());
  }
  if (model instanceof ArrayBuffer) return new Uint8Array(model.slice(0));
  return model;
}

/**
 * Loads a vocoder and enforces its licence gate. Non-commercial weights throw
 * unless the caller explicitly passes `allowNonCommercial: true`.
 */
export async function loadVocoder(options: VocoderLoadOptions): Promise<VocoderSession> {
  const { descriptor } = options;
  if (!descriptor.licence.commercialUse && !options.allowNonCommercial) {
    throw new VocoderError(
      "LICENCE_BLOCKED",
      `${descriptor.id} is ${descriptor.licence.name} (non-commercial). Research use requires ` +
        "an explicit allowNonCommercial opt-in; the shipping path must not load it."
    );
  }
  if (descriptor.kind !== "vocoder") {
    throw new VocoderError("MODEL_CONTRACT", `${descriptor.id} is not a vocoder model.`);
  }

  const started = nowMs();
  const bytes = await readModelBytes(options.model);
  if (options.verifyHash !== false) {
    const digest = await sha256Hex(bytes, options.digest);
    if (digest !== descriptor.sha256) {
      throw new VocoderError(
        "MODEL_HASH_MISMATCH",
        `${descriptor.id} SHA-256 mismatch: expected ${descriptor.sha256}, got ${digest}`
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
    throw new VocoderError("SESSION_FAILED", `Could not create session for ${descriptor.id}.`, {
      cause: error,
    });
  }

  if (session.inputNames && session.inputNames.length > 0) {
    const names = new Set(session.inputNames);
    if (!names.has("mel") || !names.has("f0")) {
      throw new VocoderError(
        "MODEL_CONTRACT",
        `${descriptor.id} inputs are ${session.inputNames.join(", ")}; expected mel and f0.`
      );
    }
  }

  return {
    session,
    ort: options.ort,
    descriptor,
    modelBytes: bytes.byteLength,
    loadMs: nowMs() - started,
    executionProviders: providers,
    melConfig: DEFAULT_MEL_CONFIG,
  };
}

export interface VocodeOptions {
  /** Undo the input peak scaling used by mel extraction (reference behaviour). */
  restoreInputGain?: boolean;
  /** Match output RMS to the source in voiced regions (for fair A/B). */
  levelMatch?: boolean;
  /** Optional warm-up run before the measured run. */
  warmup?: boolean;
}

export interface VocodeResult {
  /** Raw mono 44.1 kHz waveform. */
  audio: Float32Array;
  frames: number;
  inferenceMs: number;
  rtf: number;
  levelGain: number;
  mel: LogMelResult;
  warnings: string[];
}

/** Runs mel + target f0 through the vocoder. */
export async function vocodeMel(
  vocoder: VocoderSession,
  mel: LogMelResult,
  targetF0Hz: Float32Array,
  options: VocodeOptions = {}
): Promise<VocodeResult> {
  const frames = mel.frames;
  if (frames === 0) {
    return {
      audio: new Float32Array(0),
      frames: 0,
      inferenceMs: 0,
      rtf: 0,
      levelGain: 1,
      mel,
      warnings: ["No mel frames to vocode."],
    };
  }
  const f0 = new Float32Array(frames);
  const copy = Math.min(frames, targetF0Hz.length);
  f0.set(targetF0Hz.subarray(0, copy));
  for (let i = 0; i < frames; i++) {
    if (!(f0[i] > 0) || !Number.isFinite(f0[i])) f0[i] = 0;
  }

  const melTensor = new vocoder.ort.Tensor("float32", mel.mel, [1, frames, mel.nMels]);
  const f0Tensor = new vocoder.ort.Tensor("float32", f0, [1, frames]);
  const warnings: string[] = [];
  const started = nowMs();
  let output: { data: Float32Array | Float64Array; dims: readonly number[] };
  try {
    if (options.warmup) {
      // A short real forward pass warms WebGPU/WASM kernels. It is excluded
      // from the measured RTF, just like the reference server warm-up.
      const warmFrames = Math.min(frames, 8);
      const warmMel = new vocoder.ort.Tensor("float32", mel.mel.subarray(0, warmFrames * mel.nMels), [
        1,
        warmFrames,
        mel.nMels,
      ]);
      const warmF0 = new vocoder.ort.Tensor("float32", f0.subarray(0, warmFrames), [1, warmFrames]);
      await vocoder.session.run({ mel: warmMel, f0: warmF0 }, ["waveform"]);
    }
    const result = await vocoder.session.run({ mel: melTensor, f0: f0Tensor }, ["waveform"]);
    output = result.waveform as { data: Float32Array | Float64Array; dims: readonly number[] };
  } catch (error) {
    throw new VocoderError("INFERENCE_FAILED", "Vocoder inference failed.", { cause: error });
  }
  const inferenceMs = nowMs() - started;
  const raw = output.data instanceof Float32Array ? output.data : Float32Array.from(output.data);
  const audio = options.restoreInputGain === false ? raw.slice() : raw.map((value) => value / mel.inputGain);
  const duration = audio.length / mel.sampleRate;
  return {
    audio,
    frames,
    inferenceMs,
    rtf: duration > 0 ? inferenceMs / 1000 / duration : 0,
    levelGain: 1,
    mel,
    warnings,
  };
}

export interface NeuralResynthesisOptions extends VocodeOptions {
  /** Target per-frame pitch. When omitted the source track is used. */
  targetFrames?: Array<{
    timeSec: number;
    /** Performed/target MIDI; either name is accepted for convenience. */
    midi?: number;
    targetMidi?: number;
    sourceMidi?: number;
    voiced: boolean;
  }>;
  /** Source track used for level/formant comparisons and fallback targets. */
  sourceTrack?: NeuralPitchTrack;
  /** Input sample rate; output is returned at this rate. */
  sampleRate: number;
  startSec?: number;
  endSec?: number;
  maxSeconds?: number;
}

export interface NeuralResynthesisResult {
  audio: Float32Array;
  sampleRate: number;
  length: number;
  sourceLength: number;
  vocode: VocodeResult;
  targetF0Hz: Float32Array;
  warnings: string[];
}

function trackFramesToF0(
  frames: Array<{
    timeSec: number;
    midi?: number;
    targetMidi?: number;
    sourceMidi?: number;
    voiced: boolean;
  }>
): { times: Float32Array; hz: Float32Array } {
  const times = new Float32Array(frames.length);
  const hz = new Float32Array(frames.length);
  for (let i = 0; i < frames.length; i++) {
    times[i] = frames[i].timeSec;
    const midi = frames[i].midi ?? frames[i].targetMidi ?? frames[i].sourceMidi ?? Number.NaN;
    hz[i] = frames[i].voiced && Number.isFinite(midi) ? 440 * Math.pow(2, (midi - 69) / 12) : 0;
  }
  return { times, hz };
}

/**
 * Offline pitch correction with a neural vocoder.
 *
 * Input is the original recording; `targetFrames` is the note-level corrected
 * pitch curve from `predictNoteTargets`. The output length matches the source
 * selection (mono, at the original sample rate).
 */
export async function resynthesizeWithVocoder(
  vocoder: VocoderSession,
  channels: Float32Array[],
  options: NeuralResynthesisOptions
): Promise<NeuralResynthesisResult> {
  const sampleRate = options.sampleRate;
  if (!(sampleRate > 0) || channels.length === 0) {
    throw new VocoderError("INPUT_INVALID", "Invalid audio for resynthesis.");
  }
  const sourceLength = channels[0].length;
  const start = Math.max(0, Math.round((options.startSec ?? 0) * sampleRate));
  const end = Math.max(
    start,
    Math.min(
      sourceLength,
      Math.round((options.endSec ?? sourceLength / sampleRate) * sampleRate)
    )
  );
  let mono = mixToMono(channels.map((channel) => channel.subarray(start, end)));
  const maxSamples = options.maxSeconds ? Math.round(options.maxSeconds * sampleRate) : Infinity;
  if (mono.length > maxSamples) {
    mono = mono.subarray(0, maxSamples);
  }
  const sourceDuration = mono.length / sampleRate;
  const warnings: string[] = [];

  const mono44 = sampleRate === DEFAULT_MEL_CONFIG.sampleRate
    ? mono
    : resampleSinc(mono, sampleRate, DEFAULT_MEL_CONFIG.sampleRate);
  const mel = extractLogMel(mono44, DEFAULT_MEL_CONFIG.sampleRate);

  let targetTimes: Float32Array;
  let targetHz: Float32Array;
  const timeOffset = start / sampleRate;
  if (options.targetFrames && options.targetFrames.length > 0) {
    const converted = trackFramesToF0(options.targetFrames);
    targetTimes = converted.times;
    targetHz = converted.hz;
  } else if (options.sourceTrack) {
    const converted = trackFramesToF0(options.sourceTrack.frames);
    targetTimes = converted.times;
    targetHz = converted.hz;
    warnings.push("No target curve supplied; resynthesising the source pitch (copy synthesis).");
  } else {
    throw new VocoderError(
      "INPUT_INVALID",
      "Resynthesis needs targetFrames or a source pitch track."
    );
  }

  // F0 frame times are absolute; the mel starts at the beginning of the
  // selected region. Shift the times so a non-zero startSec is handled.
  const relativeTimes = new Float32Array(targetTimes.length);
  for (let i = 0; i < targetTimes.length; i++) relativeTimes[i] = targetTimes[i] - timeOffset;
  const f0Mel = f0ToMelFrames(relativeTimes, targetHz, mel.frames, mel.config);
  const vocoded = await vocodeMel(vocoder, mel, f0Mel, options);

  // Match the selection length exactly, then return to the source rate.
  const targetLength = Math.round(sourceDuration * DEFAULT_MEL_CONFIG.sampleRate);
  let aligned = vocoded.audio;
  if (aligned.length > targetLength) aligned = aligned.subarray(0, targetLength);
  else if (aligned.length < targetLength) {
    const padded = new Float32Array(targetLength);
    padded.set(aligned);
    aligned = padded;
  }
  let out =
    sampleRate === DEFAULT_MEL_CONFIG.sampleRate
      ? aligned.slice()
      : resampleSinc(aligned, DEFAULT_MEL_CONFIG.sampleRate, sampleRate);

  let levelGain = 1;
  if (options.levelMatch !== false) {
    const sourceRms = rms(mono);
    const outRms = rms(out);
    if (sourceRms > 1e-6 && outRms > 1e-6) {
      levelGain = sourceRms / outRms;
      // A level match should correct normal vocoder gain, not hide a broken
      // render. Clamp to a musically plausible range and warn outside it.
      if (levelGain > 4 || levelGain < 0.25) {
        warnings.push(
          `Vocoder level differed by ${(20 * Math.log10(levelGain)).toFixed(1)} dB; ` +
            "level match was clamped, inspect the render."
        );
      }
      const applied = Math.max(0.25, Math.min(4, levelGain));
      for (let i = 0; i < out.length; i++) out[i] *= applied;
      levelGain = applied;
    }
  }

  // Safety limiter: never clip a converted asset.
  const scaled = scaleToPeak(out, 0.999);
  if (scaled.gain < 1) {
    out = scaled.data;
    warnings.push("Output was peak-limited to -0.01 dBFS.");
  }

  return {
    audio: out,
    sampleRate,
    length: out.length,
    sourceLength,
    vocode: { ...vocoded, levelGain },
    targetF0Hz: f0Mel,
    warnings,
  };
}

/**
 * Copy-synthesis sanity check: source f0 + source mel -> waveform. A working
 * vocoder should reproduce the source pitch and timbre. Used by the harness
 * before any corrected render is trusted.
 */
export async function copySynthesize(
  vocoder: VocoderSession,
  channels: Float32Array[],
  sampleRate: number,
  sourceTrack: NeuralPitchTrack,
  options: Omit<NeuralResynthesisOptions, "targetFrames" | "sourceTrack"> = {
    sampleRate,
  }
): Promise<NeuralResynthesisResult> {
  return resynthesizeWithVocoder(vocoder, channels, {
    ...options,
    sampleRate,
    sourceTrack,
  });
}

export function frameHz(frame: NeuralPitchFrame): number {
  return frame.voiced ? frame.frequencyHz : 0;
}
