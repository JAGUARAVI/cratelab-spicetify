/**
 * CrateLab dynamics DSP kernels.
 *
 * Every kernel in this file is implemented inside one self-contained factory
 * function so the exact same code can run:
 *   1. directly in Node (unit tests / offline analysis), and
 *   2. inside an AudioWorklet, by embedding `createDynamicsDsp.toString()` in
 *      the processor module (see `worklet.ts`).
 *
 * That gives us a single source of truth for live playback, offline bounce and
 * tests — there is no second "worklet copy" of the algorithms that could drift.
 *
 * The factory must therefore stay self-contained: no imports, no references to
 * module scope, no TypeScript enums/namespaces, no top-level constants. Types
 * are erased, so type-only references outside the factory are fine.
 */

export interface DynamicsParams {
  [key: string]: number | string | boolean | undefined;
}

export interface DynamicsMeters {
  /** Broadband gain reduction in dB (positive = reducing). */
  gainReductionDb: number;
  /** Per-band gain reduction in dB (multiband / dynamic EQ). */
  bandGainReductionDb: number[];
  /** Estimated true peak of the processed output in dBTP. */
  truePeakDb: number;
  /** Sample peak of the processed output in dBFS. */
  outputPeakDb: number;
  /** Processing latency introduced by lookahead, in samples. */
  latencySamples: number;
}

export interface DynamicsProcessor {
  readonly kind: string;
  setParams(params: DynamicsParams): void;
  reset(): void;
  process(
    left: Float32Array,
    right: Float32Array,
    outLeft: Float32Array,
    outRight: Float32Array,
    frames: number
  ): void;
  meters(): DynamicsMeters;
  latencySamples(): number;
  /** Number of processing bands (1 for broadband processors). */
  bandCount(): number;
}

export interface DynamicsDspFactory {
  create(kind: string, sampleRate: number, params: DynamicsParams): DynamicsProcessor;
  /** Returns [low, mid, high] RMS after a steady sine passes the LR4 split. */
  crossoverIsolation(
    sampleRate: number,
    split1: number,
    split2: number,
    toneHz: number,
    amplitude: number,
    frames: number
  ): number[];
  kinds(): string[];
}

export type DynamicsKind =
  | "dyneq"
  | "multiband"
  | "transient"
  | "deesser"
  | "gate"
  | "limiter"
  | "mastering";

export const DYNAMICS_KINDS: DynamicsKind[] = [
  "dyneq",
  "multiband",
  "transient",
  "deesser",
  "gate",
  "limiter",
  "mastering",
];

const EMPTY_METERS: DynamicsMeters = {
  gainReductionDb: 0,
  bandGainReductionDb: [],
  truePeakDb: -Infinity,
  outputPeakDb: -Infinity,
  latencySamples: 0,
};

/** Meter snapshot used when no signal has been processed yet. */
export function emptyDynamicsMeters(): DynamicsMeters {
  return {
    ...EMPTY_METERS,
    bandGainReductionDb: [],
  };
}

/**
 * The real DSP implementation. Self-contained by design — see the file header.
 */
export function createDynamicsDsp(): DynamicsDspFactory {
  const TWO_PI = Math.PI * 2;

  function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function num(params: DynamicsParams, key: string, def: number, lo: number, hi: number): number {
    const raw = params[key];
    const v = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
    return Number.isFinite(v) ? clamp(v, lo, hi) : def;
  }

  function bool(params: DynamicsParams, key: string, def: boolean): boolean {
    const raw = params[key];
    if (typeof raw === "boolean") return raw;
    if (raw === "false" || raw === 0 || raw === "0") return false;
    if (raw === "true" || raw === 1 || raw === "1") return true;
    return def;
  }

  function choice(params: DynamicsParams, key: string, def: string): string {
    const raw = params[key];
    return typeof raw === "string" && raw.length > 0 ? raw : def;
  }

  function dbToGain(db: number): number {
    return Math.pow(10, db / 20);
  }

  function gainToDb(gain: number): number {
    return 20 * Math.log10(Math.max(1e-12, gain));
  }

  /** One-pole smoothing coefficient for a time constant in seconds. */
  function coefFor(seconds: number, sampleRate: number): number {
    if (!(seconds > 0)) return 0;
    return Math.exp(-1 / Math.max(1, seconds * sampleRate));
  }

  /** Soft-knee gain computer returning positive gain reduction in dB. */
  function computeReduction(
    levelDb: number,
    thresholdDb: number,
    ratio: number,
    kneeDb: number
  ): number {
    if (!Number.isFinite(levelDb)) return 0;
    const over = levelDb - thresholdDb;
    const slope = 1 - 1 / Math.max(1, ratio);
    if (kneeDb <= 0.01) return over > 0 ? over * slope : 0;
    if (over <= -kneeDb * 0.5) return 0;
    if (over >= kneeDb * 0.5) return over * slope;
    const x = over + kneeDb * 0.5;
    return (slope * x * x) / (2 * kneeDb);
  }

  /** RBJ biquad with per-channel direct-form-2-transposed state. */
  class Biquad {
    b0 = 1;
    b1 = 0;
    b2 = 0;
    a1 = 0;
    a2 = 0;
    z1 = [0, 0];
    z2 = [0, 0];

    reset(): void {
      this.z1[0] = this.z1[1] = 0;
      this.z2[0] = this.z2[1] = 0;
    }

    setNormalized(b0: number, b1: number, b2: number, a0: number, a1: number, a2: number): void {
      const inv = 1 / a0;
      this.b0 = b0 * inv;
      this.b1 = b1 * inv;
      this.b2 = b2 * inv;
      this.a1 = a1 * inv;
      this.a2 = a2 * inv;
    }

    setPeaking(fs: number, f0: number, q: number, dbGain: number): void {
      const A = Math.pow(10, dbGain / 40);
      const w0 = (TWO_PI * clamp(f0, 10, fs * 0.49)) / fs;
      const cosw = Math.cos(w0);
      const alpha = Math.sin(w0) / (2 * Math.max(0.05, q));
      this.setNormalized(
        1 + alpha * A,
        -2 * cosw,
        1 - alpha * A,
        1 + alpha / A,
        -2 * cosw,
        1 - alpha / A
      );
    }

    setBandpass(fs: number, f0: number, q: number): void {
      const w0 = (TWO_PI * clamp(f0, 10, fs * 0.49)) / fs;
      const cosw = Math.cos(w0);
      const alpha = Math.sin(w0) / (2 * Math.max(0.05, q));
      // Constant skirt gain (0 dB peak).
      this.setNormalized(alpha, 0, -alpha, 1 + alpha, -2 * cosw, 1 - alpha);
    }

    setLowpass(fs: number, f0: number, q: number): void {
      const w0 = (TWO_PI * clamp(f0, 10, fs * 0.49)) / fs;
      const cosw = Math.cos(w0);
      const alpha = Math.sin(w0) / (2 * Math.max(0.05, q));
      this.setNormalized((1 - cosw) * 0.5, 1 - cosw, (1 - cosw) * 0.5, 1 + alpha, -2 * cosw, 1 - alpha);
    }

    setHighpass(fs: number, f0: number, q: number): void {
      const w0 = (TWO_PI * clamp(f0, 10, fs * 0.49)) / fs;
      const cosw = Math.cos(w0);
      const alpha = Math.sin(w0) / (2 * Math.max(0.05, q));
      this.setNormalized((1 + cosw) * 0.5, -(1 + cosw), (1 + cosw) * 0.5, 1 + alpha, -2 * cosw, 1 - alpha);
    }

    setLowShelf(fs: number, f0: number, dbGain: number, slope = 1): void {
      const A = Math.pow(10, dbGain / 40);
      const w0 = (TWO_PI * clamp(f0, 10, fs * 0.49)) / fs;
      const cosw = Math.cos(w0);
      const alpha = (Math.sin(w0) / 2) * Math.sqrt((A + 1 / A) * (1 / Math.max(0.1, slope) - 1) + 2);
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      this.setNormalized(
        A * (A + 1 - (A - 1) * cosw + twoSqrtAAlpha),
        2 * A * (A - 1 - (A + 1) * cosw),
        A * (A + 1 - (A - 1) * cosw - twoSqrtAAlpha),
        A + 1 + (A - 1) * cosw + twoSqrtAAlpha,
        -2 * (A - 1 + (A + 1) * cosw),
        A + 1 + (A - 1) * cosw - twoSqrtAAlpha
      );
    }

    setHighShelf(fs: number, f0: number, dbGain: number, slope = 1): void {
      const A = Math.pow(10, dbGain / 40);
      const w0 = (TWO_PI * clamp(f0, 10, fs * 0.49)) / fs;
      const cosw = Math.cos(w0);
      const alpha = (Math.sin(w0) / 2) * Math.sqrt((A + 1 / A) * (1 / Math.max(0.1, slope) - 1) + 2);
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      this.setNormalized(
        A * (A + 1 + (A - 1) * cosw + twoSqrtAAlpha),
        -2 * A * (A - 1 + (A + 1) * cosw),
        A * (A + 1 + (A - 1) * cosw - twoSqrtAAlpha),
        A + 1 - (A - 1) * cosw + twoSqrtAAlpha,
        2 * (A - 1 - (A + 1) * cosw),
        A + 1 - (A - 1) * cosw - twoSqrtAAlpha
      );
    }

    process(x: number, ch: number): number {
      const y = this.b0 * x + this.z1[ch];
      this.z1[ch] = this.b1 * x - this.a1 * y + this.z2[ch];
      this.z2[ch] = this.b2 * x - this.a2 * y;
      return y;
    }
  }

  /** Fourth-order Linkwitz-Riley low-pass (two cascaded Butterworth sections). */
  class Lr4Low {
    a = new Biquad();
    b = new Biquad();
    set(fs: number, f0: number): void {
      this.a.setLowpass(fs, f0, Math.SQRT1_2);
      this.b.setLowpass(fs, f0, Math.SQRT1_2);
    }
    process(x: number, ch: number): number {
      return this.b.process(this.a.process(x, ch), ch);
    }
    reset(): void {
      this.a.reset();
      this.b.reset();
    }
  }

  class Lr4High {
    a = new Biquad();
    b = new Biquad();
    set(fs: number, f0: number): void {
      this.a.setHighpass(fs, f0, Math.SQRT1_2);
      this.b.setHighpass(fs, f0, Math.SQRT1_2);
    }
    process(x: number, ch: number): number {
      return this.b.process(this.a.process(x, ch), ch);
    }
    reset(): void {
      this.a.reset();
      this.b.reset();
    }
  }

  /** Stereo peak envelope in linear domain. */
  class PeakEnv {
    attack: number;
    release: number;
    value = 0;
    constructor(sampleRate: number, attackSec: number, releaseSec: number) {
      this.attack = coefFor(attackSec, sampleRate);
      this.release = coefFor(releaseSec, sampleRate);
    }
    setTimes(sampleRate: number, attackSec: number, releaseSec: number): void {
      this.attack = coefFor(attackSec, sampleRate);
      this.release = coefFor(releaseSec, sampleRate);
    }
    process(x: number): number {
      const rect = x < 0 ? -x : x;
      const c = rect > this.value ? this.attack : this.release;
      this.value = rect + c * (this.value - rect);
      return this.value;
    }
    reset(): void {
      this.value = 0;
    }
  }

  /** Shared compressor gain computer / smoothing used by band processors. */
  class GainComputer {
    thresholdDb = -20;
    ratio = 3;
    kneeDb = 6;
    makeupDb = 0;
    gainDb = 0;
    attack = 0;
    release = 0;
    maxReduction = 0;
    set(sampleRate: number, thresholdDb: number, ratio: number, attackSec: number, releaseSec: number, kneeDb: number, makeupDb: number): void {
      this.thresholdDb = thresholdDb;
      this.ratio = Math.max(1, ratio);
      this.attack = coefFor(Math.max(0.0001, attackSec), sampleRate);
      this.release = coefFor(Math.max(0.001, releaseSec), sampleRate);
      this.kneeDb = Math.max(0, kneeDb);
      this.makeupDb = makeupDb;
    }
    /** Consumes a linear peak value, returns linear gain including makeup. */
    next(peak: number): number {
      const levelDb = gainToDb(peak);
      const reduce = computeReduction(levelDb, this.thresholdDb, this.ratio, this.kneeDb);
      const targetDb = this.makeupDb - reduce;
      const c = targetDb < this.gainDb ? this.attack : this.release;
      this.gainDb = targetDb + c * (this.gainDb - targetDb);
      this.maxReduction = Math.max(this.maxReduction, reduce);
      return Math.pow(10, this.gainDb / 20);
    }
    reset(): void {
      this.gainDb = 0;
      this.maxReduction = 0;
    }
  }

  /** Three-band LR4 crossover. Fills fixed band buffers, no per-sample allocation. */
  class Crossover3 {
    lowA = new Lr4Low();
    lowB = new Lr4Low();
    midHighA = new Lr4High();
    midHighB = new Lr4High();
    midLowA = new Lr4Low();
    midLowB = new Lr4Low();
    highA = new Lr4High();
    highB = new Lr4High();
    lowL = 0;
    lowR = 0;
    midL = 0;
    midR = 0;
    highL = 0;
    highR = 0;
    set(fs: number, split1: number, split2: number): void {
      const f1 = clamp(split1, 30, fs * 0.4);
      const f2 = clamp(Math.max(split2, f1 * 1.2), f1 * 1.2, fs * 0.45);
      this.lowA.set(fs, f1);
      this.lowB.set(fs, f1);
      this.midHighA.set(fs, f1);
      this.midHighB.set(fs, f1);
      this.midLowA.set(fs, f2);
      this.midLowB.set(fs, f2);
      this.highA.set(fs, f2);
      this.highB.set(fs, f2);
    }
    process(l: number, r: number): void {
      this.lowL = this.lowA.process(l, 0);
      this.lowR = this.lowA.process(r, 1);
      const mL = this.midLowB.process(this.midLowA.process(this.midHighA.process(l, 0), 0), 0);
      const mR = this.midLowB.process(this.midLowA.process(this.midHighA.process(r, 1), 1), 1);
      this.midL = mL;
      this.midR = mR;
      this.highL = this.highB.process(this.highA.process(l, 0), 0);
      this.highR = this.highB.process(this.highA.process(r, 1), 1);
    }
    reset(): void {
      for (const f of [this.lowA, this.lowB, this.midHighA, this.midHighB, this.midLowA, this.midLowB, this.highA, this.highB]) {
        f.reset();
      }
    }
  }

  /**
   * 4x polyphase windowed-sinc intersample peak detector. Causal (uses the
   * current sample plus history), which is exactly what a lookahead limiter can
   * know; the lookahead window supplies the remaining time to act.
   */
  class IntersampleDetector {
    taps = 24;
    hist: Float32Array;
    coeffs: Float32Array;
    pos = 0;
    constructor() {
      const phases = 4;
      const taps = this.taps;
      const length = phases * taps;
      const center = (length - 1) / 2;
      const prototype = new Float64Array(length);
      for (let m = 0; m < length; m++) {
        const x = (m - center) / phases;
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
        const w =
          0.42 -
          0.5 * Math.cos((2 * Math.PI * m) / (length - 1)) +
          0.08 * Math.cos((4 * Math.PI * m) / (length - 1));
        prototype[m] = sinc * w;
      }
      this.coeffs = new Float32Array(phases * taps);
      for (let p = 0; p < phases; p++) {
        let sum = 0;
        for (let k = 0; k < taps; k++) {
          const v = prototype[p + k * phases];
          this.coeffs[p * taps + k] = v;
          sum += v;
        }
        if (Math.abs(sum) > 1e-9) {
          for (let k = 0; k < taps; k++) this.coeffs[p * taps + k] /= sum;
        }
      }
      this.hist = new Float32Array(taps);
      this.pos = 0;
    }
    push(x: number): number {
      this.hist[this.pos] = x;
      let peak = x < 0 ? -x : x;
      const taps = this.taps;
      for (let p = 1; p < 4; p++) {
        let y = 0;
        const base = p * taps;
        for (let k = 0; k < taps; k++) {
          const idx = (this.pos - k + taps) % taps;
          y += this.coeffs[base + k] * this.hist[idx];
        }
        const a = y < 0 ? -y : y;
        if (a > peak) peak = a;
      }
      this.pos = (this.pos + 1) % taps;
      return peak;
    }
    reset(): void {
      this.hist.fill(0);
      this.pos = 0;
    }
  }

  abstract class BaseProcessor implements DynamicsProcessor {
    readonly kind: string = "base";
    sampleRate: number;
    maxGainReduction = 0;
    maxBandReduction = [0, 0, 0];
    outputPeak = 0;
    outputTruePeak = 0;
    constructor(sampleRate: number) {
      this.sampleRate = Math.max(8000, sampleRate);
    }
    setParams(_params: DynamicsParams): void {}
    reset(): void {
      this.maxGainReduction = 0;
      this.maxBandReduction[0] = this.maxBandReduction[1] = this.maxBandReduction[2] = 0;
      this.outputPeak = 0;
      this.outputTruePeak = 0;
    }
    abstract process(
      left: Float32Array,
      right: Float32Array,
      outLeft: Float32Array,
      outRight: Float32Array,
      frames: number
    ): void;
    meters(): DynamicsMeters {
      return {
        gainReductionDb: Number(this.maxGainReduction.toFixed(2)),
        bandGainReductionDb: this.maxBandReduction
          .slice(0, this.bandCount())
          .map((v) => Number(v.toFixed(2))),
        truePeakDb: this.outputTruePeak > 0 ? Number(gainToDb(this.outputTruePeak).toFixed(2)) : -Infinity,
        outputPeakDb: this.outputPeak > 0 ? Number(gainToDb(this.outputPeak).toFixed(2)) : -Infinity,
        latencySamples: this.latencySamples(),
      };
    }
    bandCount(): number {
      return 1;
    }
    latencySamples(): number {
      return 0;
    }
    trackOutput(l: number, r: number, detectorL?: IntersampleDetector, detectorR?: IntersampleDetector): void {
      const a = Math.max(Math.abs(l), Math.abs(r));
      if (a > this.outputPeak) this.outputPeak = a;
      const tl = detectorL ? detectorL.push(l) : Math.abs(l);
      const tr = detectorR ? detectorR.push(r) : Math.abs(r);
      const tp = Math.max(tl, tr);
      if (tp > this.outputTruePeak) this.outputTruePeak = tp;
    }
  }

  // -------------------------------------------------------------------------
  // Dynamic EQ
  // -------------------------------------------------------------------------
  class DynamicEq extends BaseProcessor {
    readonly kind = "dyneq";
    freqs = [120, 1000, 6000];
    thresholds = [-30, -30, -30];
    ratios = [2, 2, 2];
    ranges = [6, 6, 6];
    qs = [1, 1, 1];
    bandOn = [true, true, true];
    attack = 0.01;
    release = 0.12;
    detect: Biquad[] = [new Biquad(), new Biquad(), new Biquad()];
    filters: Biquad[] = [new Biquad(), new Biquad(), new Biquad()];
    envs: PeakEnv[] = [];
    /** Smoothed control gain per band in dB (negative = cutting). */
    smoothDb = [0, 0, 0];
    attackCoef = 0;
    releaseCoef = 0;
    controlCounter = 0;
    constructor(sampleRate: number) {
      super(sampleRate);
      for (let i = 0; i < 3; i++) this.envs.push(new PeakEnv(this.sampleRate, 0.005, 0.12));
      this.updateCoefficients();
    }
    setParams(p: DynamicsParams): void {
      this.freqs = [num(p, "lowFreq", 120, 20, 800), num(p, "midFreq", 1000, 200, 6000), num(p, "highFreq", 6000, 2000, 16000)];
      this.thresholds = [num(p, "lowThresh", -30, -60, 0), num(p, "midThresh", -30, -60, 0), num(p, "highThresh", -30, -60, 0)];
      this.ratios = [num(p, "lowRatio", 2, 1, 12), num(p, "midRatio", 2, 1, 12), num(p, "highRatio", 2, 1, 12)];
      this.ranges = [num(p, "lowRange", 6, 0, 24), num(p, "midRange", 6, 0, 24), num(p, "highRange", 6, 0, 24)];
      this.qs = [num(p, "lowQ", 1, 0.2, 6), num(p, "midQ", 1, 0.2, 6), num(p, "highQ", 1, 0.2, 6)];
      this.bandOn = [bool(p, "lowOn", true), bool(p, "midOn", true), bool(p, "highOn", true)];
      this.attack = num(p, "attack", 0.01, 0.0002, 0.2);
      this.release = num(p, "release", 0.12, 0.005, 1);
      this.attackCoef = coefFor(this.attack, this.sampleRate);
      this.releaseCoef = coefFor(this.release, this.sampleRate);
      for (let i = 0; i < 3; i++) {
        this.detect[i].setBandpass(this.sampleRate, this.freqs[i], this.qs[i]);
        this.envs[i].setTimes(this.sampleRate, this.attack, this.release);
      }
      this.updateCoefficients();
    }
    updateCoefficients(): void {
      for (let i = 0; i < 3; i++) {
        this.filters[i].setPeaking(this.sampleRate, this.freqs[i], this.qs[i], this.smoothDb[i]);
      }
    }
    reset(): void {
      super.reset();
      for (const f of this.detect) f.reset();
      for (const f of this.filters) f.reset();
      for (const e of this.envs) e.reset();
      this.smoothDb = [0, 0, 0];
      this.updateCoefficients();
    }
    bandCount(): number {
      return 3;
    }
    process(l: Float32Array, r: Float32Array, outL: Float32Array, outR: Float32Array, frames: number): void {
      this.maxGainReduction = 0;
      this.maxBandReduction = [0, 0, 0];
      // Peaking coefficients are refreshed once per block from the smoothed
      // control value; per-sample coefficient design would be wasteful and is
      // inaudible at 128-frame blocks.
      this.updateCoefficients();
      for (let n = 0; n < frames; n++) {
        const inL = l[n];
        const inR = r[n];
        let xL = inL;
        let xR = inR;
        for (let i = 0; i < 3; i++) {
          if (!this.bandOn[i]) {
            this.smoothDb[i] = 0;
            continue;
          }
          // Detect from the original input so the bands stay independent.
          const dL = this.detect[i].process(inL, 0);
          const dR = this.detect[i].process(inR, 1);
          const env = Math.max(this.envs[i].process(dL), this.envs[i].process(dR));
          const levelDb = gainToDb(env);
          const reduce = Math.min(
            this.ranges[i],
            computeReduction(levelDb, this.thresholds[i], this.ratios[i], 3)
          );
          const target = -reduce;
          const c = target < this.smoothDb[i] ? this.attackCoef : this.releaseCoef;
          this.smoothDb[i] = target + c * (this.smoothDb[i] - target);
          if (reduce > this.maxBandReduction[i]) this.maxBandReduction[i] = reduce;
          xL = this.filters[i].process(xL, 0);
          xR = this.filters[i].process(xR, 1);
        }
        // Refresh coefficient gain every 32 samples so a long offline block
        // still tracks the detector (and short live blocks stay cheap).
        this.controlCounter++;
        if (this.controlCounter >= 32) {
          this.controlCounter = 0;
          this.updateCoefficients();
        }
        outL[n] = xL;
        outR[n] = xR;
        this.trackOutput(xL, xR);
        const gr = Math.max(this.maxBandReduction[0], this.maxBandReduction[1], this.maxBandReduction[2]);
        if (gr > this.maxGainReduction) this.maxGainReduction = gr;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Multiband compressor
  // -------------------------------------------------------------------------
  class MultibandCompressor extends BaseProcessor {
    readonly kind = "multiband";
    cross = new Crossover3();
    comps: GainComputer[] = [new GainComputer(), new GainComputer(), new GainComputer()];
    splits = [120, 2500];
    mix = 1;
    dryGain = 1;
    constructor(sampleRate: number) {
      super(sampleRate);
      this.cross.set(this.sampleRate, this.splits[0], this.splits[1]);
      this.applyBand(0, -20, 3, 0.01, 0.15, 0, 0);
      this.applyBand(1, -22, 3, 0.005, 0.12, 0, 0);
      this.applyBand(2, -24, 2.5, 0.003, 0.1, 0, 0);
    }
    applyBand(index: number, threshold: number, ratio: number, attack: number, release: number, knee: number, makeup: number): void {
      this.comps[index].set(this.sampleRate, threshold, ratio, attack, release, knee, makeup);
    }
    setParams(p: DynamicsParams): void {
      this.splits = [num(p, "split1", 120, 30, 800), num(p, "split2", 2500, 600, 8000)];
      this.cross.set(this.sampleRate, this.splits[0], this.splits[1]);
      this.applyBand(
        0,
        num(p, "lowThresh", -20, -60, 0),
        num(p, "lowRatio", 3, 1, 20),
        num(p, "lowAttack", 0.01, 0.0002, 0.2),
        num(p, "lowRelease", 0.15, 0.01, 1.5),
        6,
        num(p, "lowMakeup", 0, -12, 12)
      );
      this.applyBand(
        1,
        num(p, "midThresh", -22, -60, 0),
        num(p, "midRatio", 3, 1, 20),
        num(p, "midAttack", 0.005, 0.0002, 0.2),
        num(p, "midRelease", 0.12, 0.01, 1.5),
        6,
        num(p, "midMakeup", 0, -12, 12)
      );
      this.applyBand(
        2,
        num(p, "highThresh", -24, -60, 0),
        num(p, "highRatio", 2.5, 1, 20),
        num(p, "highAttack", 0.003, 0.0002, 0.2),
        num(p, "highRelease", 0.1, 0.01, 1.5),
        6,
        num(p, "highMakeup", 0, -12, 12)
      );
      this.mix = num(p, "mix", 1, 0, 1);
      this.dryGain = 1 - this.mix;
    }
    reset(): void {
      super.reset();
      this.cross.reset();
      for (const c of this.comps) c.reset();
    }
    bandCount(): number {
      return 3;
    }
    process(l: Float32Array, r: Float32Array, outL: Float32Array, outR: Float32Array, frames: number): void {
      this.maxGainReduction = 0;
      this.maxBandReduction = [0, 0, 0];
      for (let n = 0; n < frames; n++) {
        const inL = l[n];
        const inR = r[n];
        this.cross.process(inL, inR);
        const lowPeak = Math.max(Math.abs(this.cross.lowL), Math.abs(this.cross.lowR));
        const midPeak = Math.max(Math.abs(this.cross.midL), Math.abs(this.cross.midR));
        const highPeak = Math.max(Math.abs(this.cross.highL), Math.abs(this.cross.highR));
        const g0 = this.comps[0].next(lowPeak);
        const g1 = this.comps[1].next(midPeak);
        const g2 = this.comps[2].next(highPeak);
        const gl = this.cross.lowL * g0 + this.cross.midL * g1 + this.cross.highL * g2;
        const gr = this.cross.lowR * g0 + this.cross.midR * g1 + this.cross.highR * g2;
        const yL = gl * this.mix + inL * this.dryGain;
        const yR = gr * this.mix + inR * this.dryGain;
        outL[n] = yL;
        outR[n] = yR;
        this.trackOutput(yL, yR);
      }
      for (let i = 0; i < 3; i++) {
        const gr = this.comps[i].maxReduction;
        this.maxBandReduction[i] = gr;
        if (gr > this.maxGainReduction) this.maxGainReduction = gr;
        this.comps[i].maxReduction = 0;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Transient shaper
  // -------------------------------------------------------------------------
  class TransientShaper extends BaseProcessor {
    readonly kind = "transient";
    attackGain = 0.4;
    sustainGain = 0;
    sensitivity = 0.5;
    fast = new PeakEnv(48000, 0.002, 0.03);
    slow = new PeakEnv(48000, 0.06, 0.15);
    gainSmoothed = 1;
    smoothCoef = 0;
    constructor(sampleRate: number) {
      super(sampleRate);
      this.fast.setTimes(sampleRate, 0.002, 0.03);
      this.slow.setTimes(sampleRate, 0.06, 0.15);
      this.smoothCoef = coefFor(0.0008, sampleRate);
    }
    setParams(p: DynamicsParams): void {
      this.attackGain = num(p, "attackGain", 0.4, -1, 2);
      this.sustainGain = num(p, "sustainGain", 0, -1, 2);
      this.sensitivity = num(p, "sensitivity", 0.5, 0, 1);
      const fastMs = num(p, "fastMs", 2, 0.2, 30) / 1000;
      const slowMs = num(p, "slowMs", 60, 10, 300) / 1000;
      this.fast.setTimes(this.sampleRate, fastMs, 0.03);
      // The "slow" detector must still reach the crest, otherwise a long attack
      // time would miss the very transient it is meant to compare against.
      this.slow.setTimes(this.sampleRate, Math.max(0.005, slowMs * 0.25), 0.15);
      this.outputTrim = dbToGain(num(p, "outputGain", 0, -12, 12));
    }
    outputTrim = 1;
    reset(): void {
      super.reset();
      this.fast.reset();
      this.slow.reset();
      this.gainSmoothed = 1;
    }
    process(l: Float32Array, r: Float32Array, outL: Float32Array, outR: Float32Array, frames: number): void {
      this.maxGainReduction = 0;
      const sens = 1 + this.sensitivity * 2;
      for (let n = 0; n < frames; n++) {
        const inL = l[n];
        const inR = r[n];
        const peak = Math.max(Math.abs(inL), Math.abs(inR));
        const f = this.fast.process(peak);
        const s = this.slow.process(peak);
        const floor = 1e-5;
        const diff = f - s;
        let target = 1;
        if (diff > 0) {
          // Attack: the fast envelope is ahead of the slow one.
          const ratio = Math.min(2, (diff / Math.max(floor, s)) * sens);
          target += ratio * this.attackGain * 0.75;
        } else if (this.sustainGain !== 0) {
          // Sustain: the body is decaying under the fast envelope.
          const ratio = Math.min(2, (-diff / Math.max(floor, f)) * sens);
          target -= ratio * this.sustainGain * 0.75;
        }
        target = clamp(target, 0.05, 3);
        this.gainSmoothed = target + this.smoothCoef * (this.gainSmoothed - target);
        const linear = this.gainSmoothed * this.outputTrim;
        const yL = inL * linear;
        const yR = inR * linear;
        outL[n] = yL;
        outR[n] = yR;
        this.trackOutput(yL, yR);
        if (this.gainSmoothed < 0.999) {
          const gr = -gainToDb(this.gainSmoothed);
          if (gr > this.maxGainReduction) this.maxGainReduction = gr;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // De-esser
  // -------------------------------------------------------------------------
  class DeEsser extends BaseProcessor {
    readonly kind = "deesser";
    hp = new Biquad();
    lp = new Biquad();
    lowSplit = new Lr4Low();
    highSplit = new Lr4High();
    env = new PeakEnv(48000, 0.001, 0.05);
    gainComp = new GainComputer();
    range = 8;
    splitMode = false;
    gainDb = 0;
    constructor(sampleRate: number) {
      super(sampleRate);
      this.applyParams(6500, 1.2, -28, 4, 0.001, 0.05, 8, "full");
    }
    applyParams(freq: number, q: number, threshold: number, ratio: number, attack: number, release: number, range: number, mode: string): void {
      const band = clamp(freq, 2000, this.sampleRate * 0.45);
      this.hp.setHighpass(this.sampleRate, band * 0.75, Math.max(0.3, q));
      this.lp.setLowpass(this.sampleRate, Math.min(this.sampleRate * 0.48, band * 1.6), Math.max(0.3, q));
      this.env.setTimes(this.sampleRate, attack, release);
      this.gainComp.set(this.sampleRate, threshold, ratio, attack, release, 2, 0);
      this.range = range;
      this.splitMode = mode === "split";
      this.lowSplit.set(this.sampleRate, band);
      this.highSplit.set(this.sampleRate, band);
    }
    setParams(p: DynamicsParams): void {
      this.applyParams(
        num(p, "freq", 6500, 2000, 16000),
        num(p, "q", 1.2, 0.3, 6),
        num(p, "threshold", -28, -60, 0),
        num(p, "ratio", 4, 1, 12),
        num(p, "attack", 0.001, 0.0002, 0.05),
        num(p, "release", 0.05, 0.005, 0.5),
        num(p, "range", 8, 0, 24),
        choice(p, "mode", "full")
      );
    }
    reset(): void {
      super.reset();
      this.hp.reset();
      this.lp.reset();
      this.lowSplit.reset();
      this.highSplit.reset();
      this.env.reset();
      this.gainComp.reset();
      this.gainDb = 0;
    }
    process(l: Float32Array, r: Float32Array, outL: Float32Array, outR: Float32Array, frames: number): void {
      this.maxGainReduction = 0;
      for (let n = 0; n < frames; n++) {
        const inL = l[n];
        const inR = r[n];
        const bL = this.lp.process(this.hp.process(inL, 0), 0);
        const bR = this.lp.process(this.hp.process(inR, 1), 1);
        const env = Math.max(this.env.process(bL), this.env.process(bR));
        const levelDb = gainToDb(env);
        const reduce = Math.min(this.range, computeReduction(levelDb, this.gainComp.thresholdDb, this.gainComp.ratio, 2));
        const target = -reduce;
        const c = target < this.gainDb ? 0.5 : 0.08;
        this.gainDb = target + c * (this.gainDb - target);
        const g = Math.pow(10, this.gainDb / 20);
        let yL: number;
        let yR: number;
        if (this.splitMode) {
          const lowL = this.lowSplit.process(inL, 0);
          const lowR = this.lowSplit.process(inR, 1);
          const highL = this.highSplit.process(inL, 0);
          const highR = this.highSplit.process(inR, 1);
          yL = lowL + highL * g;
          yR = lowR + highR * g;
        } else {
          yL = inL * g;
          yR = inR * g;
        }
        outL[n] = yL;
        outR[n] = yR;
        this.trackOutput(yL, yR);
        if (reduce > this.maxGainReduction) this.maxGainReduction = reduce;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Gate / expander
  // -------------------------------------------------------------------------
  class GateExpander extends BaseProcessor {
    readonly kind = "gate";
    threshold = -45;
    hysteresis = 3;
    rangeDb = 60;
    ratio = 2;
    attack = 0.002;
    hold = 0.05;
    release = 0.12;
    hpf = new Biquad();
    env = new PeakEnv(48000, 0.0005, 0.08);
    holdSamples = 0;
    holdLeft = 0;
    open = false;
    gainDb = 0;
    attackCoef = 0;
    releaseCoef = 0;
    mode = "gate";
    constructor(sampleRate: number) {
      super(sampleRate);
      this.hpf.setHighpass(sampleRate, 80, 0.707);
      this.applyTimes();
    }
    applyTimes(): void {
      this.env.setTimes(this.sampleRate, Math.min(0.001, this.attack), Math.max(0.02, this.release));
      this.holdSamples = Math.max(0, Math.round(this.hold * this.sampleRate));
      this.attackCoef = coefFor(this.attack, this.sampleRate);
      this.releaseCoef = coefFor(this.release, this.sampleRate);
    }
    setParams(p: DynamicsParams): void {
      this.threshold = num(p, "threshold", -45, -90, 0);
      this.hysteresis = num(p, "hysteresis", 3, 0, 18);
      this.rangeDb = num(p, "range", 60, 0, 90);
      this.ratio = num(p, "ratio", 2, 1, 20);
      this.attack = num(p, "attack", 0.002, 0.0001, 0.1);
      this.hold = num(p, "hold", 0.05, 0, 0.5);
      this.release = num(p, "release", 0.12, 0.005, 2);
      this.hpf.setHighpass(this.sampleRate, num(p, "hpf", 80, 20, 500), 0.707);
      this.mode = choice(p, "mode", "gate");
      this.applyTimes();
    }
    reset(): void {
      super.reset();
      this.hpf.reset();
      this.env.reset();
      this.holdLeft = 0;
      this.open = false;
      this.gainDb = 0;
    }
    process(l: Float32Array, r: Float32Array, outL: Float32Array, outR: Float32Array, frames: number): void {
      this.maxGainReduction = 0;
      const closeThreshold = this.threshold - this.hysteresis;
      for (let n = 0; n < frames; n++) {
        const inL = l[n];
        const inR = r[n];
        const sideL = this.hpf.process(inL, 0);
        const sideR = this.hpf.process(inR, 1);
        const env = Math.max(this.env.process(sideL), this.env.process(sideR));
        const levelDb = gainToDb(env);
        if (!this.open) {
          if (levelDb > this.threshold) {
            this.open = true;
            this.holdLeft = this.holdSamples;
          }
        } else if (levelDb < closeThreshold) {
          if (this.holdLeft > 0) this.holdLeft--;
          else this.open = false;
        } else {
          this.holdLeft = this.holdSamples;
        }
        let targetDb = 0;
        if (!this.open) {
          if (this.mode === "expander") {
            const expansion = Math.max(0, (this.threshold - levelDb) * (1 - 1 / this.ratio));
            targetDb = -Math.min(this.rangeDb, expansion);
          } else {
            targetDb = -this.rangeDb;
          }
        }
        const c = targetDb < this.gainDb ? this.attackCoef : this.releaseCoef;
        this.gainDb = targetDb + c * (this.gainDb - targetDb);
        const g = Math.pow(10, this.gainDb / 20);
        const yL = inL * g;
        const yR = inR * g;
        outL[n] = yL;
        outR[n] = yR;
        this.trackOutput(yL, yR);
        if (-this.gainDb > this.maxGainReduction) this.maxGainReduction = -this.gainDb;
      }
    }
  }

  // -------------------------------------------------------------------------
  // True-peak lookahead limiter
  // -------------------------------------------------------------------------
  class TruePeakLimiter extends BaseProcessor {
    readonly kind = "limiter";
    ceiling = -1;
    lookaheadSec = 0.004;
    release = 0.08;
    inputGain = 0;
    stereoLink = true;
    delayL = new Float32Array(2048);
    delayR = new Float32Array(2048);
    delaySize = 0;
    writeIndex = 0;
    detL = new IntersampleDetector();
    detR = new IntersampleDetector();
    outDetL = new IntersampleDetector();
    outDetR = new IntersampleDetector();
    gain = 1;
    releaseCoef = 0;
    /** Absolute sample counter and a monotonic sliding-minimum deque. */
    counter = 0;
    dequeIdx = new Int32Array(4096);
    dequeVal = new Float32Array(4096);
    dequeHead = 0;
    dequeTail = 0;
    dequeCount = 0;
    constructor(sampleRate: number) {
      super(sampleRate);
      this.configure();
    }
    configure(): void {
      const maxLook = Math.max(1, Math.min(2048, Math.round(this.lookaheadSec * this.sampleRate)));
      this.delaySize = maxLook + 4;
      const cap = this.delaySize + 4;
      this.dequeIdx = new Int32Array(cap);
      this.dequeVal = new Float32Array(cap);
      this.dequeHead = 0;
      this.dequeTail = 0;
      this.dequeCount = 0;
      this.counter = 0;
      this.releaseCoef = coefFor(this.release, this.sampleRate);
      this.gain = 1;
      this.writeIndex = 0;
    }
    setParams(p: DynamicsParams): void {
      this.ceiling = num(p, "ceiling", -1, -24, 0);
      this.release = num(p, "release", 0.08, 0.005, 2);
      this.inputGain = num(p, "inputGain", 0, -24, 24);
      this.lookaheadSec = num(p, "lookahead", 4, 0.5, 20) / 1000;
      this.stereoLink = bool(p, "stereoLink", true);
      const nextSize = Math.max(1, Math.min(2048, Math.round(this.lookaheadSec * this.sampleRate))) + 4;
      if (nextSize !== this.delaySize) this.configure();
      else this.releaseCoef = coefFor(this.release, this.sampleRate);
    }
    reset(): void {
      super.reset();
      this.delayL.fill(0);
      this.delayR.fill(0);
      this.detL.reset();
      this.detR.reset();
      this.outDetL.reset();
      this.outDetR.reset();
      this.dequeHead = 0;
      this.dequeTail = 0;
      this.dequeCount = 0;
      this.counter = 0;
      this.writeIndex = 0;
      this.gain = 1;
    }
    bandCount(): number {
      return 1;
    }
    latencySamples(): number {
      return this.delaySize;
    }
    private pushRequired(r: number, idx: number): void {
      const cap = this.dequeVal.length;
      while (this.dequeCount > 0) {
        const back = (this.dequeTail - 1 + cap) % cap;
        if (this.dequeVal[back] >= r) {
          this.dequeTail = (this.dequeTail - 1 + cap) % cap;
          this.dequeCount--;
        } else break;
      }
      const pos = this.dequeTail % cap;
      this.dequeIdx[pos] = idx;
      this.dequeVal[pos] = r;
      this.dequeTail = (this.dequeTail + 1) % cap;
      this.dequeCount++;
      const oldestAllowed = idx - this.delaySize + 1;
      while (this.dequeCount > 0) {
        const headIdx = this.dequeIdx[this.dequeHead % cap];
        if (headIdx < oldestAllowed) {
          this.dequeHead = (this.dequeHead + 1) % cap;
          this.dequeCount--;
        } else break;
      }
    }
    private windowMin(): number {
      if (this.dequeCount <= 0) return 1;
      return this.dequeVal[this.dequeHead % this.dequeVal.length];
    }
    process(l: Float32Array, r: Float32Array, outL: Float32Array, outR: Float32Array, frames: number): void {
      this.maxGainReduction = 0;
      const ceil = dbToGain(this.ceiling);
      const inGain = dbToGain(this.inputGain);
      // The detector is causal and gain modulation plus the final sample clamp
      // can create new inter-sample peaks; a 0.8 dB internal margin keeps the
      // *measured* 4x true peak under the requested ceiling.
      const safeCeil = ceil * 0.912;
      const L = this.delaySize;
      for (let n = 0; n < frames; n++) {
        const xl = l[n] * inGain;
        const xr = r[n] * inGain;
        // Catmull-Rom detection is one sample behind; that still sits inside
        // the lookahead window and catches inter-sample peaks.
        const peakL = this.detL.push(xl);
        const peakR = this.detR.push(xr);
        const peak = this.stereoLink ? Math.max(peakL, peakR) : peakL;
        const rq = peak > safeCeil ? safeCeil / peak : 1;
        this.pushRequired(rq, this.counter - 1);
        // Delayed input.
        this.delayL[this.writeIndex] = xl;
        this.delayR[this.writeIndex] = xr;
        const read = (this.writeIndex - L + this.delayL.length) % this.delayL.length;
        const dL = this.delayL[read];
        const dR = this.delayR[read];
        this.writeIndex = (this.writeIndex + 1) % this.delayL.length;

        const target = this.windowMin();
        if (target < this.gain) this.gain = target;
        else this.gain = 1 - (1 - this.gain) * this.releaseCoef;
        const g = this.gain;
        let yL = dL * g;
        let yR = dR * g;
        if (yL > ceil) yL = ceil;
        else if (yL < -ceil) yL = -ceil;
        if (yR > ceil) yR = ceil;
        else if (yR < -ceil) yR = -ceil;
        outL[n] = yL;
        outR[n] = yR;
        this.trackOutput(yL, yR, this.outDetL, this.outDetR);
        const gr = -gainToDb(g);
        if (gr > this.maxGainReduction) this.maxGainReduction = gr;
        this.counter++;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Mastering chain: trim -> shelves -> glue compressor -> M/S width -> TP limiter
  // -------------------------------------------------------------------------
  class MasteringChain extends BaseProcessor {
    readonly kind = "mastering";
    lowShelf = new Biquad();
    highShelf = new Biquad();
    glueEnv = new PeakEnv(48000, 0.01, 0.2);
    glueComp = new GainComputer();
    limiter: TruePeakLimiter;
    inputGain = 0;
    lowGain = 0;
    highGain = 0;
    glueThreshold = -20;
    glueRatio = 2;
    glueAttack = 0.01;
    glueRelease = 0.2;
    makeup = 2;
    width = 1;
    constructor(sampleRate: number) {
      super(sampleRate);
      this.limiter = new TruePeakLimiter(sampleRate);
      this.applyParams();
    }
    applyParams(): void {
      this.lowShelf.setLowShelf(this.sampleRate, 90, this.lowGain, 1);
      this.highShelf.setHighShelf(this.sampleRate, 6000, this.highGain, 1);
      this.glueComp.set(this.sampleRate, this.glueThreshold, this.glueRatio, this.glueAttack, this.glueRelease, 4, this.makeup);
      this.glueEnv.setTimes(this.sampleRate, this.glueAttack, this.glueRelease);
    }
    setParams(p: DynamicsParams): void {
      this.inputGain = num(p, "inputGain", 0, -24, 24);
      this.lowGain = num(p, "lowShelf", 0, -12, 12);
      this.highGain = num(p, "highShelf", 0, -12, 12);
      this.glueThreshold = num(p, "glueThreshold", -20, -60, 0);
      this.glueRatio = num(p, "glueRatio", 2, 1, 20);
      this.glueAttack = num(p, "glueAttack", 0.01, 0.0002, 0.2);
      this.glueRelease = num(p, "glueRelease", 0.2, 0.01, 1.5);
      this.makeup = num(p, "makeup", 2, -12, 18);
      this.width = num(p, "width", 1, 0, 2);
      this.applyParams();
      this.limiter.setParams({
        ceiling: num(p, "ceiling", -1, -12, 0),
        release: num(p, "limiterRelease", 0.1, 0.005, 2),
        lookahead: num(p, "lookahead", 4, 0.5, 20),
        stereoLink: true,
      });
    }
    reset(): void {
      super.reset();
      this.lowShelf.reset();
      this.highShelf.reset();
      this.glueEnv.reset();
      this.glueComp.reset();
      this.limiter.reset();
    }
    bandCount(): number {
      return 1;
    }
    latencySamples(): number {
      return this.limiter.latencySamples();
    }
    process(l: Float32Array, r: Float32Array, outL: Float32Array, outR: Float32Array, frames: number): void {
      this.maxGainReduction = 0;
      const inGain = dbToGain(this.inputGain);
      // Pre-allocate a small block buffer on first use (never inside the
      // worklet's steady state — frames are fixed at 128 there).
      let gl = this.scratch;
      let gr2 = this.scratchOut;
      if (!gl || !gr2 || gl.length < frames) {
        gl = new Float32Array(Math.max(256, frames));
        gr2 = new Float32Array(Math.max(256, frames));
        this.scratch = gl;
        this.scratchOut = gr2;
      }
      for (let n = 0; n < frames; n++) {
        let xl = this.lowShelf.process(this.highShelf.process(l[n] * inGain, 0), 0);
        let xr = this.lowShelf.process(this.highShelf.process(r[n] * inGain, 1), 1);
        const peak = Math.max(Math.abs(xl), Math.abs(xr));
        this.glueEnv.process(peak);
        const g = this.glueComp.next(peak);
        xl *= g;
        xr *= g;
        const mid = (xl + xr) * 0.5;
        const side = (xl - xr) * 0.5;
        gl[n] = mid + side * this.width;
        gr2[n] = mid - side * this.width;
      }
      this.limiter.process(gl, gr2, outL, outR, frames);
      for (let n = 0; n < frames; n++) this.trackOutput(outL[n], outR[n]);
      this.maxGainReduction = Math.max(this.glueComp.maxReduction, this.limiter.maxGainReduction);
      this.glueComp.maxReduction = 0;
    }
    scratch: Float32Array | null = null;
    scratchOut: Float32Array | null = null;
  }

  function createProcessor(kind: string, sampleRate: number, params: DynamicsParams): DynamicsProcessor {
    let proc: DynamicsProcessor;
    switch (kind) {
      case "dyneq":
        proc = new DynamicEq(sampleRate);
        break;
      case "multiband":
        proc = new MultibandCompressor(sampleRate);
        break;
      case "transient":
        proc = new TransientShaper(sampleRate);
        break;
      case "deesser":
        proc = new DeEsser(sampleRate);
        break;
      case "gate":
        proc = new GateExpander(sampleRate);
        break;
      case "limiter":
        proc = new TruePeakLimiter(sampleRate);
        break;
      case "mastering":
        proc = new MasteringChain(sampleRate);
        break;
      default:
        throw new Error(`Unknown dynamics processor kind: ${kind}`);
    }
    proc.setParams(params || {});
    return proc;
  }

  /**
   * Band-energy probe used by tests (and QA) to verify crossover isolation.
   * Feeds a steady sine through the LR4 split and returns each band's RMS.
   */
  function crossoverIsolation(
    sampleRate: number,
    split1: number,
    split2: number,
    toneHz: number,
    amplitude: number,
    frames: number
  ): number[] {
    const cross = new Crossover3();
    cross.set(sampleRate, split1, split2);
    let l0 = 0;
    let l1 = 0;
    let l2 = 0;
    const skip = Math.min(frames - 1, Math.round(sampleRate * 0.2));
    for (let n = 0; n < frames; n++) {
      const x = amplitude * Math.sin((2 * Math.PI * toneHz * n) / sampleRate);
      cross.process(x, x);
      if (n >= skip) {
        l0 += cross.lowL * cross.lowL;
        l1 += cross.midL * cross.midL;
        l2 += cross.highL * cross.highL;
      }
    }
    const count = Math.max(1, frames - skip);
    return [
      Math.sqrt(l0 / count),
      Math.sqrt(l1 / count),
      Math.sqrt(l2 / count),
    ];
  }

  return {
    create: createProcessor,
    crossoverIsolation,
    kinds: () => ["dyneq", "multiband", "transient", "deesser", "gate", "limiter", "mastering"],
  };
}
