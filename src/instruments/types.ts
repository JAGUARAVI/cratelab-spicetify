/**
 * Instrument domain model (W13).
 *
 * A single `InstrumentDefinition` describes one playable instrument. Its
 * `engine` decides which synthesis path renders notes:
 *
 *   - `sampled`   real multi-sampled content (key/velocity zones, round robin)
 *   - `wavetable` harmonic wavetable frames with morphing + unison
 *   - `granular`  real sample content granulated in real time
 *   - `fm`        six-operator phase-modulation engine with DX-style algorithms
 *
 * Presets are data only: the macOS/Spotify host, offline bounce, render cache
 * and tests all resolve the same definition + preset + macro state.
 */

export type InstrumentEngineKind = "sampled" | "wavetable" | "granular" | "fm";

export type InstrumentFamily =
  | "piano"
  | "strings"
  | "brass"
  | "guitar"
  | "world"
  | "synth";

export type InstrumentContentStatus = "bundled" | "library" | "missing";

export type InstrumentParamValue = number | string | boolean;
export type InstrumentParams = Record<string, InstrumentParamValue>;

export interface InstrumentLicense {
  /** SPDX-ish identifier, matching the repository licence vocabulary. */
  license: "CC0-1.0" | "public-domain" | "original" | "user-import";
  author: string;
  sourceUrl?: string;
  source?: string;
}

/** A macro knob defined by the instrument; its target can be overridden per track. */
export interface InstrumentMacro {
  id: string;
  name: string;
  /** Parameter id understood by the instrument's engine. */
  parameter: string;
  min: number;
  max: number;
  /** Normalised 0..1 starting position on the knob (not the raw parameter unit). */
  defaultValue: number;
  /** Linear or exponential parameter mapping (default linear). */
  curve?: "linear" | "exp";
  unit?: string;
  description?: string;
}

/** Track-level macro override: changes what a knob controls without editing the instrument. */
export interface InstrumentMacroOverride {
  parameter: string;
  min?: number;
  max?: number;
}

export type InstrumentModSource =
  | "lfo1"
  | "lfo2"
  | "velocity"
  | "keytrack"
  | "envelope"
  | `macro:${string}`;

export interface InstrumentModRoute {
  id: string;
  source: InstrumentModSource;
  /** Engine parameter id (e.g. "filterCutoff", "pitch", "wtPosition", "fmIndex1", "grainDensity"). */
  target: string;
  /** Bipolar amount, -1..1 (positive/negative modulation). */
  amount: number;
}

export interface InstrumentZone {
  /** Content asset key from `INSTRUMENT_CONTENT_BY_KEY` (or a library asset id). */
  assetId: string;
  rootNote: number;
  keyLow: number;
  keyHigh: number;
  velocityLow: number;
  velocityHigh: number;
  /** 0-based round-robin index within a key/velocity group. */
  roundRobin: number;
  gainDb: number;
  pan: number;
  tuneCents: number;
  loopStartSec?: number;
  loopEndSec?: number;
  loopCrossfadeMs: number;
  /** Source recording tuning correction baked into playback. */
  sourceTuneCents?: number;
}

export interface SampledInstrumentContent {
  kind: "sampled";
  zones: InstrumentZone[];
  /** Inclusive playable range before extreme transposition. */
  keyLow: number;
  keyHigh: number;
  velocityLayers: number;
  roundRobins: number;
  /** Total decoded size of the referenced content at 32 kHz, if known. */
  contentBytes?: number;
  provenance: InstrumentLicense;
}

export interface WavetableFrame {
  /** One harmonic amplitude per integer harmonic; index 0 is DC and must be 0. */
  harmonics: number[];
  /** Optional frame label shown in the editor. */
  name?: string;
}

export interface WavetableContent {
  kind: "wavetable";
  tableId: string;
  name: string;
  description: string;
  frames: WavetableFrame[];
  /** Frames are normalized to this peak before PeriodicWave construction. */
  framePeak: number;
}

export interface GranularContent {
  kind: "granular";
  /** Real source recording used by this preset (content key). */
  sourceAssetId: string;
  sourceLabel: string;
  provenance: InstrumentLicense;
}

export interface FmOperator {
  /** Frequency ratio relative to the played note (0.5, 1, 2, 3, 7...). */
  ratio: number;
  /** When > 0, the operator runs at this absolute frequency instead of a ratio. */
  fixedHz?: number;
  /** Output level 0..1. Modulator depth scales with this and the edge index. */
  level: number;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  /** 0..1: how much velocity scales this operator's output. */
  velocitySensitivity: number;
  /** -1..1: positive values make high notes quieter. */
  keyScale: number;
  detuneCents: number;
  pan: number;
}

export interface FmAlgorithm {
  id: number;
  name: string;
  /** [modulator, target] operator pairs; operators are 1-based. */
  edges: Array<[number, number]>;
  /** Operators that reach the output. */
  carriers: number[];
}

export interface FmContent {
  kind: "fm";
  algorithmId: number;
  /** Six operators, 1-based index in `FmAlgorithm`. */
  operators: FmOperator[];
  filterCutoff: number;
  filterRes: number;
  filterEnvAmount: number;
  filterAttack: number;
  filterDecay: number;
  filterSustain: number;
  filterRelease: number;
  ampAttack: number;
  ampDecay: number;
  ampSustain: number;
  ampRelease: number;
  lfoRate: number;
  lfoDepth: number;
  lfoTarget: "pitch" | "filter" | "amp" | "pan";
  glideMs: number;
}

export type InstrumentContent =
  | SampledInstrumentContent
  | WavetableContent
  | GranularContent
  | FmContent;

export interface InstrumentDefinition {
  id: string;
  name: string;
  engine: InstrumentEngineKind;
  family: InstrumentFamily;
  description: string;
  tags: string[];
  license: InstrumentLicense;
  contentStatus: InstrumentContentStatus;
  /** Human explanation when content is not bundled (never a fake instrument). */
  contentDependency?: string;
  content: InstrumentContent;
  macros: InstrumentMacro[];
  /** Engine-specific defaults applied before a preset. */
  defaults: InstrumentParams;
  /** Preset ids in display order; must exist in the preset catalogue. */
  presetIds: string[];
  /** Version of the engine algorithm, included in render fingerprints. */
  engineVersion: number;
}

export interface InstrumentPreset {
  id: string;
  instrumentId: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  /** Macro values 0..1 by macro id. */
  macros: Record<string, number>;
  /** Engine parameter overrides merged over the instrument defaults. */
  params: InstrumentParams;
  modMatrix: InstrumentModRoute[];
  author: string;
  license: InstrumentLicense["license"];
  /** True for presets saved locally by the user. */
  user?: boolean;
}

export interface TrackInstrumentState {
  instrumentId: string;
  presetId: string;
  /** False keeps the NovaSynth track audible while the instrument is parked. */
  enabled: boolean;
  macros: Record<string, number>;
  /** Per-track macro target overrides. */
  macroMap?: Record<string, InstrumentMacroOverride>;
  /** Edited engine parameters layered over the preset. */
  params?: InstrumentParams;
  modMatrix?: InstrumentModRoute[];
  /** Semitone transpose applied before the note reaches the engine. */
  transpose?: number;
}

export interface InstrumentNote {
  midi: number;
  /** 0..1 (already normalised from MIDI velocity). */
  velocity: number;
  /** Gate length in seconds, excluding release. */
  durationSec: number;
  /** Absolute AudioContext time. */
  startTime: number;
  /** Deterministic round-robin / granular seed scope (usually the track id). */
  trackKey?: string;
  /** Extra cents, e.g. pitch bend from MIDI. */
  detuneCents?: number;
}

export interface ResolvedInstrument {
  definition: InstrumentDefinition;
  preset: InstrumentPreset;
  params: InstrumentParams;
  macros: Record<string, number>;
  macroMap: Record<string, InstrumentMacro>;
  modMatrix: InstrumentModRoute[];
}

/**
 * Live expression/note-off handle attached to every rendered instrument voice.
 * `detune` sums into the engine's pitch path (cents) and `gain` multiplies the
 * voice output, so MIDI pitch bend, MPE pressure and held-note release work
 * without re-triggering the note.
 */
export interface InstrumentVoiceControl {
  detune: AudioParam;
  gain: AudioParam;
  /** Additive filter-frequency offset in Hz (MPE slide/timbre, aftertouch). */
  timbre: AudioParam;
  release: (atTime: number, releaseSec?: number) => void;
}

export interface InstrumentRenderReport {
  instrumentId: string;
  presetId: string;
  engine: InstrumentEngineKind;
  notes: number;
  peak: number;
  rms: number;
  grains?: number;
}
