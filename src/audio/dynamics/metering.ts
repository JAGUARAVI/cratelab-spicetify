/**
 * Metering math for the dynamics workstream.
 *
 * Everything here is pure (no Web Audio), so the same functions power:
 *   - offline `get_mix_report` analysis,
 *   - the live meter components (fed by AnalyserNode time-domain data), and
 *   - unit tests that assert the math.
 *
 * Meters are cheap, allocation-free in steady state, and never touch React.
 */

export interface SpectrumOptions {
  fftSize?: number;
  /** Number of analysis frames used to average a long buffer. */
  maxFrames?: number;
}

export interface SpectrumSnapshot {
  /** Bin centre frequencies in Hz (first N/2 bins). */
  frequencies: Float32Array;
  /** Magnitude in dBFS (0 dB = full-scale sine). */
  db: Float32Array;
}

export interface BandLevel {
  name: string;
  lowHz: number;
  highHz: number;
  /** RMS-equivalent level in dBFS. */
  levelDb: number;
}

export interface DynamicsAnalysis {
  peakDb: number;
  rmsDb: number;
  truePeakDb: number;
  /** peak - RMS for the whole buffer. */
  crestDb: number;
  /** Peak-to-short-term-RMS ratio (PLR-style, RMS used as the loudness proxy). */
  plrDb: number;
  /** Difference between loud and quiet 100 ms block RMS (p95 - p10). */
  dynamicRangeDb: number;
  /** Normalized L/R correlation (-1..1); 1 = mono, -1 = anti-phase, 0 = uncorrelated. */
  phaseCorrelation: number;
  midRmsDb: number;
  sideRmsDb: number;
  /** side - mid in dB (negative = narrow, positive = wide). */
  sideMidRatioDb: number;
  bands: BandLevel[];
  spectrum: SpectrumSnapshot;
}

export const DEFAULT_BANDS: Array<{ name: string; lowHz: number; highHz: number }> = [
  { name: "SUB", lowHz: 20, highHz: 60 },
  { name: "LOW", lowHz: 60, highHz: 150 },
  { name: "LOW-MID", lowHz: 150, highHz: 400 },
  { name: "MID", lowHz: 400, highHz: 1500 },
  { name: "HIGH-MID", lowHz: 1500, highHz: 4000 },
  { name: "HIGH", lowHz: 4000, highHz: 10000 },
  { name: "AIR", lowHz: 10000, highHz: 20000 },
];

const EPS = 1e-12;

export function powerToDb(power: number): number {
  return 10 * Math.log10(Math.max(EPS, power));
}

export function amplitudeToDb(amplitude: number): number {
  return 20 * Math.log10(Math.max(1e-9, amplitude));
}

/** In-place iterative radix-2 FFT. `re`/`im` must have a power-of-two length. */
export function fftRadix2(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  if (n <= 1) return;
  if ((n & (n - 1)) !== 0) throw new Error(`FFT size must be a power of two, got ${n}`);
  // Bit reversal permutation.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let k = 0; k < len / 2; k++) {
        const aRe = re[i + k];
        const aIm = im[i + k];
        const bRe = re[i + k + len / 2] * curRe - im[i + k + len / 2] * curIm;
        const bIm = re[i + k + len / 2] * curIm + im[i + k + len / 2] * curRe;
        re[i + k] = aRe + bRe;
        im[i + k] = aIm + bIm;
        re[i + k + len / 2] = aRe - bRe;
        im[i + k + len / 2] = aIm - bIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

function hannWindow(size: number): Float32Array {
  const w = new Float32Array(size);
  for (let i = 0; i < size; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / Math.max(1, size - 1));
  return w;
}

/**
 * Welch-averaged magnitude spectrum. Magnitudes are calibrated so a full-scale
 * sine at a bin centre reads 0 dBFS.
 */
export function computeSpectrumDb(
  samples: Float32Array,
  sampleRate: number,
  options: SpectrumOptions = {}
): SpectrumSnapshot {
  const fftSize = Math.max(32, Math.min(32768, options.fftSize ?? 2048));
  const maxFrames = Math.max(1, options.maxFrames ?? 256);
  const bins = fftSize >> 1;
  const frequencies = new Float32Array(bins);
  const db = new Float32Array(bins);
  for (let i = 0; i < bins; i++) frequencies[i] = (i * sampleRate) / fftSize;
  if (samples.length < 2) {
    for (let i = 0; i < bins; i++) db[i] = -Infinity;
    return { frequencies, db };
  }
  const window = hannWindow(fftSize);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const power = new Float64Array(bins);
  const hop = Math.max(1, fftSize >> 1);
  const available = samples.length >= fftSize ? Math.floor((samples.length - fftSize) / hop) + 1 : 0;
  const frames = Math.max(1, Math.min(maxFrames, available || 1));
  const step = available > 0 ? Math.max(1, Math.floor(available / frames)) : 1;
  let used = 0;
  for (let f = 0; f < frames; f++) {
    const start = available > 0 ? f * step * hop : 0;
    if (available > 0 && start + fftSize > samples.length) break;
    for (let i = 0; i < fftSize; i++) {
      const s = available > 0 ? samples[start + i] : i < samples.length ? samples[i] : 0;
      re[i] = s * window[i];
      im[i] = 0;
    }
    fftRadix2(re, im);
    for (let i = 0; i < bins; i++) power[i] += re[i] * re[i] + im[i] * im[i];
    used++;
  }
  const scale = used > 0 ? 1 / used : 0;
  // Hann coherent gain = 0.5; two-sided -> one-sided factor 2.
  const norm = 4 / fftSize;
  for (let i = 0; i < bins; i++) {
    const mag = Math.sqrt(power[i] * scale) * norm;
    db[i] = amplitudeToDb(mag);
  }
  return { frequencies, db };
}

/** Aggregates spectrum power into named bands (dBFS, full-scale sine = 0 dB). */
export function bandLevelsFromSpectrum(
  spectrum: SpectrumSnapshot,
  bands: Array<{ name: string; lowHz: number; highHz: number }> = DEFAULT_BANDS
): BandLevel[] {
  const result: BandLevel[] = [];
  const n = spectrum.db.length;
  const totalBins = n * 2;
  for (const band of bands) {
    let power = 0;
    for (let i = 0; i < n; i++) {
      const f = spectrum.frequencies[i];
      if (f < band.lowHz || f >= band.highHz) continue;
      const db = spectrum.db[i];
      if (Number.isFinite(db)) power += Math.pow(10, db / 10);
    }
    result.push({
      name: band.name,
      lowHz: band.lowHz,
      highHz: band.highHz,
      levelDb: power > 0 ? powerToDb(power) : -Infinity,
    });
  }
  void totalBins;
  return result;
}

// ---------------------------------------------------------------------------
// True peak (4x oversampled, polyphase windowed-sinc)
// ---------------------------------------------------------------------------

const OVERSAMPLE_PHASES = 4;
const OVERSAMPLE_TAPS = 32;

const POLYPHASE = (() => {
  const length = OVERSAMPLE_PHASES * OVERSAMPLE_TAPS;
  const center = (length - 1) / 2;
  const prototype = new Float64Array(length);
  for (let m = 0; m < length; m++) {
    const x = (m - center) / OVERSAMPLE_PHASES;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * m) / (length - 1)) + 0.08 * Math.cos((4 * Math.PI * m) / (length - 1));
    prototype[m] = sinc * w;
  }
  const h = new Float64Array(OVERSAMPLE_PHASES * OVERSAMPLE_TAPS);
  for (let p = 0; p < OVERSAMPLE_PHASES; p++) {
    let sum = 0;
    for (let k = 0; k < OVERSAMPLE_TAPS; k++) {
      const v = prototype[p + k * OVERSAMPLE_PHASES];
      h[p * OVERSAMPLE_TAPS + k] = v;
      sum += v;
    }
    // Normalize each phase so DC passes at unity.
    if (Math.abs(sum) > 1e-9) {
      for (let k = 0; k < OVERSAMPLE_TAPS; k++) h[p * OVERSAMPLE_TAPS + k] /= sum;
    }
  }
  return h;
})();

/**
 * Estimates inter-sample (true) peak with 4x oversampling. Returns the absolute
 * sample value; callers can convert to dBTP with `amplitudeToDb`.
 */
export function measureTruePeak(left: Float32Array, right?: Float32Array): number {
  let peak = 0;
  peak = Math.max(peak, truePeakChannel(left, POLYPHASE));
  if (right) peak = Math.max(peak, truePeakChannel(right, POLYPHASE));
  return peak;
}

function truePeakChannel(samples: Float32Array, poly: Float64Array): number {
  const hist = new Float32Array(OVERSAMPLE_TAPS);
  let histPos = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    hist[histPos] = samples[i];
    const a = samples[i] < 0 ? -samples[i] : samples[i];
    if (a > peak) peak = a;
    if (i >= OVERSAMPLE_TAPS) {
      for (let p = 1; p < OVERSAMPLE_PHASES; p++) {
        let y = 0;
        const base = p * OVERSAMPLE_TAPS;
        for (let k = 0; k < OVERSAMPLE_TAPS; k++) {
          const idx = (histPos - k + OVERSAMPLE_TAPS) % OVERSAMPLE_TAPS;
          y += poly[base + k] * hist[idx];
        }
        const ay = y < 0 ? -y : y;
        if (ay > peak) peak = ay;
      }
    }
    histPos = (histPos + 1) % OVERSAMPLE_TAPS;
  }
  return peak;
}

// ---------------------------------------------------------------------------
// Stereo analysis
// ---------------------------------------------------------------------------

export interface StereoAnalysisOptions {
  sampleRate: number;
  fftSize?: number;
  maxFrames?: number;
  bands?: Array<{ name: string; lowHz: number; highHz: number }>;
}

/** One-shot analysis of a rendered stereo buffer (offline reports). */
export function analyzeStereoBuffer(
  left: Float32Array,
  right: Float32Array,
  options: StereoAnalysisOptions
): DynamicsAnalysis {
  const n = Math.min(left.length, right.length);
  let peak = 0;
  let sumL = 0;
  let sumR = 0;
  let sumM = 0;
  let sumS = 0;
  let sumLR = 0;
  for (let i = 0; i < n; i++) {
    const l = left[i];
    const r = right[i];
    const m = (l + r) * 0.5;
    const s = (l - r) * 0.5;
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peak) peak = a;
    sumL += l * l;
    sumR += r * r;
    sumM += m * m;
    sumS += s * s;
    sumLR += l * r;
  }
  const rms = Math.sqrt((sumL + sumR) / Math.max(2, n * 2));
  const midRms = Math.sqrt(sumM / Math.max(1, n));
  const sideRms = Math.sqrt(sumS / Math.max(1, n));
  const phaseCorrelation =
    sumL <= EPS || sumR <= EPS
      ? 0
      : clamp(sumLR / Math.sqrt(sumL * sumR), -1, 1);
  const truePeak = measureTruePeak(left, right);

  // 100 ms blocks for dynamic-range / PLR-style measurements.
  const blockSize = Math.max(1, Math.round(options.sampleRate * 0.1));
  const blockRms: number[] = [];
  for (let start = 0; start < n; start += blockSize) {
    let sum = 0;
    let count = 0;
    for (let i = start; i < Math.min(n, start + blockSize); i++) {
      const l = left[i];
      const r = right[i];
      sum += (l * l + r * r) * 0.5;
      count++;
    }
    if (count > 0) blockRms.push(Math.sqrt(sum / count));
  }
  const sorted = blockRms.slice().sort((a, b) => a - b);
  const p10 = percentile(sorted, 0.1);
  const p95 = percentile(sorted, 0.95);
  const maxBlockRms = sorted.length > 0 ? sorted[sorted.length - 1] : 0;
  const dynamicRangeDb =
    p95 > 0 && p10 > 0 ? amplitudeToDb(p95) - amplitudeToDb(p10) : 0;

  // Mono spectrum for band meters (average L/R).
  const mono = new Float32Array(n);
  for (let i = 0; i < n; i++) mono[i] = (left[i] + right[i]) * 0.5;
  const spectrum = computeSpectrumDb(mono, options.sampleRate, {
    fftSize: options.fftSize,
    maxFrames: options.maxFrames,
  });

  return {
    peakDb: amplitudeToDb(peak),
    rmsDb: amplitudeToDb(rms),
    truePeakDb: amplitudeToDb(truePeak),
    crestDb: amplitudeToDb(peak) - amplitudeToDb(rms),
    plrDb: amplitudeToDb(peak) - amplitudeToDb(maxBlockRms),
    dynamicRangeDb,
    phaseCorrelation,
    midRmsDb: amplitudeToDb(midRms),
    sideRmsDb: amplitudeToDb(sideRms),
    sideMidRatioDb: amplitudeToDb(sideRms) - amplitudeToDb(midRms),
    bands: bandLevelsFromSpectrum(spectrum, options.bands),
    spectrum,
  };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = clamp(Math.floor((sorted.length - 1) * p), 0, sorted.length - 1);
  return sorted[idx];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---------------------------------------------------------------------------
// Stateful live meters (fed by AnalyserNode / worklet data)
// ---------------------------------------------------------------------------

/** Rolling phase-correlation meter with push-pull smoothing. */
export class PhaseCorrelationMeter {
  private smoothed = 0;
  private primed = false;
  correlation(left: Float32Array, right: Float32Array): number {
    const n = Math.min(left.length, right.length);
    let sumL = 0;
    let sumR = 0;
    let sumLR = 0;
    for (let i = 0; i < n; i++) {
      const l = left[i];
      const r = right[i];
      sumL += l * l;
      sumR += r * r;
      sumLR += l * r;
    }
    const c = sumL <= EPS || sumR <= EPS ? 0 : clamp(sumLR / Math.sqrt(sumL * sumR), -1, 1);
    if (!this.primed) {
      this.smoothed = c;
      this.primed = true;
    } else {
      this.smoothed = c * 0.25 + this.smoothed * 0.75;
    }
    return this.smoothed;
  }
  reset(): void {
    this.smoothed = 0;
    this.primed = false;
  }
}

/** Mid/side level meter working from L/R time-domain blocks. */
export class MidSideMeter {
  midDb = -Infinity;
  sideDb = -Infinity;
  ratioDb = -Infinity;
  process(left: Float32Array, right: Float32Array): void {
    const n = Math.min(left.length, right.length);
    let m = 0;
    let s = 0;
    for (let i = 0; i < n; i++) {
      const mid = (left[i] + right[i]) * 0.5;
      const side = (left[i] - right[i]) * 0.5;
      m += mid * mid;
      s += side * side;
    }
    this.midDb = amplitudeToDb(Math.sqrt(m / Math.max(1, n)));
    this.sideDb = amplitudeToDb(Math.sqrt(s / Math.max(1, n)));
    this.ratioDb = this.sideDb - this.midDb;
  }
}

/** Tracks 100 ms block RMS history to expose a live dynamic-range value. */
export class DynamicRangeMeter {
  private history: number[] = [];
  private sum = 0;
  private count = 0;
  private blockSize: number;
  private maxBlocks: number;
  constructor(sampleRate: number, windowSeconds = 10) {
    this.blockSize = Math.max(1, Math.round(sampleRate * 0.1));
    this.maxBlocks = Math.max(2, Math.round(windowSeconds / 0.1));
  }
  process(left: Float32Array, right?: Float32Array): void {
    const n = left.length;
    const rightData = right ?? left;
    for (let i = 0; i < n; i++) {
      const l = left[i];
      const r = rightData[i] ?? l;
      this.sum += (l * l + r * r) * 0.5;
      this.count++;
      if (this.count >= this.blockSize) {
        this.history.push(Math.sqrt(this.sum / this.count));
        if (this.history.length > this.maxBlocks) this.history.shift();
        this.sum = 0;
        this.count = 0;
      }
    }
  }
  /** Loud (p95) minus quiet (p10) block RMS in dB. */
  rangeDb(): number {
    if (this.history.length < 2) return 0;
    const sorted = this.history.slice().sort((a, b) => a - b);
    const p10 = percentile(sorted, 0.1);
    const p95 = percentile(sorted, 0.95);
    return p95 > 0 && p10 > 0 ? amplitudeToDb(p95) - amplitudeToDb(p10) : 0;
  }
  rmsDb(): number {
    if (this.history.length === 0) return -Infinity;
    const mean = this.history.reduce((a, b) => a + b, 0) / this.history.length;
    return amplitudeToDb(mean);
  }
  reset(): void {
    this.history = [];
    this.sum = 0;
    this.count = 0;
  }
}

/** Smooths a dB spectrum for display (no allocation per frame). */
export class SpectrumSmoother {
  db: Float32Array;
  peaks: Float32Array;
  private smoothing: number;
  constructor(bins: number, smoothing = 0.72) {
    this.db = new Float32Array(bins);
    this.peaks = new Float32Array(bins);
    this.db.fill(-120);
    this.peaks.fill(-120);
    this.smoothing = clamp(smoothing, 0, 0.99);
  }
  process(next: Float32Array): Float32Array {
    const n = Math.min(this.db.length, next.length);
    for (let i = 0; i < n; i++) {
      const v = next[i];
      if (!Number.isFinite(v)) continue;
      this.db[i] = this.db[i] * this.smoothing + v * (1 - this.smoothing);
      if (this.db[i] > this.peaks[i]) this.peaks[i] = this.db[i];
      else this.peaks[i] = Math.max(this.db[i], this.peaks[i] - 0.35);
    }
    return this.db;
  }
  reset(): void {
    this.db.fill(-120);
    this.peaks.fill(-120);
  }
}

/**
 * Live per-band levels from a time-domain block. Allocates only when the block
 * size changes, so it is safe to call from a 20 Hz UI loop.
 */
export class BandMeter {
  private spectrum: SpectrumSnapshot;
  private fftSize: number;
  lastBands: BandLevel[];
  constructor(sampleRate: number, fftSize = 1024) {
    this.fftSize = fftSize;
    this.spectrum = computeSpectrumDb(new Float32Array(fftSize), sampleRate, { fftSize, maxFrames: 1 });
    this.lastBands = bandLevelsFromSpectrum(this.spectrum);
  }
  process(samples: Float32Array, sampleRate: number): BandLevel[] {
    this.spectrum = computeSpectrumDb(samples, sampleRate, { fftSize: this.fftSize, maxFrames: 1 });
    this.lastBands = bandLevelsFromSpectrum(this.spectrum);
    return this.lastBands;
  }
  get db(): Float32Array {
    return this.spectrum.db;
  }
}

export interface LiveMasterAnalysis {
  peakDb: number;
  rmsDb: number;
  truePeakDb: number;
  crestDb: number;
  phaseCorrelation: number;
  midRmsDb: number;
  sideRmsDb: number;
  sideMidRatioDb: number;
  dynamicRangeDb: number;
  bands: BandLevel[];
  spectrum: SpectrumSnapshot;
}

/**
 * Live master analyser: holds its own scratch buffers and dynamic-range memory,
 * computes the spectrum and stereo metrics from one L/R analyser read.
 */
export class LiveMasterMeter {
  private mono: Float32Array;
  private sampleRate: number;
  private fftSize: number;
  readonly dynamicRange: DynamicRangeMeter;
  last: LiveMasterAnalysis | null = null;
  constructor(sampleRate: number, fftSize = 2048) {
    this.sampleRate = sampleRate;
    this.fftSize = fftSize;
    this.mono = new Float32Array(fftSize);
    this.dynamicRange = new DynamicRangeMeter(sampleRate);
  }
  process(left: Float32Array, right: Float32Array): LiveMasterAnalysis {
    const n = Math.min(left.length, right.length, this.mono.length);
    let peak = 0;
    let sumM = 0;
    let sumS = 0;
    let sumLR = 0;
    let sumL = 0;
    let sumR = 0;
    for (let i = 0; i < n; i++) {
      const l = left[i];
      const r = right[i];
      const m = (l + r) * 0.5;
      const s = (l - r) * 0.5;
      this.mono[i] = m;
      const a = Math.max(Math.abs(l), Math.abs(r));
      if (a > peak) peak = a;
      sumL += l * l;
      sumR += r * r;
      sumM += m * m;
      sumS += s * s;
      sumLR += l * r;
    }
    if (n < this.mono.length) this.mono.fill(0, n);
    this.dynamicRange.process(left, right);
    const tp = measureTruePeak(left, right);
    const midRms = Math.sqrt(sumM / Math.max(1, n));
    const sideRms = Math.sqrt(sumS / Math.max(1, n));
    const rms = Math.sqrt((sumL + sumR) / Math.max(1, n * 2));
    const phaseCorrelation =
      sumL <= EPS || sumR <= EPS ? 0 : clamp(sumLR / Math.sqrt(sumL * sumR), -1, 1);
    const spectrum = computeSpectrumDb(this.mono, this.sampleRate, {
      fftSize: this.fftSize,
      maxFrames: 1,
    });
    const analysis: LiveMasterAnalysis = {
      peakDb: amplitudeToDb(peak),
      rmsDb: amplitudeToDb(rms),
      truePeakDb: amplitudeToDb(tp),
      crestDb: amplitudeToDb(peak) - amplitudeToDb(rms),
      phaseCorrelation,
      midRmsDb: amplitudeToDb(midRms),
      sideRmsDb: amplitudeToDb(sideRms),
      sideMidRatioDb: amplitudeToDb(sideRms) - amplitudeToDb(midRms),
      dynamicRangeDb: this.dynamicRange.rangeDb(),
      bands: bandLevelsFromSpectrum(spectrum),
      spectrum,
    };
    this.last = analysis;
    return analysis;
  }
  reset(): void {
    this.mono.fill(0);
    this.dynamicRange.reset();
    this.last = null;
  }
}
