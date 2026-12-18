import type { SampleClip } from "./samples/clipModel";

export type { SampleClip } from "./samples/clipModel";
export type { TempoCurve, TempoMap, TempoPoint } from "./arrangement/tempoMap";

export type TriggerMode = "oneshot" | "gate" | "loop";

export interface Slice {
  id: string;
  index: number;
  /** Stable human-facing number. Never renumbered when other slices are inserted/deleted. */
  ordinal?: number;
  name: string;
  start: number; // seconds
  end: number; // seconds
  color: string;
  pitchSemitones: number; // -24 to +24
  detuneCents: number; // -100 to +100
  reverse: boolean;
  gain: number; // 0 to 2
  pan: number; // -1 to 1
  attack: number; // seconds (0.001 - 1)
  decay: number; // seconds (0.01 - 2)
  sustain: number; // 0 to 1
  release: number; // seconds (0.005 - 3)
  triggerMode: TriggerMode;
  chokeGroup: number; // 0 = polyphonic/none, 1-4 = choke group
  keyBinding: string; // e.g. '1', 'q', 'a', 'z'
}

export type NodeType =
  | "input"
  | "output"
  | "gain"
  | "mixer"
  | "meter"
  | "reverb"
  | "delay"
  | "chorus"
  | "flanger"
  | "phaser"
  | "filter"
  | "autofilter"
  | "eq3"
  | "midside"
  | "saturation"
  | "lofi"
  | "ringmod"
  | "tremolo"
  | "compressor"
  | "sidechain"
  | "autotune";

export type NodeCategory = "routing" | "space" | "tone" | "character" | "dynamics";

export interface FxNodeData {
  id: string;
  type: NodeType;
  label: string;
  x: number;
  y: number;
  bypassed: boolean;
  params: Record<string, number | string | boolean>;
}

export interface FxConnection {
  id: string;
  fromNodeId: string;
  fromPort: number; // 0 = main out
  toNodeId: string;
  toPort: number; // 0 = main in, 1 = secondary in (for mixer)
}

export interface FxGraphState {
  nodes: FxNodeData[];
  connections: FxConnection[];
}

export interface TrackMetadata {
  uri: string;
  name: string;
  artist: string;
  coverUrl?: string;
  bpm: number;
  key: string;
  durationSec: number;
  beats: number[]; // beat timestamps in seconds
  bars: number[]; // bar timestamps in seconds
}

export type PlayMode = "slice" | "chromatic" | "cue";
export type KeyboardLayout = "qwerty32" | "mpc16";
export type DrumPattern = "off" | "metronome" | "graduation" | "dontoliver" | "boombap";

// --- Full DAW Sequencer Types ---
export type QuantizeGrid = "off" | "1/16" | "1/8" | "1/4";

export interface SequencerEvent {
  id: string;
  sliceIndex: number;
  beatStart: number; // 0 .. bars*beatsPerBar
  durationBeats: number;
  chromaticOffset: number;
  velocity: number;
  /** Per-clip gain multiplier (1 = unchanged). */
  gain?: number;
  /** Per-clip fade-in length in beats (0/undefined = none). */
  fadeInBeats?: number;
  /** Per-clip fade-out length in beats (0/undefined = none). */
  fadeOutBeats?: number;
}

export type DrumLaneId = "kick" | "sub808" | "snare" | "hatClosed" | "hatOpen" | "perc";

export type DrumStepGrid = Record<DrumLaneId, boolean[]>; // 16th steps, per-bar aligned (stepsPerBar per bar)

export type SynthVoiceType =
  | "moog808"
  | "junoPad"
  | "rhodes"
  | "pluck"
  | "brass"
  | "travisLead"
  | "angelChoir"
  | "bladeRunner"
  | "donSub"
  | "crystalBell"
  | "acidBass"
  | "lofiKeys";

export type SynthOscWave =
  | "sine"
  | "triangle"
  | "sawtooth"
  | "square"
  | "supersaw"
  | "fmBell";

export type SynthLfoTarget = "filter" | "pitch" | "amp" | "pan";

export interface SynthPatch {
  // Oscillator A
  oscAWave: SynthOscWave;
  oscAOctave: number; // -2 .. +2
  oscASemi: number; // -12 .. +12
  oscADetune: number; // -50 .. +50 cents
  oscALevel: number; // 0 .. 1
  unisonVoices: number; // 1 .. 7
  unisonDetune: number; // 0 .. 45 cents
  stereoSpread: number; // 0 .. 1

  // Oscillator B + Sub + Noise
  oscBWave: SynthOscWave;
  oscBOctave: number; // -2 .. +2
  oscBSemi: number; // -12 .. +12
  oscBDetune: number; // -50 .. +50 cents
  oscBLevel: number; // 0 .. 1
  fmAmount: number; // 0 .. 400 Hz (2-op FM modulation index from B -> A)
  subLevel: number; // 0 .. 1 (-1 octave sine)
  noiseLevel: number; // 0 .. 0.4

  // Analog Filter + Filter Envelope
  filterType: BiquadFilterType;
  filterCutoff: number; // 40 .. 18000 Hz
  filterRes: number; // 0.1 .. 18
  filterDrive: number; // 0 .. 1
  filterEnvAmount: number; // -8000 .. +8000 Hz
  filterAttack: number; // 0.002 .. 2.0 s
  filterDecay: number; // 0.02 .. 3.0 s
  filterSustain: number; // 0 .. 1
  filterRelease: number; // 0.02 .. 3.0 s

  // Amp ADSR
  ampAttack: number; // 0.002 .. 2.5 s
  ampDecay: number; // 0.02 .. 3.0 s
  ampSustain: number; // 0 .. 1
  ampRelease: number; // 0.02 .. 4.0 s

  // Modulation LFO & Performance
  lfoRate: number; // 0.05 .. 16 Hz
  lfoDepth: number; // 0 .. 1
  lfoTarget: SynthLfoTarget;
  glideMs: number; // 0 .. 350 ms
  chorusMix: number; // 0 .. 1
  shimmerMix: number; // 0 .. 1
}

export type SynthSlideCurve = "linear" | "exp" | "ease" | "late";

export interface SynthStep {
  step: number; // 0 .. (bars*16 - 1)
  midi: number; // e.g. 42 = F#2
  velocity: number;
  lengthSteps?: number; // duration in 16th-note steps (default 2)
  /** Optional target MIDI note (12..108) to bend/glide toward during the note. */
  slideToMidi?: number;
  /** Glide shape when `slideToMidi` is set (default "exp"; "late" holds flat for ~55% then bends). */
  slideCurve?: SynthSlideCurve;
  /** Optional array of 2..32 semitone offsets from `midi` interpolated across the note's duration. */
  pitchCurve?: number[];
  /**
   * Playback probability (0..1). Resolved deterministically from note identity +
   * absolute song step, so a pass/skip decision is identical in live playback
   * and in offline bounces.
   */
  probability?: number;
  /** Number of rhythmic subdivisions the note is retriggered in (1..8). */
  ratchet?: number;
  /** Grace-note flam distance in 16th steps (0..0.75); a quieter hit lands before the note. */
  flam?: number;
  /** Micro-timing offset in 16th steps (-1..1) written by groove/humanize/swing tools. */
  offsetSteps?: number;
}

// --- Composition: chords, grooves, note transforms ---

export type ChordQuality =
  | "maj"
  | "min"
  | "dim"
  | "aug"
  | "sus2"
  | "sus4"
  | "power"
  | "maj7"
  | "min7"
  | "dom7"
  | "m7b5"
  | "dim7"
  | "minMaj7"
  | "maj6"
  | "min6"
  | "dom9"
  | "maj9"
  | "min9"
  | "add9";

export interface ChordEvent {
  id: string;
  /** Absolute song beat (bar 1 beat 0 = 0). */
  beat: number;
  durationBeats: number;
  /** Root pitch class 0..11 (0 = C). */
  root: number;
  quality: ChordQuality;
  /** 0 = root position, 1..3 = successive inversions (bass moves up chord tones). */
  inversion: number;
  /** Root octave used for voicing (C3 = octave 3). */
  octave: number;
}

/** A reusable chord set / progression (persisted with the project). */
export interface ChordSet {
  id: string;
  name: string;
  scale: string;
  key: number;
  /** Absolute chord entries relative to beat 0, used by pad perform + generation. */
  events: ChordEvent[];
}

export interface ChordTrackState {
  enabled: boolean;
  /** Key pitch class 0..11. */
  key: number;
  /** Scale id from arrangement/scales (validated by composition theory). */
  scale: string;
  events: ChordEvent[];
  sets: ChordSet[];
  activeSetId: string;
  /** Pad performance layout: the active set's chords or the scale's diatonic degrees. */
  padMode: "set" | "degrees";
}

export interface GrooveCell {
  /** Timing deviation from the 16th grid, in 16th steps. */
  offsetSteps: number;
  /** Target velocity (0..1) for hits landing on this cell. */
  velocity: number;
  /** Number of extracted hits that landed on this cell (0 = cell untouched). */
  hits: number;
}

export interface GrooveTemplate {
  id: string;
  name: string;
  /** Pattern length in 16th steps (16, 32, 48 or 64). */
  sizeCells: number;
  cells: GrooveCell[];
  /** Built-in preset or user extraction. */
  source: "preset" | "extract";
  createdAt: number;
}

/** Optional per-lane step dynamics layered over the boolean drum grid. */
export interface DrumStepDynamics {
  velocity?: number[];
  probability?: number[];
  offsetSteps?: number[];
}

export interface LoopRegion {
  enabled: boolean;
  startBeat: number; // inclusive
  endBeat: number; // exclusive
}

export interface ProjectMarker {
  id: string;
  name: string;
  /** Absolute song beat (bar 1 beat 0 = 0). */
  beat: number;
  color?: string;
}

export interface FxBus {
  id: string;
  name: string;
  color: string;
  volume: number; // 0 .. 1.4
  muted: boolean;
  graph: FxGraphState;
}

export type ModControllerWave = "sine" | "triangle" | "saw" | "square" | "pump" | "custom";
export type ModControllerParam = "volume" | "pan" | "filterCutoff";

/** Read/write behaviour used when moving a control during playback. */
export type AutomationMode = "read" | "write" | "latch" | "touch" | "trim";

// --- Drawn (point) automation: complements LFO/pump ModControllers ---
export type AutomationParam = "volume" | "pan" | "filterCutoff" | "send";
export type AutomationCurve = "linear" | "ease" | "hold";

export interface AutomationPoint {
  id: string;
  /** Song position in beats (0 = start of bar 1). */
  beat: number;
  /** Raw parameter value (volume 0..1.4, pan -1..1, filterCutoff Hz, send 0..1). */
  value: number;
  /** Shape of the segment that starts at this point. */
  curve: AutomationCurve;
}

export interface AutomationLane {
  id: string;
  trackId: string;
  param: AutomationParam;
  enabled: boolean;
  points: AutomationPoint[];
  /**
   * Trim-mode offset in normalized (0..1) parameter units. Added on top of the
   * envelope so a trim gesture shifts an existing performance without
   * destroying the recorded points.
   */
  trim?: number;
}

/**
 * Self-contained automation block. Points are stored in local beats
 * (`0..lengthBeats`) and the block repeats `repeats` times from `startBeat`.
 */
export interface AutomationClip {
  id: string;
  trackId: string;
  param: AutomationParam;
  startBeat: number;
  lengthBeats: number;
  /** Number of passes (1 = play once). */
  repeats: number;
  enabled: boolean;
  points: AutomationPoint[];
}

// --- Macros, parameter links and the modulation matrix ---
export interface MacroTarget {
  trackId: string;
  param: AutomationParam;
  /** Raw value at macro 0 / macro 1. */
  min: number;
  max: number;
  curve?: "linear" | "log";
}

export interface MacroKnob {
  id: string;
  name: string;
  /** Normalized knob position 0..1. */
  value: number;
  targets: MacroTarget[];
}

/** Continuous 0..1 modulation source shared by the matrix. */
export type ModSourceType = "lfo" | "macro";

export interface ModSource {
  type: ModSourceType;
  /** For type="macro": which knob drives the source. */
  macroId?: string;
  /** For type="lfo". */
  wave?: ModControllerWave;
  /** For type="lfo": cycle length in beats. */
  rateBeats?: number;
  /** For type="lfo": cycle phase offset 0..1. */
  phase?: number;
}

export type ModRouteMode = "add" | "multiply" | "replace";

export interface ModRoute {
  id: string;
  enabled: boolean;
  source: ModSource;
  targetTrackId: string;
  targetParam: AutomationParam;
  /** Route amount 0..1 (replace uses it as a crossfade from base to target). */
  amount: number;
  mode: ModRouteMode;
}

/** A one-way link that makes one parameter follow another. */
export interface ParameterLink {
  id: string;
  enabled: boolean;
  sourceTrackId: string;
  sourceParam: AutomationParam;
  targetTrackId: string;
  targetParam: AutomationParam;
  /** Bipolar amount -1..1: how strongly the source moves the target. */
  amount: number;
}

// --- Arrangement structure ---
export type MarkerKind = "marker" | "section";

export interface Marker {
  id: string;
  beat: number;
  name: string;
  kind: MarkerKind;
  color?: string;
  /** For sections: exclusive end beat (defaults to the next section/end of song). */
  endBeat?: number;
}

export interface TimeSignature {
  numerator: number;
  denominator: number;
}

export const DEFAULT_TIME_SIGNATURE: TimeSignature = { numerator: 4, denominator: 4 };


export interface ModController {
  id: string;
  name: string;
  enabled: boolean;
  wave: ModControllerWave;
  /** Normalized 0..1 curve for wave="custom"; linearly interpolated over one cycle. */
  curve?: number[];
  rateBeats: number; // e.g. 1 (1/4), 2 (1/2), 4 (1 bar), 8 (2 bars), 16 (4 bars)
  depth: number; // 0 .. 1
  targetTrackId: string;
  targetParam: ModControllerParam;
}

export type DawTrackType = "sampler" | "drums" | "synth";

export type RenderQuality = "draft" | "studio";

/** Metadata for a cached/frozen render. Audio lives in the in-memory render cache. */
export interface TrackFreezeState {
  cacheId: string;
  fingerprint: string;
  startBeat: number;
  endBeat: number;
  sampleRate: number;
  quality: RenderQuality;
  createdAt: number;
}

export interface DawTrack {
  id: string;
  name: string;
  type: DawTrackType;
  color: string;
  volume: number; // 0 .. 1.5
  pan: number; // -1 .. 1
  stereoWidth?: number; // 0 (mono) .. 1 (normal) .. 2 (ultra-wide Mid-Side)
  muted: boolean;
  solo: boolean;
  sendToFx: boolean; // route track through Fusion Node FX graph
  fxBusId?: string; // "dry" | "fx-1" | "fx-2" | ...
  /** Static FX send amount (0..1, default 1). Drawn "send" automation overrides it. */
  fxSendLevel?: number;
  mutedBars?: number[]; // 0-indexed bars where this track is muted (FL Studio playlist clips)
  // Type-specific track content
  events?: SequencerEvent[];
  /**
   * Default sample asset for this sampler track. Undefined means "legacy-main"
   * (the pre-multi-sample global buffer), so old projects keep their sound.
   */
  assetId?: string;
  /** True for a freshly added Sampler track that has no sample assigned yet. */
  noSample?: boolean;
  /** Arrangement render frozen in the render cache (source + channel strip, pre-routing). */
  freeze?: TrackFreezeState;
  /** Multi-sample timeline clips. Independent of the slice `events` timeline. */
  clips?: SampleClip[];
  /**
   * Per-sampler-track chop definitions. When present, this track's events
   * index into its own slices and play from its own `assetId` buffer. Older
   * projects omit this and fall back to the project-wide slices + legacy-main.
   */
  slices?: Slice[];
  drumGrid?: DrumStepGrid;
  /** Per-lane velocity/probability/micro-timing layered over the drum grid. */
  drumDynamics?: Partial<Record<DrumLaneId, DrumStepDynamics>>;
  mutedDrums?: DrumLaneId[];
  drumKitId?: string;
  synthVoice?: SynthVoiceType;
  synthPatch?: SynthPatch;
  synthSteps?: SynthStep[];
}

// --- Mixer / mastering ---

export interface ChannelEq {
  enabled: boolean;
  /** Low shelf gain in dB (-18..18). */
  low: number;
  /** Mid bell gain in dB (-18..18). */
  mid: number;
  /** High shelf gain in dB (-18..18). */
  high: number;
  /** Mid bell centre frequency in Hz (200..6000). */
  midFreq: number;
}

export interface ChannelCompressor {
  enabled: boolean;
  threshold: number; // dB -60..0
  ratio: number; // 1..20
  attack: number; // seconds 0.001..0.2
  release: number; // seconds 0.02..1.0
  makeupDb: number; // 0..18
  /** 0 = dry only, 1 = compressed only; 0.3-0.6 is parallel ("New York") compression. */
  mix: number;
  /** Track id used as the sidechain key (e.g. the kick track). */
  sidechainTrackId: string | null;
  /** Duck depth 0..0.95. */
  sidechainDepth: number;
  /** Duck recovery time in seconds. */
  sidechainRelease: number;
}

export interface ChannelSends {
  reverb: number; // 0..1
  delay: number; // 0..1
}

export interface ChannelStrip {
  trackId: string;
  inputTrimDb: number; // -24..+12
  outputTrimDb: number; // -24..+12
  eq: ChannelEq;
  comp: ChannelCompressor;
  sends: ChannelSends;
}

export interface MixReturn {
  id: string; // "verb" | "delay"
  name: string;
  kind: "reverb" | "delay";
  level: number; // 0..1.4
  muted: boolean;
  /** Reverb decay in seconds, or delay time in seconds. */
  decay: number;
  /** Reverb damping 0..1, or delay low-pass tone in Hz (600..14000). */
  tone: number;
  /** Delay feedback 0..0.85 (ignored by reverb). */
  feedback: number;
}

export interface MasterStrip {
  inputTrimDb: number;
  limiterEnabled: boolean;
  /** Brickwall ceiling in dBFS (-6..0). */
  ceilingDb: number;
  limiterRelease: number; // 0.02..0.5
  mono: boolean;
  dim: boolean;
  dimDb: number; // 0..24
  /** Normalisation target for master export (-24..-6 LUFS). */
  targetLufs: number;
}

export interface MixSnapshotTrack {
  id: string;
  volume: number;
  pan: number;
  stereoWidth?: number;
  muted: boolean;
  solo: boolean;
}

export interface MixSnapshot {
  id: string;
  name: string;
  savedAt: number;
  tracks: MixSnapshotTrack[];
  strips: Record<string, ChannelStrip>;
  master: MasterStrip;
  returns?: MixReturn[];
}

export interface MixState {
  strips: Record<string, ChannelStrip>;
  master: MasterStrip;
  returns: MixReturn[];
  /** A/B mix snapshots (typically two, but any number is allowed). */
  snapshots: MixSnapshot[];
  activeSnapshotId: string | null;
}

export type MixFormat = "wav16" | "wav24";
export type MixNormalizeMode = "off" | "peak" | "lufs";

export interface MixExportOptions {
  format?: MixFormat;
  normalize?: MixNormalizeMode;
  targetLufs?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
}

export interface SamplerProject {
  trackUri: string;
  trackName: string;
  artist: string;
  bpm: number;
  key: string;
  slices: Slice[];
  fxGraph: FxGraphState;
  savedAt: number;
}
