/**
 * Live tuner analysis for the Auto-Tune UI.
 *
 * The UI never invents pitch values: every frame is read from an
 * AnalyserNode-compatible source and run through the shared YIN detector in
 * `pitch.ts`. This module stays dependency-free and works in plain Node tests
 * by accepting any object that can fill a Float32 time-domain buffer.
 */

import { detectPitchYin } from "./pitch";
import {
  AutotuneParams,
  autotuneTargetMidi,
  frequencyToMidi,
} from "./types";

/** The subset of AnalyserNode used by the tuner (also easy to fixture in tests). */
export interface PitchFrameSource {
  fftSize?: number;
  frequencyBinCount?: number;
  getFloatTimeDomainData?(array: Float32Array<ArrayBuffer>): void;
  getByteTimeDomainData?(array: Uint8Array<ArrayBuffer>): void;
  /** Present on real AnalyserNodes; used when no explicit sampleRate is given. */
  context?: { sampleRate: number };
}

export type TunerStatus = "silent" | "unvoiced" | "out-of-range" | "correcting" | "in-tune";

export interface TunerFrame {
  /** performance.now()/ms timestamp supplied by the caller. */
  timestamp: number;
  /** Detected fundamental in Hz (0 when unvoiced). */
  frequency: number;
  /** Fractional MIDI note (NaN when unvoiced). */
  midi: number;
  /** YIN confidence 0..1. */
  confidence: number;
  /** Linear RMS of the analysis window. */
  rms: number;
  voiced: boolean;
  /** Nearest chromatic note (integer MIDI). */
  nearestMidi: number;
  /** Signed cents from the nearest chromatic note, -50..50. */
  cents: number;
  /** Scale/key target from the shared contract, or null outside range. */
  targetMidi: number | null;
  /** Signed cents from the detected pitch to the target (can exceed ±50). */
  targetCents: number | null;
  /** True when the detected pitch is within 5 cents of the target. */
  inTune: boolean;
  status: TunerStatus;
}

export interface TunerOptions {
  /** YIN analysis window. Defaults to 2048 samples (~43 ms at 48 kHz). */
  windowSize?: number;
  /** Analysis floor. Defaults to 65 Hz (C2). */
  minFrequency?: number;
  /** Analysis ceiling. Defaults to 1200 Hz (D6). */
  maxFrequency?: number;
  /** RMS below this is treated as silence. Defaults to 5e-4. */
  silenceRms?: number;
  /** Cents tolerance for the "in tune" indicator. Defaults to 5. */
  inTuneCents?: number;
  concertA?: number;
}

export const AUTOTUNE_DETECTION_WINDOW = 2048;
export const AUTOTUNE_MIN_FREQUENCY = 65;
export const AUTOTUNE_MAX_FREQUENCY = 1200;

function finitePositive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * `tracking` (0..1) is a real detector sensitivity control:
 * - raises the YIN first-dip threshold so weaker periodicity is accepted;
 * - lowers the confidence gate so quiet/breathy takes still track.
 * At 0 the detector is strict (studio-clean takes only); at 1 it tracks almost
 * anything periodic, at the cost of picking up noise.
 */
export function detectionSettings(tracking: number): {
  threshold: number;
  confidenceGate: number;
} {
  const t = clamp(Number.isFinite(tracking) ? tracking : 0.5, 0, 1);
  return {
    threshold: 0.08 + t * 0.24,
    confidenceGate: 0.5 - t * 0.38,
  };
}

function unvoicedFrame(
  timestamp: number,
  rms: number,
  status: TunerStatus
): TunerFrame {
  return {
    timestamp,
    frequency: 0,
    midi: Number.NaN,
    confidence: 0,
    rms,
    voiced: false,
    nearestMidi: Number.NaN,
    cents: 0,
    targetMidi: null,
    targetCents: null,
    inTune: false,
    status,
  };
}

function rmsOf(samples: ArrayLike<number>, from: number, size: number): number {
  let sum = 0;
  for (let i = 0; i < size; i++) {
    const value = Number(samples[from + i]) || 0;
    sum += value * value;
  }
  return Math.sqrt(sum / Math.max(1, size));
}

/**
 * Analyse a block of real time-domain samples (already de-interleaved mono).
 * Pure and allocation-light for the UI's 20-30 fps loop.
 */
export function analysePitchSamples(
  samples: Float32Array | number[],
  sampleRate: number,
  params: Pick<
    AutotuneParams,
    "mode" | "key" | "scale" | "rangeSemitones" | "transposeSemitones" | "tracking"
  >,
  timestamp = 0,
  options: TunerOptions = {}
): TunerFrame {
  if (!samples || !(sampleRate > 0) || samples.length < 64) {
    return unvoicedFrame(timestamp, 0, "silent");
  }
  const available = Math.floor(samples.length);
  const windowSize = Math.min(
    available,
    Math.max(128, Math.floor(options.windowSize ?? AUTOTUNE_DETECTION_WINDOW))
  );
  const from = available - windowSize;
  const rms = rmsOf(samples, from, windowSize);
  const silenceRms = options.silenceRms ?? 5e-4;
  if (rms < silenceRms) return unvoicedFrame(timestamp, rms, "silent");

  const { threshold, confidenceGate } = detectionSettings(params.tracking);
  const estimate = detectPitchYin(samples, sampleRate, {
    windowSize,
    threshold,
    minFrequency: options.minFrequency ?? AUTOTUNE_MIN_FREQUENCY,
    maxFrequency: options.maxFrequency ?? AUTOTUNE_MAX_FREQUENCY,
    concertA: options.concertA,
  });

  if (!estimate || estimate.confidence < confidenceGate) {
    return unvoicedFrame(timestamp, rms, "unvoiced");
  }

  const midi = Number.isFinite(estimate.midi)
    ? estimate.midi
    : frequencyToMidi(estimate.frequency, options.concertA);
  const nearestMidi = Math.round(midi);
  const cents = clamp((midi - nearestMidi) * 100, -50, 50);
  const targetMidi = autotuneTargetMidi(midi, params, estimate.confidence);
  const targetCents = targetMidi === null ? null : (targetMidi - midi) * 100;
  const inTuneCents = options.inTuneCents ?? 5;
  const inTune = targetMidi !== null && Math.abs(targetMidi - midi) * 100 <= inTuneCents;

  return {
    timestamp,
    frequency: estimate.frequency,
    midi,
    confidence: estimate.confidence,
    rms,
    voiced: true,
    nearestMidi,
    cents,
    targetMidi,
    targetCents,
    inTune,
    status: targetMidi === null ? "out-of-range" : inTune ? "in-tune" : "correcting",
  };
}

function readSourceSamples(
  source: PitchFrameSource,
  buffer: Float32Array<ArrayBuffer>
): boolean {
  if (typeof source.getFloatTimeDomainData === "function") {
    source.getFloatTimeDomainData(buffer);
    return true;
  }
  if (typeof source.getByteTimeDomainData === "function") {
    const bytes = new Uint8Array(buffer.length);
    source.getByteTimeDomainData(bytes);
    for (let i = 0; i < bytes.length; i++) buffer[i] = (bytes[i] - 128) / 128;
    return true;
  }
  return false;
}

/**
 * Stateful tracker used by the component. It owns the analyser buffer (no
 * allocation per frame), smooths the displayed pitch slightly and keeps a
 * scrolling history for the graph.
 */
export class AutotunePitchTracker {
  readonly sampleRate: number;
  readonly windowSize: number;
  private readonly options: TunerOptions;
  private buffer: Float32Array<ArrayBuffer> = new Float32Array(0);
  private smoothedMidi: number | null = null;
  private lastFrame: TunerFrame | null = null;

  constructor(sampleRate: number, windowSize = AUTOTUNE_DETECTION_WINDOW, options: TunerOptions = {}) {
    this.sampleRate = finitePositive(sampleRate, 48000);
    this.windowSize = Math.max(128, Math.floor(windowSize));
    this.options = options;
  }

  reset(): void {
    this.smoothedMidi = null;
    this.lastFrame = null;
  }

  /** Read one frame from a real AnalyserNode-like source. */
  update(
    source: PitchFrameSource | null | undefined,
    params: Pick<
      AutotuneParams,
      "mode" | "key" | "scale" | "rangeSemitones" | "transposeSemitones" | "tracking"
    >,
    timestamp = 0
  ): TunerFrame {
    if (!source) {
      const frame = unvoicedFrame(timestamp, 0, "silent");
      this.lastFrame = frame;
      return frame;
    }
    const fftSize =
      Number.isFinite(source.fftSize) && (source.fftSize ?? 0) > 0
        ? Math.floor(source.fftSize as number)
        : this.windowSize;
    if (this.buffer.length !== fftSize) {
      this.buffer = new Float32Array(fftSize);
    }
    if (!readSourceSamples(source, this.buffer)) {
      const frame = unvoicedFrame(timestamp, 0, "silent");
      this.lastFrame = frame;
      return frame;
    }

    const raw = analysePitchSamples(this.buffer, this.sampleRate, params, timestamp, {
      ...this.options,
      windowSize: Math.min(this.windowSize, fftSize),
    });

    if (!raw.voiced) {
      this.smoothedMidi = null;
      this.lastFrame = raw;
      return raw;
    }

    // Light smoothing removes detector jitter without hiding a real slide.
    // A note change larger than a semitone restarts from the raw value so fast
    // runs do not smear across the scale.
    const previous = this.smoothedMidi;
    const nextSmoothed =
      previous === null || Math.abs(raw.midi - previous) > 1
        ? raw.midi
        : previous + (raw.midi - previous) * 0.45;
    this.smoothedMidi = nextSmoothed;

    const nearestMidi = Math.round(nextSmoothed);
    const cents = clamp((nextSmoothed - nearestMidi) * 100, -50, 50);
    const targetMidi = autotuneTargetMidi(nextSmoothed, params, raw.confidence);
    const targetCents = targetMidi === null ? null : (targetMidi - nextSmoothed) * 100;
    const inTuneCents = this.options.inTuneCents ?? 5;
    const inTune =
      targetMidi !== null && Math.abs(targetMidi - nextSmoothed) * 100 <= inTuneCents;
    const frame: TunerFrame = {
      ...raw,
      midi: nextSmoothed,
      nearestMidi,
      cents,
      targetMidi,
      targetCents,
      inTune,
      status: targetMidi === null ? "out-of-range" : inTune ? "in-tune" : "correcting",
    };
    this.lastFrame = frame;
    return frame;
  }

  get current(): TunerFrame | null {
    return this.lastFrame;
  }
}

export interface PitchHistoryPoint {
  timestamp: number;
  midi: number | null;
  targetMidi: number | null;
  confidence: number;
  cents: number;
}

/** Bounded scrolling history for the pitch graph. */
export class TunerHistory {
  readonly maxDurationMs: number;
  private points: PitchHistoryPoint[] = [];

  constructor(maxDurationMs = 8000) {
    this.maxDurationMs = Math.max(1000, maxDurationMs);
  }

  push(frame: TunerFrame): void {
    this.points.push({
      timestamp: frame.timestamp,
      midi: frame.voiced ? frame.midi : null,
      targetMidi: frame.voiced ? frame.targetMidi : null,
      confidence: frame.confidence,
      cents: frame.cents,
    });
    this.trim(frame.timestamp);
  }

  private trim(now: number): void {
    const cutoff = now - this.maxDurationMs;
    let remove = 0;
    while (remove < this.points.length && this.points[remove].timestamp < cutoff) remove++;
    if (remove > 0) this.points.splice(0, remove);
  }

  pointsSince(now: number): PitchHistoryPoint[] {
    this.trim(now);
    return this.points;
  }

  get size(): number {
    return this.points.length;
  }

  clear(): void {
    this.points = [];
  }
}

/** Resolve a workable sample rate for an analyser or stream-backed panel. */
export function resolveSampleRate(
  source: PitchFrameSource | null | undefined,
  explicit?: number
): number {
  if (Number.isFinite(explicit) && (explicit as number) > 0) return explicit as number;
  const contextRate = source?.context?.sampleRate;
  if (Number.isFinite(contextRate) && (contextRate as number) > 0) return contextRate as number;
  return 48000;
}

/** Human-readable label for a tuner status. */
export function tunerStatusLabel(status: TunerStatus): string {
  switch (status) {
    case "silent":
      return "No signal";
    case "unvoiced":
      return "Unpitched";
    case "out-of-range":
      return "Outside range";
    case "in-tune":
      return "In tune";
    case "correcting":
      return "Correcting";
  }
}
