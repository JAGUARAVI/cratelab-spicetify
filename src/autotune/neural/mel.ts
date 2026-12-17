/**
 * Pitch-controllable vocoder front-end: 44.1 kHz natural-log Slaney mel.
 *
 * Matches the contract used by Chiaki-Vocoder and PC-NSF-HiFiGAN (and the
 * OpenUtau/DiffSinger ecosystem): 128 bins, FFT/window 2048, hop 512,
 * 40-16000 Hz, Slaney filter normalisation, natural-log magnitude. The
 * implementation follows the reference `PitchAdjustableMelSpectrogram`
 * (center=false, reflect padding) and is dependency-free so it can run in a
 * worker without shipping a DSP library.
 */

export const VOCODER_SAMPLE_RATE = 44100;
export const VOCODER_HOP = 512;
export const VOCODER_N_FFT = 2048;
export const VOCODER_N_MELS = 128;
export const VOCODER_FMIN = 40;
export const VOCODER_FMAX = 16000;

export interface MelConfig {
  sampleRate: number;
  nFft: number;
  hop: number;
  nMels: number;
  fmin: number;
  fmax: number;
}

export const DEFAULT_MEL_CONFIG: MelConfig = {
  sampleRate: VOCODER_SAMPLE_RATE,
  nFft: VOCODER_N_FFT,
  hop: VOCODER_HOP,
  nMels: VOCODER_N_MELS,
  fmin: VOCODER_FMIN,
  fmax: VOCODER_FMAX,
};

/** In-place iterative radix-2 complex FFT. Length must be a power of two. */
export function fft(real: Float32Array, imag: Float32Array): void {
  const n = real.length;
  if (n <= 1) return;
  if ((n & (n - 1)) !== 0) throw new Error(`FFT length must be a power of two, got ${n}`);
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = real[i];
      real[i] = real[j];
      real[j] = tr;
      const ti = imag[i];
      imag[i] = imag[j];
      imag[j] = ti;
    }
  }
  for (let length = 2; length <= n; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    const wReal = Math.cos(angle);
    const wImag = Math.sin(angle);
    for (let i = 0; i < n; i += length) {
      let curReal = 1;
      let curImag = 0;
      for (let j = 0; j < length / 2; j++) {
        const a = i + j;
        const b = a + length / 2;
        const vReal = real[b] * curReal - imag[b] * curImag;
        const vImag = real[b] * curImag + imag[b] * curReal;
        real[b] = real[a] - vReal;
        imag[b] = imag[a] - vImag;
        real[a] += vReal;
        imag[a] += vImag;
        const nextReal = curReal * wReal - curImag * wImag;
        curImag = curReal * wImag + curImag * wReal;
        curReal = nextReal;
      }
    }
  }
}

function hzToMel(hz: number): number {
  const fSp = 200 / 3;
  const minLogHz = 1000;
  const minLogMel = minLogHz / fSp;
  const logstep = Math.log(6.4) / 27;
  return hz >= minLogHz ? minLogMel + Math.log(hz / minLogHz) / logstep : hz / fSp;
}

function melToHz(mel: number): number {
  const fSp = 200 / 3;
  const minLogHz = 1000;
  const minLogMel = minLogHz / fSp;
  const logstep = Math.log(6.4) / 27;
  return mel >= minLogMel ? minLogHz * Math.exp(logstep * (mel - minLogMel)) : fSp * mel;
}

/**
 * Slaney-normalised triangular filterbank, matching librosa/OpenUtau.
 * Returns a row-major [nMels, nFft/2+1] matrix.
 */
export function slaneyMelFilterbank(config: MelConfig = DEFAULT_MEL_CONFIG): Float32Array {
  const { sampleRate, nFft, nMels, fmin, fmax } = config;
  const bins = nFft / 2 + 1;
  const minMel = hzToMel(fmin);
  const maxMel = hzToMel(fmax);
  const melPoints = new Float32Array(nMels + 2);
  for (let i = 0; i < nMels + 2; i++) {
    melPoints[i] = minMel + ((maxMel - minMel) * i) / (nMels + 1);
  }
  const hzPoints = Array.from(melPoints, melToHz);
  const fftFreqs = new Float32Array(bins);
  for (let bin = 0; bin < bins; bin++) fftFreqs[bin] = (bin * sampleRate) / nFft;

  const weights = new Float32Array(nMels * bins);
  for (let mel = 0; mel < nMels; mel++) {
    const lowerHz = hzPoints[mel];
    const centerHz = hzPoints[mel + 1];
    const upperHz = hzPoints[mel + 2];
    const enorm = 2 / (upperHz - lowerHz);
    const row = mel * bins;
    for (let bin = 0; bin < bins; bin++) {
      const freq = fftFreqs[bin];
      const lower = (freq - lowerHz) / Math.max(1e-9, centerHz - lowerHz);
      const upper = (upperHz - freq) / Math.max(1e-9, upperHz - centerHz);
      const value = Math.max(0, Math.min(lower, upper));
      weights[row + bin] = value * enorm;
    }
  }
  return weights;
}

let cachedFilterbank: { key: string; data: Float32Array } | null = null;

export function getMelFilterbank(config: MelConfig = DEFAULT_MEL_CONFIG): Float32Array {
  const key = `${config.sampleRate}|${config.nFft}|${config.nMels}|${config.fmin}|${config.fmax}`;
  if (!cachedFilterbank || cachedFilterbank.key !== key) {
    cachedFilterbank = { key, data: slaneyMelFilterbank(config) };
  }
  return cachedFilterbank.data;
}

function reflectIndex(index: number, length: number): number {
  if (length <= 1) return 0;
  let value = index;
  while (value < 0 || value >= length) {
    if (value < 0) value = -value;
    if (value >= length) value = 2 * (length - 1) - value;
  }
  return value;
}

export interface LogMelResult {
  /** Row-major [frames * nMels]. */
  mel: Float32Array;
  frames: number;
  sampleRate: number;
  hop: number;
  nMels: number;
  /** Gain applied to keep the peak below 0.5 (undo for output level). */
  inputGain: number;
  config: MelConfig;
  warning?: string;
}

/**
 * Extracts natural-log mel. Input is mixed to mono and resampled to 44.1 kHz
 * by the caller when necessary; this function rejects other rates so the
 * filterbank contract cannot silently drift.
 */
export function extractLogMel(
  mono: Float32Array,
  sampleRate: number,
  config: MelConfig = DEFAULT_MEL_CONFIG
): LogMelResult {
  if (sampleRate !== config.sampleRate) {
    throw new Error(
      `Mel extraction requires ${config.sampleRate} Hz, got ${sampleRate} Hz. Resample first.`
    );
  }
  const nFft = config.nFft;
  const hop = config.hop;
  const nMels = config.nMels;
  if (mono.length === 0) {
    return {
      mel: new Float32Array(0),
      frames: 0,
      sampleRate,
      hop,
      nMels,
      inputGain: 1,
      config,
    };
  }
  let peak = 0;
  for (let i = 0; i < mono.length; i++) peak = Math.max(peak, Math.abs(mono[i]));
  const inputGain = peak >= 0.5 ? 0.5 / peak : 1;
  const signal = inputGain === 1 ? mono : mono.map((value) => value * inputGain);

  const padLeft = Math.floor((nFft - hop) / 2);
  const padRight = Math.floor((nFft - hop + 1) / 2);
  const maxPad = Math.max(padLeft, padRight);
  let working = signal;
  if (working.length <= maxPad) {
    const padded = new Float32Array(maxPad + 1);
    padded.set(working);
    working = padded;
  }
  const paddedLength = working.length + padLeft + padRight;
  const padded = new Float32Array(paddedLength);
  for (let i = 0; i < padded.length; i++) {
    const source = i - padLeft;
    padded[i] = working[reflectIndex(source, working.length)];
  }

  const frames = Math.floor((paddedLength - nFft) / hop) + 1;
  if (frames <= 0) {
    return {
      mel: new Float32Array(0),
      frames: 0,
      sampleRate,
      hop,
      nMels,
      inputGain,
      config,
      warning: "Audio is too short for one mel frame.",
    };
  }
  const window = new Float32Array(nFft);
  for (let i = 0; i < nFft; i++) {
    window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / nFft);
  }
  const filterbank = getMelFilterbank(config);
  const bins = nFft / 2 + 1;
  const mel = new Float32Array(frames * nMels);
  const real = new Float32Array(nFft);
  const imag = new Float32Array(nFft);
  const magnitude = new Float32Array(bins);

  for (let frame = 0; frame < frames; frame++) {
    const offset = frame * hop;
    for (let i = 0; i < nFft; i++) {
      real[i] = padded[offset + i] * window[i];
      imag[i] = 0;
    }
    fft(real, imag);
    for (let bin = 0; bin < bins; bin++) {
      magnitude[bin] = Math.hypot(real[bin], imag[bin]);
    }
    const base = frame * nMels;
    for (let m = 0; m < nMels; m++) {
      const row = m * bins;
      let sum = 0;
      for (let bin = 0; bin < bins; bin++) {
        sum += filterbank[row + bin] * magnitude[bin];
      }
      mel[base + m] = Math.log(Math.max(1e-9, sum));
    }
  }

  return {
    mel,
    frames,
    sampleRate,
    hop,
    nMels,
    inputGain,
    config,
  };
}

/** Mel frame timestamp in seconds (frame index * hop / rate). */
export function melFrameTime(frame: number, config: MelConfig = DEFAULT_MEL_CONFIG): number {
  return (frame * config.hop) / config.sampleRate;
}

/** Resamples an f0 curve (Hz) to mel frames by linear interpolation. */
export function f0ToMelFrames(
  f0Times: Float32Array,
  f0Hz: Float32Array,
  frames: number,
  config: MelConfig = DEFAULT_MEL_CONFIG
): Float32Array {
  const out = new Float32Array(frames);
  if (f0Times.length === 0) return out;
  let cursor = 0;
  for (let frame = 0; frame < frames; frame++) {
    const time = melFrameTime(frame, config);
    while (cursor + 1 < f0Times.length && f0Times[cursor + 1] < time) cursor++;
    if (time <= f0Times[0]) {
      out[frame] = f0Hz[0];
      continue;
    }
    if (cursor + 1 >= f0Times.length) {
      out[frame] = f0Hz[f0Hz.length - 1];
      continue;
    }
    const t0 = f0Times[cursor];
    const t1 = f0Times[cursor + 1];
    const value0 = f0Hz[cursor];
    const value1 = f0Hz[cursor + 1];
    // Do not interpolate across an unvoiced boundary (0 Hz).
    if (value0 === 0 || value1 === 0) {
      out[frame] = time - t0 < t1 - time ? value0 : value1;
    } else {
      const t = (time - t0) / Math.max(1e-9, t1 - t0);
      out[frame] = value0 + (value1 - value0) * t;
    }
  }
  return out;
}
