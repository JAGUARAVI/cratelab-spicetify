/**
 * Offline time / pitch / formant processing for the sampler editor.
 *
 * Two real algorithms are provided:
 * - **WSOLA** (waveform-similarity overlap-add): time-domain, good on drums and
 *   monophonic material, and cheap enough for the browser.
 * - **Phase vocoder**: STFT phase propagation, better on sustained tonal
 *   material. The same STFT engine also performs formant shifting by warping
 *   the cepstral spectral envelope while preserving phase/pitch.
 *
 * Everything here is pure `Float32Array` PCM and testable in Node. The UI wraps
 * it in `sampleEdits.ts` and creates a real `AudioBuffer` only at the end.
 */

import { Fft } from "./fft";
import { resampleSinc } from "../autotune/neural/resample";

export type TimeStretchMethod = "wsola" | "phase-vocoder";

export interface TimeStretchOptions {
  method?: TimeStretchMethod;
  /** WSOLA/phase-vocoder frame size. Defaults to ~40 ms, rounded to a power of two. */
  frameSize?: number;
  /** WSOLA search tolerance in samples. Defaults to 15% of the frame. */
  searchRadius?: number;
}

const MIN_STRETCH = 0.1;
const MAX_STRETCH = 10;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function nextPowerOfTwo(value: number): number {
  let size = 8;
  while (size < value) size <<= 1;
  return size;
}

function hann(size: number): Float32Array {
  const window = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
  }
  return window;
}

function monoMix(channels: Float32Array[]): Float32Array {
  if (channels.length === 0) return new Float32Array(0);
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  const scale = 1 / channels.length;
  for (const channel of channels) {
    const limit = Math.min(out.length, channel.length);
    for (let i = 0; i < limit; i++) out[i] += channel[i] * scale;
  }
  return out;
}

function cloneChannels(channels: Float32Array[]): Float32Array[] {
  return channels.map((channel) => channel.slice());
}

/**
 * WSOLA time-stretch. Each output frame copies the most waveform-similar
 * analysis window near its natural source position, then overlap-adds with a
 * Hann window normalised by accumulated window energy.
 */
export function wsolaTimeStretch(
  input: Float32Array,
  sampleRate: number,
  stretch: number,
  options: Omit<TimeStretchOptions, "method"> = {}
): Float32Array {
  const factor = clamp(stretch, MIN_STRETCH, MAX_STRETCH);
  if (input.length === 0) return new Float32Array(0);
  if (Math.abs(factor - 1) < 1e-5) return input.slice();

  const frameSize = Math.max(
    256,
    nextPowerOfTwo(options.frameSize ?? Math.round(sampleRate * 0.04))
  );
  const hopOut = frameSize >> 2;
  const hopIn = hopOut / factor;
  const searchRadius = Math.max(
    1,
    Math.min(
      hopIn > 0 ? Math.floor(hopIn) : frameSize,
      Math.round(options.searchRadius ?? frameSize * 0.15)
    )
  );
  const outLength = Math.max(1, Math.round(input.length * factor));
  const out = new Float32Array(outLength);
  const weight = new Float32Array(outLength);
  const window = hann(frameSize);
  const padded = new Float32Array(input.length + frameSize * 2);
  padded.set(input, frameSize);

  let lastSource = 0;
  let outPos = 0;
  let frameIndex = 0;
  while (outPos < outLength) {
    const nominal = frameIndex === 0 ? 0 : lastSource + hopIn;
    const clampedNominal = clamp(nominal, 0, Math.max(0, input.length - 1));
    let bestOffset = Math.round(clampedNominal);
    let bestScore = -Infinity;
    if (frameIndex > 0 && outPos > 0 && searchRadius > 0) {
      const compare = Math.min(hopOut, outPos);
      for (let delta = -searchRadius; delta <= searchRadius; delta++) {
        const candidate = Math.round(clampedNominal + delta);
        if (candidate < 0 || candidate + compare > input.length) continue;
        let dot = 0;
        let aEnergy = 0;
        let bEnergy = 0;
        for (let i = 0; i < compare; i++) {
          const a = padded[candidate + frameSize + i] || 0;
          const b = out[outPos - compare + i] || 0;
          dot += a * b;
          aEnergy += a * a;
          bEnergy += b * b;
        }
        const score = dot / Math.sqrt(aEnergy * bEnergy + 1e-12);
        if (score > bestScore) {
          bestScore = score;
          bestOffset = candidate;
        }
      }
    }
    lastSource = bestOffset;

    for (let i = 0; i < frameSize; i++) {
      const target = outPos + i;
      if (target >= outLength) break;
      const sample = padded[bestOffset + frameSize + i] || 0;
      out[target] += sample * window[i];
      weight[target] += window[i];
    }
    outPos += hopOut;
    frameIndex++;
  }

  for (let i = 0; i < outLength; i++) {
    const w = weight[i];
    out[i] = w > 1e-6 ? out[i] / w : 0;
  }
  return out;
}

function wrapPhase(value: number): number {
  return value - 2 * Math.PI * Math.round(value / (2 * Math.PI));
}

interface VocoderOptions {
  /** Spectral envelope scale; 1 = no formant shift, 2 = up one octave. */
  envelopeFactor?: number;
}

/** Cepstrally smoothed magnitude envelope for formant warping. */
function spectralEnvelope(
  magnitude: Float32Array,
  fft: Fft,
  scratchRe: Float32Array,
  scratchIm: Float32Array
): Float32Array {
  const n = fft.size;
  const half = n >> 1;
  for (let i = 0; i <= half; i++) {
    scratchRe[i] = Math.log(Math.max(1e-9, magnitude[i]));
    scratchIm[i] = 0;
  }
  for (let i = 1; i < half; i++) {
    scratchRe[n - i] = scratchRe[i];
    scratchIm[n - i] = 0;
  }
  fft.inverse(scratchRe, scratchIm);
  // Lifter: keep low quefrencies (slow envelope), remove pitch harmonics.
  const lifter = Math.max(8, Math.round(n / 32));
  for (let i = lifter; i < n - lifter; i++) {
    scratchRe[i] = 0;
  }
  fft.forward(scratchRe, scratchIm);
  const env = new Float32Array(half + 1);
  for (let i = 0; i <= half; i++) env[i] = Math.exp(Math.min(12, scratchRe[i]));
  return env;
}

function interpolateEnv(env: Float32Array, position: number): number {
  const max = env.length - 1;
  if (position <= 0) return env[0];
  if (position >= max) return env[max];
  const index = Math.floor(position);
  const frac = position - index;
  return env[index] * (1 - frac) + env[Math.min(max, index + 1)] * frac;
}

/**
 * Phase-vocoder time-stretch with an optional spectral-envelope warp.
 *
 * The phase propagation uses the standard identity phase vocoder:
 * expected bin advance = 2π·bin·Ha/N; the wrapped deviation gives the true
 * instantaneous frequency, which is integrated at the synthesis hop.
 */
export function phaseVocoderTimeStretch(
  input: Float32Array,
  sampleRate: number,
  stretch: number,
  options: TimeStretchOptions & VocoderOptions = {}
): Float32Array {
  const factor = clamp(stretch, MIN_STRETCH, MAX_STRETCH);
  if (input.length === 0) return new Float32Array(0);
  const envelopeFactor = clamp(options.envelopeFactor ?? 1, 0.25, 4);
  if (Math.abs(factor - 1) < 1e-5 && Math.abs(envelopeFactor - 1) < 1e-5) {
    return input.slice();
  }

  const frameSize = Math.max(
    256,
    nextPowerOfTwo(options.frameSize ?? Math.round(sampleRate * 0.046))
  );
  const fft = new Fft(frameSize);
  const hopSynthesis = frameSize >> 2;
  const hopAnalysis = Math.max(1, Math.round(hopSynthesis / factor));
  const outLength = Math.max(1, Math.round(input.length * factor));
  const out = new Float32Array(outLength);
  const weight = new Float32Array(outLength);
  const window = hann(frameSize);

  const re = new Float32Array(frameSize);
  const im = new Float32Array(frameSize);
  const scratchRe = new Float32Array(frameSize);
  const scratchIm = new Float32Array(frameSize);
  const magnitude = new Float32Array((frameSize >> 1) + 1);
  const prevPhase = new Float32Array((frameSize >> 1) + 1);
  const synthPhase = new Float32Array((frameSize >> 1) + 1);
  let initialized = false;

  const frameCount = Math.ceil(Math.max(0, input.length - frameSize) / hopAnalysis) + 1;
  for (let frame = 0; frame < frameCount; frame++) {
    const sourcePos = frame * hopAnalysis;
    const outPos = frame * hopSynthesis;
    if (outPos >= outLength) break;

    re.fill(0);
    im.fill(0);
    const available = Math.max(0, Math.min(frameSize, input.length - sourcePos));
    for (let i = 0; i < available; i++) {
      re[i] = (input[sourcePos + i] || 0) * window[i];
    }
    fft.forward(re, im);

    for (let bin = 0; bin <= frameSize >> 1; bin++) {
      magnitude[bin] = Math.hypot(re[bin], im[bin]);
    }

    let env: Float32Array | null = null;
    if (Math.abs(envelopeFactor - 1) > 1e-5) {
      env = spectralEnvelope(magnitude, fft, scratchRe, scratchIm);
    }

    for (let bin = 0; bin <= frameSize >> 1; bin++) {
      let mag = magnitude[bin];
      if (env) {
        const sourceBin = bin / envelopeFactor;
        const baseEnv = interpolateEnv(env, bin);
        const targetEnv = interpolateEnv(env, sourceBin);
        const gain = clamp(targetEnv / Math.max(1e-7, baseEnv), 0.2, 5);
        mag *= gain;
      }
      const phase = Math.atan2(im[bin], re[bin]);
      if (!initialized) {
        synthPhase[bin] = phase;
      } else {
        const expected = (2 * Math.PI * bin * hopAnalysis) / frameSize;
        const deviation = wrapPhase(phase - prevPhase[bin] - expected);
        const trueFrequency = (expected + deviation) / hopAnalysis;
        synthPhase[bin] = wrapPhase(synthPhase[bin] + trueFrequency * hopSynthesis);
      }
      prevPhase[bin] = phase;
      re[bin] = mag * Math.cos(synthPhase[bin]);
      im[bin] = mag * Math.sin(synthPhase[bin]);
      if (bin > 0 && bin < frameSize >> 1) {
        re[frameSize - bin] = re[bin];
        im[frameSize - bin] = -im[bin];
      }
    }
    initialized = true;

    fft.inverse(re, im);
    for (let i = 0; i < frameSize; i++) {
      const target = outPos + i;
      if (target >= outLength) break;
      out[target] += re[i] * window[i];
      weight[target] += window[i] * window[i];
    }
  }

  for (let i = 0; i < outLength; i++) {
    const w = weight[i];
    out[i] = w > 1e-6 ? out[i] / w : 0;
  }
  return out;
}

/** Time-stretches every channel by the same factor. */
export function timeStretchChannels(
  channels: Float32Array[],
  sampleRate: number,
  stretch: number,
  options: TimeStretchOptions = {}
): Float32Array[] {
  if (channels.length === 0) return [];
  const method = options.method ?? "wsola";
  if (method === "phase-vocoder") {
    return channels.map((channel) =>
      phaseVocoderTimeStretch(channel, sampleRate, stretch, options)
    );
  }
  return channels.map((channel) => wsolaTimeStretch(channel, sampleRate, stretch, options));
}

/**
 * Resample by an arbitrary step where `output[i] = input[i * step]`.
 * Step > 1 reads faster (raises pitch and shortens), step < 1 reads slower.
 */
export function resampleByStep(
  input: Float32Array,
  step: number,
  radius = 16
): Float32Array {
  const safeStep = clamp(step, 0.05, 20);
  if (input.length === 0) return new Float32Array(0);
  if (Math.abs(safeStep - 1) < 1e-6) return input.slice();
  const outLength = Math.max(1, Math.floor((input.length - 1) / safeStep) + 1);
  const out = new Float32Array(outLength);
  const taps = Math.max(4, Math.round(radius));
  const cutoff = Math.min(1, 1 / safeStep) * 0.94;
  for (let i = 0; i < outLength; i++) {
    const center = i * safeStep;
    const base = Math.floor(center);
    let sum = 0;
    let norm = 0;
    for (let tap = -taps + 1; tap <= taps; tap++) {
      const index = base + tap;
      if (index < 0 || index >= input.length) continue;
      const distance = center - index;
      const window = 0.5 + 0.5 * Math.cos((Math.PI * distance) / taps);
      const weight = cutoff * sinc(cutoff * distance) * window;
      sum += input[index] * weight;
      norm += weight;
    }
    out[i] = norm > 1e-12 ? sum / norm : 0;
  }
  return out;
}

function sinc(value: number): number {
  if (Math.abs(value) < 1e-8) return 1;
  const pi = Math.PI * value;
  return Math.sin(pi) / pi;
}

/**
 * Pitch-shifts by semitones while preserving duration: resample by the pitch
 * factor, then time-stretch back by the same factor.
 */
export function pitchShiftChannels(
  channels: Float32Array[],
  sampleRate: number,
  semitones: number,
  options: TimeStretchOptions = {}
): Float32Array[] {
  const factor = Math.pow(2, clamp(semitones, -48, 48) / 12);
  if (Math.abs(factor - 1) < 1e-5) return cloneChannels(channels);
  const resampled = channels.map((channel) => resampleByStep(channel, factor));
  const targetLength = channels[0]?.length ?? 0;
  return resampled.map((channel, index) => {
    const stretched = timeStretchChannels(
      [channel],
      sampleRate,
      targetLength / Math.max(1, channel.length),
      options
    )[0];
    return fitLength(stretched, targetLength);
  });
}

/**
 * Shifts the spectral envelope (formants) without changing pitch or duration.
 * A cepstral envelope is measured per frame and warped by the semitone factor.
 */
export function formantShiftChannels(
  channels: Float32Array[],
  sampleRate: number,
  semitones: number,
  options: TimeStretchOptions = {}
): Float32Array[] {
  const factor = Math.pow(2, clamp(semitones, -24, 24) / 12);
  if (Math.abs(factor - 1) < 1e-5) return cloneChannels(channels);
  const targetLength = channels[0]?.length ?? 0;
  return channels.map((channel) =>
    fitLength(
      phaseVocoderTimeStretch(channel, sampleRate, 1, {
        ...options,
        envelopeFactor: factor,
      }),
      targetLength
    )
  );
}

/** Resamples channels from one sample rate to another (offline export). */
export function resampleChannels(
  channels: Float32Array[],
  sourceRate: number,
  targetRate: number
): { channels: Float32Array[]; sampleRate: number } {
  if (!(sourceRate > 0) || !(targetRate > 0)) {
    return { channels: cloneChannels(channels), sampleRate: sourceRate };
  }
  if (Math.abs(sourceRate - targetRate) < 1e-6) {
    return { channels: cloneChannels(channels), sampleRate: sourceRate };
  }
  return {
    channels: channels.map((channel) => resampleSinc(channel, sourceRate, targetRate, 24)),
    sampleRate: targetRate,
  };
}

/** Pads or truncates a channel to an exact length (no resampling). */
export function fitLength(input: Float32Array, length: number): Float32Array {
  const target = Math.max(0, Math.round(length));
  if (input.length === target) return input;
  const out = new Float32Array(target);
  out.set(input.subarray(0, Math.min(input.length, target)));
  return out;
}

/** Peak and RMS summary for editor readouts and tests. */
export function measureChannels(channels: Float32Array[]): {
  peak: number;
  rms: number;
  durationSamples: number;
} {
  let peak = 0;
  let sum = 0;
  let count = 0;
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) {
      const value = Math.abs(channel[i]);
      if (value > peak) peak = value;
      sum += channel[i] * channel[i];
      count++;
    }
  }
  return {
    peak,
    rms: count > 0 ? Math.sqrt(sum / count) : 0,
    durationSamples: channels[0]?.length ?? 0,
  };
}
