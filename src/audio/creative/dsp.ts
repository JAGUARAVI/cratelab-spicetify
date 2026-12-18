/**
 * Deterministic, dependency-free DSP kernels for the creative FX suite.
 *
 * These functions are the reference implementation used by unit tests and by
 * offline analysis utilities. The AudioWorklet processors implement the same
 * algorithms in a block-oriented form; `tests/creative-parity` renders both and
 * compares their output so the live path cannot silently drift.
 */

/* -------------------------------------------------------------------------- */
/* FFT                                                                        */
/* -------------------------------------------------------------------------- */

export class FFT {
  readonly size: number;
  private readonly rev: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;

  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) {
      throw new Error(`FFT size must be a power of two (got ${size})`);
    }
    this.size = size;
    this.rev = new Uint32Array(size);
    const bits = Math.round(Math.log2(size));
    for (let i = 0; i < size; i++) {
      let x = i;
      let r = 0;
      for (let b = 0; b < bits; b++) {
        r = (r << 1) | (x & 1);
        x >>>= 1;
      }
      this.rev[i] = r;
    }
    this.cos = new Float64Array(size / 2);
    this.sin = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size);
      this.sin[i] = Math.sin((2 * Math.PI * i) / size);
    }
  }

  transform(re: Float32Array, im: Float32Array, inverse = false): void {
    const n = this.size;
    for (let i = 0; i < n; i++) {
      const j = this.rev[i];
      if (j > i) {
        let t = re[i];
        re[i] = re[j];
        re[j] = t;
        t = im[i];
        im[i] = im[j];
        im[j] = t;
      }
    }
    const sign = inverse ? 1 : -1;
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const wr = this.cos[k];
          const wi = sign * this.sin[k];
          const a = i + j;
          const b = a + half;
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
    if (inverse) {
      for (let i = 0; i < n; i++) {
        re[i] /= n;
        im[i] /= n;
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Convolution                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Linear convolution of a channel set with an impulse response using a single
 * zero-padded FFT pair. Used for IR correctness tests and offline utilities.
 */
export function convolveFFT(
  input: Float32Array[],
  ir: Float32Array[]
): Float32Array[] {
  const inLen = input[0]?.length ?? 0;
  const irLen = ir[0]?.length ?? 0;
  if (inLen === 0 || irLen === 0) return [new Float32Array(0)];
  const outLen = inLen + irLen - 1;
  let size = 2;
  while (size < outLen) size <<= 1;
  const fft = new FFT(size);
  const outChannels = Math.max(1, Math.min(2, input.length, ir.length > 1 ? 2 : 1));
  const out: Float32Array[] = [];

  for (let c = 0; c < outChannels; c++) {
    const src = input[Math.min(c, input.length - 1)];
    const kernel = ir[Math.min(c, ir.length - 1)];
    const re = new Float32Array(size);
    const im = new Float32Array(size);
    const kre = new Float32Array(size);
    const kim = new Float32Array(size);
    re.set(src);
    kre.set(kernel);
    fft.transform(re, im);
    fft.transform(kre, kim);
    for (let i = 0; i < size; i++) {
      const r = re[i] * kre[i] - im[i] * kim[i];
      const imv = re[i] * kim[i] + im[i] * kre[i];
      re[i] = r;
      im[i] = imv;
    }
    fft.transform(re, im, true);
    out.push(re.slice(0, outLen));
  }
  return out;
}

/** Direct (time-domain) convolution, exact reference for short kernels. */
export function convolveDirect(input: Float32Array, ir: Float32Array): Float32Array {
  const out = new Float32Array(input.length + ir.length - 1);
  for (let i = 0; i < input.length; i++) {
    const x = input[i];
    if (x === 0) continue;
    for (let k = 0; k < ir.length; k++) out[i + k] += x * ir[k];
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Pitch detection (YIN)                                                      */
/* -------------------------------------------------------------------------- */

export interface PitchResult {
  /** Detected fundamental in Hz (0 when unvoiced). */
  hz: number;
  /** 0..1 YIN confidence (1 = perfectly periodic). */
  confidence: number;
}

export interface PitchDetectOptions {
  minHz?: number;
  maxHz?: number;
  threshold?: number;
  windowSize?: number;
}

/** YIN pitch detector over the most recent `windowSize` samples. */
export function detectPitchYin(
  samples: Float32Array,
  sampleRate: number,
  options: PitchDetectOptions = {}
): PitchResult {
  const minHz = options.minHz ?? 60;
  const maxHz = options.maxHz ?? 1200;
  const threshold = options.threshold ?? 0.16;
  const windowSize = Math.min(options.windowSize ?? 1024, samples.length);
  if (windowSize < 64) return { hz: 0, confidence: 0 };

  const offset = samples.length - windowSize;
  const minLag = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxLag = Math.min(windowSize - 2, Math.ceil(sampleRate / minHz));
  if (maxLag <= minLag + 2) return { hz: 0, confidence: 0 };

  const d = new Float32Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    const limit = windowSize - lag;
    for (let i = 0; i < limit; i++) {
      const diff = samples[offset + i] - samples[offset + i + lag];
      sum += diff * diff;
    }
    d[lag] = sum;
  }

  const cmnd = new Float32Array(maxLag + 1);
  let running = 0;
  cmnd[0] = 1;
  for (let lag = 1; lag <= maxLag; lag++) {
    running += d[lag];
    cmnd[lag] = running > 1e-12 ? (d[lag] * lag) / running : 1;
  }

  let bestLag = -1;
  for (let lag = minLag + 1; lag < maxLag; lag++) {
    if (cmnd[lag] < threshold) {
      // Walk to the local minimum so the parabolic fit gets the real dip.
      while (lag + 1 < maxLag && cmnd[lag + 1] < cmnd[lag]) lag++;
      bestLag = lag;
      break;
    }
  }
  if (bestLag < 0) {
    // No frame under threshold: take the global minimum for a low-confidence read.
    let min = Infinity;
    for (let lag = minLag + 1; lag < maxLag; lag++) {
      if (cmnd[lag] < min) {
        min = cmnd[lag];
        bestLag = lag;
      }
    }
    if (!Number.isFinite(min) || min > 0.5) return { hz: 0, confidence: 0 };
  }

  // Parabolic interpolation around the dip.
  let lag = bestLag;
  if (lag > minLag && lag < maxLag) {
    const a = cmnd[lag - 1];
    const b = cmnd[lag];
    const c = cmnd[lag + 1];
    const denom = a - 2 * b + c;
    if (Math.abs(denom) > 1e-12) {
      const shift = (0.5 * (a - c)) / denom;
      if (Math.abs(shift) < 1) lag += shift;
    }
  }

  const hz = sampleRate / lag;
  if (hz < minHz || hz > maxHz * 1.01) return { hz: 0, confidence: 0 };
  return { hz, confidence: Math.max(0, Math.min(1, 1 - cmnd[bestLag])) };
}

/* -------------------------------------------------------------------------- */
/* Musical notes / scales                                                     */
/* -------------------------------------------------------------------------- */

export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];

export type PitchScale = "chromatic" | "major" | "minor";

export function hzToMidi(hz: number): number {
  return 69 + 12 * Math.log2(Math.max(1e-6, hz) / 440);
}

export function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiNoteName(midi: number): string {
  const rounded = Math.round(midi);
  return `${NOTE_NAMES[((rounded % 12) + 12) % 12]}${Math.floor(rounded / 12) - 1}`;
}

/** Nearest scale degree for a detected pitch (0..11 key, scale). */
export function nearestScaleMidi(midi: number, key: number, scale: PitchScale): number {
  if (scale === "chromatic") return midi;
  const degrees = scale === "major" ? MAJOR : MINOR;
  const allowed = new Set(degrees.map((d) => (d + key) % 12));
  const base = Math.round(midi);
  let best = base;
  let bestDist = Infinity;
  for (let delta = -7; delta <= 7; delta++) {
    const candidate = base + delta;
    const pc = ((candidate % 12) + 12) % 12;
    if (!allowed.has(pc)) continue;
    const dist = Math.abs(midi - candidate);
    if (dist < bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

/* -------------------------------------------------------------------------- */
/* Pitch shifter (two-grain time-domain, used by the correction reference)     */
/* -------------------------------------------------------------------------- */

export class GranularPitchShifter {
  private readonly buffer: Float32Array;
  private readonly grain: number;
  private write = 0;
  private phaseA = 0;
  private phaseB: number;

  constructor(sampleRate: number, grainSeconds = 0.045) {
    this.grain = Math.max(64, Math.round(sampleRate * grainSeconds));
    this.buffer = new Float32Array(this.grain * 4 + 16);
    this.phaseB = this.grain * 0.5;
  }

  process(input: number, ratio: number): number {
    const buf = this.buffer;
    const n = buf.length;
    buf[this.write] = input;
    const read = (phase: number) => {
      let pos = this.write - this.grain + phase;
      while (pos < 0) pos += n;
      const i0 = Math.floor(pos) % n;
      const i1 = (i0 + 1) % n;
      const f = pos - Math.floor(pos);
      return buf[i0] * (1 - f) + buf[i1] * f;
    };
    const a = read(this.phaseA);
    const b = read(this.phaseB);
    const wA = 0.5 - 0.5 * Math.cos((2 * Math.PI * this.phaseA) / this.grain);
    const wB = 0.5 - 0.5 * Math.cos((2 * Math.PI * this.phaseB) / this.grain);
    const weight = wA + wB;
    const out = weight > 1e-6 ? (a * wA + b * wB) / weight : 0;
    this.write = (this.write + 1) % n;
    this.phaseA += ratio - 1;
    this.phaseB += ratio - 1;
    while (this.phaseA >= this.grain) this.phaseA -= this.grain;
    while (this.phaseA < 0) this.phaseA += this.grain;
    while (this.phaseB >= this.grain) this.phaseB -= this.grain;
    while (this.phaseB < 0) this.phaseB += this.grain;
    return out;
  }
}

export interface PitchCorrectionFrame {
  sample: number;
  detectedHz: number;
  targetHz: number;
  correctionCents: number;
  note: string;
  confidence: number;
  ratio: number;
}

export interface PitchCorrectionOptions {
  key?: number;
  scale?: PitchScale;
  strength?: number;
  speed?: number;
  toleranceCents?: number;
  mix?: number;
  minHz?: number;
  maxHz?: number;
  hopSize?: number;
  windowSize?: number;
}

export interface PitchCorrectionResult {
  output: Float32Array;
  frames: PitchCorrectionFrame[];
  /** Detected pitch before correction (Hz). */
  detectedHz: number;
  /** Target pitch after correction (Hz). */
  targetHz: number;
  /** Total correction applied to the final frame, in cents. */
  correctedCents: number;
  note: string;
}

/**
 * Offline pitch-correction reference: YIN detection + a two-grain pitch shifter.
 * This is the same analysis/correction model the AudioWorklet implements.
 */
export function pitchCorrectBuffer(
  input: Float32Array,
  sampleRate: number,
  options: PitchCorrectionOptions = {}
): PitchCorrectionResult {
  const key = options.key ?? 0;
  const scale = options.scale ?? "chromatic";
  const strength = Math.max(0, Math.min(1, options.strength ?? 1));
  const speed = Math.max(0.01, Math.min(1, options.speed ?? 0.5));
  const tolerance = Math.max(0, options.toleranceCents ?? 0);
  const mix = Math.max(0, Math.min(1, options.mix ?? 1));
  const minHz = options.minHz ?? 60;
  const maxHz = options.maxHz ?? 1200;
  const hop = Math.max(64, options.hopSize ?? 1024);
  const windowSize = Math.max(256, options.windowSize ?? 1024);

  const shifter = new GranularPitchShifter(sampleRate, 0.045);
  const output = new Float32Array(input.length);
  const frames: PitchCorrectionFrame[] = [];
  let ratio = 1;
  let targetRatio = 1;
  let detected = 0;
  let targetHz = 0;
  let note = "";

  let sinceDetect = 0;
  for (let i = 0; i < input.length; i++) {
    if (sinceDetect === 0 && i >= windowSize) {
      const window = input.subarray(i - windowSize, i);
      const result = detectPitchYin(window, sampleRate, { minHz, maxHz, windowSize });
      if (result.hz > 0 && result.confidence > 0.2) {
        detected = result.hz;
        const midi = hzToMidi(result.hz);
        const snapped = nearestScaleMidi(midi, key, scale);
        targetHz = midiToHz(snapped);
        const cents = 1200 * Math.log2(targetHz / result.hz);
        const active = Math.abs(cents) > tolerance ? strength : 0;
        targetRatio = Math.pow(2, (cents * active) / 1200);
        note = midiNoteName(snapped);
        frames.push({
          sample: i,
          detectedHz: result.hz,
          targetHz,
          correctionCents: cents,
          note,
          confidence: result.confidence,
          ratio: targetRatio,
        });
      }
    }
    sinceDetect++;
    if (sinceDetect >= hop) sinceDetect = 0;

    ratio += (targetRatio - ratio) * speed;
    const wet = shifter.process(input[i], ratio);
    output[i] = input[i] * (1 - mix) + wet * mix;
  }

  const last = frames[frames.length - 1];
  return {
    output,
    frames,
    detectedHz: last?.detectedHz ?? detected,
    targetHz: last?.targetHz ?? targetHz,
    correctedCents: last ? 1200 * Math.log2((last.detectedHz * last.ratio) / last.detectedHz) : 0,
    note: last?.note ?? note,
  };
}

/* -------------------------------------------------------------------------- */
/* Bitcrusher                                                                 */
/* -------------------------------------------------------------------------- */

export interface BitcrushOptions {
  bits?: number;
  downsample?: number;
  dither?: number;
  mix?: number;
}

export function bitcrushBuffer(input: Float32Array, options: BitcrushOptions = {}): Float32Array {
  const bits = Math.max(2, Math.min(16, Math.round(options.bits ?? 10)));
  const downsample = Math.max(1, Math.round(options.downsample ?? 4));
  const dither = Math.max(0, Math.min(1, options.dither ?? 0));
  const mix = Math.max(0, Math.min(1, options.mix ?? 1));
  const steps = Math.pow(2, bits - 1);
  const out = new Float32Array(input.length);
  let held = 0;
  let remaining = 0;
  let rng = 0x12345678;
  const random = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };
  for (let i = 0; i < input.length; i++) {
    if (remaining <= 0) {
      held = input[i];
      remaining = downsample;
    }
    remaining--;
    let quantized = Math.round(held * steps) / steps;
    if (dither > 0) {
      quantized += ((random() - random()) * dither) / steps;
    }
    out[i] = input[i] * (1 - mix) + quantized * mix;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Tape / console saturation                                                  */
/* -------------------------------------------------------------------------- */

export type SaturationCircuit = "tape" | "console";

export interface SaturationOptions {
  drive?: number;
  toneHz?: number;
  mix?: number;
  sampleRate?: number;
}

function onePoleLP(input: number, state: number, coefficient: number): number {
  return state + coefficient * (input - state);
}

export function tapeShape(x: number, drive: number): number {
  const d = 1 + drive * 9;
  // Soft tanh core plus a mild asymmetry for even-order tape harmonics.
  return Math.tanh(x * d + 0.04 * drive) - Math.tanh(0.04 * drive);
}

export function consoleShape(x: number, drive: number): number {
  const d = 1 + drive * 12;
  const bias = 0.12 * drive;
  return Math.tanh((x + bias) * d) - Math.tanh(bias * d);
}

/**
 * Reference tape/console saturation: drive → nonlinearity → head-bump/tone
 * filter → wet/dry. Matches the node's audible model (the graph version adds
 * wow/flutter on top).
 */
export function saturateBuffer(
  input: Float32Array,
  sampleRate: number,
  circuit: SaturationCircuit,
  options: SaturationOptions = {}
): Float32Array {
  const drive = Math.max(0, Math.min(1, options.drive ?? 0.35));
  const tone = options.toneHz ?? (circuit === "tape" ? 9000 : 12000);
  const mix = Math.max(0, Math.min(1, options.mix ?? 1));
  const coeff = 1 - Math.exp((-2 * Math.PI * tone) / sampleRate);
  const out = new Float32Array(input.length);
  let lp = 0;
  let bump = 0;
  const compensation = 1 / (1 + drive * (circuit === "tape" ? 1.6 : 1.2));
  for (let i = 0; i < input.length; i++) {
    const dry = input[i];
    const shaped =
      circuit === "tape" ? tapeShape(dry, drive) : consoleShape(dry, drive);
    lp = onePoleLP(shaped, lp, coeff);
    // Head bump / transformer weight: a little low-end emphasis around 60-120 Hz.
    bump = onePoleLP(lp, bump, Math.min(0.9, coeff * 0.08));
    const wet = (lp + (circuit === "tape" ? bump * 0.35 : bump * 0.2)) * compensation;
    out[i] = dry * (1 - mix) + wet * mix;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Granular reference                                                         */
/* -------------------------------------------------------------------------- */

export interface GranularOptions {
  position?: number;
  grainSeconds?: number;
  density?: number;
  pitch?: number;
  spray?: number;
  mix?: number;
  seed?: number;
}

export function granularBuffer(
  input: Float32Array,
  sampleRate: number,
  options: GranularOptions = {}
): Float32Array {
  const position = Math.max(0, Math.min(1, options.position ?? 0.75));
  const grainLen = Math.max(64, Math.round((options.grainSeconds ?? 0.08) * sampleRate));
  const density = Math.max(0.5, Math.min(120, options.density ?? 18));
  const pitch = options.pitch ?? 0;
  const spray = Math.max(0, Math.min(1, options.spray ?? 0.15));
  const mix = Math.max(0, Math.min(1, options.mix ?? 0.7));
  const ratio = Math.pow(2, pitch / 12);
  const bufferLen = Math.max(grainLen * 2, Math.round(sampleRate * 0.75));
  const ring = new Float32Array(bufferLen);
  let write = 0;
  let rng = (options.seed ?? 0x9e3779b9) >>> 0;
  const random = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  interface Grain {
    start: number;
    age: number;
    length: number;
    ratio: number;
  }
  const grains: Grain[] = [];
  const out = new Float32Array(input.length);
  let spawn = 0;
  const spawnInterval = sampleRate / density;

  const readRing = (pos: number) => {
    let p = pos % bufferLen;
    if (p < 0) p += bufferLen;
    const i0 = Math.floor(p);
    const i1 = (i0 + 1) % bufferLen;
    const f = p - i0;
    return ring[i0] * (1 - f) + ring[i1] * f;
  };

  for (let i = 0; i < input.length; i++) {
    ring[write] = input[i];
    write = (write + 1) % bufferLen;
    spawn += 1;
    if (spawn >= spawnInterval) {
      spawn -= spawnInterval;
      const jitter = (random() * 2 - 1) * spray * (bufferLen - grainLen) * 0.5;
      const start =
        write - (1 - position) * (bufferLen - grainLen) - grainLen + jitter;
      grains.push({ start, age: 0, length: grainLen, ratio });
    }
    let wet = 0;
    let weight = 0;
    for (let g = grains.length - 1; g >= 0; g--) {
      const grain = grains[g];
      const window = Math.sin((Math.PI * grain.age) / grain.length);
      wet += readRing(grain.start + grain.age * grain.ratio) * window;
      weight += window;
      grain.age++;
      if (grain.age >= grain.length) grains.splice(g, 1);
    }
    wet = weight > 1e-6 ? wet / Math.sqrt(weight) : 0;
    out[i] = input[i] * (1 - mix) + wet * mix;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Vocoder reference                                                          */
/* -------------------------------------------------------------------------- */

export interface VocoderOptions {
  bands?: number;
  attack?: number;
  release?: number;
  shift?: number;
  mix?: number;
  minHz?: number;
  maxHz?: number;
}

class SvfBandpass {
  private low = 0;
  private band = 0;
  private readonly f: number;
  private readonly q: number;
  constructor(center: number, sampleRate: number, q = 4) {
    this.f = 2 * Math.sin((Math.PI * Math.min(center, sampleRate * 0.45)) / sampleRate);
    this.q = 1 / q;
  }
  process(x: number): number {
    const high = x - this.low - this.q * this.band;
    this.band += this.f * high;
    this.low += this.f * this.band;
    return this.band;
  }
}

export function vocoderBuffer(
  modulator: Float32Array,
  carrier: Float32Array,
  sampleRate: number,
  options: VocoderOptions = {}
): Float32Array {
  const bands = Math.max(4, Math.min(32, Math.round(options.bands ?? 16)));
  const attack = Math.max(0.0001, options.attack ?? 0.005);
  const release = Math.max(0.001, options.release ?? 0.08);
  const shift = options.shift ?? 0;
  const mix = Math.max(0, Math.min(1, options.mix ?? 1));
  const minHz = options.minHz ?? 120;
  const maxHz = options.maxHz ?? 7500;
  const ratio = Math.pow(2, shift / 12);
  const attackCoeff = 1 - Math.exp(-1 / (attack * sampleRate));
  const releaseCoeff = 1 - Math.exp(-1 / (release * sampleRate));

  const modFilters: SvfBandpass[] = [];
  const carFilters: SvfBandpass[] = [];
  for (let b = 0; b < bands; b++) {
    const t = bands === 1 ? 0 : b / (bands - 1);
    const center = minHz * Math.pow(maxHz / minHz, t);
    modFilters.push(new SvfBandpass(center, sampleRate));
    carFilters.push(new SvfBandpass(center * ratio, sampleRate));
  }
  const env = new Float32Array(bands);
  const out = new Float32Array(carrier.length);
  const norm = 1 / Math.sqrt(bands);

  for (let i = 0; i < carrier.length; i++) {
    const m = modulator[Math.min(i, modulator.length - 1)];
    const c = carrier[i];
    let wet = 0;
    for (let b = 0; b < bands; b++) {
      const modBand = modFilters[b].process(m);
      const target = Math.abs(modBand);
      const coeff = target > env[b] ? attackCoeff : releaseCoeff;
      env[b] += (target - env[b]) * coeff;
      wet += carFilters[b].process(c) * env[b];
    }
    out[i] = carrier[i] * (1 - mix) + wet * norm * 1.1 * mix;
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Spectral STFT reference                                                    */
/* -------------------------------------------------------------------------- */

export type SpectralMode = "freeze" | "smear" | "robot" | "shift";

export interface SpectralOptions {
  fftSize?: number;
  hopSize?: number;
  mode?: SpectralMode;
  freeze?: number;
  smear?: number;
  shiftSemitones?: number;
  mix?: number;
}

export function spectralBuffer(
  input: Float32Array,
  options: SpectralOptions = {}
): Float32Array {
  const fftSize = options.fftSize ?? 1024;
  const hop = options.hopSize ?? fftSize / 4;
  const mode = options.mode ?? "freeze";
  const freeze = Math.max(0, Math.min(1, options.freeze ?? 0));
  const smear = Math.max(0, Math.min(1, options.smear ?? 0.5));
  const shift = options.shiftSemitones ?? 0;
  const mix = Math.max(0, Math.min(1, options.mix ?? 1));
  const fft = new FFT(fftSize);
  const window = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / fftSize);

  const out = new Float32Array(input.length);
  const acc = new Float32Array(fftSize);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const heldMag = new Float32Array(fftSize / 2 + 1);
  const heldPhase = new Float32Array(fftSize / 2 + 1);
  const smearMag = new Float32Array(fftSize / 2 + 1);
  let held = false;
  let pos = 0;

  const bins = fftSize / 2 + 1;
  for (let start = 0; start + fftSize <= input.length; start += hop) {
    for (let i = 0; i < fftSize; i++) {
      re[i] = input[start + i] * window[i];
      im[i] = 0;
    }
    fft.transform(re, im);

    const mag = new Float32Array(bins);
    const phase = new Float32Array(bins);
    for (let k = 0; k < bins; k++) {
      mag[k] = Math.hypot(re[k], im[k]);
      phase[k] = Math.atan2(im[k], re[k]);
      if (!held) {
        heldMag[k] = mag[k];
        heldPhase[k] = phase[k];
      }
    }
    held = true;

    let outMag = mag;
    let outPhase = phase;
    if (mode === "freeze" && freeze > 0) {
      outMag = new Float32Array(bins);
      outPhase = new Float32Array(bins);
      for (let k = 0; k < bins; k++) {
        outMag[k] = mag[k] * (1 - freeze) + heldMag[k] * freeze;
        outPhase[k] = phase[k] * (1 - freeze) + heldPhase[k] * freeze;
        heldMag[k] = outMag[k];
        heldPhase[k] = outPhase[k];
      }
    } else if (mode === "smear") {
      const a = Math.max(0.02, 1 - smear * 0.98);
      outMag = new Float32Array(bins);
      for (let k = 0; k < bins; k++) {
        smearMag[k] += (mag[k] - smearMag[k]) * a;
        outMag[k] = smearMag[k];
      }
    } else if (mode === "robot") {
      outPhase = new Float32Array(bins);
    } else if (mode === "shift" && shift !== 0) {
      const ratio = Math.pow(2, shift / 12);
      outMag = new Float32Array(bins);
      outPhase = new Float32Array(bins);
      for (let k = 0; k < bins; k++) {
        const src = k / ratio;
        const k0 = Math.floor(src);
        const k1 = k0 + 1;
        if (k1 >= bins) continue;
        const f = src - k0;
        outMag[k] = (mag[k0] * (1 - f) + mag[k1] * f) / Math.sqrt(ratio);
        outPhase[k] = (phase[k0] * (1 - f) + phase[k1] * f) * ratio;
      }
    }

    for (let k = 0; k < bins; k++) {
      re[k] = outMag[k] * Math.cos(outPhase[k]);
      im[k] = outMag[k] * Math.sin(outPhase[k]);
      if (k > 0 && k < fftSize / 2) {
        re[fftSize - k] = re[k];
        im[fftSize - k] = -im[k];
      }
    }
    fft.transform(re, im, true);

    for (let i = 0; i < fftSize; i++) acc[i] += re[i] * window[i];
    const norm = 1 / 1.5;
    for (let i = 0; i < hop && pos + i < input.length; i++) {
      const wet = acc[i] * norm;
      out[pos + i] = input[pos + i] * (1 - mix) + wet * mix;
    }
    pos += hop;
    acc.copyWithin(0, hop);
    acc.fill(0, fftSize - hop);
  }
  // Copy any trailing dry samples that never entered a full analysis frame.
  for (let i = pos; i < input.length; i++) {
    if (out[i] === 0) out[i] = input[i] * (1 - mix);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Analysis helpers used by tests                                             */
/* -------------------------------------------------------------------------- */

/** Magnitude of one DFT bin (Goertzel) at `hz` for a real signal. */
export function toneMagnitude(
  samples: Float32Array,
  sampleRate: number,
  hz: number,
  start = 0,
  length = 4096
): number {
  const n = Math.min(length, samples.length - start);
  const w = (2 * Math.PI * hz) / sampleRate;
  let re = 0;
  let im = 0;
  for (let i = 0; i < n; i++) {
    const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
    const x = samples[start + i] * win;
    re += x * Math.cos(w * i);
    im -= x * Math.sin(w * i);
  }
  return Math.hypot(re, im) / n;
}

export function rms(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / Math.max(1, samples.length));
}

export function peak(samples: Float32Array): number {
  let max = 0;
  for (let i = 0; i < samples.length; i++) max = Math.max(max, Math.abs(samples[i]));
  return max;
}

/** Total harmonic distortion estimate for a sine test tone. */
export function harmonicDistortion(
  output: Float32Array,
  sampleRate: number,
  fundamentalHz: number,
  harmonics = 6,
  start = 2048,
  length = 8192
): number {
  const fund = toneMagnitude(output, sampleRate, fundamentalHz, start, length);
  let harmonicSq = 0;
  for (let h = 2; h <= harmonics; h++) {
    const m = toneMagnitude(output, sampleRate, fundamentalHz * h, start, length);
    harmonicSq += m * m;
  }
  return fund > 1e-9 ? Math.sqrt(harmonicSq) / fund : 0;
}
