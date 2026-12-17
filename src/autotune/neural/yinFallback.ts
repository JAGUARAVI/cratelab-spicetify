/**
 * YIN fallback for the neural path.
 *
 * The shipping DSP detector (`src/autotune/pitch.ts`) remains untouched. This
 * adapter runs the same YIN kernel over a decimated mono copy at a 10 ms hop
 * so the neural and fallback tracks share a frame contract and can be compared
 * directly. It is also the real fallback when ONNX Runtime or the model is
 * unavailable.
 */

import { PitchEstimate, YinAnalyzer } from "../pitch";
import {
  NeuralPitchFrame,
  NeuralPitchOptions,
  NeuralPitchTrack,
  NeuralPitchSource,
} from "./types";
import { nowMs } from "./swiftf0";
import { mixToMono } from "./resample";

export const YIN_FALLBACK_HOP_SECONDS = 0.01;
const ANALYSIS_TARGET_RATE = 16000;

export interface YinTrackOptions extends NeuralPitchOptions {
  source?: NeuralPitchSource;
  fallbackReason?: string;
  modelId?: string;
}

function decimate(
  input: Float32Array,
  sampleRate: number
): { data: Float32Array; rate: number; factor: number } {
  const factor = Math.max(1, Math.round(sampleRate / ANALYSIS_TARGET_RATE));
  const rate = sampleRate / factor;
  if (factor === 1) return { data: input, rate, factor };
  const length = Math.floor(input.length / factor);
  const out = new Float32Array(length);
  const inv = 1 / factor;
  for (let i = 0; i < length; i++) {
    let sum = 0;
    const base = i * factor;
    for (let k = 0; k < factor; k++) sum += input[base + k] || 0;
    out[i] = sum * inv;
  }
  return { data: out, rate, factor };
}

/** Frame-wise YIN using the shared `YinAnalyzer`. */
export function detectPitchYinFrames(
  channels: Float32Array[],
  sampleRate: number,
  options: YinTrackOptions = {}
): NeuralPitchTrack {
  const started = nowMs();
  const warnings: string[] = [];
  if (channels.length === 0 || channels[0].length === 0) {
    return {
      frames: [],
      hopSec: YIN_FALLBACK_HOP_SECONDS,
      sampleRate,
      source: options.source ?? "yin-fallback",
      modelId: options.modelId ?? "yin",
      fallbackReason: options.fallbackReason,
      warnings: ["No audio to analyse."],
      analysisMs: 0,
    };
  }
  const start = Math.max(0, Math.round((options.startSec ?? 0) * sampleRate));
  const end = Math.max(
    start,
    Math.min(
      channels[0].length,
      Math.round((options.endSec ?? channels[0].length / sampleRate) * sampleRate)
    )
  );
  const mono = mixToMono(channels.map((channel) => channel.subarray(start, end)));
  const { data, rate, factor } = decimate(mono, sampleRate);
  const hopOriginal = Math.max(1, Math.round(sampleRate * YIN_FALLBACK_HOP_SECONDS));
  const hop = Math.max(1, Math.round(hopOriginal / factor));
  const windowSize = Math.max(
    512,
    Math.ceil((rate / 55) * 2.4),
    Math.ceil(rate * 0.04)
  );
  const half = Math.floor(windowSize / 2);
  const analyzer = new YinAnalyzer();
  const frames: NeuralPitchFrame[] = [];
  const threshold = options.voicedThreshold ?? 0.5;
  const estimate: PitchEstimate = { frequency: 0, midi: 0, confidence: 0, period: 0 };

  for (let center = half; center < data.length - half; center += hop) {
    // A small energy gate mirrors the neural silence gate.
    let energy = 0;
    for (let i = center - half; i < center + half; i++) energy += data[i] * data[i];
    let loudnessDb = 20 * Math.log10(Math.max(1e-7, Math.sqrt(energy / windowSize)));
    if (loudnessDb < -80) loudnessDb = -80;
    const window = data.subarray(center - half, center + half);
    const result = analyzer.analyze(
      window,
      rate,
      {
        minFrequency: options.fmin ?? 55,
        maxFrequency: options.fmax ?? 1200,
        windowSize,
        threshold: 0.14,
      },
      estimate
    );
    const confidence = result ? result.confidence : 0;
    const voiced = !!result && confidence >= threshold;
    frames.push({
      timeSec: (start + center * factor) / sampleRate,
      frequencyHz: voiced ? result!.frequency : 0,
      midi: voiced ? result!.midi : Number.NaN,
      confidence,
      voiced,
      loudnessDb,
    });
  }

  return {
    frames,
    hopSec: YIN_FALLBACK_HOP_SECONDS,
    sampleRate,
    source: options.source ?? "yin-fallback",
    modelId: options.modelId ?? "yin",
    fallbackReason: options.fallbackReason,
    warnings,
    analysisMs: nowMs() - started,
  };
}
