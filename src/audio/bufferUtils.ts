/**
 * Small shared buffer helpers used by both the live engine and offline bounce.
 */

const reversedCache = new WeakMap<AudioBuffer, AudioBuffer>();

/**
 * Reversed copy of a buffer, cached per source buffer. Reversing is an
 * O(frames) pass, so clips that hit the same asset repeatedly (or a bounce that
 * renders many reverse clips) reuse one copy instead of rebuilding it per hit.
 */
export function getReversedBuffer(ctx: BaseAudioContext, buffer: AudioBuffer): AudioBuffer {
  const cached = reversedCache.get(buffer);
  if (cached) return cached;

  const rev = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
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
}

export function bufferBytes(buffer: AudioBuffer): number {
  return buffer.length * Math.max(1, buffer.numberOfChannels) * 4;
}
