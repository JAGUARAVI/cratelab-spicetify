import { totalBeatsForBars } from "../src/audio/timing";

export function barsToBeats(bars: number) {
  return totalBeatsForBars(bars);
}

export {
  beatsToSeconds,
  bpmFromBarSeconds,
  getLoopBounds,
  mapElapsedToSongBeat,
  quantizeBeat,
  secondsToBeats,
  stepTimeSeconds,
  swingOffsetBeats,
  totalBeatsForBars,
} from "../src/audio/timing";
export { encodeWav } from "../src/audio/WavExporter";
export { parseSmf, DEFAULT_PPQ, summarizeSmf, writeSmf as encodeSmf, writeSmf } from "../src/midi/smf";
export { bytesToBase64, base64ToBytes } from "../src/midi/midiBridge";
export { validateProjectState } from "../src/agent/validation";
export { createDefaultDawTracks } from "../src/audio/DawTransport";
export { createDynamicsDsp } from "../src/audio/dynamics/kernels";
export { analyzeStereoBuffer } from "../src/audio/dynamics/metering";
export { libraryClient } from "../src/library/libraryClient";

import { libraryClient } from "../src/library/libraryClient";

/** Pure catalogue search used by the benchmark (same code path as the UI). */
export function searchSamples(
  query: string,
  options: { limit?: number } = {}
) {
  return libraryClient.searchSamples(query, {}).slice(0, options.limit ?? 24);
}
