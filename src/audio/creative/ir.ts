/**
 * Impulse-response loading and AudioBuffer construction.
 *
 * IR files are decoded synchronously (no `decodeAudioData` promise) so offline
 * renders, unit tests and live graph compilation can all resolve a real IR in
 * the same call. Buffers are cached per (id, context sample rate, length).
 */
import { IR_ASSETS, IrAssetDef, IrId } from "./irAssets";
import { decodeDataUrl, decodeWav, resampleChannels } from "./wav";

export interface IrPcm {
  sampleRate: number;
  channels: Float32Array[];
  /** Peak gain that was measured on the shipped asset. */
  assetGain: number;
}

const pcmCache = new Map<string, IrPcm>();
const bufferCache = new Map<string, AudioBuffer>();

const FADE_SECONDS = 0.012;

function truncate(channels: Float32Array[], frames: number, sampleRate: number): Float32Array[] {
  return channels.map((src) => {
    const length = Math.max(1, Math.min(src.length, frames));
    const out = src.slice(0, length);
    const fade = Math.min(length, Math.round(FADE_SECONDS * sampleRate));
    for (let i = 0; i < fade; i++) {
      // Equal-power-ish half-cosine fade so a truncated tail never clicks.
      out[length - 1 - i] *= 0.5 + 0.5 * Math.cos((Math.PI * i) / fade);
    }
    return out;
  });
}

/** Decodes and (if needed) resamples the raw IR samples. */
export function loadIrPcm(id: IrId, targetRate?: number): IrPcm {
  const def = IR_ASSETS[id];
  const rate = targetRate && targetRate > 0 ? targetRate : def.sourceSampleRate;
  const key = `${id}:${rate}`;
  const cached = pcmCache.get(key);
  if (cached) return cached;

  const decoded = decodeWav(decodeDataUrl(def.dataUrl));
  const channels =
    decoded.sampleRate === rate
      ? decoded.channels.map((c) => c.slice())
      : resampleChannels(decoded.channels, decoded.sampleRate, rate);
  const pcm: IrPcm = {
    sampleRate: rate,
    channels,
    assetGain: def.gain,
  };
  pcmCache.set(key, pcm);
  return pcm;
}

/**
 * Creates a (cached) AudioBuffer for a real IR, optionally shortened to a
 * fraction of its captured tail. Mono captures (the 4x12 cab) are copied to
 * both channels so the surrounding node stays stereo; the sample values are
 * unchanged.
 */
export function createIrAudioBuffer(
  ctx: BaseAudioContext,
  id: IrId,
  options: { lengthScale?: number; forceStereo?: boolean } = {}
): AudioBuffer {
  const scale = Math.max(0.1, Math.min(1, options.lengthScale ?? 1));
  const key = `${ctx.sampleRate}:${id}:${scale.toFixed(3)}:${options.forceStereo ? 1 : 0}`;
  const cached = bufferCache.get(key);
  if (cached) return cached;

  const pcm = loadIrPcm(id, ctx.sampleRate);
  const frames = Math.max(1, Math.round(pcm.channels[0].length * scale));
  const trimmed = truncate(pcm.channels, frames, ctx.sampleRate);
  const channelCount =
    options.forceStereo && trimmed.length === 1 ? 2 : Math.min(2, trimmed.length);
  const buffer = ctx.createBuffer(channelCount, frames, ctx.sampleRate);
  for (let ch = 0; ch < channelCount; ch++) {
    const src = trimmed[Math.min(ch, trimmed.length - 1)];
    const dst = buffer.getChannelData(ch);
    for (let i = 0; i < frames; i++) dst[i] = src[i] * pcm.assetGain;
  }

  // Bounded cache: at most a handful of IRs × sample rates × lengths.
  if (bufferCache.size > 40) {
    const first = bufferCache.keys().next().value;
    if (first) bufferCache.delete(first);
  }
  bufferCache.set(key, buffer);
  return buffer;
}

export interface IrAnalysis {
  id: IrId;
  sampleRate: number;
  channels: number;
  frames: number;
  durationSec: number;
  peak: number;
  rms: number;
  /** Sample index of the largest absolute value. */
  peakIndex: number;
  /** True when the first 512 samples are not all zero. */
  hasDirectSound: boolean;
  /** Rough RT60 estimate from a -60 dB envelope crossing, in seconds. */
  rt60Sec: number;
}

export function analyzeIr(id: IrId): IrAnalysis {
  const pcm = loadIrPcm(id);
  const frames = pcm.channels[0].length;
  let peak = 0;
  let peakIndex = 0;
  let sumSq = 0;
  const mono = new Float32Array(frames);
  for (let ch = 0; ch < pcm.channels.length; ch++) {
    const data = pcm.channels[ch];
    for (let i = 0; i < frames; i++) {
      const v = data[i];
      mono[i] += v / pcm.channels.length;
      const a = Math.abs(v);
      if (a > peak) {
        peak = a;
        peakIndex = i;
      }
      sumSq += v * v;
    }
  }
  const rms = Math.sqrt(sumSq / Math.max(1, frames * pcm.channels.length));

  // Envelope follower (10 ms) then find where it falls 60 dB below its peak.
  const block = Math.max(1, Math.round(pcm.sampleRate * 0.01));
  let env = 0;
  let envPeak = 0;
  let rt60Index = frames - 1;
  for (let i = 0; i < frames; i++) {
    env = Math.max(Math.abs(mono[i]), env * 0.999);
    if (i % block === 0) envPeak = Math.max(envPeak, env);
  }
  const threshold = envPeak * 0.001;
  for (let i = frames - 1; i >= 0; i--) {
    if (Math.abs(mono[i]) > threshold) {
      rt60Index = i;
      break;
    }
  }

  let hasDirectSound = false;
  for (let i = 0; i < Math.min(512, frames); i++) {
    if (Math.abs(pcm.channels[0][i]) > 1e-5) {
      hasDirectSound = true;
      break;
    }
  }

  return {
    id,
    sampleRate: pcm.sampleRate,
    channels: pcm.channels.length,
    frames,
    durationSec: frames / pcm.sampleRate,
    peak,
    rms,
    peakIndex,
    hasDirectSound,
    rt60Sec: rt60Index / pcm.sampleRate,
  };
}

/** Test/QA helper: clear all caches (not used in the audio callback). */
export function clearIrCaches() {
  pcmCache.clear();
  bufferCache.clear();
}

export function irDefinition(id: IrId): IrAssetDef {
  return IR_ASSETS[id];
}
