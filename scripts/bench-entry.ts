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
export { encodeSmf, parseSmf, bytesToBase64, base64ToBytes } from "../src/midi/smf";
export { arrangementToSmf, smfToSynthSteps } from "../src/agent/midiProject";
export { validateProjectState } from "../src/agent/validation";
export { createDefaultDawTracks } from "../src/audio/DawTransport";
export { listPacks, searchSamples } from "../src/agent/builtinLibrary";
