/**
 * Shared contracts for the neural Auto-Tune research path.
 *
 * These types are dependency-free and safe to import from the browser, a
 * worker and plain Node tests. No Web Audio, ONNX or DOM type is required.
 */

export type NeuralPitchSource = "neural" | "yin-fallback";

/** One analysis frame. `midi` is NaN when the frame is unvoiced. */
export interface NeuralPitchFrame {
  timeSec: number;
  frequencyHz: number;
  midi: number;
  confidence: number;
  voiced: boolean;
  loudnessDb: number;
}

export interface NeuralPitchTrack {
  frames: NeuralPitchFrame[];
  hopSec: number;
  sampleRate: number;
  source: NeuralPitchSource;
  modelId: string;
  /** Set when the neural model failed and the YIN fallback produced the track. */
  fallbackReason?: string;
  warnings: string[];
  /** Wall-clock analysis cost in milliseconds (inference + preprocessing). */
  analysisMs: number;
}

export interface NeuralPitchOptions {
  /** Lowest F0 the detector may report. SwiftF0 supports 46.875 Hz. */
  fmin?: number;
  /** Highest F0. SwiftF0 supports 2093.75 Hz. */
  fmax?: number;
  /** Confidence at/above which a frame is voiced. SwiftF0 is calibrated at 0.5. */
  voicedThreshold?: number;
  /** Reject frames quieter than this peak amplitude (SwiftF0 uses 1e-3). */
  silencePeak?: number;
  /** Analyse only this time range (seconds). */
  startSec?: number;
  endSec?: number;
  /** Called with 0..1 while a long file is analysed. */
  onProgress?: (fraction: number) => void;
}

export interface NeuralPitchDetectionResult {
  track: NeuralPitchTrack;
  /** Milliseconds spent in ONNX session creation, when measured. */
  modelLoadMs?: number;
  /** Execution providers actually used by ONNX Runtime Web. */
  executionProviders?: string[];
}

/** Minimal tensor shape used by the ONNX Runtime Web/node bridge. */
export interface OrtTensorLike {
  readonly data: Float32Array | Float64Array | Int32Array | BigInt64Array;
  readonly dims: readonly number[];
}

export interface OrtSessionLike {
  run(
    feeds: Record<string, unknown>,
    fetches?: string[] | null,
    options?: unknown
  ): Promise<Record<string, OrtTensorLike>>;
  release?(): Promise<void>;
  inputNames?: readonly string[];
  outputNames?: readonly string[];
}

export interface OrtTensorConstructor {
  new (
    type: "float32" | "float64" | "int32" | "int64",
    data: Float32Array | Float64Array | Int32Array | BigInt64Array,
    dims: readonly number[]
  ): unknown;
}

/**
 * Subset of the `onnxruntime-web` module that the research code uses. The
 * caller owns the import so the production bundle never pulls ORT in.
 */
export interface OrtModuleLike {
  Tensor: OrtTensorConstructor;
  InferenceSession: {
    create(
      model: string | Uint8Array | ArrayBuffer,
      options?: {
        executionProviders?: string[];
        graphOptimizationLevel?: "disabled" | "basic" | "extended" | "all";
        intraOpNumThreads?: number;
        interOpNumThreads?: number;
      }
    ): Promise<OrtSessionLike>;
  };
  env?: unknown;
}

export type NeuralModelKind = "f0" | "vocoder";

export interface NeuralModelDescriptor {
  id: string;
  kind: NeuralModelKind;
  version: string;
  /** Canonical download URL used by the fetch script. */
  url: string;
  /** SHA-256 of the exact file, lower-case hex. */
  sha256: string;
  bytes: number;
  licence: {
    name: string;
    spdx: string;
    url: string;
    commercialUse: boolean;
    notes: string;
  };
  input: string;
  output: string;
  browser: {
    runtime: "onnxruntime-web";
    minRuntimeVersion: string;
    executionProviders: string[];
    /** Approximate on-disk/download size of the runtime variant, not the model. */
    runtimeAssetMB: number;
  };
  researchOnly: boolean;
  /** True when a second explicit non-commercial opt-in is required. */
  requiresNonCommercialOptIn: boolean;
}

export interface NeuralNote {
  /** Note start in seconds. */
  startSec: number;
  /** Note end in seconds. */
  endSec: number;
  /** Robust stationary pitch of the performed note, in MIDI. */
  sourceMidi: number;
  /** Context-aware note centre chosen as the target, in MIDI. */
  targetMidi: number;
  /** Median detector confidence inside the note. */
  confidence: number;
  /** Number of voiced analysis frames. */
  voicedFrames: number;
  /** Pitch range (5th..95th percentile) inside the note, semitones. */
  contourRangeSemitones: number;
  /** True when the target differs from the source centre by > 1 cent. */
  corrected: boolean;
  /** Why the note was left uncorrected, when applicable. */
  reason?: "low-confidence" | "too-short" | "outside-range" | "unvoiced" | "preserve";
  /** Detector frames covered by this note (indices into the source track). */
  firstFrame: number;
  lastFrame: number;
}

export interface NeuralNoteTargetFrame {
  timeSec: number;
  /** Performed pitch (MIDI, NaN unvoiced). */
  sourceMidi: number;
  /** Context-aware target pitch that preserves the performed contour (MIDI). */
  targetMidi: number;
  voiced: boolean;
  noteIndex: number;
}

export type KeyMode = "major" | "minor";

export interface NeuralKeyEstimate {
  tonic: number;
  mode: KeyMode;
  confidence: number;
  /** Note names in scale order, for diagnostics. */
  scale: number[];
}

/** Optional chord context. Times are seconds; pitches are pitch classes. */
export interface NeuralChordSegment {
  startSec: number;
  endSec: number;
  rootPitchClass: number;
  /** Semitone intervals above the root: major [0,4,7], minor [0,3,7], etc. */
  intervals: number[];
}

/** Direct MIDI target notes (score/MIDI-follow mode). */
export interface NeuralMidiTargetNote {
  midi: number;
  startSec: number;
  endSec: number;
}

export interface NoteTargetOptions {
  /** Key/scale context. When omitted, the key is estimated from the notes. */
  key?: number;
  scale?: string;
  mode?: "scale" | "chromatic";
  /** Correction strength, 0..1. */
  strength?: number;
  /** Notes shorter than this are left alone. Default 80 ms. */
  minNoteSec?: number;
  /** Notes with median confidence below this are left alone. Default 0.35. */
  minConfidence?: number;
  /** Largest accepted correction in semitones. Default 3. */
  maxCorrectionSemitones?: number;
  /** Retain the performed intra-note contour (vibrato/slides). Default true. */
  preserveContour?: boolean;
  /** Transition between note centres in ms. Default 35 ms. */
  transitionMs?: number;
  /** Optional score/MIDI targets. These override scale inference per note. */
  midiTargets?: NeuralMidiTargetNote[];
  /** Optional chord timeline used for ambiguous notes. */
  chords?: NeuralChordSegment[];
  /** Detector hop in seconds (used to build frames). */
  hopSec?: number;
}

export interface NoteTargetPrediction {
  notes: NeuralNote[];
  frames: NeuralNoteTargetFrame[];
  key: NeuralKeyEstimate;
  appliedKey: number;
  appliedScale: string;
  appliedMode: "scale" | "chromatic";
  warnings: string[];
}
