import type { SampleAnalysis, SampleRole } from "./types";

/**
 * Feature extraction, similarity, duplicate detection and automatic tagging.
 *
 * Similarity compares three interpretable blocks:
 *  - harmony: 12-bin chroma (ignored for percussion, where it is meaningless),
 *  - timbre: 6 octave-ish band energies,
 *  - shape: duration, tempo, dynamics, attack/decay, stereo width.
 * Blocks are unit-normalised before weighting so no single block dominates.
 */

export const FEATURE_NAMES = [
  ...Array.from({ length: 12 }, (_, i) => `chroma${i}`),
  "bandSub",
  "bandLow",
  "bandLowMid",
  "bandMid",
  "bandHighMid",
  "bandHigh",
  "logDuration",
  "tempo",
  "crest",
  "onsetRate",
  "stereo",
  "brightness",
] as const;

const PERCUSSIVE_ROLES: SampleRole[] = ["kick", "snare", "hat", "perc", "808"];

export function isPercussiveRole(role: SampleRole): boolean {
  return PERCUSSIVE_ROLES.includes(role);
}

export interface FeatureVector {
  vector: Float32Array;
  names: readonly string[];
}

function normaliseBlock(values: number[]): number[] {
  let norm = 0;
  for (const v of values) norm += v * v;
  norm = Math.sqrt(norm);
  return norm > 1e-9 ? values.map((v) => v / norm) : values.map(() => 0);
}

function bandValue(analysis: SampleAnalysis, key: string): number {
  return (analysis.spectral.bandsPct[key] ?? 0) / 100;
}

export function buildFeatureVector(analysis: SampleAnalysis): FeatureVector {
  const chromaBlock = normaliseBlock(
    Array.from({ length: 12 }, (_, i) => analysis.chroma[i] ?? 0)
  );
  const bandBlock = normaliseBlock([
    bandValue(analysis, "sub_20_80Hz"),
    bandValue(analysis, "low_80_250Hz"),
    bandValue(analysis, "lowMid_250_800Hz"),
    bandValue(analysis, "mid_800_2500Hz"),
    bandValue(analysis, "highMid_2500_6000Hz"),
    bandValue(analysis, "high_6000_12000Hz"),
  ]);
  const logDuration = Math.log2(Math.max(0.02, analysis.durationSec));
  const tempo = analysis.bpm ? Math.log2(analysis.bpm / 120) : 0;
  const crest = Math.min(4, analysis.loudness.crestFactorDb / 6);
  const onsetRate = Math.min(4, analysis.onsets.perSecond / 4);
  const stereo = analysis.stereoWidth;
  const brightness = Math.min(4, Math.log2(Math.max(60, analysis.spectral.centroidHz) / 500));

  const vector = new Float32Array(
    [
      ...chromaBlock,
      ...bandBlock,
      logDuration,
      tempo,
      crest,
      onsetRate,
      stereo,
      brightness,
    ].map((v) => (Number.isFinite(v) ? v : 0))
  );
  return { vector, names: FEATURE_NAMES };
}

function cosine(a: Float32Array, b: Float32Array, from: number, to: number): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = from; i < to; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na * nb);
  return denom > 1e-9 ? dot / denom : 0;
}

/** 0..1 similarity between two analyses. */
export function sampleSimilarity(a: SampleAnalysis, b: SampleAnalysis): number {
  const va = buildFeatureVector(a).vector;
  const vb = buildFeatureVector(b).vector;
  const percussive = isPercussiveRole(a.role) || isPercussiveRole(b.role);
  const chromaSim = percussive ? 0 : cosine(va, vb, 0, 12);
  const bandSim = cosine(va, vb, 12, 18);
  const scoreSim = cosine(va, vb, 18, FEATURE_NAMES.length);

  let durationPenalty = 1;
  const ratio = a.durationSec / Math.max(0.001, b.durationSec);
  if (ratio > 1.5 || ratio < 1 / 1.5) durationPenalty = Math.min(1, 1.5 / Math.max(ratio, 1 / ratio));

  const weights = percussive
    ? { chroma: 0, band: 0.55, shape: 0.45 }
    : { chroma: 0.42, band: 0.3, shape: 0.28 };
  const raw = weights.chroma * chromaSim + weights.band * bandSim + weights.shape * scoreSim;
  return Math.max(0, Math.min(1, raw * durationPenalty));
}

export interface SimilarityMatch {
  id: string;
  score: number;
  analysis: SampleAnalysis;
}

export function findSimilar(
  target: SampleAnalysis,
  candidates: Array<{ id: string; analysis: SampleAnalysis }>,
  options: { limit?: number; minScore?: number } = {}
): SimilarityMatch[] {
  const limit = options.limit ?? 8;
  const minScore = options.minScore ?? 0.35;
  const matches: SimilarityMatch[] = [];
  for (const candidate of candidates) {
    if (candidate.analysis.contentHash === target.contentHash) continue;
    const score = sampleSimilarity(target, candidate.analysis);
    if (score >= minScore) matches.push({ id: candidate.id, score, analysis: candidate.analysis });
  }
  return matches.sort((a, b) => b.score - a.score).slice(0, limit);
}

export interface DuplicateGroup {
  /** Content hash shared by exact duplicates (or the primary's hash). */
  hash: string;
  /** Ids that are exact byte-for-byte (quantised PCM) duplicates. */
  exact: string[];
  /** Near duplicates with their similarity score. */
  near: Array<{ id: string; score: number; durationDeltaSec: number }>;
}

/**
 * Groups exact and near duplicates. Exact matching uses the content hash; near
 * duplicates require very high similarity *and* a close duration, which keeps
 * different one-shots of the same family (two kicks) out of the same group.
 */
export function findDuplicates(
  candidates: Array<{ id: string; analysis: SampleAnalysis }>,
  options: { threshold?: number; durationTolerance?: number } = {}
): DuplicateGroup[] {
  const threshold = options.threshold ?? 0.985;
  const durationTolerance = options.durationTolerance ?? 0.02;
  const groups: DuplicateGroup[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    if (seen.has(candidate.id)) continue;
    const group: DuplicateGroup = { hash: candidate.analysis.contentHash, exact: [], near: [] };
    for (const other of candidates) {
      if (other.id === candidate.id) continue;
      if (other.analysis.contentHash === candidate.analysis.contentHash) {
        group.exact.push(other.id);
        seen.add(other.id);
        continue;
      }
      if (isPercussiveRole(candidate.analysis.role) !== isPercussiveRole(other.analysis.role)) continue;
      const durationDelta = Math.abs(candidate.analysis.durationSec - other.analysis.durationSec);
      const tolerance = Math.max(durationTolerance, durationTolerance * candidate.analysis.durationSec);
      if (durationDelta > tolerance) continue;
      const score = sampleSimilarity(candidate.analysis, other.analysis);
      if (score >= threshold) {
        group.near.push({ id: other.id, score, durationDeltaSec: durationDelta });
        seen.add(other.id);
      }
    }
    if (group.exact.length > 0 || group.near.length > 0) {
      seen.add(candidate.id);
      groups.push(group);
    }
  }
  return groups;
}

const TEMPO_BANDS: Array<{ id: string; label: string; min: number; max: number }> = [
  { id: "tempo-60-80", label: "60–80 BPM", min: 60, max: 80 },
  { id: "tempo-80-100", label: "80–100 BPM", min: 80, max: 100 },
  { id: "tempo-100-120", label: "100–120 BPM", min: 100, max: 120 },
  { id: "tempo-120-140", label: "120–140 BPM", min: 120, max: 140 },
  { id: "tempo-140-180", label: "140–180 BPM", min: 140, max: 180 },
];

/** Automatic tags derived from measured features (never invented). */
export function deriveTags(analysis: SampleAnalysis): string[] {
  const tags = new Set<string>();
  const add = (tag: string) => tags.add(tag);
  add(analysis.role);
  add(analysis.isLoop ? "loop" : "one-shot");

  if (analysis.bpm !== null && analysis.bpmConfidence >= 0.25) {
    for (const band of TEMPO_BANDS) {
      if (analysis.bpm >= band.min && analysis.bpm < band.max) add(band.id);
    }
  }
  if (analysis.timeSignature) {
    add(`${analysis.timeSignature.numerator}/${analysis.timeSignature.denominator}`);
  }
  if (analysis.key) {
    add(analysis.key.mode);
    add(`${analysis.key.name.toLowerCase().replace(/\s+/g, "-")}`);
    if (analysis.key.modeAmbiguous) add("mode-uncertain");
  }
  const bands = analysis.spectral.bandsPct;
  if (analysis.spectral.lowRatio > 0.45) add("bass-heavy");
  if (analysis.spectral.highRatio > 0.35) add("airy");
  add(analysis.spectral.brightness);
  const hasClearKey = Boolean(analysis.key) && (analysis.key?.confidence ?? 0) >= 0.35;
  const percussive =
    isPercussiveRole(analysis.role) ||
    (analysis.drumHits.length >= 8 && analysis.notes.length === 0 && !hasClearKey);
  add(percussive ? "percussive" : "tonal");
  if (hasClearKey && !isPercussiveRole(analysis.role)) add("tonal");
  if (analysis.drumHits.length >= 4 && (percussive || analysis.role === "loop")) add("drum-loop");
  if (analysis.stereoWidth < 0.08) add("mono");
  else if (analysis.stereoWidth > 0.35) add("wide");
  if (analysis.notes.length >= 2) add("melodic");
  if (analysis.role === "keys" || analysis.role === "pad") add("chords");
  if (analysis.drumHits.length >= 2 && analysis.role !== "keys" && analysis.role !== "pad") add("rhythmic");
  if (analysis.groove && analysis.groove.confidence >= 0.45 && analysis.groove.swingRatio > 0.54) {
    add("swung");
  }
  if (analysis.loudness.crestFactorDb > 16) add("dynamic");
  if (analysis.loudness.crestFactorDb < 8) add("compressed");
  if (analysis.spectral.flatness > 0.45) add("noisy");
  if (analysis.durationSec < 1) add("short");
  else if (analysis.durationSec > 5) add("long");
  // Keep tags stable and readable.
  return Array.from(tags).sort((a, b) => a.localeCompare(b));
}
