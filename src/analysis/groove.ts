import type { BeatGrid } from "./tempo";
import type { DetectedOnset } from "./onsets";

/**
 * Groove extraction and application.
 *
 * A groove template is the per-subdivision micro-timing offset (in beats)
 * measured from detected onsets against the quantised beat grid. Applying the
 * template shifts notes by the same offsets, so an extracted groove can be
 * reused on other material without changing the tempo.
 */

export interface GrooveProfile {
  /** Subdivisions per beat the template was measured at (usually 4 = 16ths). */
  subdivisions: number;
  /** Beat offsets per subdivision slot (e.g. [0, +0.06, 0, -0.01]). */
  offsetsBeats: number[];
  /** Offsets in milliseconds for display. */
  offsetsMs: number[];
  /**
   * Swing ratio of the off-beat 8th (0.5 = straight, 0.667 = triplet swing).
   */
  swingRatio: number;
  /** Swing as the classic percentage (50% straight, 66.7% triplet). */
  swingPercent: number;
  /**
   * 0..1 confidence: how consistent the offsets are and how many onsets
   * contributed.
   */
  confidence: number;
  /** Number of onsets that matched the grid within tolerance. */
  sampleCount: number;
  /** Mean absolute deviation from the grid in milliseconds (before groove). */
  meanAbsDeviationMs: number;
  /** Median absolute deviation of each slot (timing consistency). */
  jitterMs: number;
  /** Human-readable summary, e.g. "16th swing 58% (3 ms late offbeats)". */
  summary: string;
}

export interface GrooveOptions {
  subdivisions?: number;
  /** Ignore onsets further than this fraction of a subdivision from the grid. */
  tolerance?: number;
  /** Minimum onset strength relative to the strongest onset. */
  minStrength?: number;
}

function slotOf(index: number, subdivisions: number): number {
  return ((index % subdivisions) + subdivisions) % subdivisions;
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Extracts a groove template from onsets against a beat grid. */
export function extractGroove(
  grid: BeatGrid,
  onsets: DetectedOnset[],
  options: GrooveOptions = {}
): GrooveProfile {
  const subdivisions = Math.max(2, Math.min(8, Math.round(options.subdivisions ?? 4)));
  const tolerance = options.tolerance ?? 0.34;
  const minStrength = options.minStrength ?? 0.08;
  const maxStrength = onsets.reduce((max, o) => Math.max(max, o.strength), 0);
  const threshold = maxStrength * minStrength;
  const beatSec = grid.secondsPerBeat;

  const slotValues: number[][] = Array.from({ length: subdivisions }, () => []);
  const deviations: number[] = [];
  let sampleCount = 0;

  for (const onset of onsets) {
    if (onset.strength < threshold) continue;
    const positionBeats = (onset.timeSec - grid.phaseSec) / beatSec;
    const step = positionBeats * subdivisions;
    const index = Math.round(step);
    if (index < 0) continue;
    const errorSlots = step - index; // -0.5..0.5 of a subdivision
    if (Math.abs(errorSlots) > tolerance) continue;
    const slot = slotOf(index, subdivisions);
    slotValues[slot].push(errorSlots / subdivisions); // in beats
    deviations.push(Math.abs(errorSlots / subdivisions) * beatSec * 1000);
    sampleCount++;
  }

  // Swing is measured on the 8th-note grid separately. Heavy swing pushes the
  // off-beat 8th past a 16th slot (e.g. 0.65 beats), so the 16th template would
  // drop it; folding at half-beat resolution still captures it (up to a 75%
  // ratio, i.e. the triplet feel).
  const eighthErrors: number[][] = [[], []];
  for (const onset of onsets) {
    if (onset.strength < threshold) continue;
    const positionBeats = (onset.timeSec - grid.phaseSec) / beatSec;
    const step = positionBeats * 2;
    const index = Math.round(step);
    if (index < 0) continue;
    const errorHalf = step - index;
    if (Math.abs(errorHalf) > 0.45) continue;
    eighthErrors[slotOf(index, 2)].push(errorHalf / 2); // in beats
  }

  // A slot with no evidence keeps the grid position (offset 0) rather than an
  // invented swagger.
  const rawOffsets = slotValues.map((values) => (values.length >= 2 ? medianOf(values) : 0));
  // The on-beat (slot 0) defines the reference: systematic onset latency must
  // not turn into every note being shifted late. Groove is relative to the beat.
  const reference = rawOffsets[0] || 0;
  const offsetsBeats = rawOffsets.map((offset) => offset - reference);
  const offsetsMs = offsetsBeats.map((offset) => (offset * beatSec * 1000));

  // Jitter: median absolute deviation across all matched onsets relative to
  // their slot's template value.
  const jitterSamples: number[] = [];
  for (let slot = 0; slot < subdivisions; slot++) {
    const values = slotValues[slot];
    const center = offsetsBeats[slot];
    for (const value of values) jitterSamples.push(Math.abs(value - center) * beatSec * 1000);
  }
  const jitterMs = medianOf(jitterSamples);
  const meanAbsDeviationMs = deviations.length
    ? deviations.reduce((a, b) => a + b, 0) / deviations.length
    : 0;

  // Swing: position of the 8th-note off-beat within its beat (median offset of
  // the on-beat 8ths is the reference, so onset latency is not counted).
  const onBeatReference = eighthErrors[0].length >= 2 ? medianOf(eighthErrors[0]) : 0;
  const offBeatOffset =
    (eighthErrors[1].length >= 2 ? medianOf(eighthErrors[1]) : 0) - onBeatReference;
  const swingRatio = Math.max(0.5, Math.min(0.8, 0.5 + offBeatOffset));
  const swingPercent = swingRatio * 100;
  const eighthSlot = subdivisions >> 1;
  const eighthOffset = offsetsBeats[eighthSlot] || offBeatOffset;

  const coverage = Math.min(1, sampleCount / 8);
  const consistency = sampleCount === 0 ? 0 : Math.max(0, 1 - jitterMs / 22);
  const confidence =
    sampleCount === 0 ? 0 : Math.max(0, Math.min(0.99, 0.35 * coverage + 0.65 * consistency));

  const late = offsetsMs[eighthSlot] || 0;
  const summary =
    sampleCount < 2
      ? "Not enough onsets for a groove template"
      : `${subdivisions === 4 ? "16th" : `${subdivisions}th`} swing ${swingPercent.toFixed(1)}% (${late >= 0 ? "+" : ""}${late.toFixed(1)} ms off-beats, ${jitterMs.toFixed(1)} ms jitter)`;

  return {
    subdivisions,
    offsetsBeats,
    offsetsMs,
    swingRatio,
    swingPercent,
    confidence,
    sampleCount,
    meanAbsDeviationMs,
    jitterMs,
    summary,
  };
}

export interface GrooveShiftOptions {
  /** Scale the applied offsets (0 = straight, 1 = full template). */
  amount?: number;
  /** Only shift notes whose start falls within this slot tolerance (0.5 = all). */
  tolerance?: number;
}

/**
 * Applies a groove template to beat positions. Returns new beat positions in
 * the same order; durations are preserved by the caller (notes shift with their
 * start rather than stretching).
 */
export function applyGrooveToBeats(
  beats: number[],
  grid: BeatGrid,
  groove: GrooveProfile,
  options: GrooveShiftOptions = {}
): number[] {
  const amount = Math.max(0, Math.min(1, options.amount ?? 1));
  const subdivisions = groove.subdivisions;
  const tolerance = options.tolerance ?? 0.5;
  return beats.map((startBeat) => {
    const step = startBeat * subdivisions;
    const index = Math.round(step);
    const error = step - index;
    if (Math.abs(error) > tolerance) return startBeat;
    const slot = slotOf(index, subdivisions);
    return startBeat + groove.offsetsBeats[slot] * amount;
  });
}

/** Applies a groove to timestamped notes (seconds), preserving durations. */
export function applyGrooveToTimedNotes<T extends { startSec: number; endSec: number }>(
  notes: T[],
  grid: BeatGrid,
  groove: GrooveProfile,
  options: GrooveShiftOptions = {}
): T[] {
  const beatSec = grid.secondsPerBeat;
  const starts = notes.map((note) => (note.startSec - grid.phaseSec) / beatSec);
  const shifted = applyGrooveToBeats(starts, grid, groove, options);
  return notes.map((note, i) => {
    const deltaSec = (shifted[i] - starts[i]) * beatSec;
    return { ...note, startSec: Math.max(0, note.startSec + deltaSec), endSec: Math.max(0, note.endSec + deltaSec) };
  });
}

/** A groove template in the same shape the sequencer's swing control expects. */
export function grooveToSwingAmount(groove: GrooveProfile): number {
  // The UI swing control is 0..1 where 1 is maximum (roughly 75%).
  return Math.max(0, Math.min(1, (groove.swingRatio - 0.5) / 0.25));
}
