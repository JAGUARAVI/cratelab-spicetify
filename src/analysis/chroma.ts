import { computeSpectrogram } from "./stft";
import { NOTE_NAMES_FLAT, pitchClassName } from "./audio";

/**
 * Chroma and musical-key estimation.
 *
 * Chroma is built from *sinusoidal peaks*: each spectral peak is interpolated
 * to sub-bin frequency accuracy, then split between the two nearest pitch
 * classes. Peak-based folding avoids the semitone smearing a plain bin->class
 * map produces at low frequencies and keeps noise (drums) roughly uniform
 * instead of creating phantom tonics.
 *
 * Key finding correlates the aggregated chroma with the Krumhansl–Kessler
 * major/minor profiles and reports the runner-up keys plus the tuning offset.
 */

export interface ChromaOptions {
  fftSize?: number;
  hopSize?: number;
  /** Lowest/highest frequency considered (Hz). */
  minHz?: number;
  maxHz?: number;
  /** Frame count ceiling; the hop grows to keep whole-file coverage. */
  maxFrames?: number;
}

export interface ChromaResult {
  /** Mean chroma over frames, normalised so the maximum bin is 1. */
  chroma: Float32Array;
  /** Per-frame chroma (12 bins), for harmonic-change/downbeat analysis. */
  frames: Float32Array[];
  times: Float32Array;
  /** Mean chroma restricted to the bass register (< 250 Hz). */
  bassChroma: Float32Array;
  /**
   * Pitch-class histogram of each frame's lowest significant peak. The lowest
   * voice usually carries the chord root, which disambiguates relative
   * major/minor and static-chord material.
   */
  rootChroma: Float32Array;
  /** Estimated tuning offset in cents (-50..50). */
  tuningCents: number;
  sampleRate: number;
  fftSize: number;
  hopSize: number;
}

const PITCH_CLASSES = 12;

interface Peak {
  freq: number;
  magnitude: number;
}

function pickPeaks(
  frame: Float32Array,
  binHz: number,
  fromBin: number,
  toBin: number,
  out: Peak[]
): number {
  out.length = 0;
  for (let b = fromBin + 1; b < toBin; b++) {
    const m0 = frame[b - 1];
    const m1 = frame[b];
    const m2 = frame[b + 1];
    if (m1 <= m0 || m1 < m2) continue;
    if (m1 <= 1e-7) continue;
    const denom = m0 - 2 * m1 + m2;
    const delta = Math.abs(denom) > 1e-12 ? Math.max(-0.5, Math.min(0.5, (0.5 * (m0 - m2)) / denom)) : 0;
    out.push({ freq: (b + delta) * binHz, magnitude: m1 });
  }
  return out.length;
}

export function computeChroma(
  signal: Float32Array,
  sampleRate: number,
  options: ChromaOptions = {}
): ChromaResult {
  const fftSize = options.fftSize ?? 8192;
  const hopSize = options.hopSize ?? Math.max(1, fftSize >> 2);
  const minHz = options.minHz ?? 55;
  const maxHz = Math.min(options.maxHz ?? 5000, sampleRate * 0.45);
  const spec = computeSpectrogram(signal, sampleRate, {
    fftSize,
    hopSize,
    window: "hann",
    maxFrames: options.maxFrames ?? 4096,
  });

  const bins = spec.bins;
  const binHz = sampleRate / fftSize;
  const fromBin = Math.max(1, Math.floor(minHz / binHz));
  const toBin = Math.min(bins - 1, Math.ceil(maxHz / binHz));
  const bassTo = Math.min(bins - 1, Math.ceil(250 / binHz));

  const peaks: Peak[] = [];

  // Tuning estimate: circular mean of peak deviations from equal temperament,
  // weighted by peak magnitude. A second pass (below) refines it using only the
  // strongest peaks, so a noisy loop cannot drag the estimate.
  const deviations: Array<{ cents: number; weight: number }> = [];
  for (let f = 0; f < spec.frameCount; f += Math.max(1, Math.floor(spec.frameCount / 64) || 1)) {
    if (!pickPeaks(spec.frames[f], binHz, fromBin, toBin, peaks)) continue;
    for (const peak of peaks) {
      const midi = 69 + 12 * Math.log2(peak.freq / 440);
      const cents = (midi - Math.round(midi)) * 100;
      deviations.push({ cents, weight: peak.magnitude });
    }
  }
  let tuningCents = 0;
  if (deviations.length > 8) {
    // Keep peaks that are meaningful relative to the loudest peak.
    const maxWeight = Math.max(...deviations.map((d) => d.weight));
    const strong = deviations.filter((d) => d.weight >= maxWeight * 0.02);
    let sin = 0;
    let cos = 0;
    let total = 0;
    for (const d of strong) {
      const angle = (d.cents * Math.PI) / 50;
      sin += Math.sin(angle) * d.weight;
      cos += Math.cos(angle) * d.weight;
      total += d.weight;
    }
    if (total > 1e-9) {
      tuningCents = (Math.atan2(sin, cos) * 50) / Math.PI;
      tuningCents = Math.max(-50, Math.min(50, tuningCents));
    }
  }

  const frames: Float32Array[] = new Array(spec.frameCount);
  const acc = new Float32Array(PITCH_CLASSES);
  const bassAcc = new Float32Array(PITCH_CLASSES);
  const rootAcc = new Float32Array(PITCH_CLASSES);

  for (let f = 0; f < spec.frameCount; f++) {
    const count = pickPeaks(spec.frames[f], binHz, fromBin, toBin, peaks);
    const chroma = new Float32Array(PITCH_CLASSES);
    const bass = new Float32Array(PITCH_CLASSES);
    let energy = 0;
    if (count > 0) {
      // Per-frame loudness gate: ignore peaks far below the frame's strongest
      // partial (avoids counting noise-floor ripple as harmony).
      let maxMag = 0;
      for (const peak of peaks) if (peak.magnitude > maxMag) maxMag = peak.magnitude;
      const floor = maxMag * 0.01;
      let rootPeak: Peak | null = null;
      for (const peak of peaks) {
        const magnitude = peak.magnitude;
        if (magnitude < floor) continue;
        energy += magnitude;
        const midi = 69 + 12 * Math.log2(peak.freq / 440) - tuningCents / 100;
        const lower = Math.floor(midi);
        const frac = midi - lower;
        const pcLow = ((lower % 12) + 12) % 12;
        const pcHigh = (pcLow + 1) % 12;
        const weight = magnitude * magnitude;
        chroma[pcLow] += weight * (1 - frac);
        chroma[pcHigh] += weight * frac;
        if (peak.freq < 250) {
          bass[pcLow] += weight * (1 - frac);
          bass[pcHigh] += weight * frac;
        }
        if (!rootPeak || peak.freq < rootPeak.freq) rootPeak = peak;
      }
      if (rootPeak) {
        const midi = 69 + 12 * Math.log2(rootPeak.freq / 440) - tuningCents / 100;
        const lower = Math.floor(midi);
        const frac = midi - lower;
        const pcLow = ((lower % 12) + 12) % 12;
        const pcHigh = (pcLow + 1) % 12;
        rootAcc[pcLow] += 1 - frac;
        rootAcc[pcHigh] += frac;
      }
    }
    let max = 0;
    for (let i = 0; i < PITCH_CLASSES; i++) if (chroma[i] > max) max = chroma[i];
    if (max > 1e-12) {
      for (let i = 0; i < PITCH_CLASSES; i++) chroma[i] /= max;
    }
    frames[f] = chroma;
    const weight = Math.sqrt(Math.max(0, energy));
    for (let i = 0; i < PITCH_CLASSES; i++) {
      acc[i] += chroma[i] * weight;
      bassAcc[i] += (bass[i] / Math.max(1e-12, max)) * weight;
    }
  }

  return {
    chroma: normalizeChroma(acc),
    frames,
    times: spec.times,
    bassChroma: normalizeChroma(bassAcc),
    rootChroma: normalizeChroma(rootAcc),
    tuningCents,
    sampleRate,
    fftSize,
    hopSize: spec.hopSize,
  };
}

function normalizeChroma(values: Float32Array): Float32Array {
  let max = 0;
  for (let i = 0; i < values.length; i++) if (values[i] > max) max = values[i];
  const out = new Float32Array(values.length);
  if (max > 1e-12) for (let i = 0; i < values.length; i++) out[i] = values[i] / max;
  return out;
}

// Krumhansl–Kessler key profiles (the de-facto standard for chroma key finding).
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export type KeyMode = "major" | "minor";

export interface KeyCandidate {
  tonic: number;
  mode: KeyMode;
  name: string;
  /** Pearson correlation between chroma and the profile. */
  correlation: number;
  camelot: string;
}

export interface KeyEstimate {
  tonic: number;
  mode: KeyMode;
  name: string;
  /** 0..1, based on the correlation and the margin to the runner-up. */
  confidence: number;
  correlation: number;
  tuningCents: number;
  candidates: KeyCandidate[];
  /** Camelot wheel code for harmonic mixing (e.g. "8A"). */
  camelot: string;
  /**
   * True when major and minor at the detected tonic correlate almost equally
   * (e.g. a root/fifth-only bassline carries no third). The root is reliable
   * but the mode is a best guess.
   */
  modeAmbiguous: boolean;
}

const CAMELOT_MAJOR = ["8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"];
const CAMELOT_MINOR = ["5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A"];

function pearson(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let meanA = 0;
  let meanB = 0;
  const n = a.length;
  for (let i = 0; i < n; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= n;
  meanB /= n;
  let num = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    num += da * db;
    aa += da * da;
    bb += db * db;
  }
  const denom = Math.sqrt(aa * bb);
  return denom > 1e-12 ? num / denom : 0;
}

function rotated(chroma: ArrayLike<number>, tonic: number): number[] {
  const out = new Array(PITCH_CLASSES);
  for (let i = 0; i < PITCH_CLASSES; i++) out[i] = chroma[(i + tonic) % PITCH_CLASSES];
  return out;
}

export interface KeyContext {
  bassChroma?: Float32Array;
  rootChroma?: Float32Array;
  /** Weight of the lowest-voice histogram (default 0.55). */
  rootWeight?: number;
  /** Weight of the bass-register chroma (default 0.12). */
  bassWeight?: number;
}

/**
 * Combines the full-range chroma with bass/root evidence.
 *
 * Static chords are genuinely ambiguous by pitch-class content alone (Cmaj7
 * contains an E-minor triad); the lowest voice carries the root, so it gets a
 * meaningful weight without overriding the full-range harmony.
 */
export function combineChroma(
  chroma: Float32Array,
  context: KeyContext = {}
): Float32Array {
  const out = new Float32Array(PITCH_CLASSES);
  for (let i = 0; i < PITCH_CLASSES; i++) out[i] = chroma[i];
  if (context.rootChroma) {
    const weight = context.rootWeight ?? 0.55;
    for (let i = 0; i < PITCH_CLASSES; i++) out[i] += context.rootChroma[i] * weight;
  }
  if (context.bassChroma) {
    const weight = context.bassWeight ?? 0.12;
    for (let i = 0; i < PITCH_CLASSES; i++) out[i] += context.bassChroma[i] * weight;
  }
  return normalizeChroma(out);
}

/** Correlates chroma against all 24 major/minor keys and returns the ranking. */
export function detectKey(
  chroma: Float32Array,
  tuningCents = 0,
  context: KeyContext = {}
): KeyEstimate {
  const profileInput = combineChroma(chroma, context);
  const candidates: KeyCandidate[] = [];
  for (let tonic = 0; tonic < PITCH_CLASSES; tonic++) {
    candidates.push({
      tonic,
      mode: "major",
      name: `${NOTE_NAMES_FLAT[tonic]} Major`,
      correlation: pearson(rotated(profileInput, tonic), MAJOR_PROFILE),
      camelot: CAMELOT_MAJOR[tonic],
    });
    candidates.push({
      tonic,
      mode: "minor",
      name: `${NOTE_NAMES_FLAT[tonic]} Minor`,
      correlation: pearson(rotated(profileInput, tonic), MINOR_PROFILE),
      camelot: CAMELOT_MINOR[tonic],
    });
  }
  candidates.sort((a, b) => b.correlation - a.correlation);
  const best = candidates[0];
  const second = candidates[1];
  const margin = best.correlation - second.correlation;
  let confidence = Math.max(
    0,
    Math.min(1, 0.55 * Math.max(0, best.correlation) + 0.9 * Math.max(0, margin))
  );
  const sameTonicMajor = candidates.find((c) => c.tonic === best.tonic && c.mode === "major");
  const sameTonicMinor = candidates.find((c) => c.tonic === best.tonic && c.mode === "minor");
  const modeDelta =
    sameTonicMajor && sameTonicMinor
      ? Math.abs(sameTonicMajor.correlation - sameTonicMinor.correlation)
      : 1;
  const modeAmbiguous = modeDelta < 0.09;
  if (modeAmbiguous) confidence = Math.min(confidence, 0.55);
  return {
    tonic: best.tonic,
    mode: best.mode,
    name: best.name,
    confidence,
    correlation: best.correlation,
    tuningCents,
    candidates: candidates.slice(0, 6),
    camelot: best.camelot,
    modeAmbiguous,
  };
}

/** Key name for a MIDI tonic + mode, using flats for common tonal keys. */
export function keyName(tonic: number, mode: KeyMode): string {
  return `${pitchClassName(tonic, true)} ${mode === "major" ? "Major" : "Minor"}`;
}

const SCALE_INTERVALS: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  pentatonic: [0, 2, 4, 7, 9],
  minorPentatonic: [0, 3, 5, 7, 10],
};

export function scalePitchClasses(tonic: number, scale: keyof typeof SCALE_INTERVALS): number[] {
  return (SCALE_INTERVALS[scale] || SCALE_INTERVALS.major).map(
    (interval) => (tonic + interval) % 12
  );
}

/** True when a MIDI note belongs to the key's scale. */
export function noteInKey(midi: number, tonic: number, mode: KeyMode): boolean {
  const pc = ((Math.round(midi) % 12) + 12) % 12;
  return scalePitchClasses(tonic, mode).includes(pc);
}
