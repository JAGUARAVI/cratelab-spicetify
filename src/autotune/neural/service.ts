/**
 * High-level neural Auto-Tune research entry points.
 *
 * Everything here is opt-in. `detectPitchWithFallback` never throws because a
 * model is unavailable: it falls back to the YIN track and records the exact
 * reason. The shipping DSP path is never imported or modified.
 */

import {
  NeuralPitchOptions,
  NeuralPitchTrack,
  OrtModuleLike,
} from "./types";
import { isNeuralAutotuneEnabled, NeuralFlagEnvironment } from "./flag";
import {
  detectPitchSwiftF0,
  loadSwiftF0,
  NeuralModelError,
  SwiftF0Session,
} from "./swiftf0";
import { detectPitchYinFrames } from "./yinFallback";
import { SWIFTF0_MODEL } from "./models";

export interface NeuralPitchDetectorConfig {
  /** Imported `onnxruntime-web` module. Required for the neural path. */
  ort?: OrtModuleLike;
  model?: string | Uint8Array | ArrayBuffer;
  executionProviders?: string[];
  verifyHash?: boolean;
  intraOpNumThreads?: number;
  /** Explicit override for tests/CLI; defaults to the feature flag. */
  enabled?: boolean;
  flagEnvironment?: NeuralFlagEnvironment;
}

export class NeuralPitchDetector {
  readonly enabled: boolean;
  private readonly config: NeuralPitchDetectorConfig;
  private session: SwiftF0Session | null = null;
  private loadPromise: Promise<SwiftF0Session> | null = null;
  private lastError: Error | null = null;

  constructor(config: NeuralPitchDetectorConfig = {}) {
    this.config = config;
    this.enabled = config.enabled ?? isNeuralAutotuneEnabled(config.flagEnvironment);
  }

  get ready(): boolean {
    return this.session !== null;
  }

  get error(): Error | null {
    return this.lastError;
  }

  /** Loads the model once. Concurrent callers share one promise. */
  async load(): Promise<SwiftF0Session> {
    if (this.session) return this.session;
    if (!this.enabled) {
      throw new NeuralModelError(
        "RUNTIME_MISSING",
        "Neural Auto-Tune is disabled. Set the research flag before loading SwiftF0."
      );
    }
    if (!this.config.ort) {
      throw new NeuralModelError(
        "RUNTIME_MISSING",
        "No ONNX Runtime Web module supplied to the neural detector."
      );
    }
    if (!this.config.model) {
      throw new NeuralModelError(
        "MODEL_MISSING",
        "No SwiftF0 model URL or bytes supplied to the neural detector."
      );
    }
    if (!this.loadPromise) {
      this.loadPromise = loadSwiftF0({
        ort: this.config.ort,
        model: this.config.model,
        executionProviders: this.config.executionProviders,
        verifyHash: this.config.verifyHash,
        intraOpNumThreads: this.config.intraOpNumThreads,
      }).then((session) => {
        this.session = session;
        return session;
      }).catch((error) => {
        this.lastError = error instanceof Error ? error : new Error(String(error));
        this.loadPromise = null;
        throw error;
      });
    }
    return this.loadPromise;
  }

  /** Neural-only detection. Throws if the model/runtime is unavailable. */
  async detect(
    channels: Float32Array[],
    sampleRate: number,
    options: NeuralPitchOptions = {}
  ): Promise<NeuralPitchTrack> {
    const session = await this.load();
    return detectPitchSwiftF0(session, channels, sampleRate, options);
  }

  dispose(): void {
    this.session?.session.release?.();
    this.session = null;
    this.loadPromise = null;
  }
}

/**
 * Runs neural detection when explicitly enabled and available, otherwise YIN.
 * The returned track always states which path produced it.
 */
export async function detectPitchWithFallback(
  detector: NeuralPitchDetector | null,
  channels: Float32Array[],
  sampleRate: number,
  options: NeuralPitchOptions = {}
): Promise<NeuralPitchTrack> {
  if (!detector || !detector.enabled) {
    return detectPitchYinFrames(channels, sampleRate, {
      ...options,
      source: "yin-fallback",
      fallbackReason: "Neural Auto-Tune feature flag is OFF.",
      modelId: "yin",
    });
  }
  try {
    return await detector.detect(channels, sampleRate, options);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return detectPitchYinFrames(channels, sampleRate, {
      ...options,
      source: "yin-fallback",
      fallbackReason: reason,
      modelId: SWIFTF0_MODEL.id,
    });
  }
}
