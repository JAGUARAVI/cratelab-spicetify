/**
 * Real-time monophonic Auto-Tune FX node.
 *
 * Signal path
 * -----------
 * 1. YIN pitch tracker (`YinAnalyzer` from `pitch.ts`) on a decimated, 40 ms
 *    window, analysed every ~4 ms.
 * 2. Target-note selection with key/scale targeting, correction range and a
 *    small hysteresis band so the target does not flicker between two notes.
 * 3. Per-sample one-pole retune smoothing where `retuneMs` is the time to 50%
 *    of the target, plus a slower transition glide between notes.
 * 4. Pitch-synchronous delay-line shifter: the read pointer runs at the
 *    corrected ratio; when the delay leaves a one-period window it is spliced
 *    by one whole input period and crossfaded with the previous tap. Both taps
 *    are one period apart, so the splice is phase aligned for a periodic input.
 * 5. Voiced/unvoiced gate and dry/wet mix, both smoothed to avoid clicks.
 *
 * Why `ScriptProcessorNode`
 * -------------------------
 * The Fusion graph is compiled synchronously (`createDspNode`) immediately
 * before both live playback and `OfflineAudioContext` renders. `AudioWorklet`
 * requires an asynchronous `audioWorklet.addModule()` and a module URL/blob,
 * which cannot be guaranteed to be ready at that synchronous compile point.
 * This file therefore uses a real `ScriptProcessorNode` DSP path (buffer size
 * 256 frames) so the node works identically live and in offline bounces. The
 * trade-offs are documented in `docs/AUTOTUNE.md`: main-thread processing,
 * ScriptProcessor double-buffering (measured 512 frames in Chromium), and no
 * formant shift in live mode.
 *
 * Formant shift is intentionally not exposed here. A delay-line pitch shifter
 * shifts the spectral envelope with the pitch; doing real formant preservation
 * or independent formant shifting requires the TD-PSOLA/source-filter studio
 * path (workstream A2). `AutotuneParams.formantSemitones` is accepted by the
 * shared contract but live mode reports `formantSemitones: 0`.
 */

import { PitchEstimate, YinAnalyzer, YinOptions } from "./pitch";
import {
  AUTOTUNE_DEFAULT_PARAMS,
  AutotuneParams,
  midiToFrequency,
  nearestAutotuneMidi,
  sanitizeAutotuneParams,
} from "./types";

export const AUTOTUNE_LIVE_LIMITS = Object.freeze({
  /** Lowest detected fundamental (Hz). */
  minFrequency: 65,
  /** Highest detected fundamental (Hz). */
  maxFrequency: 1200,
  /** Maximum analysis window length in seconds. */
  analysisSeconds: 0.04,
  /** Minimum analysis window length in seconds (high notes). */
  analysisMinSeconds: 0.02,
  /** Analysis hop in seconds. */
  analysisHopSeconds: 0.004,
  /** ScriptProcessor block size in frames. */
  blockFrames: 256,
  /** Target-note hysteresis in semitones. */
  targetHysteresisSemitones: 0.12,
  /** Gate open/close time in ms. */
  gateMs: 12,
  /** Parameter (mix) smoothing time in ms. */
  parameterSmoothMs: 10,
  /** Highest absolute live correction in semitones. */
  maxCorrectionSemitones: 16,
});

/** State exposed to the tuner/UI. All values are measured from real audio. */
export interface AutotuneLiveState {
  detectedMidi: number;
  detectedFrequency: number;
  confidence: number;
  targetMidi: number | null;
  targetFrequency: number;
  ratio: number;
  correctionSemitones: number;
  latencySamples: number;
  voiced: boolean;
  gate: number;
  /** Live mode does not implement formant shift; always 0. */
  formantSemitones: number;
  formantSupported: boolean;
}

/** One-pole coefficient for "time to 50%" behaviour. */
export function onePoleCoefficient(timeMs: number, rate: number): number {
  if (!(timeMs > 0) || !(rate > 0)) return 1;
  const seconds = timeMs / 1000;
  return 1 - Math.exp(-Math.LN2 / (seconds * rate));
}

/** Detector gate threshold derived from the `tracking` (0..1) parameter. */
export function autotuneMinConfidence(tracking: number): number {
  const t = Math.max(0, Math.min(1, Number.isFinite(tracking) ? tracking : 0.5));
  return 0.62 - 0.5 * t;
}

/** YIN CMNDF threshold derived from the `tracking` parameter. */
export function autotuneYinThreshold(tracking: number): number {
  const t = Math.max(0, Math.min(1, Number.isFinite(tracking) ? tracking : 0.5));
  return 0.22 - 0.14 * t;
}

/* -------------------------------------------------------------------------- */
/* Pitch tracking                                                             */
/* -------------------------------------------------------------------------- */

function nextPowerOfTwo(value: number): number {
  let n = 1;
  while (n < value) n <<= 1;
  return n;
}

function decimationFor(sampleRate: number): number {
  if (sampleRate > 72000) return 4;
  if (sampleRate > 36000) return 2;
  return 1;
}

/**
 * Preallocated YIN tracker. Feed it one mono sample at a time; `push` returns
 * true when a new analysis is available in the public fields. No allocations
 * occur after construction.
 */
export class PitchTracker {
  readonly hop: number;
  readonly windowSamples: number;
  private readonly maximumWindowSamples: number;
  private readonly minimumWindowSamples: number;
  private readonly history: Float32Array;
  private readonly historyMask: number;
  private readonly linear: Float32Array;
  private readonly decimated: Float32Array;
  private readonly decimation: number;
  private readonly maxAnalysisLength: number;
  private readonly analyser = new YinAnalyzer();
  private readonly options: YinOptions;
  private readonly raw: PitchEstimate = { frequency: 0, midi: 0, confidence: 0, period: 0 };
  private readonly originalSampleRate: number;

  private historyPos = 0;
  private filled = 0;
  private sinceAnalysis = 0;
  private activeWindowSamples: number;
  private activeAnalysisLength: number;

  frequency = 0;
  midi = Number.NaN;
  confidence = 0;
  periodSamples = 0;
  voiced = false;

  constructor(sampleRate: number) {
    const sr = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
    this.originalSampleRate = sr;
    this.decimation = decimationFor(sr);
    const wanted = Math.max(
      1024,
      Math.min(4096, Math.round(sr * AUTOTUNE_LIVE_LIMITS.analysisSeconds))
    );
    this.maximumWindowSamples = Math.floor(wanted / this.decimation) * this.decimation;
    const minimum = Math.max(512, Math.round(sr * AUTOTUNE_LIVE_LIMITS.analysisMinSeconds));
    this.minimumWindowSamples =
      Math.floor(minimum / this.decimation) * this.decimation;
    this.windowSamples = this.maximumWindowSamples;
    this.activeWindowSamples = this.windowSamples;
    const historySize = nextPowerOfTwo(this.maximumWindowSamples);
    this.history = new Float32Array(historySize);
    this.historyMask = historySize - 1;
    this.linear = new Float32Array(this.maximumWindowSamples);
    this.maxAnalysisLength = this.maximumWindowSamples / this.decimation;
    this.activeAnalysisLength = this.maxAnalysisLength;
    this.decimated = new Float32Array(this.maxAnalysisLength);
    this.hop = Math.max(32, Math.round(sr * AUTOTUNE_LIVE_LIMITS.analysisHopSeconds));
    this.options = {
      minFrequency: AUTOTUNE_LIVE_LIMITS.minFrequency,
      maxFrequency: AUTOTUNE_LIVE_LIMITS.maxFrequency,
      windowSize: this.maxAnalysisLength,
      threshold: autotuneYinThreshold(AUTOTUNE_DEFAULT_PARAMS.tracking),
    };
  }

  setTracking(tracking: number) {
    this.options.threshold = autotuneYinThreshold(tracking);
  }

  reset() {
    this.history.fill(0);
    this.linear.fill(0);
    this.decimated.fill(0);
    this.historyPos = 0;
    this.filled = 0;
    this.sinceAnalysis = 0;
    this.activeWindowSamples = this.maximumWindowSamples;
    this.activeAnalysisLength = this.maxAnalysisLength;
    this.options.windowSize = this.activeAnalysisLength;
    this.frequency = 0;
    this.midi = Number.NaN;
    this.confidence = 0;
    this.periodSamples = 0;
    this.voiced = false;
  }

  /** Returns true when this sample completed a new analysis frame. */
  push(sample: number): boolean {
    this.history[this.historyPos] = Number.isFinite(sample) ? sample : 0;
    this.historyPos = (this.historyPos + 1) & this.historyMask;
    if (this.filled < this.history.length) this.filled++;
    this.sinceAnalysis++;
    if (this.sinceAnalysis < this.hop) return false;
    this.sinceAnalysis = 0;
    if (this.filled < this.maximumWindowSamples) return false;

    // Around 3.5 periods is enough for YIN while staying short enough to follow
    // vibrato. Clamp to 20–40 ms so low notes still get a usable window.
    const desired = this.periodSamples > 0 ? this.periodSamples * 3.5 : this.maximumWindowSamples;
    const rounded = Math.round(desired / this.decimation) * this.decimation;
    this.activeWindowSamples = Math.max(
      this.minimumWindowSamples,
      Math.min(this.maximumWindowSamples, rounded)
    );
    this.activeAnalysisLength = this.activeWindowSamples / this.decimation;

    // Copy the most recent window in chronological order.
    let read =
      (this.historyPos - this.activeWindowSamples + this.history.length) & this.historyMask;
    for (let i = 0; i < this.activeWindowSamples; i++) {
      this.linear[i] = this.history[read];
      read = (read + 1) & this.historyMask;
    }

    // Average groups of samples before YIN: this is a mild anti-alias filter
    // and cuts the detector cost roughly in half at 44.1/48 kHz. The newest
    // frame is written at the end so the analyser's "last windowSize samples"
    // rule selects exactly this frame.
    const d = this.decimation;
    const offset = this.maxAnalysisLength - this.activeAnalysisLength;
    for (let i = 0; i < this.activeAnalysisLength; i++) {
      let sum = 0;
      const base = i * d;
      for (let j = 0; j < d; j++) sum += this.linear[base + j];
      this.decimated[offset + i] = sum / d;
    }
    this.options.windowSize = this.activeAnalysisLength;

    const analysed = this.analyser.analyze(
      this.decimated,
      this.originalSampleRate / this.decimation,
      this.options,
      this.raw
    );
    if (!analysed) {
      this.voiced = false;
      this.confidence = 0;
      return true;
    }
    this.voiced = true;
    this.frequency = analysed.frequency;
    this.midi = analysed.midi;
    this.confidence = analysed.confidence;
    this.periodSamples = analysed.period * this.decimation;
    return true;
  }
}

/* -------------------------------------------------------------------------- */
/* Target selection                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Select a target note for the current pitch centre. Hysteresis prevents
 * flicker at the midpoint between two allowed notes. Correction Range limits
 * the distance from the detected note before transpose; transpose is a musical
 * shift of the result, not an error the range should reject.
 */
export function selectAutotuneTarget(
  centerMidi: number,
  params: Pick<
    AutotuneParams,
    "mode" | "key" | "scale" | "rangeSemitones" | "transposeSemitones"
  >,
  currentTarget: number | null,
  confidence = 1
): number | null {
  if (!Number.isFinite(centerMidi) || confidence <= 0) return null;
  const note = nearestAutotuneMidi(centerMidi, params);
  if (!Number.isFinite(note)) return null;
  if (Math.abs(note - centerMidi) > params.rangeSemitones + 0.0001) return null;
  const candidate = note + params.transposeSemitones;
  if (currentTarget === null || !Number.isFinite(currentTarget)) return candidate;
  if (candidate === currentTarget) return currentTarget;
  const currentNote = currentTarget - params.transposeSemitones;
  const currentDistance = Math.abs(centerMidi - currentNote);
  const candidateDistance = Math.abs(centerMidi - note);
  const rangeExceeded = currentDistance > params.rangeSemitones + 0.25;
  if (
    rangeExceeded ||
    candidateDistance + AUTOTUNE_LIVE_LIMITS.targetHysteresisSemitones < currentDistance
  ) {
    return candidate;
  }
  return currentTarget;
}

/* -------------------------------------------------------------------------- */
/* Pitch shifter                                                              */
/* -------------------------------------------------------------------------- */

const RATIO_TABLE_SIZE = 4096;
const RATIO_MIN = -AUTOTUNE_LIVE_LIMITS.maxCorrectionSemitones;
const RATIO_MAX = AUTOTUNE_LIVE_LIMITS.maxCorrectionSemitones;
const RATIO_SCALE = RATIO_TABLE_SIZE / (RATIO_MAX - RATIO_MIN);
const RATIO_TABLE = new Float32Array(RATIO_TABLE_SIZE + 1);
for (let i = 0; i <= RATIO_TABLE_SIZE; i++) {
  RATIO_TABLE[i] = Math.pow(2, (RATIO_MIN + i / RATIO_SCALE) / 12);
}

function ratioForCorrection(semitones: number): number {
  const v = Math.max(RATIO_MIN, Math.min(RATIO_MAX, Number.isFinite(semitones) ? semitones : 0));
  const x = (v - RATIO_MIN) * RATIO_SCALE;
  const i = Math.min(RATIO_TABLE_SIZE - 1, Math.floor(x));
  const f = x - i;
  return RATIO_TABLE[i] + (RATIO_TABLE[i + 1] - RATIO_TABLE[i]) * f;
}

/** Cubic Hermite interpolation; no allocation and no guard branches. */
function hermite(y0: number, y1: number, y2: number, y3: number, x: number): number {
  const c0 = y1;
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * x + c2) * x + c1) * x + c0;
}

/* -------------------------------------------------------------------------- */
/* Processor                                                                  */
/* -------------------------------------------------------------------------- */

export class AutotuneProcessor {
  readonly sampleRate: number;
  readonly tracker: PitchTracker;

  private params: AutotuneParams = { ...AUTOTUNE_DEFAULT_PARAMS };
  private retuneCoefficient = 1;
  private transitionCoefficient = 1;
  private centerCoefficient = 0.03;
  private gateCoefficient = 0.1;
  private mixCoefficient = 0.1;

  private readonly ringSize: number;
  private readonly ringMask: number;
  private readonly ringL: Float32Array;
  private readonly ringR: Float32Array;
  private writeIndex = 0;

  private lastPeriodSamples: number;
  private delaySamples: number;
  private oldDelaySamples = 0;
  private crossfadePos = 0;
  private crossfadeLength = 0;

  private smoothedCorrection = 0;
  private desiredCorrection = 0;
  private gate = 0;
  private gateTarget = 0;
  private mixValue = 1;

  private centerMidi = Number.NaN;
  private detectedMidi = Number.NaN;
  private detectedFrequency = 0;
  private confidence = 0;
  private targetMidi: number | null = null;
  private glideMidi = Number.NaN;
  private lastTargetMidi: number | null = null;
  private holdSamples = 0;
  private elapsedSamples = 0;
  private voiced = false;
  private initialized = false;
  private forceTarget = true;

  constructor(sampleRate: number) {
    this.sampleRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
    this.tracker = new PitchTracker(this.sampleRate);
    this.retuneCoefficient = onePoleCoefficient(
      AUTOTUNE_DEFAULT_PARAMS.retuneMs,
      this.sampleRate
    );
    this.transitionCoefficient = onePoleCoefficient(
      AUTOTUNE_DEFAULT_PARAMS.transitionMs,
      this.sampleRate / this.tracker.hop
    );
    this.centerCoefficient = onePoleCoefficient(90, this.sampleRate / this.tracker.hop);
    this.gateCoefficient = onePoleCoefficient(
      AUTOTUNE_LIVE_LIMITS.gateMs,
      this.sampleRate
    );
    this.mixCoefficient = onePoleCoefficient(
      AUTOTUNE_LIVE_LIMITS.parameterSmoothMs,
      this.sampleRate
    );

    this.lastPeriodSamples = this.sampleRate / 220;
    this.delaySamples = this.lastPeriodSamples * 0.75;

    const maxPeriod = this.sampleRate / AUTOTUNE_LIVE_LIMITS.minFrequency;
    this.ringSize = nextPowerOfTwo(Math.max(2048, Math.ceil(maxPeriod * 4)));
    this.ringMask = this.ringSize - 1;
    this.ringL = new Float32Array(this.ringSize);
    this.ringR = new Float32Array(this.ringSize);
  }

  /** Apply a shared `AutotuneParams`-shaped record (usually a node param map). */
  setParams(raw: Partial<Record<keyof AutotuneParams, unknown>> | null | undefined) {
    const next = sanitizeAutotuneParams(raw);
    const previous = this.params;
    this.params = next;
    this.tracker.setTracking(next.tracking);
    this.retuneCoefficient = onePoleCoefficient(next.retuneMs, this.sampleRate);
    this.transitionCoefficient = onePoleCoefficient(
      next.transitionMs,
      this.sampleRate / this.tracker.hop
    );
    if (!this.initialized) {
      this.mixValue = next.mix;
      this.initialized = true;
    }
    if (
      next.key !== previous.key ||
      next.scale !== previous.scale ||
      next.mode !== previous.mode ||
      next.transposeSemitones !== previous.transposeSemitones
    ) {
      this.forceTarget = true;
    }
    // Live formant shift is not implemented; keep the shared field pinned to 0
    // so no downstream code can mistake it for a processed value.
    next.formantSemitones = 0;
  }

  reset() {
    this.tracker.reset();
    this.ringL.fill(0);
    this.ringR.fill(0);
    this.writeIndex = 0;
    this.lastPeriodSamples = this.sampleRate / 220;
    this.delaySamples = this.lastPeriodSamples * 0.75;
    this.oldDelaySamples = this.delaySamples;
    this.crossfadePos = 0;
    this.crossfadeLength = 0;
    this.smoothedCorrection = 0;
    this.desiredCorrection = 0;
    this.gate = 0;
    this.gateTarget = 0;
    this.centerMidi = Number.NaN;
    this.detectedMidi = Number.NaN;
    this.detectedFrequency = 0;
    this.confidence = 0;
    this.targetMidi = null;
    this.glideMidi = Number.NaN;
    this.lastTargetMidi = null;
    this.holdSamples = 0;
    this.elapsedSamples = 0;
    this.voiced = false;
    this.forceTarget = true;
  }

  /** Process planar channel arrays. Output may alias input (in-place is safe). */
  processBlock(
    input: ArrayLike<Float32Array>,
    output: ArrayLike<Float32Array>,
    frames: number
  ) {
    if (!output || output.length === 0) return;
    const outL = output[0];
    if (!outL) return;
    const inL = input && input.length > 0 && input[0] ? input[0] : outL;
    const inR = input && input.length > 1 && input[1] ? input[1] : inL;
    const outR = output.length > 1 && output[1] ? output[1] : outL;
    this.processSamples(inL, inR, outL, outR, frames);
  }

  /** Zero-allocation per-frame loop; called from the ScriptProcessor callback. */
  processSamples(
    inL: Float32Array,
    inR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    frames: number
  ) {
    const count = Math.min(frames, outL.length, outR.length);
    const mask = this.ringMask;
    const ringL = this.ringL;
    const ringR = this.ringR;

    for (let n = 0; n < count; n++) {
      const dryL = Number.isFinite(inL[n]) ? inL[n] : 0;
      const dryR = Number.isFinite(inR[n]) ? inR[n] : 0;

      if (this.tracker.push(0.5 * (dryL + dryR))) this.updateTarget();

      this.smoothedCorrection +=
        (this.desiredCorrection - this.smoothedCorrection) * this.retuneCoefficient;
      const ratio = ratioForCorrection(this.smoothedCorrection);
      const drift = 1 - ratio;

      ringL[this.writeIndex] = dryL;
      ringR[this.writeIndex] = dryR;

      this.delaySamples += drift;
      const period = this.lastPeriodSamples;
      const low = Math.max(4, period * 0.25);
      const high = Math.max(low + 8, period * 1.25);
      let wetL: number;
      let wetR: number;

      if (this.crossfadePos < this.crossfadeLength) {
        this.oldDelaySamples += drift;
        const t = this.crossfadePos / this.crossfadeLength;
        const previousL = this.readSample(ringL, this.writeIndex, this.oldDelaySamples, mask);
        const previousR = this.readSample(ringR, this.writeIndex, this.oldDelaySamples, mask);
        const currentL = this.readSample(ringL, this.writeIndex, this.delaySamples, mask);
        const currentR = this.readSample(ringR, this.writeIndex, this.delaySamples, mask);
        wetL = previousL + (currentL - previousL) * t;
        wetR = previousR + (currentR - previousR) * t;
        this.crossfadePos++;
      } else {
        if (this.delaySamples < low) {
          this.oldDelaySamples = this.delaySamples;
          this.delaySamples += period;
          this.beginCrossfade();
        } else if (this.delaySamples > high) {
          this.oldDelaySamples = this.delaySamples;
          this.delaySamples -= period;
          this.beginCrossfade();
        }
        wetL = this.readSample(ringL, this.writeIndex, this.delaySamples, mask);
        wetR = this.readSample(ringR, this.writeIndex, this.delaySamples, mask);
      }

      this.gate += (this.gateTarget - this.gate) * this.gateCoefficient;
      const gate = this.gate;
      if (gate < 0.0005 && this.gateTarget === 0) {
        this.smoothedCorrection = 0;
        this.delaySamples = this.lastPeriodSamples * 0.75;
        this.oldDelaySamples = this.delaySamples;
        this.crossfadePos = 0;
        this.crossfadeLength = 0;
        // A long unvoiced gap invalidates the pitch centre; start fresh so a
        // new note is not pulled toward the old phrase's scale position.
        this.centerMidi = Number.NaN;
        this.glideMidi = Number.NaN;
      }

      const correctedL = wetL * gate + dryL * (1 - gate);
      const correctedR = wetR * gate + dryR * (1 - gate);
      this.mixValue += (this.params.mix - this.mixValue) * this.mixCoefficient;
      const mix = this.mixValue;
      outL[n] = correctedL * mix + dryL * (1 - mix);
      outR[n] = correctedR * mix + dryR * (1 - mix);

      this.writeIndex = (this.writeIndex + 1) & mask;
      this.elapsedSamples++;
      if (this.holdSamples < 0x7fffffff) this.holdSamples++;
    }
  }

  private beginCrossfade() {
    this.crossfadePos = 0;
    const wanted = Math.round(this.lastPeriodSamples * 0.25);
    this.crossfadeLength = Math.max(8, Math.min(128, wanted));
  }

  private readSample(
    ring: Float32Array,
    writeIndex: number,
    delay: number,
    mask: number
  ): number {
    const position = writeIndex - delay;
    const base = Math.floor(position);
    const fraction = position - base;
    const i0 = (base - 1) & mask;
    const i1 = base & mask;
    const i2 = (base + 1) & mask;
    const i3 = (base + 2) & mask;
    return hermite(ring[i0], ring[i1], ring[i2], ring[i3], fraction);
  }

  private updateTarget() {
    const tracker = this.tracker;
    if (!tracker.voiced) {
      this.voiced = false;
      this.confidence = 0;
      this.gateTarget = 0;
      this.desiredCorrection = 0;
      this.targetMidi = null;
      this.lastTargetMidi = null;
      return;
    }

    const minConfidence = autotuneMinConfidence(this.params.tracking);
    if (tracker.confidence < minConfidence) {
      this.voiced = false;
      this.confidence = tracker.confidence;
      this.gateTarget = 0;
      this.desiredCorrection = 0;
      this.targetMidi = null;
      this.lastTargetMidi = null;
      return;
    }

    const detectedMidi = tracker.midi;
    if (!Number.isFinite(detectedMidi)) {
      this.voiced = false;
      this.gateTarget = 0;
      this.targetMidi = null;
      return;
    }

    this.voiced = true;
    this.detectedMidi = detectedMidi;
    this.detectedFrequency = tracker.frequency;
    this.confidence = tracker.confidence;
    if (tracker.periodSamples > 0) {
      if (this.lastPeriodSamples <= 0) this.lastPeriodSamples = tracker.periodSamples;
      else this.lastPeriodSamples += (tracker.periodSamples - this.lastPeriodSamples) * 0.5;
    }

    if (!Number.isFinite(this.centerMidi)) {
      this.centerMidi = detectedMidi;
    } else {
      this.centerMidi += (detectedMidi - this.centerMidi) * this.centerCoefficient;
    }

    const candidate = selectAutotuneTarget(
      this.centerMidi,
      this.params,
      this.forceTarget ? null : this.targetMidi,
      tracker.confidence
    );
    if (candidate === null) {
      this.targetMidi = null;
      this.gateTarget = 0;
      this.desiredCorrection = 0;
      this.forceTarget = false;
      return;
    }

    this.targetMidi = candidate;
    this.forceTarget = false;

    if (!Number.isFinite(this.glideMidi)) {
      this.glideMidi = candidate;
    } else {
      this.glideMidi += (candidate - this.glideMidi) * this.transitionCoefficient;
    }

    if (this.lastTargetMidi !== candidate) {
      this.lastTargetMidi = candidate;
      this.holdSamples = 0;
    }

    const deviation = Math.max(-2.5, Math.min(2.5, detectedMidi - this.centerMidi));
    const holdSeconds = this.holdSamples / this.sampleRate;
    const holdFactor = Math.min(1, holdSeconds / 0.45);
    const timeSeconds = this.elapsedSamples / this.sampleRate;
    // A deterministic, very slow drift (max ~3 cents) keeps perfectly sustained
    // notes from sounding frozen when Humanize is raised.
    const drift =
      this.params.humanize *
      0.03 *
      (0.6 * Math.sin(2 * Math.PI * 0.13 * timeSeconds) +
        0.4 * Math.sin(2 * Math.PI * 0.217 * timeSeconds + 1.7));

    const desiredOutputMidi =
      this.glideMidi + this.params.vibrato * deviation + drift;
    let correction = desiredOutputMidi - detectedMidi;
    // Relax the exact correction slightly on sustained notes.
    correction *= 1 - 0.12 * this.params.humanize * holdFactor;
    const maxCorrection = this.params.rangeSemitones + 2.5;
    this.desiredCorrection = Math.max(-maxCorrection, Math.min(maxCorrection, correction));
    this.gateTarget = 1;
  }

  /** Current measured state for the tuner/UI (allocates; do not call per sample). */
  getState(): AutotuneLiveState {
    return {
      detectedMidi: this.voiced ? this.detectedMidi : Number.NaN,
      detectedFrequency: this.voiced ? this.detectedFrequency : 0,
      confidence: this.voiced ? this.confidence : 0,
      targetMidi: this.targetMidi,
      targetFrequency:
        this.targetMidi === null ? 0 : midiToFrequency(this.targetMidi),
      ratio: ratioForCorrection(this.smoothedCorrection),
      correctionSemitones: this.smoothedCorrection,
      latencySamples: this.delaySamples,
      voiced: this.voiced,
      gate: this.gate,
      formantSemitones: 0,
      formantSupported: false,
    };
  }
}

/* -------------------------------------------------------------------------- */
/* Web Audio wrapper                                                          */
/* -------------------------------------------------------------------------- */

export interface AutotuneAudioNode {
  input: AudioNode;
  output: AudioNode;
  processor: AutotuneProcessor;
  updateParams: (raw: Partial<Record<keyof AutotuneParams, unknown>>) => void;
  dispose: () => void;
}

/**
 * Build a real `ScriptProcessorNode` with the DSP above. The same instance is
 * used live and in `OfflineAudioContext` bounces.
 */
export function createAutotuneAudioNode(
  ctx: BaseAudioContext,
  rawParams: Partial<Record<keyof AutotuneParams, unknown>> | null | undefined
): AutotuneAudioNode {
  if (typeof ctx.createScriptProcessor !== "function") {
    throw new Error(
      "Auto-Tune live node requires ScriptProcessorNode support in this Web Audio implementation."
    );
  }
  const node = ctx.createScriptProcessor(AUTOTUNE_LIVE_LIMITS.blockFrames, 2, 2);
  const processor = new AutotuneProcessor(ctx.sampleRate);
  processor.setParams(rawParams);

  node.onaudioprocess = (event: AudioProcessingEvent) => {
    const input = event.inputBuffer;
    const output = event.outputBuffer;
    const frames = output.length;
    const inL = input.getChannelData(0);
    const inR = input.numberOfChannels > 1 ? input.getChannelData(1) : inL;
    const outL = output.getChannelData(0);
    const outR = output.numberOfChannels > 1 ? output.getChannelData(1) : outL;
    processor.processSamples(inL, inR, outL, outR, frames);
  };

  return {
    input: node,
    output: node,
    processor,
    updateParams: (raw) => processor.setParams(raw),
    dispose: () => {
      node.onaudioprocess = null;
      node.disconnect();
      processor.reset();
    },
  };
}
