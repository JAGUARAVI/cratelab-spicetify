import type { WaveformPeaks } from "./types";

export const DEFAULT_PEAK_BUCKETS = 96;

/**
 * Computes display-ready waveform peaks. Works on any AudioBuffer (decoded
 * user imports or built-in assets) and is deterministic for a given buffer.
 */
export function computeWaveformPeaks(
  buffer: AudioBuffer,
  buckets = DEFAULT_PEAK_BUCKETS
): WaveformPeaks {
  const count = Math.max(8, Math.min(512, Math.floor(buckets)));
  const length = buffer.length;
  const channels = Math.max(1, buffer.numberOfChannels);
  const peaks: number[] = new Array(count).fill(0);
  let globalPeak = 0;
  let sumSquares = 0;
  let totalSamples = 0;

  // Read one channel at a time so we never allocate a giant interleaved array.
  const channelData: Float32Array[] = [];
  for (let c = 0; c < channels; c++) channelData.push(buffer.getChannelData(c));

  const bucketSize = Math.max(1, Math.ceil(length / count));
  for (let b = 0; b < count; b++) {
    const start = b * bucketSize;
    if (start >= length) break;
    const end = Math.min(length, start + bucketSize);
    let max = 0;
    for (let c = 0; c < channels; c++) {
      const data = channelData[c];
      for (let i = start; i < end; i++) {
        const v = data[i];
        const av = v < 0 ? -v : v;
        if (av > max) max = av;
      }
    }
    peaks[b] = max;
    if (max > globalPeak) globalPeak = max;
  }

  // RMS over a bounded sample count to keep import of long files cheap.
  const stride = Math.max(1, Math.floor(length / 200000));
  for (let c = 0; c < channels; c++) {
    const data = channelData[c];
    for (let i = 0; i < length; i += stride) {
      const v = data[i];
      sumSquares += v * v;
      totalSamples++;
    }
  }

  const scale = globalPeak > 1e-9 ? 1 / globalPeak : 0;
  const normalized = peaks.map((p) => Math.max(0, Math.min(1, p * scale)));
  return {
    peaks: normalized,
    peak: Math.max(0, Math.min(1, globalPeak)),
    rms: totalSamples > 0 ? Math.sqrt(sumSquares / totalSamples) : 0,
    version: 1,
  };
}

/** Resamples arbitrary peaks to exactly `buckets` values for a fixed-width UI. */
export function resamplePeaks(peaks: number[] | undefined, buckets: number): number[] {
  const out: number[] = new Array(Math.max(1, buckets)).fill(0);
  if (!peaks || peaks.length === 0) return out;
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor((i / out.length) * peaks.length);
    const end = Math.max(start + 1, Math.floor(((i + 1) / out.length) * peaks.length));
    let max = 0;
    for (let j = start; j < end && j < peaks.length; j++) {
      const v = peaks[j];
      if (v > max) max = v;
    }
    out[i] = Math.max(0, Math.min(1, max));
  }
  return out;
}

/** Validates a peaks array coming from a manifest or IndexedDB. */
export function isValidPeaks(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length >= 8 &&
    value.every((v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1)
  );
}
