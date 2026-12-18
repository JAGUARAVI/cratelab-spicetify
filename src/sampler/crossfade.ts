/**
 * Real crossfade looping.
 *
 * Web Audio's `AudioBufferSourceNode.loopStart/loopEnd` cuts hard at the loop
 * seam. For a crossfade loop we pre-build one loop period where the tail is
 * equal-power mixed with the material that follows the loop start, then let the
 * source loop that prepared buffer. The seam is continuous because the last
 * frame of the period is the sample immediately before the first frame.
 *
 * The PCM builder is pure so Node tests can verify the seam and level without
 * an AudioContext; the AudioBuffer wrapper is used by live playback and bounces.
 */

import type { SamplerLoopCrossfadeCurve } from "../types";

export interface CrossfadeLoopPcmOptions {
  /** Source frames (read only). */
  channels: readonly Float32Array[];
  startFrame: number;
  endFrame: number;
  crossfadeFrames: number;
  curve: SamplerLoopCrossfadeCurve;
}

function edgeCurve(u: number, curve: SamplerLoopCrossfadeCurve): { in: number; out: number } {
  const x = Math.max(0, Math.min(1, u));
  if (curve === "linear") return { in: x, out: 1 - x };
  // Equal-power: sin^2 + cos^2 = 1 keeps RMS constant through the seam.
  return { in: Math.sin((x * Math.PI) / 2), out: Math.cos((x * Math.PI) / 2) };
}

/**
 * Builds one crossfaded loop period.
 *
 * Period length = loop length - crossfade. Without a crossfade this is a plain
 * copy of [startFrame, endFrame).
 */
export function buildCrossfadeLoopPcm(options: CrossfadeLoopPcmOptions): Float32Array[] {
  const startFrame = Math.max(0, Math.floor(options.startFrame));
  const endFrame = Math.max(startFrame + 1, Math.floor(options.endFrame));
  const loopLen = endFrame - startFrame;
  const requested = Math.max(0, Math.floor(options.crossfadeFrames));
  const xf = Math.min(requested, Math.max(0, loopLen - 1));
  const period = Math.max(1, loopLen - xf);

  const out: Float32Array[] = [];
  for (const source of options.channels) {
    const data = new Float32Array(period);
    const sourceLen = source.length;
    const read = (frame: number): number =>
      frame >= 0 && frame < sourceLen ? source[frame] : 0;
    for (let i = 0; i < period; i++) {
      const head = read(startFrame + i);
      if (xf > 0 && i < xf) {
        const { in: fadeIn, out: fadeOut } = edgeCurve(i / xf, options.curve);
        const tail = read(startFrame + period + i);
        data[i] = head * fadeIn + tail * fadeOut;
      } else {
        data[i] = head;
      }
    }
    out.push(data);
  }
  return out;
}

/** Cache one prepared crossfade loop per source buffer + region. */
const loopCache = new WeakMap<AudioBuffer, Map<string, AudioBuffer>>();
const MAX_LOOP_ENTRIES = 48;

export function getCrossfadeLoopBuffer(
  ctx: BaseAudioContext,
  buffer: AudioBuffer,
  startSec: number,
  endSec: number,
  crossfadeSec: number,
  curve: SamplerLoopCrossfadeCurve
): AudioBuffer {
  const sr = buffer.sampleRate;
  const startFrame = Math.max(0, Math.round(startSec * sr));
  const endFrame = Math.min(buffer.length, Math.round(endSec * sr));
  const xfFrames = Math.max(0, Math.round(crossfadeSec * sr));
  if (endFrame <= startFrame + 1) return buffer;

  let byKey = loopCache.get(buffer);
  if (!byKey) {
    byKey = new Map();
    loopCache.set(buffer, byKey);
  }
  const key = `${startFrame}:${endFrame}:${xfFrames}:${curve}`;
  const cached = byKey.get(key);
  if (cached) return cached;

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }
  const pcm = buildCrossfadeLoopPcm({
    channels,
    startFrame,
    endFrame,
    crossfadeFrames: xfFrames,
    curve,
  });
  const loopBuffer = ctx.createBuffer(
    Math.max(1, buffer.numberOfChannels),
    pcm[0].length,
    sr
  );
  for (let ch = 0; ch < pcm.length; ch++) {
    loopBuffer.getChannelData(ch).set(pcm[ch]);
  }

  while (byKey.size >= MAX_LOOP_ENTRIES) {
    const oldest = byKey.keys().next().value;
    if (oldest === undefined) break;
    byKey.delete(oldest);
  }
  byKey.set(key, loopBuffer);
  return loopBuffer;
}

/** Forget prepared loops for a deleted/replaced asset buffer. */
export function dropCrossfadeLoopBuffers(buffer: AudioBuffer): void {
  loopCache.delete(buffer);
}
