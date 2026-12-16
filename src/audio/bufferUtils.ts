/**
 * Small shared buffer helpers used by both the live engine and offline bounce.
 */

const reversedCache = new WeakMap<AudioBuffer, AudioBuffer>();

/** Bounded per-source-slice cache so repeated chop hits reuse prepared buffers. */
const sliceCache = new WeakMap<AudioBuffer, Map<string, AudioBuffer>>();
const MAX_SLICE_ENTRIES_PER_SOURCE = 64;
const MAX_SLICE_BYTES_PER_SOURCE = 32 * 1024 * 1024;

/**
 * Reversed copy of a buffer, cached per source buffer. Reversing is an
 * O(frames) pass, so clips that hit the same asset repeatedly (or a bounce that
 * renders many reverse clips) reuse one copy instead of rebuilding it per hit.
 */
export function getReversedBuffer(ctx: BaseAudioContext, buffer: AudioBuffer): AudioBuffer {
  const cached = reversedCache.get(buffer);
  if (cached) return cached;

  const channels = Math.max(1, buffer.numberOfChannels);
  const rev = ctx.createBuffer(channels, buffer.length, buffer.sampleRate);
  for (let ch = 0; ch < channels; ch++) {
    const src = buffer.getChannelData(ch);
    const dst = rev.getChannelData(ch);
    for (let i = 0, len = src.length; i < len; i++) {
      dst[i] = src[len - 1 - i];
    }
  }
  reversedCache.set(buffer, rev);
  return rev;
}

/** Forgets the cached reversed copy (asset deleted / buffer replaced). */
export function dropReversedBuffer(buffer: AudioBuffer): void {
  reversedCache.delete(buffer);
  sliceCache.delete(buffer);
}

/**
 * Prepared slice AudioBuffer for [startSample, endSample), optionally reversed.
 * Forward copies use TypedArray#set (native memcpy) instead of a JS per-sample
 * loop, and repeated events/clips over the same slice reuse one cached buffer.
 * The cache is per source buffer, LRU-bounded in entries and bytes.
 */
export function getSliceBuffer(
  ctx: BaseAudioContext,
  buffer: AudioBuffer,
  startSample: number,
  endSample: number,
  reverse = false
): AudioBuffer {
  let byKey = sliceCache.get(buffer);
  const key = `${startSample}:${endSample}:${reverse ? 1 : 0}`;
  const cached = byKey?.get(key);
  if (cached) {
    // Refresh LRU position.
    byKey!.delete(key);
    byKey!.set(key, cached);
    return cached;
  }

  const channels = Math.max(1, buffer.numberOfChannels);
  const frameCount = Math.max(1, endSample - startSample);
  const sliceBuf = ctx.createBuffer(channels, frameCount, buffer.sampleRate);
  for (let ch = 0; ch < channels; ch++) {
    const src = buffer.getChannelData(ch);
    const dst = sliceBuf.getChannelData(ch);
    if (reverse) {
      for (let i = 0; i < frameCount; i++) {
        const idx = endSample - 1 - i;
        if (idx >= 0 && idx < src.length) dst[i] = src[idx];
      }
    } else {
      const from = Math.max(0, startSample);
      const to = Math.min(src.length, startSample + frameCount);
      if (to > from) dst.set(src.subarray(from, to), from - startSample);
    }
  }

  if (!byKey) {
    byKey = new Map();
    sliceCache.set(buffer, byKey);
  }
  byKey.set(key, sliceBuf);
  const sliceBytes = sliceBuf.length * channels * 4;
  while (byKey.size > MAX_SLICE_ENTRIES_PER_SOURCE) {
    const oldest = byKey.keys().next().value;
    if (oldest === undefined) break;
    byKey.delete(oldest);
  }
  let totalBytes = 0;
  for (const b of byKey.values()) totalBytes += b.length * Math.max(1, b.numberOfChannels) * 4;
  while (totalBytes > MAX_SLICE_BYTES_PER_SOURCE && byKey.size > 1) {
    const oldest = byKey.keys().next().value;
    if (oldest === undefined) break;
    const old = byKey.get(oldest);
    if (old) totalBytes -= old.length * Math.max(1, old.numberOfChannels) * 4;
    byKey.delete(oldest);
  }
  // Guard against a single pathologically large slice: cache only when it fits.
  if (sliceBytes > MAX_SLICE_BYTES_PER_SOURCE) byKey.delete(key);
  return sliceBuf;
}

export function bufferBytes(buffer: AudioBuffer): number {
  return buffer.length * Math.max(1, buffer.numberOfChannels) * 4;
}
