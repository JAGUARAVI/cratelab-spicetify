import type { AssetType } from "../library/types";
import type { BeatGrid } from "./tempo";
import type { KeyEstimate } from "./chroma";
import type { DetectedNote } from "./pitch";
import type { DrumHit } from "./drums";
import type { GrooveProfile } from "./groove";

/**
 * Sample-intelligence records.
 *
 * Everything here is derived from the audio itself; the record is stored per
 * asset (keyed by content hash) so the library can be searched, grouped and
 * de-duplicated without decoding audio again.
 */

export type SampleRole =
  | "kick"
  | "snare"
  | "hat"
  | "perc"
  | "808"
  | "bass"
  | "keys"
  | "pluck"
  | "pad"
  | "brass"
  | "vocal"
  | "fx"
  | "loop"
  | "other";

export const SAMPLE_ROLES: SampleRole[] = [
  "kick",
  "snare",
  "hat",
  "perc",
  "808",
  "bass",
  "keys",
  "pluck",
  "pad",
  "brass",
  "vocal",
  "fx",
  "loop",
  "other",
];

export interface LoudnessSummary {
  peakDbfs: number;
  rmsDbfs: number;
  crestFactorDb: number;
  isClipping: boolean;
  isSilent: boolean;
}

export interface SpectralSummary {
  centroidHz: number;
  /** Relative band energy in percent (sub..air). */
  bandsPct: Record<string, number>;
  /** 0 tonal .. 1 noise-like. */
  flatness: number;
  /** Low-band share 0..1. */
  lowRatio: number;
  /** High-band share 0..1. */
  highRatio: number;
  /** Brightness label derived from centroid/ratios. */
  brightness: "dark" | "warm" | "balanced" | "bright";
}

export interface OnsetSummary {
  count: number;
  perSecond: number;
  /** Mean inter-onset interval in seconds (0 when < 2 onsets). */
  meanIntervalSec: number;
  /** Ratio of onsets that land within 25 ms of the 16th grid (0..1). */
  gridAlignedRatio: number;
}

export interface SampleAnalysis {
  version: 1;
  /** FNV-1a hash of the quantised PCM; identifies the exact content. */
  contentHash: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  /** Estimated tempo; null when there is not enough rhythmic evidence. */
  bpm: number | null;
  bpmConfidence: number;
  /** Alternative tempo interpretations (octave/related), best first. */
  bpmAlternatives: number[];
  /** True when a half/double-time interpretation scores nearly as well. */
  tempoAmbiguous: boolean;
  beatGrid: BeatGrid | null;
  timeSignature: { numerator: number; denominator: number } | null;
  key: KeyEstimate | null;
  loudness: LoudnessSummary;
  spectral: SpectralSummary;
  stereoWidth: number;
  tuningCents: number;
  /** Mean chroma (12 pitch classes, max-normalised). */
  chroma: number[];
  onsets: OnsetSummary;
  /** Onset times in seconds (capped for storage) for overlays and MIDI. */
  onsetTimesSec: number[];
  /** Monophonic notes (empty for percussive/atonal material). */
  notes: DetectedNote[];
  /** Estimated root note for pitched one-shots (e.g. "F1"), null if unpitched. */
  rootNote: string | null;
  rootMidi: number | null;
  /** Percussive hits with lane classification (empty for tonal material). */
  drumHits: DrumHit[];
  groove: GrooveProfile | null;
  tags: string[];
  role: SampleRole;
  roleConfidence: number;
  /** Library asset type that best matches the audio. */
  suggestedType: AssetType;
  /** True when the material reads as a musical loop rather than a one-shot. */
  isLoop: boolean;
  /** Normalised waveform peaks (128 buckets) for UI overlays. */
  peaks: number[];
  analyzedAt: number;
  analysisMs: number;
  /** Set when analysis ran on a reduced-rate copy. */
  analysisSampleRate: number;
}

export interface AnalysisOptions {
  /** Skip pitch/note detection (faster). */
  skipNotes?: boolean;
  /** Skip drum transcription (faster). */
  skipDrums?: boolean;
  /** Skip chroma/key detection. */
  skipKey?: boolean;
  /**
   * Transcribe notes even when the material is polyphonic (default false:
   * monophonic note tracking on chords/drum loops produces subharmonic noise).
   */
  forceNotes?: boolean;
  /** Known tempo (e.g. from loop metadata) — skips tempo estimation. */
  bpmHint?: number;
  /** Known key (e.g. from metadata) — used for tagging only. */
  keyHint?: string;
  /** Analysis-rate ceiling in Hz (default 44100; keeps high-frequency transients intact). */
  maxSampleRate?: number;
  signal?: AbortSignal;
}

export interface AnalysisSummary {
  contentHash: string;
  bpm: number | null;
  key: string | null;
  role: SampleRole;
  isLoop: boolean;
  tags: string[];
  durationSec: number;
  analyzedAt: number;
}

export function summarizeAnalysis(analysis: SampleAnalysis): AnalysisSummary {
  return {
    contentHash: analysis.contentHash,
    bpm: analysis.bpm,
    key: analysis.key?.name ?? null,
    role: analysis.role,
    isLoop: analysis.isLoop,
    tags: analysis.tags,
    durationSec: analysis.durationSec,
    analyzedAt: analysis.analyzedAt,
  };
}

/** Human description of the analysis used by MCP responses and the UI. */
export function describeAnalysis(analysis: SampleAnalysis): string {
  const parts: string[] = [];
  parts.push(
    analysis.bpm !== null
      ? `${analysis.bpm.toFixed(1)} BPM${analysis.bpmConfidence < 0.35 ? " (low confidence)" : ""}`
      : "tempo unclear"
  );
  if (analysis.key) {
    parts.push(
      `${analysis.key.name}${analysis.key.modeAmbiguous ? " (mode uncertain)" : ""}${
        analysis.key.confidence < 0.35 ? " (low confidence)" : ""
      }`
    );
  }
  parts.push(`${analysis.durationSec.toFixed(2)} s ${analysis.isLoop ? "loop" : "one-shot"}`);
  if (analysis.groove && analysis.groove.sampleCount >= 4) parts.push(analysis.groove.summary);
  if (analysis.tags.length) parts.push(analysis.tags.slice(0, 6).join(", "));
  return parts.join(" · ");
}
