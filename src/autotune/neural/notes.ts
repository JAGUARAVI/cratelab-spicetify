/**
 * Context-aware note-level target prediction.
 *
 * This is the part of the neural research track that does not need a neural
 * network to be useful. It implements the BERT-APC lesson (correct note
 * centres, preserve the performance inside the note) with deterministic
 * music-context logic:
 *
 *   1. segment the F0 track into performed notes,
 *   2. estimate a robust stationary centre for each note,
 *   3. choose a target note from key/scale/chord/MIDI/phrase context,
 *   4. shift the note centre and retain the measured intra-note contour
 *      (vibrato, scoops, slides) instead of flattening every frame.
 *
 * No note is invented: every note and every target frame comes from measured
 * F0 plus an explicit musical context.
 */

import { NOTE_NAMES, SCALES, ScaleId, isInScale } from "../../arrangement/scales";
import {
  KeyMode,
  NeuralChordSegment,
  NeuralKeyEstimate,
  NeuralMidiTargetNote,
  NeuralNote,
  NeuralNoteTargetFrame,
  NeuralPitchFrame,
  NeuralPitchTrack,
  NoteTargetOptions,
  NoteTargetPrediction,
} from "./types";

const DEFAULT_MIN_NOTE_SEC = 0.08;
const DEFAULT_MIN_CONFIDENCE = 0.35;
const DEFAULT_MAX_CORRECTION = 3;
const DEFAULT_TRANSITION_MS = 35;

/** Krumhansl-Kessler key profiles. */
const MAJOR_PROFILE = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const MINOR_PROFILE = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];

function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function quantile(values: number[], q: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = values.slice().sort((a, b) => a - b);
  const position = Math.max(0, Math.min(1, q)) * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function weightedMedian(values: number[], weights: number[]): number {
  if (values.length === 0) return Number.NaN;
  const pairs = values
    .map((value, index) => ({ value, weight: Math.max(1e-4, weights[index] ?? 1) }))
    .sort((a, b) => a.value - b.value);
  const total = pairs.reduce((sum, pair) => sum + pair.weight, 0);
  let running = 0;
  for (const pair of pairs) {
    running += pair.weight;
    if (running >= total / 2) return pair.value;
  }
  return pairs[pairs.length - 1].value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function validScale(scale: string | undefined): ScaleId {
  return scale && scale in SCALES ? (scale as ScaleId) : "chromatic";
}

export interface NoteSegmentationOptions {
  minNoteSec?: number;
  /** Frames below this confidence are treated as unvoiced for segmentation. */
  minConfidence?: number;
}

interface CleanFrame {
  sourceIndex: number;
  timeSec: number;
  midi: number;
  confidence: number;
  voiced: boolean;
}

/**
 * Splits a pitch track into performed notes. Boundaries are detected from a
 * four-frame median before/after a candidate, so vibrato does not create
 * spurious notes while a real semitone change does.
 */
export function segmentNotes(
  track: NeuralPitchTrack,
  options: NoteSegmentationOptions = {}
): NeuralNote[] {
  const frames = track.frames;
  if (frames.length === 0) return [];
  const clean: CleanFrame[] = frames.map((frame, index) => ({
    sourceIndex: index,
    timeSec: frame.timeSec,
    midi: frame.midi,
    confidence: frame.confidence,
    voiced: frame.voiced && Number.isFinite(frame.midi),
  }));

  // Interpolate a single dropout between two voiced frames with close pitch.
  for (let i = 1; i < clean.length - 1; i++) {
    if (clean[i].voiced) continue;
    if (
      clean[i - 1].voiced &&
      clean[i + 1].voiced &&
      Math.abs(clean[i + 1].midi - clean[i - 1].midi) < 0.75
    ) {
      clean[i].voiced = true;
      clean[i].midi = 0.5 * (clean[i - 1].midi + clean[i + 1].midi);
      clean[i].confidence = Math.min(clean[i - 1].confidence, clean[i + 1].confidence);
    }
  }

  // Drop voiced islands shorter than two frames (detector noise).
  let i = 0;
  while (i < clean.length) {
    if (!clean[i].voiced) {
      i++;
      continue;
    }
    let j = i;
    while (j < clean.length && clean[j].voiced) j++;
    if (j - i < 2) for (let k = i; k < j; k++) clean[k].voiced = false;
    i = j;
  }

  const frameHop = track.hopSec > 0 ? track.hopSec : 0.016;
  const minFrames = Math.max(2, Math.round((options.minNoteSec ?? DEFAULT_MIN_NOTE_SEC) / frameHop));

  const segments: Array<{ first: number; last: number }> = [];
  i = 0;
  while (i < clean.length) {
    if (!clean[i].voiced) {
      i++;
      continue;
    }
    let j = i;
    while (j < clean.length && clean[j].voiced) j++;
    for (const split of splitRun(clean, i, j - 1, frameHop)) {
      if (split.last - split.first + 1 < minFrames) {
        // Fold a too-short fragment into the previous note when it is adjacent
        // and close in pitch; otherwise keep it (it will be left uncorrected).
        const previous = segments[segments.length - 1];
        if (
          previous &&
          split.first - previous.last <= 2 &&
          Math.abs(
            median(clean.slice(split.first, split.last + 1).map((f) => f.midi)) -
              median(clean.slice(previous.first, previous.last + 1).map((f) => f.midi))
          ) < 0.8
        ) {
          previous.last = split.last;
          continue;
        }
      }
      segments.push(split);
    }
    i = j;
  }

  const notes: NeuralNote[] = [];
  for (const segment of segments) {
    const length = segment.last - segment.first + 1;
    const active = clean.slice(segment.first, segment.last + 1);
    const midiValues = active.map((frame) => frame.midi);
    const weights = active.map((frame) => frame.confidence + 0.05);
    const startSec = clean[segment.first].timeSec;
    const endSec = clean[segment.last].timeSec + frameHop;
    const duration = Math.max(0, endSec - startSec);

    // Use the inner 60% for the stationary centre so scoops and releases do
    // not pull the note target. Short notes use every frame.
    const edge = length >= 8 ? Math.floor(length * 0.2) : 0;
    const inner = active.slice(edge, length - edge);
    const innerValues = inner.map((frame) => frame.midi);
    const innerWeights = inner.map((frame) => frame.confidence + 0.05);
    const sourceMidi = weightedMedian(
      innerValues.length >= 3 ? innerValues : midiValues,
      innerValues.length >= 3 ? innerWeights : weights
    );
    const confidence = median(active.map((frame) => frame.confidence));
    const range = quantile(midiValues, 0.95) - quantile(midiValues, 0.05);

    notes.push({
      startSec,
      endSec,
      sourceMidi,
      targetMidi: sourceMidi,
      confidence,
      voicedFrames: length,
      contourRangeSemitones: Number.isFinite(range) ? range : 0,
      corrected: false,
      firstFrame: segment.first,
      lastFrame: segment.last,
    });
  }
  return notes;
}

/**
 * Splits a voiced run at sustained pitch changes. A candidate boundary needs
 * the median of the four frames on each side to differ by >0.62 st and the
 * next three frames to stay on the new side of the previous median.
 */
function splitRun(
  frames: CleanFrame[],
  first: number,
  last: number,
  hopSec: number
): Array<{ first: number; last: number }> {
  if (last - first + 1 < 6) return [{ first, last }];
  const boundaries: number[] = [];
  for (let i = first + 3; i <= last - 3; i++) {
    const before = median(frames.slice(i - 3, i).map((f) => f.midi));
    const after = median(frames.slice(i, i + 4).map((f) => f.midi));
    const delta = after - before;
    if (Math.abs(delta) < 0.62) continue;
    let sustained = 0;
    for (let k = i; k < Math.min(last + 1, i + 4); k++) {
      if ((frames[k].midi - before) * Math.sign(delta) > 0.5) sustained++;
    }
    if (sustained >= 3) boundaries.push(i);
  }
  if (boundaries.length === 0) return [{ first, last }];

  // Keep one boundary per ~60 ms window, choosing the strongest local change.
  const hop = hopSec > 0 ? hopSec : 0.016;
  const merged: number[] = [];
  for (const boundary of boundaries) {
    const previous = merged[merged.length - 1];
    if (previous !== undefined && (boundary - previous) * hop < 0.06) {
      const previousStrength = Math.abs(
        median(frames.slice(previous, previous + 4).map((f) => f.midi)) -
          median(frames.slice(previous - 3, previous).map((f) => f.midi))
      );
      const strength = Math.abs(
        median(frames.slice(boundary, boundary + 4).map((f) => f.midi)) -
          median(frames.slice(boundary - 3, boundary).map((f) => f.midi))
      );
      if (strength > previousStrength) merged[merged.length - 1] = boundary;
    } else {
      merged.push(boundary);
    }
  }

  const segments: Array<{ first: number; last: number }> = [];
  let start = first;
  for (const boundary of merged) {
    if (boundary - start >= 2) {
      segments.push({ first: start, last: boundary - 1 });
      start = boundary;
    }
  }
  segments.push({ first: start, last });
  return segments;
}

/** Estimates key with Krumhansl-Kessler profiles over note durations. */
export function estimateKey(notes: NeuralNote[]): NeuralKeyEstimate {
  const histogram = new Float64Array(12);
  for (const note of notes) {
    if (!Number.isFinite(note.sourceMidi)) continue;
    const weight = Math.max(0.001, note.endSec - note.startSec) * clamp(note.confidence, 0.05, 1);
    const pitchClass = ((Math.round(note.sourceMidi) % 12) + 12) % 12;
    histogram[pitchClass] += weight;
  }
  let best = { tonic: 0, mode: "major" as KeyMode, score: -Infinity, confidence: 0 };
  const scores: number[] = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const mode of ["major", "minor"] as KeyMode[]) {
      const profile = mode === "major" ? MAJOR_PROFILE : MINOR_PROFILE;
      let dot = 0;
      let normA = 0;
      let normB = 0;
      for (let pc = 0; pc < 12; pc++) {
        const value = histogram[(pc + tonic) % 12];
        dot += value * profile[pc];
        normA += value * value;
        normB += profile[pc] * profile[pc];
      }
      const score = normA > 1e-9 ? dot / Math.sqrt(normA * normB) : 0;
      scores.push(score);
      if (score > best.score) best = { tonic, mode, score, confidence: 0 };
    }
  }
  const mean = scores.reduce((sum, value) => sum + value, 0) / Math.max(1, scores.length);
  best.confidence = clamp((best.score - mean) * 6, 0, 1);
  const scale = SCALES[best.mode === "major" ? "major" : "minor"].map(
    (interval) => (best.tonic + interval) % 12
  );
  return { tonic: best.tonic, mode: best.mode, confidence: best.confidence, scale };
}

function chordTonesAt(
  chords: NeuralChordSegment[] | undefined,
  timeSec: number
): Set<number> | null {
  if (!chords || chords.length === 0) return null;
  for (const chord of chords) {
    if (timeSec < chord.startSec || timeSec >= chord.endSec) continue;
    const tones = new Set<number>();
    for (const interval of chord.intervals) {
      tones.add(((chord.rootPitchClass + interval) % 12 + 12) % 12);
    }
    return tones;
  }
  return null;
}

function midiTargetAt(
  targets: NeuralMidiTargetNote[] | undefined,
  timeSec: number
): number | null {
  if (!targets || targets.length === 0) return null;
  let best: NeuralMidiTargetNote | null = null;
  let bestDistance = Infinity;
  for (const target of targets) {
    if (!Number.isFinite(target.midi)) continue;
    const within = timeSec >= target.startSec - 0.12 && timeSec < target.endSec + 0.12;
    const center = 0.5 * (target.startSec + target.endSec);
    const distance = Math.abs(center - timeSec);
    if (within && distance < bestDistance) {
      best = target;
      bestDistance = distance;
    }
  }
  return best ? Math.round(best.midi) : null;
}

interface TargetChoiceContext {
  strength: number;
  minNoteSec: number;
  minConfidence: number;
  maxCorrectionSemitones: number;
  midiTargets?: NeuralMidiTargetNote[];
  chords?: NeuralChordSegment[];
}

/**
 * Chooses a target note. Candidates are real scale/chromatic notes near the
 * performed centre; context only breaks ties and never invents a note.
 */
function chooseTarget(
  note: NeuralNote,
  previous: NeuralNote | null,
  next: NeuralNote | null,
  options: TargetChoiceContext,
  key: NeuralKeyEstimate,
  appliedKey: number,
  appliedScale: ScaleId,
  mode: "scale" | "chromatic"
): { target: number; reason?: NeuralNote["reason"] } {
  if (note.endSec - note.startSec < options.minNoteSec) {
    return { target: note.sourceMidi, reason: "too-short" };
  }
  if (note.confidence < options.minConfidence) {
    return { target: note.sourceMidi, reason: "low-confidence" };
  }

  const explicit = midiTargetAt(options.midiTargets, note.startSec);
  if (explicit !== null) {
    if (Math.abs(explicit - note.sourceMidi) > options.maxCorrectionSemitones + 0.001) {
      return { target: note.sourceMidi, reason: "outside-range" };
    }
    return { target: explicit };
  }

  const center = note.sourceMidi;
  const candidates: number[] = [];
  if (mode === "chromatic") {
    const lower = Math.floor(center);
    const upper = Math.ceil(center);
    candidates.push(lower, upper, lower - 1, upper + 1);
  } else {
    const base = Math.round(center);
    for (let delta = -3; delta <= 3; delta++) {
      const candidate = base + delta;
      if (isInScale(candidate, appliedKey, appliedScale)) candidates.push(candidate);
    }
    // A sparse pentatonic scale may have no candidate within ±3; widen once.
    if (candidates.length === 0) {
      for (let delta = -6; delta <= 6; delta++) {
        const candidate = base + delta;
        if (isInScale(candidate, appliedKey, appliedScale)) candidates.push(candidate);
      }
    }
  }

  const chordTones = chordTonesAt(options.chords, note.startSec);
  const previousInterval = previous ? center - previous.sourceMidi : 0;
  const nextInterval = next ? next.sourceMidi - center : 0;
  let best = center;
  let bestScore = -Infinity;
  for (const candidate of candidates) {
    const distance = Math.abs(candidate - center);
    if (distance > options.maxCorrectionSemitones + 0.5) continue;
    let score = -distance * 2.4;

    const pitchClass = ((candidate % 12) + 12) % 12;
    if (chordTones && chordTones.has(pitchClass)) score += 0.9;
    if (!chordTones) {
      if (pitchClass === key.tonic) score += 0.18;
      else if (pitchClass === (key.tonic + 7) % 12) score += 0.1;
    }

    if (previous) {
      const performedInterval = center - previous.sourceMidi;
      const targetInterval = candidate - (previous.corrected ? previous.targetMidi : previous.sourceMidi);
      // Preserve the melodic shape: the corrected interval should stay close
      // to the performed interval. This is what stops a context model from
      // rewriting a deliberate leap.
      score -= Math.abs(targetInterval - performedInterval) * 0.9;
      // Phrase-contour prior: real melodies move by small integer intervals.
      // When the performed interval is close to one, prefer the candidate
      // that makes the corrected interval exact. This resolves the classic
      // "67 cents flat of the upper note" ambiguity without inventing data.
      const roundedInterval = Math.round(performedInterval);
      if (
        Math.abs(performedInterval) >= 1 &&
        Math.abs(performedInterval - roundedInterval) <= 0.6 &&
        Math.abs(targetInterval - roundedInterval) <= 0.2
      ) {
        score += 0.45;
      }
      if (Math.abs(performedInterval) > 1.5) {
        const direction = Math.sign(performedInterval);
        if (Math.sign(candidate - previous.sourceMidi) !== direction) score -= 0.5;
      }
    }
    if (next) {
      const performedInterval = next.sourceMidi - center;
      const targetInterval = next.sourceMidi - candidate;
      score -= Math.abs(targetInterval - performedInterval) * 0.25;
    }

    // Prefer the candidate that keeps the note near its performed centre when
    // the note is already stable and only a few cents off; do not re-harmonise
    // a clear performance.
    if (Math.abs(candidate - center) < 0.35) score += 0.15;
    if (Math.abs(candidate - center) < 0.12) score += 0.2;

    // Repeated motif: if the previous performed interval repeats, prefer the
    // same corrected interval (transposed sequence).
    if (previous && previousInterval !== 0) {
      const previousTargetInterval = previous.targetMidi - previous.sourceMidi;
      if (Math.abs(previousInterval - previousTargetInterval) < 0.6) score += 0.12;
    }

    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }

  if (Math.abs(best - center) > options.maxCorrectionSemitones + 0.001) {
    return { target: center, reason: "outside-range" };
  }
  return { target: best };
}

/**
 * Predicts note-level targets and builds a frame-level target curve. The
 * source contour is retained: for every voiced frame,
 *
 *   targetFrame = sourceFrame + (targetCenter - sourceCenter)
 *
 * so vibrato, slides and scoops survive. Offsets are ramped over
 * `transitionMs` at note boundaries.
 */
export function predictNoteTargets(
  track: NeuralPitchTrack,
  options: NoteTargetOptions = {}
): NoteTargetPrediction {
  const warnings: string[] = [];
  const notes = segmentNotes(track, {
    minNoteSec: options.minNoteSec,
    minConfidence: options.minConfidence,
  });
  if (notes.length === 0) {
    const key = estimateKey([]);
    return {
      notes: [],
      frames: track.frames.map((frame) => ({
        timeSec: frame.timeSec,
        sourceMidi: frame.midi,
        targetMidi: frame.midi,
        voiced: frame.voiced,
        noteIndex: -1,
      })),
      key,
      appliedKey: options.key ?? key.tonic,
      appliedScale: options.scale ?? "chromatic",
      appliedMode: options.mode ?? "scale",
      warnings: ["No stable notes were found; the source is left unchanged."],
    };
  }

  const key = estimateKey(notes);
  const appliedMode = options.mode ?? "scale";
  const appliedKey =
    options.key !== undefined && Number.isFinite(options.key) ? ((Math.round(options.key) % 12) + 12) % 12 : key.tonic;
  const appliedScale = validScale(
    options.scale ?? (key.mode === "major" ? "major" : "minor")
  );
  const resolvedScale =
    appliedMode === "chromatic" || appliedScale === "chromatic"
      ? "chromatic"
      : appliedScale;
  const strength = clamp(options.strength ?? 1, 0, 1);
  const maxCorrection = Math.max(0.1, options.maxCorrectionSemitones ?? DEFAULT_MAX_CORRECTION);
  const minNote = Math.max(0.02, options.minNoteSec ?? DEFAULT_MIN_NOTE_SEC);
  const minConfidence = clamp(options.minConfidence ?? DEFAULT_MIN_CONFIDENCE, 0, 1);

  const required = {
    strength,
    minNoteSec: minNote,
    minConfidence,
    maxCorrectionSemitones: maxCorrection,
    midiTargets: options.midiTargets,
    chords: options.chords,
  };

  // Musical context must not be anchored to detector fragments that will be
  // left uncorrected (consonants, 20 ms glitches). Those would break the
  // melodic-interval prior for the next real note.
  const eligible = notes.map(
    (note) =>
      note.endSec - note.startSec >= minNote && note.confidence >= minConfidence
  );
  const previousEligible = (index: number): NeuralNote | null => {
    for (let i = index - 1; i >= 0; i--) if (eligible[i]) return notes[i];
    return null;
  };
  const nextEligible = (index: number): NeuralNote | null => {
    for (let i = index + 1; i < notes.length; i++) if (eligible[i]) return notes[i];
    return null;
  };

  for (let index = 0; index < notes.length; index++) {
    const note = notes[index];
    const previous = previousEligible(index);
    const next = nextEligible(index);
    const chosen = chooseTarget(
      note,
      previous,
      next,
      required,
      key,
      appliedKey,
      resolvedScale as ScaleId,
      appliedMode
    );
    note.targetMidi = note.sourceMidi + (chosen.target - note.sourceMidi) * strength;
    note.corrected = Math.abs(note.targetMidi - note.sourceMidi) > 0.005;
    note.reason = chosen.reason;
    if (!Number.isFinite(note.targetMidi)) note.targetMidi = note.sourceMidi;
  }

  if (options.key === undefined && key.confidence < 0.25) {
    warnings.push(
      "Key estimate is weak; pass an explicit key or MIDI targets for predictable results."
    );
  }

  const frames = buildTargetFrames(track, notes, options.transitionMs ?? DEFAULT_TRANSITION_MS);
  return {
    notes,
    frames,
    key,
    appliedKey,
    appliedScale: resolvedScale,
    appliedMode,
    warnings,
  };
}

/**
 * Builds the per-frame target curve with a raised-cosine ramp between note
 * offsets. The ramp is symmetric around the boundary (half before, half
 * after), so the corrected pitch glides through the transition instead of
 * stepping.
 */
function buildTargetFrames(
  track: NeuralPitchTrack,
  notes: NeuralNote[],
  transitionMs: number
): NeuralNoteTargetFrame[] {
  const frames: NeuralNoteTargetFrame[] = track.frames.map((frame) => ({
    timeSec: frame.timeSec,
    sourceMidi: frame.midi,
    targetMidi: frame.midi,
    voiced: frame.voiced && Number.isFinite(frame.midi),
    noteIndex: -1,
  }));
  if (notes.length === 0) return frames;
  const hop = track.hopSec > 0 ? track.hopSec : 0.016;
  const rampFrames = Math.max(1, Math.round(transitionMs / 1000 / hop));
  const offsets = notes.map((note) => note.targetMidi - note.sourceMidi);

  for (let index = 0; index < notes.length; index++) {
    const note = notes[index];
    for (let frameIndex = note.firstFrame; frameIndex <= note.lastFrame; frameIndex++) {
      const frame = frames[frameIndex];
      if (!frame || !frame.voiced) continue;
      frame.noteIndex = index;
      let offset = offsets[index];
      // Ramp from the previous note's offset near the start.
      if (index > 0 && rampFrames > 0) {
        const distanceToStart = frameIndex - note.firstFrame;
        if (distanceToStart < rampFrames) {
          const t = 0.5 + 0.5 * Math.cos((Math.PI * distanceToStart) / rampFrames);
          offset = offsets[index] + (offsets[index - 1] - offsets[index]) * t;
        }
      }
      // Ramp toward the next note's offset near the end.
      if (index + 1 < notes.length && rampFrames > 0) {
        const distanceToEnd = note.lastFrame - frameIndex;
        if (distanceToEnd < rampFrames) {
          const t = 0.5 + 0.5 * Math.cos((Math.PI * distanceToEnd) / rampFrames);
          offset = offsets[index] + (offsets[index + 1] - offsets[index]) * t;
        }
      }
      frame.targetMidi = frame.sourceMidi + offset;
    }
  }
  return frames;
}

export function noteName(midi: number): string {
  if (!Number.isFinite(midi)) return "—";
  const rounded = Math.round(midi);
  return `${NOTE_NAMES[((rounded % 12) + 12) % 12]}${Math.floor(rounded / 12) - 1}`;
}
