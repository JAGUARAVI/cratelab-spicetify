/**
 * Shared fixtures for the Auto-Tune Studio tests.
 *
 * Test signals are generated deterministically and the vocal fixture is the
 * real built-in `aah-c3.wav` recording, decoded from its build-time data URL.
 * Nothing here is a product-audio stub: the DSP always runs on real PCM.
 */

import aahC3Url from "../../src/library/packs/core/audio/vocals/aah-c3.wav";
import { decodeWav } from "../multisample/wav";
import { detectPitchYin } from "../../src/autotune/pitch";

export const VOCAL_SAMPLE_RATE = 44100;

export function makeFakeBuffer(
  channels: Float32Array[],
  sampleRate: number
): AudioBuffer {
  const length = channels[0]?.length ?? 0;
  return {
    sampleRate,
    length,
    numberOfChannels: channels.length,
    duration: length / sampleRate,
    getChannelData: (ch: number) => channels[ch],
    copyToChannel: (source: Float32Array, ch: number) => {
      channels[ch].set(source);
    },
  } as unknown as AudioBuffer;
}

export function makeFakeContext(): BaseAudioContext {
  return {
    createBuffer: (channels: number, length: number, sampleRate: number) => {
      const list = Array.from({ length: channels }, () => new Float32Array(length));
      return makeFakeBuffer(list, sampleRate);
    },
  } as unknown as BaseAudioContext;
}

let vocalCache: { channels: Float32Array[]; sampleRate: number } | null = null;

export function loadVocalFixture(): { channels: Float32Array[]; sampleRate: number } {
  if (vocalCache) return vocalCache;
  const base64 = aahC3Url.split(",")[1] || "";
  const bytes = Uint8Array.from(Buffer.from(base64, "base64"));
  const decoded = decodeWav(bytes);
  vocalCache = { channels: decoded.channels, sampleRate: decoded.sampleRate };
  return vocalCache;
}

export function addSeconds(seconds: number, sampleRate: number): number {
  return Math.round(seconds * sampleRate);
}

/** Harmonic-rich tone with a short attack and exponential decay. */
export function harmonicTone(
  frequency: number,
  seconds: number,
  sampleRate: number,
  harmonics = 8,
  amplitude = 0.16
): Float32Array {
  const frames = Math.round(seconds * sampleRate);
  const out = new Float32Array(frames);
  const attack = Math.max(1, Math.round(0.008 * sampleRate));
  for (let i = 0; i < frames; i++) {
    let value = 0;
    for (let h = 1; h <= harmonics; h++) {
      value += Math.sin((2 * Math.PI * frequency * h * i) / sampleRate) / h;
    }
    const env = Math.min(1, i / attack) * Math.exp(-i / (sampleRate * 0.9));
    out[i] = value * amplitude * env;
  }
  return out;
}

/** Synthetic vowel: harmonic series shaped by three real formant bands. */
export function vowelTone(
  f0: number,
  seconds: number,
  sampleRate: number
): Float32Array {
  const frames = Math.round(seconds * sampleRate);
  const out = new Float32Array(frames);
  const formants = [700, 1220, 2600];
  const gains = [1, 0.55, 0.2];
  const bandwidths = [130, 180, 250];
  const maxHarmonic = Math.floor(4200 / f0);
  for (let i = 0; i < frames; i++) {
    let value = 0;
    for (let h = 1; h <= maxHarmonic; h++) {
      const f = h * f0;
      let amp = 0;
      for (let q = 0; q < formants.length; q++) {
        const d = (f - formants[q]) / bandwidths[q];
        amp += gains[q] / (1 + d * d);
      }
      value += amp * Math.sin((2 * Math.PI * f * i) / sampleRate + 0.1 * h);
    }
    const env = Math.min(1, i / (0.01 * sampleRate)) * Math.min(1, (frames - i) / (0.01 * sampleRate));
    out[i] = value * 0.12 * env;
  }
  return out;
}

/** Two-note step with a continuous phase (real glissando-free transition). */
export function stepTone(
  firstHz: number,
  secondHz: number,
  stepSec: number,
  seconds: number,
  sampleRate: number
): Float32Array {
  const frames = Math.round(seconds * sampleRate);
  const out = new Float32Array(frames);
  const boundary = Math.round(stepSec * sampleRate);
  let phase = 0;
  for (let i = 0; i < frames; i++) {
    const f = i < boundary ? firstHz : secondHz;
    phase += (2 * Math.PI * f) / sampleRate;
    let value = 0;
    for (let h = 1; h <= 6; h++) value += Math.sin(phase * h) / h;
    out[i] = value * 0.14;
  }
  return out;
}

/** Tone with sinusoidal vibrato, used to verify preservation/removal. */
export function vibratoTone(
  centreHz: number,
  depthSemitones: number,
  rateHz: number,
  seconds: number,
  sampleRate: number
): Float32Array {
  const frames = Math.round(seconds * sampleRate);
  const out = new Float32Array(frames);
  let phase = 0;
  for (let i = 0; i < frames; i++) {
    const semis = depthSemitones * Math.sin((2 * Math.PI * rateHz * i) / sampleRate);
    const f = centreHz * Math.pow(2, semis / 12);
    phase += (2 * Math.PI * f) / sampleRate;
    out[i] = 0.32 * Math.sin(phase);
  }
  return out;
}

/** Deterministic noise (no Math.random). */
export function deterministicNoise(
  seconds: number,
  sampleRate: number,
  seed = 0x51f15e
): Float32Array {
  const frames = Math.round(seconds * sampleRate);
  const out = new Float32Array(frames);
  let state = seed >>> 0;
  const next = () => {
    state = Math.imul(state ^ (state >>> 15), 1 | state);
    state ^= state + Math.imul(state ^ (state >>> 7), 61 | state);
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 0; i < frames; i++) out[i] = (next() * 2 - 1) * 0.2;
  return out;
}

/** Median measured F0 using the production YIN detector. */
export function measurePitch(
  samples: Float32Array,
  sampleRate: number,
  fromSec = 0.25,
  toSec = 1.35,
  windowSize = 4096
): number {
  const values: number[] = [];
  const from = Math.round(fromSec * sampleRate);
  const to = Math.min(samples.length, Math.round(toSec * sampleRate));
  for (let start = from; start + windowSize < to; start += Math.max(512, windowSize >> 2)) {
    const window = samples.subarray(start, start + windowSize);
    const estimate = detectPitchYin(window, sampleRate, {
      minFrequency: 55,
      maxFrequency: 1400,
      windowSize,
      threshold: 0.15,
    });
    if (estimate && estimate.confidence > 0.55) values.push(estimate.frequency);
  }
  if (values.length === 0) return Number.NaN;
  values.sort((a, b) => a - b);
  return values[values.length >> 1];
}

export function centsBetween(measured: number, reference: number): number {
  if (!(measured > 0) || !(reference > 0)) return Number.NaN;
  return 1200 * Math.log2(measured / reference);
}

export function rms(
  samples: Float32Array,
  sampleRate: number,
  fromSec: number,
  toSec: number
): number {
  const from = Math.max(0, Math.round(fromSec * sampleRate));
  const to = Math.min(samples.length, Math.round(toSec * sampleRate));
  if (to <= from) return 0;
  let sum = 0;
  for (let i = from; i < to; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (to - from));
}

export function maxAbsDifference(a: Float32Array, b: Float32Array, limit = a.length): number {
  let max = 0;
  const frames = Math.min(a.length, b.length, limit);
  for (let i = 0; i < frames; i++) {
    const diff = Math.abs(a[i] - b[i]);
    if (diff > max) max = diff;
  }
  return max;
}

function goertzel(x: Float32Array, start: number, length: number, sampleRate: number, freq: number): number {
  const w = (2 * Math.PI * freq) / sampleRate;
  const c = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let n = 0; n < length; n++) {
    const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (length - 1));
    const s0 = x[start + n] * hann + c * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2));
}

/**
 * Average spectral centroid (Hz) from 200–4000 Hz. Used to prove that default
 * PSOLA keeps the formant envelope while grain resampling moves it.
 */
export function spectralCentroid(
  samples: Float32Array,
  sampleRate: number,
  fromSec = 0.4,
  toSec = 0.95
): number {
  const size = 8192;
  const from = Math.round(fromSec * sampleRate);
  const to = Math.round(toSec * sampleRate);
  let weighted = 0;
  let total = 0;
  const step = 25;
  for (let start = from; start + size < to; start += size / 2) {
    for (let freq = 200; freq <= 4000; freq += step) {
      const mag = goertzel(samples, start, size, sampleRate, freq);
      weighted += freq * mag;
      total += mag;
    }
  }
  return total > 0 ? weighted / total : Number.NaN;
}
