import { AUTOTUNE_DEFAULT_PARAMS, AUTOTUNE_RANGES } from "../autotune/types";
import { SCALE_LABELS, ScaleId } from "../arrangement/scales";
import { FxGraphState, NodeCategory, NodeType } from "../types";

export interface ParamSpec {
  key: string;
  label: string;
  type: "range" | "select" | "toggle";
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: Array<{ value: string; label: string }>;
  defaultValue: number | string | boolean;
  /** Numeric params are automatable unless explicitly disabled. */
  automatable?: boolean;
  /** Display/edit scaling for automation lanes. */
  scale?: "linear" | "log";
}

export interface NodeDefinition {
  type: NodeType;
  title: string;
  shortName: string;
  category: NodeCategory;
  color: string;
  inputs: number;
  outputs: number;
  deletable: boolean;
  params: ParamSpec[];
}

export const NODE_DEFINITIONS: Record<NodeType, NodeDefinition> = {
  input: {
    type: "input",
    title: "Sampler In",
    shortName: "IN",
    category: "routing",
    color: "#22c55e",
    inputs: 0,
    outputs: 1,
    deletable: false,
    params: [],
  },
  output: {
    type: "output",
    title: "Master Out",
    shortName: "OUT",
    category: "routing",
    color: "#ef4444",
    inputs: 1,
    outputs: 0,
    deletable: false,
    params: [
      { key: "volume", label: "Master", type: "range", min: 0, max: 1.5, step: 0.01, unit: "x", defaultValue: 0.9 },
      { key: "limiter", label: "Soft Limiter", type: "toggle", defaultValue: true },
    ],
  },
  gain: {
    type: "gain",
    title: "Gain / Pan",
    shortName: "GAIN",
    category: "routing",
    color: "#94a3b8",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "gain", label: "Gain", type: "range", min: 0, max: 2, step: 0.01, unit: "x", defaultValue: 1 },
      { key: "pan", label: "Pan", type: "range", min: -1, max: 1, step: 0.01, defaultValue: 0 },
    ],
  },
  mixer: {
    type: "mixer",
    title: "Wet/Dry Merge",
    shortName: "MRG",
    category: "routing",
    color: "#64748b",
    inputs: 2,
    outputs: 1,
    deletable: true,
    params: [
      { key: "balance", label: "A ↔ B", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
      { key: "gain", label: "Out Gain", type: "range", min: 0, max: 1.5, step: 0.01, defaultValue: 1 },
    ],
  },
  meter: {
    type: "meter",
    title: "Scope / FFT",
    shortName: "VIS",
    category: "routing",
    color: "#38bdf8",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      {
        key: "mode",
        label: "View",
        type: "select",
        options: [
          { value: "wave", label: "Oscilloscope" },
          { value: "fft", label: "Spectrum FFT" },
        ],
        defaultValue: "fft",
      },
    ],
  },
  reverb: {
    type: "reverb",
    title: "Convolver Reverb",
    shortName: "REV",
    category: "space",
    color: "#8b5cf6",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      {
        key: "space",
        label: "Space",
        type: "select",
        options: [
          { value: "hall", label: "Stadium Hall" },
          { value: "plate", label: "Vintage Plate" },
          { value: "dark", label: "Midnight Cave" },
          { value: "shimmer", label: "Ethereal Shimmer" },
          { value: "spring", label: "Spring Tank" },
        ],
        defaultValue: "hall",
      },
      { key: "decay", label: "Decay", type: "range", min: 0.3, max: 8, step: 0.1, unit: "s", defaultValue: 2.8 },
      { key: "predelay", label: "Pre-Delay", type: "range", min: 0, max: 0.15, step: 0.005, unit: "s", defaultValue: 0.02 },
      { key: "damping", label: "Damping", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.45 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.35 },
    ],
  },
  delay: {
    type: "delay",
    title: "Ping-Pong Delay",
    shortName: "DLY",
    category: "space",
    color: "#a855f7",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      {
        key: "division",
        label: "Sync",
        type: "select",
        options: [
          { value: "1/16", label: "1/16" },
          { value: "1/8", label: "1/8" },
          { value: "3/16", label: "3/16 Dotted" },
          { value: "1/4", label: "1/4" },
          { value: "3/8", label: "3/8 Dotted" },
          { value: "1/2", label: "1/2" },
        ],
        defaultValue: "3/16",
      },
      { key: "feedback", label: "Feedback", type: "range", min: 0, max: 0.88, step: 0.01, defaultValue: 0.42 },
      { key: "tone", label: "Hi-Cut", type: "range", min: 600, max: 14000, step: 50, unit: "Hz", defaultValue: 4200 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.3 },
    ],
  },
  chorus: {
    type: "chorus",
    title: "Juno Chorus",
    shortName: "CHR",
    category: "space",
    color: "#c084fc",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "rate", label: "Rate", type: "range", min: 0.1, max: 6, step: 0.05, unit: "Hz", defaultValue: 0.8 },
      { key: "depth", label: "Depth", type: "range", min: 0.0005, max: 0.012, step: 0.0005, defaultValue: 0.004 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.45 },
    ],
  },
  flanger: {
    type: "flanger",
    title: "Jet Flanger",
    shortName: "FLG",
    category: "space",
    color: "#e879f9",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "rate", label: "Rate", type: "range", min: 0.05, max: 4, step: 0.05, unit: "Hz", defaultValue: 0.35 },
      { key: "depth", label: "Depth", type: "range", min: 0.0005, max: 0.008, step: 0.0002, defaultValue: 0.003 },
      { key: "feedback", label: "Feedback", type: "range", min: 0, max: 0.85, step: 0.01, defaultValue: 0.55 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.45 },
    ],
  },
  phaser: {
    type: "phaser",
    title: "Psychedelic Phaser",
    shortName: "PHS",
    category: "space",
    color: "#d946ef",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "rate", label: "Rate", type: "range", min: 0.05, max: 5, step: 0.05, unit: "Hz", defaultValue: 0.45 },
      { key: "baseFreq", label: "Center", type: "range", min: 200, max: 3000, step: 20, unit: "Hz", defaultValue: 850 },
      { key: "depth", label: "Sweep", type: "range", min: 50, max: 2000, step: 25, unit: "Hz", defaultValue: 600 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
    ],
  },
  filter: {
    type: "filter",
    title: "SVF Filter",
    shortName: "FLT",
    category: "tone",
    color: "#06b6d4",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      {
        key: "mode",
        label: "Type",
        type: "select",
        options: [
          { value: "lowpass", label: "Low-Pass" },
          { value: "highpass", label: "High-Pass" },
          { value: "bandpass", label: "Band-Pass" },
          { value: "notch", label: "Notch" },
        ],
        defaultValue: "lowpass",
      },
      { key: "freq", label: "Cutoff", type: "range", min: 60, max: 18000, step: 10, unit: "Hz", defaultValue: 3200 },
      { key: "q", label: "Resonance", type: "range", min: 0.2, max: 16, step: 0.1, defaultValue: 1.2 },
    ],
  },
  autofilter: {
    type: "autofilter",
    title: "LFO Auto-Filter",
    shortName: "AFL",
    category: "tone",
    color: "#0ea5e9",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      {
        key: "mode",
        label: "Type",
        type: "select",
        options: [
          { value: "lowpass", label: "Low-Pass" },
          { value: "bandpass", label: "Band-Pass" },
          { value: "highpass", label: "High-Pass" },
        ],
        defaultValue: "lowpass",
      },
      { key: "rate", label: "LFO Rate", type: "range", min: 0.05, max: 8, step: 0.05, unit: "Hz", defaultValue: 0.5 },
      { key: "baseFreq", label: "Base Hz", type: "range", min: 120, max: 6000, step: 20, unit: "Hz", defaultValue: 1200 },
      { key: "depth", label: "Depth", type: "range", min: 50, max: 4000, step: 25, unit: "Hz", defaultValue: 900 },
      { key: "q", label: "Resonance", type: "range", min: 0.5, max: 12, step: 0.1, defaultValue: 2.5 },
    ],
  },
  eq3: {
    type: "eq3",
    title: "3-Band EQ",
    shortName: "EQ3",
    category: "tone",
    color: "#14b8a6",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "low", label: "Low 120Hz", type: "range", min: -18, max: 18, step: 0.5, unit: "dB", defaultValue: 0 },
      { key: "mid", label: "Mid 1.2kHz", type: "range", min: -18, max: 18, step: 0.5, unit: "dB", defaultValue: 0 },
      { key: "high", label: "High 6.5kHz", type: "range", min: -18, max: 18, step: 0.5, unit: "dB", defaultValue: 2 },
    ],
  },
  midside: {
    type: "midside",
    title: "Vocal / Mid-Side",
    shortName: "M/S",
    category: "tone",
    color: "#2dd4bf",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "midGain", label: "Center (Vocals)", type: "range", min: 0, max: 2, step: 0.02, defaultValue: 1.2 },
      { key: "sideGain", label: "Sides (Width)", type: "range", min: 0, max: 2, step: 0.02, defaultValue: 0.8 },
      { key: "vocalFocus", label: "Vocal Air HP", type: "range", min: 40, max: 800, step: 10, unit: "Hz", defaultValue: 180 },
    ],
  },
  saturation: {
    type: "saturation",
    title: "Tape / Tube Sat",
    shortName: "SAT",
    category: "character",
    color: "#f97316",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      {
        key: "mode",
        label: "Circuit",
        type: "select",
        options: [
          { value: "tape", label: "Warm Tape" },
          { value: "tube", label: "Triode Tube" },
          { value: "fuzz", label: "Analog Fuzz" },
          { value: "clip", label: "Hard Clip" },
        ],
        defaultValue: "tape",
      },
      { key: "drive", label: "Drive", type: "range", min: 0.05, max: 1, step: 0.01, defaultValue: 0.35 },
      { key: "tone", label: "Tone LP", type: "range", min: 1000, max: 18000, step: 100, unit: "Hz", defaultValue: 9500 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.65 },
    ],
  },
  lofi: {
    type: "lofi",
    title: "Vinyl & Bitcrush",
    shortName: "LOFI",
    category: "character",
    color: "#eab308",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "bits", label: "Bit Depth", type: "range", min: 3, max: 16, step: 1, unit: "bit", defaultValue: 9 },
      { key: "tone", label: "Dust LP", type: "range", min: 800, max: 12000, step: 100, unit: "Hz", defaultValue: 3800 },
      { key: "crackle", label: "Vinyl Noise", type: "range", min: 0, max: 0.5, step: 0.01, defaultValue: 0.14 },
      { key: "wow", label: "Tape Wobble", type: "range", min: 0, max: 0.008, step: 0.0005, defaultValue: 0.0025 },
    ],
  },
  ringmod: {
    type: "ringmod",
    title: "Ring Modulator",
    shortName: "RING",
    category: "character",
    color: "#f43f5e",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "freq", label: "Carrier", type: "range", min: 20, max: 1600, step: 5, unit: "Hz", defaultValue: 220 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.35 },
    ],
  },
  tremolo: {
    type: "tremolo",
    title: "Tremolo / AutoPan",
    shortName: "TRM",
    category: "character",
    color: "#fb923c",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "rate", label: "Rate", type: "range", min: 0.2, max: 16, step: 0.1, unit: "Hz", defaultValue: 4 },
      { key: "depth", label: "Depth", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.55 },
      { key: "stereo", label: "Auto-Pan", type: "toggle", defaultValue: true },
    ],
  },
  compressor: {
    type: "compressor",
    title: "Punch Comp",
    shortName: "CMP",
    category: "dynamics",
    color: "#3b82f6",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "threshold", label: "Threshold", type: "range", min: -50, max: 0, step: 1, unit: "dB", defaultValue: -18 },
      { key: "ratio", label: "Ratio", type: "range", min: 1, max: 20, step: 0.5, unit: ":1", defaultValue: 5 },
      { key: "attack", label: "Attack", type: "range", min: 0.001, max: 0.1, step: 0.001, unit: "s", defaultValue: 0.008 },
      { key: "release", label: "Release", type: "range", min: 0.02, max: 0.6, step: 0.01, unit: "s", defaultValue: 0.15 },
      { key: "makeup", label: "Makeup", type: "range", min: 0.5, max: 2.5, step: 0.05, unit: "x", defaultValue: 1.25 },
    ],
  },
  autotune: {
    type: "autotune",
    title: "Auto-Tune (Live)",
    shortName: "TUNE",
    category: "tone",
    color: "#facc15",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      {
        key: "mode",
        label: "Target Mode",
        type: "select",
        options: [
          { value: "scale", label: "Key + Scale" },
          { value: "chromatic", label: "Chromatic" },
        ],
        defaultValue: AUTOTUNE_DEFAULT_PARAMS.mode,
      },
      {
        key: "key",
        label: "Key (C = 0)",
        type: "range",
        min: 0,
        max: 11,
        step: 1,
        defaultValue: AUTOTUNE_DEFAULT_PARAMS.key,
      },
      {
        key: "scale",
        label: "Scale",
        type: "select",
        options: (Object.keys(SCALE_LABELS) as ScaleId[]).map((id) => ({
          value: id,
          label: SCALE_LABELS[id],
        })),
        defaultValue: AUTOTUNE_DEFAULT_PARAMS.scale,
      },
      {
        key: "retuneMs",
        label: "Retune Speed",
        type: "range",
        min: AUTOTUNE_RANGES.retuneMs.min,
        max: AUTOTUNE_RANGES.retuneMs.max,
        step: AUTOTUNE_RANGES.retuneMs.step,
        unit: "ms",
        defaultValue: AUTOTUNE_DEFAULT_PARAMS.retuneMs,
      },
      {
        key: "transitionMs",
        label: "Note Transition",
        type: "range",
        min: AUTOTUNE_RANGES.transitionMs.min,
        max: AUTOTUNE_RANGES.transitionMs.max,
        step: AUTOTUNE_RANGES.transitionMs.step,
        unit: "ms",
        defaultValue: AUTOTUNE_DEFAULT_PARAMS.transitionMs,
      },
      {
        key: "humanize",
        label: "Humanize",
        type: "range",
        min: AUTOTUNE_RANGES.humanize.min,
        max: AUTOTUNE_RANGES.humanize.max,
        step: AUTOTUNE_RANGES.humanize.step,
        defaultValue: AUTOTUNE_DEFAULT_PARAMS.humanize,
      },
      {
        key: "vibrato",
        label: "Vibrato Preserve",
        type: "range",
        min: AUTOTUNE_RANGES.vibrato.min,
        max: AUTOTUNE_RANGES.vibrato.max,
        step: AUTOTUNE_RANGES.vibrato.step,
        defaultValue: AUTOTUNE_DEFAULT_PARAMS.vibrato,
      },
      {
        key: "rangeSemitones",
        label: "Correction Range",
        type: "range",
        min: AUTOTUNE_RANGES.rangeSemitones.min,
        max: AUTOTUNE_RANGES.rangeSemitones.max,
        step: AUTOTUNE_RANGES.rangeSemitones.step,
        unit: "st",
        defaultValue: AUTOTUNE_DEFAULT_PARAMS.rangeSemitones,
      },
      {
        key: "transposeSemitones",
        label: "Transpose",
        type: "range",
        min: AUTOTUNE_RANGES.transposeSemitones.min,
        max: AUTOTUNE_RANGES.transposeSemitones.max,
        step: AUTOTUNE_RANGES.transposeSemitones.step,
        unit: "st",
        defaultValue: AUTOTUNE_DEFAULT_PARAMS.transposeSemitones,
      },
      {
        key: "tracking",
        label: "Tracking",
        type: "range",
        min: AUTOTUNE_RANGES.tracking.min,
        max: AUTOTUNE_RANGES.tracking.max,
        step: AUTOTUNE_RANGES.tracking.step,
        defaultValue: AUTOTUNE_DEFAULT_PARAMS.tracking,
      },
      {
        key: "mix",
        label: "Wet Mix",
        type: "range",
        min: AUTOTUNE_RANGES.mix.min,
        max: AUTOTUNE_RANGES.mix.max,
        step: AUTOTUNE_RANGES.mix.step,
        defaultValue: AUTOTUNE_DEFAULT_PARAMS.mix,
      },
    ],
  },
  sidechain: {
    type: "sidechain",
    title: "Sidechain Pump",
    shortName: "PUMP",
    category: "dynamics",
    color: "#6366f1",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      {
        key: "division",
        label: "Rate",
        type: "select",
        options: [
          { value: "1/4", label: "1/4 Beat" },
          { value: "1/2", label: "1/2 Beat" },
          { value: "1/8", label: "1/8 Beat" },
        ],
        defaultValue: "1/4",
      },
      { key: "depth", label: "Duck Depth", type: "range", min: 0, max: 0.95, step: 0.01, defaultValue: 0.65 },
    ],
  },
  dyneq: {
    type: "dyneq",
    title: "Dynamic EQ",
    shortName: "DEQ",
    category: "dynamics",
    color: "#22d3ee",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "lowFreq", label: "Low Hz", type: "range", min: 20, max: 800, step: 5, unit: "Hz", defaultValue: 120 },
      { key: "lowThresh", label: "Low Threshold", type: "range", min: -60, max: 0, step: 0.5, unit: "dB", defaultValue: -30 },
      { key: "lowRatio", label: "Low Ratio", type: "range", min: 1, max: 12, step: 0.5, unit: ":1", defaultValue: 2 },
      { key: "lowRange", label: "Low Range", type: "range", min: 0, max: 18, step: 0.5, unit: "dB", defaultValue: 6 },
      { key: "lowQ", label: "Low Q", type: "range", min: 0.3, max: 6, step: 0.1, defaultValue: 1 },
      { key: "lowOn", label: "Low Band", type: "toggle", defaultValue: true },
      { key: "midFreq", label: "Mid Hz", type: "range", min: 200, max: 6000, step: 10, unit: "Hz", defaultValue: 1000 },
      { key: "midThresh", label: "Mid Threshold", type: "range", min: -60, max: 0, step: 0.5, unit: "dB", defaultValue: -30 },
      { key: "midRatio", label: "Mid Ratio", type: "range", min: 1, max: 12, step: 0.5, unit: ":1", defaultValue: 2 },
      { key: "midRange", label: "Mid Range", type: "range", min: 0, max: 18, step: 0.5, unit: "dB", defaultValue: 6 },
      { key: "midQ", label: "Mid Q", type: "range", min: 0.3, max: 6, step: 0.1, defaultValue: 1 },
      { key: "midOn", label: "Mid Band", type: "toggle", defaultValue: true },
      { key: "highFreq", label: "High Hz", type: "range", min: 2000, max: 16000, step: 50, unit: "Hz", defaultValue: 6000 },
      { key: "highThresh", label: "High Threshold", type: "range", min: -60, max: 0, step: 0.5, unit: "dB", defaultValue: -30 },
      { key: "highRatio", label: "High Ratio", type: "range", min: 1, max: 12, step: 0.5, unit: ":1", defaultValue: 2 },
      { key: "highRange", label: "High Range", type: "range", min: 0, max: 18, step: 0.5, unit: "dB", defaultValue: 6 },
      { key: "highQ", label: "High Q", type: "range", min: 0.3, max: 6, step: 0.1, defaultValue: 1 },
      { key: "highOn", label: "High Band", type: "toggle", defaultValue: true },
      { key: "attack", label: "Attack", type: "range", min: 0.0002, max: 0.2, step: 0.0002, unit: "s", defaultValue: 0.01 },
      { key: "release", label: "Release", type: "range", min: 0.005, max: 1, step: 0.005, unit: "s", defaultValue: 0.12 },
    ],
  },
  multiband: {
    type: "multiband",
    title: "Multiband Comp",
    shortName: "MBC",
    category: "dynamics",
    color: "#60a5fa",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "split1", label: "Low/Mid Split", type: "range", min: 30, max: 800, step: 5, unit: "Hz", defaultValue: 120 },
      { key: "split2", label: "Mid/High Split", type: "range", min: 600, max: 8000, step: 50, unit: "Hz", defaultValue: 2500 },
      { key: "lowThresh", label: "Low Threshold", type: "range", min: -60, max: 0, step: 0.5, unit: "dB", defaultValue: -20 },
      { key: "lowRatio", label: "Low Ratio", type: "range", min: 1, max: 20, step: 0.5, unit: ":1", defaultValue: 3 },
      { key: "lowAttack", label: "Low Attack", type: "range", min: 0.0002, max: 0.2, step: 0.0002, unit: "s", defaultValue: 0.01 },
      { key: "lowRelease", label: "Low Release", type: "range", min: 0.01, max: 1.5, step: 0.01, unit: "s", defaultValue: 0.15 },
      { key: "lowMakeup", label: "Low Makeup", type: "range", min: -12, max: 12, step: 0.5, unit: "dB", defaultValue: 0 },
      { key: "midThresh", label: "Mid Threshold", type: "range", min: -60, max: 0, step: 0.5, unit: "dB", defaultValue: -22 },
      { key: "midRatio", label: "Mid Ratio", type: "range", min: 1, max: 20, step: 0.5, unit: ":1", defaultValue: 3 },
      { key: "midAttack", label: "Mid Attack", type: "range", min: 0.0002, max: 0.2, step: 0.0002, unit: "s", defaultValue: 0.005 },
      { key: "midRelease", label: "Mid Release", type: "range", min: 0.01, max: 1.5, step: 0.01, unit: "s", defaultValue: 0.12 },
      { key: "midMakeup", label: "Mid Makeup", type: "range", min: -12, max: 12, step: 0.5, unit: "dB", defaultValue: 0 },
      { key: "highThresh", label: "High Threshold", type: "range", min: -60, max: 0, step: 0.5, unit: "dB", defaultValue: -24 },
      { key: "highRatio", label: "High Ratio", type: "range", min: 1, max: 20, step: 0.5, unit: ":1", defaultValue: 2.5 },
      { key: "highAttack", label: "High Attack", type: "range", min: 0.0002, max: 0.2, step: 0.0002, unit: "s", defaultValue: 0.003 },
      { key: "highRelease", label: "High Release", type: "range", min: 0.01, max: 1.5, step: 0.01, unit: "s", defaultValue: 0.1 },
      { key: "highMakeup", label: "High Makeup", type: "range", min: -12, max: 12, step: 0.5, unit: "dB", defaultValue: 0 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 1 },
    ],
  },
  transient: {
    type: "transient",
    title: "Transient Shaper",
    shortName: "TRN",
    category: "dynamics",
    color: "#f472b6",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "attackGain", label: "Attack", type: "range", min: -1, max: 2, step: 0.05, defaultValue: 0.4 },
      { key: "sustainGain", label: "Sustain", type: "range", min: -1, max: 2, step: 0.05, defaultValue: 0 },
      { key: "sensitivity", label: "Sensitivity", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
      { key: "fastMs", label: "Fast", type: "range", min: 0.2, max: 30, step: 0.1, unit: "ms", defaultValue: 2 },
      { key: "slowMs", label: "Slow", type: "range", min: 10, max: 300, step: 1, unit: "ms", defaultValue: 60 },
      { key: "outputGain", label: "Output", type: "range", min: -12, max: 12, step: 0.5, unit: "dB", defaultValue: 0 },
    ],
  },
  deesser: {
    type: "deesser",
    title: "De-Esser",
    shortName: "DS",
    category: "dynamics",
    color: "#a78bfa",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "freq", label: "Sibilance Hz", type: "range", min: 2000, max: 16000, step: 50, unit: "Hz", defaultValue: 6500 },
      { key: "q", label: "Band Q", type: "range", min: 0.3, max: 6, step: 0.1, defaultValue: 1.2 },
      { key: "threshold", label: "Threshold", type: "range", min: -60, max: 0, step: 0.5, unit: "dB", defaultValue: -28 },
      { key: "ratio", label: "Ratio", type: "range", min: 1, max: 12, step: 0.5, unit: ":1", defaultValue: 4 },
      { key: "attack", label: "Attack", type: "range", min: 0.0002, max: 0.05, step: 0.0002, unit: "s", defaultValue: 0.001 },
      { key: "release", label: "Release", type: "range", min: 0.005, max: 0.5, step: 0.005, unit: "s", defaultValue: 0.05 },
      { key: "range", label: "Max Reduction", type: "range", min: 0, max: 24, step: 0.5, unit: "dB", defaultValue: 8 },
      {
        key: "mode",
        label: "Mode",
        type: "select",
        options: [
          { value: "split", label: "Split (band only)" },
          { value: "full", label: "Broadband" },
        ],
        defaultValue: "split",
      },
    ],
  },
  gate: {
    type: "gate",
    title: "Gate / Expander",
    shortName: "GATE",
    category: "dynamics",
    color: "#34d399",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "threshold", label: "Threshold", type: "range", min: -90, max: 0, step: 0.5, unit: "dB", defaultValue: -45 },
      { key: "range", label: "Range", type: "range", min: 0, max: 90, step: 1, unit: "dB", defaultValue: 60 },
      { key: "attack", label: "Attack", type: "range", min: 0.0001, max: 0.1, step: 0.0002, unit: "s", defaultValue: 0.002 },
      { key: "hold", label: "Hold", type: "range", min: 0, max: 0.5, step: 0.005, unit: "s", defaultValue: 0.05 },
      { key: "release", label: "Release", type: "range", min: 0.005, max: 2, step: 0.005, unit: "s", defaultValue: 0.12 },
      { key: "hysteresis", label: "Hysteresis", type: "range", min: 0, max: 18, step: 0.5, unit: "dB", defaultValue: 3 },
      { key: "ratio", label: "Expander Ratio", type: "range", min: 1, max: 20, step: 0.5, unit: ":1", defaultValue: 2 },
      { key: "hpf", label: "Sidechain HPF", type: "range", min: 20, max: 500, step: 5, unit: "Hz", defaultValue: 80 },
      {
        key: "mode",
        label: "Mode",
        type: "select",
        options: [
          { value: "gate", label: "Gate" },
          { value: "expander", label: "Downward Expander" },
        ],
        defaultValue: "gate",
      },
    ],
  },
  limiter: {
    type: "limiter",
    title: "True-Peak Limiter",
    shortName: "LIM",
    category: "dynamics",
    color: "#f59e0b",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "ceiling", label: "Ceiling", type: "range", min: -24, max: 0, step: 0.1, unit: "dBTP", defaultValue: -1 },
      { key: "release", label: "Release", type: "range", min: 0.005, max: 2, step: 0.005, unit: "s", defaultValue: 0.08 },
      { key: "lookahead", label: "Lookahead", type: "range", min: 0.5, max: 20, step: 0.5, unit: "ms", defaultValue: 4 },
      { key: "inputGain", label: "Input Gain", type: "range", min: -24, max: 24, step: 0.5, unit: "dB", defaultValue: 0 },
      { key: "stereoLink", label: "Stereo Link", type: "toggle", defaultValue: true },
    ],
  },
  mastering: {
    type: "mastering",
    title: "Mastering Chain",
    shortName: "MST",
    category: "dynamics",
    color: "#e11d48",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "inputGain", label: "Input Trim", type: "range", min: -24, max: 24, step: 0.5, unit: "dB", defaultValue: 0 },
      { key: "lowShelf", label: "Low Shelf", type: "range", min: -12, max: 12, step: 0.5, unit: "dB", defaultValue: 0 },
      { key: "highShelf", label: "High Shelf", type: "range", min: -12, max: 12, step: 0.5, unit: "dB", defaultValue: 0 },
      { key: "glueThreshold", label: "Glue Threshold", type: "range", min: -60, max: 0, step: 0.5, unit: "dB", defaultValue: -20 },
      { key: "glueRatio", label: "Glue Ratio", type: "range", min: 1, max: 20, step: 0.5, unit: ":1", defaultValue: 2 },
      { key: "glueAttack", label: "Glue Attack", type: "range", min: 0.0002, max: 0.2, step: 0.0002, unit: "s", defaultValue: 0.01 },
      { key: "glueRelease", label: "Glue Release", type: "range", min: 0.01, max: 1.5, step: 0.01, unit: "s", defaultValue: 0.2 },
      { key: "makeup", label: "Glue Makeup", type: "range", min: -12, max: 18, step: 0.5, unit: "dB", defaultValue: 2 },
      { key: "width", label: "Stereo Width", type: "range", min: 0, max: 2, step: 0.01, defaultValue: 1 },
      { key: "ceiling", label: "Ceiling", type: "range", min: -12, max: 0, step: 0.1, unit: "dBTP", defaultValue: -1 },
      { key: "limiterRelease", label: "Limiter Release", type: "range", min: 0.005, max: 2, step: 0.005, unit: "s", defaultValue: 0.1 },
      { key: "lookahead", label: "Lookahead", type: "range", min: 0.5, max: 20, step: 0.5, unit: "ms", defaultValue: 4 },
    ],
  },
  convolution: {
    type: "convolution",
    title: "IR Convolution",
    shortName: "IR",
    category: "space",
    color: "#7c3aed",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      {
        key: "space",
        label: "Impulse",
        type: "select",
        options: [
          { value: "royal-ballroom", label: "Royal Ballroom (Hall)" },
          { value: "pantheon-cathedral", label: "Pantheon (Cathedral)" },
          { value: "conner-plate", label: "Vintage Plate" },
          { value: "hg-spring-tank", label: "HG Spring Tank" },
        ],
        defaultValue: "royal-ballroom",
      },
      { key: "length", label: "IR Length", type: "range", min: 0.25, max: 1, step: 0.05, defaultValue: 1 },
      { key: "predelay", label: "Pre-Delay", type: "range", min: 0, max: 0.15, step: 0.005, unit: "s", defaultValue: 0.015 },
      { key: "damping", label: "Damping", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.35 },
      { key: "lowcut", label: "Low Cut", type: "range", min: 20, max: 400, step: 10, unit: "Hz", defaultValue: 60 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.3 },
      { key: "gain", label: "Return Gain", type: "range", min: 0, max: 2, step: 0.01, unit: "x", defaultValue: 1 },
    ],
  },
  tape: {
    type: "tape",
    title: "Tape Machine",
    shortName: "TAPE",
    category: "character",
    color: "#f59e0b",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "drive", label: "Drive", type: "range", min: 0.05, max: 1, step: 0.01, defaultValue: 0.4 },
      { key: "tone", label: "HF Loss", type: "range", min: 2000, max: 18000, step: 100, unit: "Hz", defaultValue: 9000, scale: "log" },
      { key: "headBump", label: "Head Bump", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.35 },
      { key: "wow", label: "Wow", type: "range", min: 0, max: 0.006, step: 0.0002, unit: "s", defaultValue: 0.0012 },
      { key: "flutter", label: "Flutter", type: "range", min: 0, max: 0.003, step: 0.0001, unit: "s", defaultValue: 0.0006 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.7 },
    ],
  },
  console: {
    type: "console",
    title: "Console Preamp",
    shortName: "CONS",
    category: "character",
    color: "#f43f5e",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "drive", label: "Drive", type: "range", min: 0.05, max: 1, step: 0.01, defaultValue: 0.35 },
      { key: "transformer", label: "Transformer", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.4 },
      { key: "air", label: "Air", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.3 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.65 },
    ],
  },
  amp: {
    type: "amp",
    title: "Amp Simulator",
    shortName: "AMP",
    category: "character",
    color: "#dc2626",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      {
        key: "cab",
        label: "Cabinet",
        type: "select",
        options: [
          { value: "jester-4x12-v30", label: "4x12 Vintage 30 (IR)" },
          { value: "direct", label: "Direct / No Cab" },
        ],
        defaultValue: "jester-4x12-v30",
      },
      { key: "gain", label: "Input Gain", type: "range", min: 0.2, max: 8, step: 0.1, unit: "x", defaultValue: 2.2 },
      { key: "bass", label: "Bass", type: "range", min: -12, max: 12, step: 0.5, unit: "dB", defaultValue: 2 },
      { key: "mid", label: "Mid", type: "range", min: -12, max: 12, step: 0.5, unit: "dB", defaultValue: -1 },
      { key: "treble", label: "Treble", type: "range", min: -12, max: 12, step: 0.5, unit: "dB", defaultValue: 3.5 },
      { key: "presence", label: "Presence", type: "range", min: -12, max: 12, step: 0.5, unit: "dB", defaultValue: 4 },
      { key: "master", label: "Master", type: "range", min: 0, max: 1.5, step: 0.01, unit: "x", defaultValue: 0.8 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 1 },
    ],
  },
  bitcrusher: {
    type: "bitcrusher",
    title: "Bitcrusher",
    shortName: "CRSH",
    category: "character",
    color: "#eab308",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "bits", label: "Bit Depth", type: "range", min: 2, max: 16, step: 1, unit: "bit", defaultValue: 9 },
      { key: "downsample", label: "Sample Divide", type: "range", min: 1, max: 64, step: 1, unit: "x", defaultValue: 4 },
      { key: "dither", label: "Dither", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.75 },
    ],
  },
  vocoder: {
    type: "vocoder",
    title: "Channel Vocoder",
    shortName: "VOC",
    category: "creative",
    color: "#22d3ee",
    inputs: 2,
    outputs: 1,
    deletable: true,
    params: [
      {
        key: "bands",
        label: "Bands",
        type: "select",
        options: [
          { value: "8", label: "8 bands" },
          { value: "12", label: "12 bands" },
          { value: "16", label: "16 bands" },
          { value: "24", label: "24 bands" },
        ],
        defaultValue: "16",
      },
      { key: "shift", label: "Formant Shift", type: "range", min: -12, max: 12, step: 0.5, unit: "st", defaultValue: 0 },
      { key: "attack", label: "Attack", type: "range", min: 0.0005, max: 0.05, step: 0.0005, unit: "s", defaultValue: 0.005 },
      { key: "release", label: "Release", type: "range", min: 0.01, max: 0.5, step: 0.005, unit: "s", defaultValue: 0.08 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.9 },
    ],
  },
  pitchcorrect: {
    type: "pitchcorrect",
    title: "Pitch Correction",
    shortName: "TUNE",
    category: "creative",
    color: "#a3e635",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      {
        key: "key",
        label: "Key",
        type: "select",
        options: [
          { value: "0", label: "C" },
          { value: "1", label: "C# / Db" },
          { value: "2", label: "D" },
          { value: "3", label: "D# / Eb" },
          { value: "4", label: "E" },
          { value: "5", label: "F" },
          { value: "6", label: "F# / Gb" },
          { value: "7", label: "G" },
          { value: "8", label: "G# / Ab" },
          { value: "9", label: "A" },
          { value: "10", label: "A# / Bb" },
          { value: "11", label: "B" },
        ],
        defaultValue: "0",
      },
      {
        key: "scale",
        label: "Scale",
        type: "select",
        options: [
          { value: "major", label: "Major" },
          { value: "minor", label: "Natural Minor" },
          { value: "chromatic", label: "Chromatic (no snap)" },
        ],
        defaultValue: "major",
      },
      { key: "strength", label: "Strength", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.8 },
      { key: "speed", label: "Speed", type: "range", min: 0.01, max: 1, step: 0.01, defaultValue: 0.4 },
      { key: "tolerance", label: "Tolerance", type: "range", min: 0, max: 100, step: 1, unit: "¢", defaultValue: 10 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 1 },
    ],
  },
  granular: {
    type: "granular",
    title: "Granular Cloud",
    shortName: "GRAN",
    category: "creative",
    color: "#818cf8",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      { key: "position", label: "Position", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.75 },
      { key: "size", label: "Grain Size", type: "range", min: 0.01, max: 0.25, step: 0.005, unit: "s", defaultValue: 0.08 },
      { key: "density", label: "Density", type: "range", min: 1, max: 80, step: 1, unit: "/s", defaultValue: 18 },
      { key: "pitch", label: "Pitch", type: "range", min: -24, max: 24, step: 1, unit: "st", defaultValue: 0 },
      { key: "spray", label: "Spray", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.15 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.7 },
    ],
  },
  spectral: {
    type: "spectral",
    title: "Spectral Freeze",
    shortName: "SPEC",
    category: "creative",
    color: "#c084fc",
    inputs: 1,
    outputs: 1,
    deletable: true,
    params: [
      {
        key: "mode",
        label: "Mode",
        type: "select",
        options: [
          { value: "freeze", label: "Freeze" },
          { value: "smear", label: "Smear" },
          { value: "robot", label: "Robot Phase" },
          { value: "shift", label: "Spectral Shift" },
        ],
        defaultValue: "smear",
      },
      {
        key: "fftSize",
        label: "FFT Size",
        type: "select",
        options: [
          { value: "512", label: "512 (fast)" },
          { value: "1024", label: "1024 (balanced)" },
          { value: "2048", label: "2048 (smooth)" },
        ],
        defaultValue: "1024",
      },
      { key: "freeze", label: "Freeze", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
      { key: "smear", label: "Smear", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.5 },
      { key: "shift", label: "Shift", type: "range", min: -24, max: 24, step: 1, unit: "st", defaultValue: 0 },
      { key: "mix", label: "Wet Mix", type: "range", min: 0, max: 1, step: 0.01, defaultValue: 0.7 },
    ],
  },
};

export function createDefaultParams(type: NodeType): Record<string, number | string | boolean> {
  const params: Record<string, number | string | boolean> = {};
  for (const spec of NODE_DEFINITIONS[type].params) {
    params[spec.key] = spec.defaultValue;
  }
  return params;
}

export interface NodePresetDef {
  id: string;
  name: string;
  params: Record<string, number | string | boolean>;
}

/**
 * Factory presets per node, shown in the inspector. Applying a preset writes
 * real parameter values into the live graph (no preview-only state).
 */
export const NODE_PRESETS: Partial<Record<NodeType, NodePresetDef[]>> = {
  convolution: [
    { id: "hall", name: "Royal Hall", params: { space: "royal-ballroom", length: 1, predelay: 0.015, damping: 0.35, lowcut: 60, mix: 0.3, gain: 1 } },
    { id: "cathedral", name: "Cathedral Wash", params: { space: "pantheon-cathedral", length: 1, predelay: 0.04, damping: 0.6, lowcut: 45, mix: 0.45, gain: 1.05 } },
    { id: "plate", name: "Vocal Plate", params: { space: "conner-plate", length: 0.8, predelay: 0.01, damping: 0.2, lowcut: 180, mix: 0.28, gain: 0.9 } },
    { id: "spring", name: "Spring Tank", params: { space: "hg-spring-tank", length: 0.75, predelay: 0.005, damping: 0.45, lowcut: 120, mix: 0.35, gain: 0.95 } },
  ],
  tape: [
    { id: "warm", name: "Warm Tape", params: { drive: 0.4, tone: 9000, headBump: 0.35, wow: 0.0012, flutter: 0.0006, mix: 0.7 } },
    { id: "hot", name: "Hot Tape", params: { drive: 0.72, tone: 7000, headBump: 0.5, wow: 0.002, flutter: 0.0012, mix: 0.85 } },
    { id: "subtle", name: "Master Glue", params: { drive: 0.18, tone: 14000, headBump: 0.2, wow: 0.0004, flutter: 0.0002, mix: 0.45 } },
  ],
  console: [
    { id: "neve", name: "Iron Console", params: { drive: 0.3, transformer: 0.6, air: 0.25, mix: 0.6 } },
    { id: "driven", name: "Driven Desk", params: { drive: 0.7, transformer: 0.4, air: 0.4, mix: 0.8 } },
  ],
  amp: [
    { id: "clean", name: "Clean Edge", params: { cab: "jester-4x12-v30", gain: 1.4, bass: 2, mid: 1, treble: 2, presence: 2, master: 0.9, mix: 1 } },
    { id: "crunch", name: "Crunch", params: { cab: "jester-4x12-v30", gain: 2.6, bass: 2, mid: -1, treble: 4, presence: 4, master: 0.8, mix: 1 } },
    { id: "heavy", name: "High Gain", params: { cab: "jester-4x12-v30", gain: 5.5, bass: 3, mid: -4, treble: 5, presence: 5, master: 0.62, mix: 1 } },
  ],
  bitcrusher: [
    { id: "8bit", name: "8-bit Crush", params: { bits: 8, downsample: 4, dither: 0, mix: 0.85 } },
    { id: "telephone", name: "Telephone", params: { bits: 6, downsample: 18, dither: 0.1, mix: 0.7 } },
    { id: "subtle", name: "Digital Dust", params: { bits: 11, downsample: 2, dither: 0.25, mix: 0.35 } },
  ],
  vocoder: [
    { id: "classic", name: "Classic Robot", params: { bands: "16", shift: 0, attack: 0.005, release: 0.08, mix: 1 } },
    { id: "whisper", name: "Whisper", params: { bands: "24", shift: 3, attack: 0.001, release: 0.02, mix: 0.9 } },
    { id: "deep", name: "Deep Machine", params: { bands: "12", shift: -5, attack: 0.01, release: 0.16, mix: 1 } },
  ],
  pitchcorrect: [
    { id: "tight", name: "Tight Pop", params: { key: "0", scale: "major", strength: 1, speed: 0.9, tolerance: 2, mix: 1 } },
    { id: "natural", name: "Natural Fix", params: { key: "0", scale: "major", strength: 0.6, speed: 0.25, tolerance: 18, mix: 0.9 } },
    { id: "hard", name: "Hard Tune", params: { key: "0", scale: "chromatic", strength: 1, speed: 1, tolerance: 0, mix: 1 } },
  ],
  granular: [
    { id: "cloud", name: "Soft Cloud", params: { position: 0.8, size: 0.12, density: 26, pitch: 0, spray: 0.22, mix: 0.55 } },
    { id: "shimmer", name: "Octave Shimmer", params: { position: 0.7, size: 0.09, density: 22, pitch: 12, spray: 0.3, mix: 0.45 } },
    { id: "stutter", name: "Stutter Freeze", params: { position: 0.35, size: 0.03, density: 52, pitch: 0, spray: 0.05, mix: 0.8 } },
  ],
  spectral: [
    { id: "freeze", name: "Frozen Pad", params: { mode: "freeze", fftSize: "2048", freeze: 0.85, smear: 0.4, shift: 0, mix: 0.65 } },
    { id: "robot", name: "Robot Voice", params: { mode: "robot", fftSize: "1024", freeze: 0, smear: 0, shift: 0, mix: 0.9 } },
    { id: "shift", name: "Octave Ghost", params: { mode: "shift", fftSize: "2048", freeze: 0, smear: 0.2, shift: 12, mix: 0.4 } },
  ],
};

export interface FxPreset {
  id: string;
  name: string;
  vibe: string;
  graph: FxGraphState;
}

export const FX_PRESETS: FxPreset[] = [
  {
    id: "stadium_soul",
    name: "Stadium Soul (Graduation)",
    vibe: "Parallel NY Punch + Vocal Air + Juno Chorus + Stadium Hall + 1/4 Bounce",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Sampler In", x: 30, y: 165, bypassed: false, params: {} },
        { id: "ms1", type: "midside", label: "Vocal Focus", x: 215, y: 70, bypassed: false, params: { midGain: 1.32, sideGain: 0.88, vocalFocus: 150 } },
        { id: "eq1", type: "eq3", label: "Stadium Air", x: 410, y: 70, bypassed: false, params: { low: -3, mid: 1.5, high: 5.5 } },
        { id: "chr1", type: "chorus", label: "Juno-106", x: 605, y: 70, bypassed: false, params: { rate: 0.72, depth: 0.0045, mix: 0.42 } },
        { id: "sat1", type: "saturation", label: "Tube Preamp", x: 260, y: 250, bypassed: false, params: { mode: "tube", drive: 0.34, tone: 8500, mix: 0.65 } },
        { id: "cmp1", type: "compressor", label: "NY Smash Comp", x: 510, y: 250, bypassed: false, params: { threshold: -24, ratio: 8, attack: 0.005, release: 0.12, makeup: 1.45 } },
        { id: "mrg1", type: "mixer", label: "Parallel Bus", x: 805, y: 155, bypassed: false, params: { balance: 0.38, gain: 0.95 } },
        { id: "rev1", type: "reverb", label: "Stadium Hall", x: 995, y: 155, bypassed: false, params: { space: "hall", decay: 2.7, predelay: 0.025, damping: 0.32, mix: 0.28 } },
        { id: "sc1", type: "sidechain", label: "1/4 Bounce", x: 1185, y: 155, bypassed: false, params: { division: "1/4", depth: 0.26 } },
        { id: "vis1", type: "meter", label: "Spectrum", x: 1375, y: 145, bypassed: false, params: { mode: "fft" } },
        { id: "out", type: "output", label: "Master Out", x: 1565, y: 165, bypassed: false, params: { volume: 0.9, limiter: true } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "ms1", toPort: 0 },
        { id: "c2", fromNodeId: "ms1", fromPort: 0, toNodeId: "eq1", toPort: 0 },
        { id: "c3", fromNodeId: "eq1", fromPort: 0, toNodeId: "chr1", toPort: 0 },
        { id: "c4", fromNodeId: "chr1", fromPort: 0, toNodeId: "mrg1", toPort: 0 },
        { id: "c5", fromNodeId: "in", fromPort: 0, toNodeId: "sat1", toPort: 0 },
        { id: "c6", fromNodeId: "sat1", fromPort: 0, toNodeId: "cmp1", toPort: 0 },
        { id: "c7", fromNodeId: "cmp1", fromPort: 0, toNodeId: "mrg1", toPort: 1 },
        { id: "c8", fromNodeId: "mrg1", fromPort: 0, toNodeId: "rev1", toPort: 0 },
        { id: "c9", fromNodeId: "rev1", fromPort: 0, toNodeId: "sc1", toPort: 0 },
        { id: "c10", fromNodeId: "sc1", fromPort: 0, toNodeId: "vis1", toPort: 0 },
        { id: "c11", fromNodeId: "vis1", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
  {
    id: "midnight_haze",
    name: "Midnight Haze (Don Toliver)",
    vibe: "Hazy LP + Mike Dean Tape + Parallel 3/16 Ping-Pong & Dark Cave + Trap Pump",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Sampler In", x: 30, y: 165, bypassed: false, params: {} },
        { id: "flt1", type: "filter", label: "Hazy LP", x: 210, y: 155, bypassed: false, params: { mode: "lowpass", freq: 2150, q: 1.6 } },
        { id: "sat1", type: "saturation", label: "Mike Dean Tape", x: 400, y: 155, bypassed: false, params: { mode: "tape", drive: 0.45, tone: 6800, mix: 0.72 } },
        { id: "dly1", type: "delay", label: "3/16 Ping-Pong", x: 605, y: 60, bypassed: false, params: { division: "3/16", feedback: 0.5, tone: 2700, mix: 0.55 } },
        { id: "rev1", type: "reverb", label: "Midnight Cave", x: 605, y: 250, bypassed: false, params: { space: "dark", decay: 5.2, predelay: 0.03, damping: 0.75, mix: 0.65 } },
        { id: "mrg1", type: "mixer", label: "Space Merge", x: 820, y: 155, bypassed: false, params: { balance: 0.54, gain: 1.05 } },
        { id: "sc1", type: "sidechain", label: "Half-Time Pump", x: 1010, y: 155, bypassed: false, params: { division: "1/2", depth: 0.34 } },
        { id: "vis1", type: "meter", label: "Scope", x: 1200, y: 145, bypassed: false, params: { mode: "wave" } },
        { id: "out", type: "output", label: "Master Out", x: 1390, y: 165, bypassed: false, params: { volume: 0.9, limiter: true } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "flt1", toPort: 0 },
        { id: "c2", fromNodeId: "flt1", fromPort: 0, toNodeId: "sat1", toPort: 0 },
        { id: "c3", fromNodeId: "sat1", fromPort: 0, toNodeId: "dly1", toPort: 0 },
        { id: "c4", fromNodeId: "sat1", fromPort: 0, toNodeId: "rev1", toPort: 0 },
        { id: "c5", fromNodeId: "dly1", fromPort: 0, toNodeId: "mrg1", toPort: 0 },
        { id: "c6", fromNodeId: "rev1", fromPort: 0, toNodeId: "mrg1", toPort: 1 },
        { id: "c7", fromNodeId: "mrg1", fromPort: 0, toNodeId: "sc1", toPort: 0 },
        { id: "c8", fromNodeId: "sc1", fromPort: 0, toNodeId: "vis1", toPort: 0 },
        { id: "c9", fromNodeId: "vis1", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
  {
    id: "ethereal_halo",
    name: "Ethereal Vocal Halo",
    vibe: "Center Vocal Isolation + Parallel Angel Shimmer & Silk Auto-Pan Delay",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Sampler In", x: 30, y: 165, bypassed: false, params: {} },
        { id: "ms1", type: "midside", label: "Center Vocal", x: 220, y: 155, bypassed: false, params: { midGain: 1.45, sideGain: 0.35, vocalFocus: 220 } },
        { id: "rev1", type: "reverb", label: "Angel Shimmer", x: 435, y: 65, bypassed: false, params: { space: "shimmer", decay: 4.6, predelay: 0.025, damping: 0.25, mix: 0.58 } },
        { id: "trm1", type: "tremolo", label: "Silk Auto-Pan", x: 425, y: 245, bypassed: false, params: { rate: 1.2, depth: 0.42, stereo: true } },
        { id: "dly1", type: "delay", label: "Air 3/16", x: 625, y: 245, bypassed: false, params: { division: "3/16", feedback: 0.42, tone: 6200, mix: 0.45 } },
        { id: "mrg1", type: "mixer", label: "Halo Merge", x: 830, y: 155, bypassed: false, params: { balance: 0.45, gain: 1.0 } },
        { id: "eq1", type: "eq3", label: "Vocal Air", x: 1020, y: 155, bypassed: false, params: { low: -4, mid: 1.5, high: 4 } },
        { id: "out", type: "output", label: "Master Out", x: 1215, y: 165, bypassed: false, params: { volume: 0.9, limiter: true } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "ms1", toPort: 0 },
        { id: "c2", fromNodeId: "ms1", fromPort: 0, toNodeId: "rev1", toPort: 0 },
        { id: "c3", fromNodeId: "ms1", fromPort: 0, toNodeId: "trm1", toPort: 0 },
        { id: "c4", fromNodeId: "trm1", fromPort: 0, toNodeId: "dly1", toPort: 0 },
        { id: "c5", fromNodeId: "rev1", fromPort: 0, toNodeId: "mrg1", toPort: 0 },
        { id: "c6", fromNodeId: "dly1", fromPort: 0, toNodeId: "mrg1", toPort: 1 },
        { id: "c7", fromNodeId: "mrg1", fromPort: 0, toNodeId: "eq1", toPort: 0 },
        { id: "c8", fromNodeId: "eq1", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
  {
    id: "sp404_crate",
    name: "SP-404 Vinyl Crate",
    vibe: "8-Bit Vinyl Crackle & Wobble + Warm Tube + Dusty EQ + MPC Glue",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Sampler In", x: 30, y: 150, bypassed: false, params: {} },
        { id: "lofi1", type: "lofi", label: "SP-404 Vinyl", x: 225, y: 135, bypassed: false, params: { bits: 8, tone: 3100, crackle: 0.14, wow: 0.0032 } },
        { id: "sat1", type: "saturation", label: "Tube Warmth", x: 425, y: 135, bypassed: false, params: { mode: "tube", drive: 0.36, tone: 5800, mix: 0.58 } },
        { id: "eq1", type: "eq3", label: "Dusty Tone", x: 625, y: 135, bypassed: false, params: { low: 2, mid: -1.5, high: -3 } },
        { id: "cmp1", type: "compressor", label: "MPC Glue", x: 825, y: 135, bypassed: false, params: { threshold: -22, ratio: 6, attack: 0.012, release: 0.18, makeup: 1.35 } },
        { id: "out", type: "output", label: "Master Out", x: 1030, y: 150, bypassed: false, params: { volume: 0.9, limiter: true } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "lofi1", toPort: 0 },
        { id: "c2", fromNodeId: "lofi1", fromPort: 0, toNodeId: "sat1", toPort: 0 },
        { id: "c3", fromNodeId: "sat1", fromPort: 0, toNodeId: "eq1", toPort: 0 },
        { id: "c4", fromNodeId: "eq1", fromPort: 0, toNodeId: "cmp1", toPort: 0 },
        { id: "c5", fromNodeId: "cmp1", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
  {
    id: "ghost_drill",
    name: "Ghost Vocal Drill",
    vibe: "Haunting Band-Pass + Center Vocal Focus + Dark Cave + 3/16 Echo",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Sampler In", x: 30, y: 150, bypassed: false, params: {} },
        { id: "flt1", type: "filter", label: "Radio BP", x: 220, y: 135, bypassed: false, params: { mode: "bandpass", freq: 1380, q: 1.05 } },
        { id: "ms1", type: "midside", label: "Vocal Center", x: 415, y: 135, bypassed: false, params: { midGain: 1.4, sideGain: 0.4, vocalFocus: 260 } },
        { id: "rev1", type: "reverb", label: "Ghost Cavern", x: 610, y: 135, bypassed: false, params: { space: "dark", decay: 4.8, predelay: 0.03, damping: 0.55, mix: 0.56 } },
        { id: "dly1", type: "delay", label: "3/16 Echo", x: 805, y: 135, bypassed: false, params: { division: "3/16", feedback: 0.44, tone: 2800, mix: 0.32 } },
        { id: "out", type: "output", label: "Master Out", x: 1005, y: 150, bypassed: false, params: { volume: 0.92, limiter: true } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "flt1", toPort: 0 },
        { id: "c2", fromNodeId: "flt1", fromPort: 0, toNodeId: "ms1", toPort: 0 },
        { id: "c3", fromNodeId: "ms1", fromPort: 0, toNodeId: "rev1", toPort: 0 },
        { id: "c4", fromNodeId: "rev1", fromPort: 0, toNodeId: "dly1", toPort: 0 },
        { id: "c5", fromNodeId: "dly1", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
  {
    id: "neon_tokyo",
    name: "Neon Tokyo 1984",
    vibe: "80s High-Shelf Gloss + Lush Juno Chorus + Vintage Plate + Silk Pan",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Sampler In", x: 30, y: 150, bypassed: false, params: {} },
        { id: "eq1", type: "eq3", label: "80s Gloss", x: 220, y: 135, bypassed: false, params: { low: -1.5, mid: 0.5, high: 6 } },
        { id: "chr1", type: "chorus", label: "Juno-106", x: 415, y: 135, bypassed: false, params: { rate: 0.9, depth: 0.0055, mix: 0.5 } },
        { id: "rev1", type: "reverb", label: "Studio Plate", x: 610, y: 135, bypassed: false, params: { space: "plate", decay: 2.3, predelay: 0.02, damping: 0.25, mix: 0.34 } },
        { id: "trm1", type: "tremolo", label: "Silk Pan", x: 805, y: 135, bypassed: false, params: { rate: 1.4, depth: 0.3, stereo: true } },
        { id: "out", type: "output", label: "Master Out", x: 1005, y: 150, bypassed: false, params: { volume: 0.9, limiter: true } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "eq1", toPort: 0 },
        { id: "c2", fromNodeId: "eq1", fromPort: 0, toNodeId: "chr1", toPort: 0 },
        { id: "c3", fromNodeId: "chr1", fromPort: 0, toNodeId: "rev1", toPort: 0 },
        { id: "c4", fromNodeId: "rev1", fromPort: 0, toNodeId: "trm1", toPort: 0 },
        { id: "c5", fromNodeId: "trm1", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
  {
    id: "acid_swirl",
    name: "Psychedelic Acid Swirl",
    vibe: "4-Stage Phaser + LFO Swirl Filter + Spring Tank + 3/8 Dub Tape Echo",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Sampler In", x: 30, y: 150, bypassed: false, params: {} },
        { id: "phs1", type: "phaser", label: "4-Stage Phaser", x: 215, y: 135, bypassed: false, params: { rate: 0.32, baseFreq: 720, depth: 620, mix: 0.52 } },
        { id: "afl1", type: "autofilter", label: "LFO Swirl", x: 410, y: 135, bypassed: false, params: { mode: "lowpass", rate: 0.38, baseFreq: 1500, depth: 1050, q: 3.0 } },
        { id: "rev1", type: "reverb", label: "Spring Tank", x: 605, y: 135, bypassed: false, params: { space: "spring", decay: 2.6, predelay: 0.012, damping: 0.45, mix: 0.38 } },
        { id: "dly1", type: "delay", label: "3/8 Dub Tape", x: 800, y: 135, bypassed: false, params: { division: "3/8", feedback: 0.6, tone: 2500, mix: 0.42 } },
        { id: "out", type: "output", label: "Master Out", x: 1000, y: 150, bypassed: false, params: { volume: 0.9, limiter: true } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "phs1", toPort: 0 },
        { id: "c2", fromNodeId: "phs1", fromPort: 0, toNodeId: "afl1", toPort: 0 },
        { id: "c3", fromNodeId: "afl1", fromPort: 0, toNodeId: "rev1", toPort: 0 },
        { id: "c4", fromNodeId: "rev1", fromPort: 0, toNodeId: "dly1", toPort: 0 },
        { id: "c5", fromNodeId: "dly1", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
  {
    id: "mastering_suite",
    name: "Mastering Suite",
    vibe: "Dynamic low-end control + 3-band glue + transient punch + true-peak ceiling",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Master In", x: 30, y: 150, bypassed: false, params: {} },
        { id: "deq1", type: "dyneq", label: "Low-End Rider", x: 230, y: 145, bypassed: false, params: { lowFreq: 90, lowThresh: -34, lowRatio: 4, lowRange: 4, lowQ: 0.9, midFreq: 900, midThresh: -28, midRatio: 2, midRange: 3, midQ: 1, highFreq: 7000, highThresh: -24, highRatio: 2, highRange: 3, highQ: 1, attack: 0.012, release: 0.16 } },
        { id: "mb1", type: "multiband", label: "Master Glue 3-Band", x: 460, y: 145, bypassed: false, params: { split1: 120, split2: 2400, lowThresh: -24, lowRatio: 2.5, lowAttack: 0.012, lowRelease: 0.2, lowMakeup: 0.5, midThresh: -26, midRatio: 2.2, midAttack: 0.008, midRelease: 0.16, midMakeup: 0.5, highThresh: -28, highRatio: 2, highAttack: 0.004, highRelease: 0.12, highMakeup: 0.5, mix: 1 } },
        { id: "trn1", type: "transient", label: "Master Punch", x: 700, y: 145, bypassed: false, params: { attackGain: 0.25, sustainGain: 0.1, sensitivity: 0.35, fastMs: 2, slowMs: 70, outputGain: 0 } },
        { id: "lim1", type: "limiter", label: "True-Peak Ceiling", x: 920, y: 145, bypassed: false, params: { ceiling: -1, release: 0.09, lookahead: 5, inputGain: 1, stereoLink: true } },
        { id: "vis1", type: "meter", label: "Master Scope", x: 1140, y: 140, bypassed: false, params: { mode: "fft" } },
        { id: "out", type: "output", label: "Master Out", x: 1330, y: 150, bypassed: false, params: { volume: 0.95, limiter: false } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "deq1", toPort: 0 },
        { id: "c2", fromNodeId: "deq1", fromPort: 0, toNodeId: "mb1", toPort: 0 },
        { id: "c3", fromNodeId: "mb1", fromPort: 0, toNodeId: "trn1", toPort: 0 },
        { id: "c4", fromNodeId: "trn1", fromPort: 0, toNodeId: "lim1", toPort: 0 },
        { id: "c5", fromNodeId: "lim1", fromPort: 0, toNodeId: "vis1", toPort: 0 },
        { id: "c6", fromNodeId: "vis1", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
  {
    id: "tape_cathedral",
    name: "Tape Cathedral",
    vibe: "Warm tape drive into a real Pantheon cathedral impulse response",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Sampler In", x: 30, y: 150, bypassed: false, params: {} },
        { id: "tape1", type: "tape", label: "Tape Machine", x: 225, y: 135, bypassed: false, params: { drive: 0.42, tone: 8200, headBump: 0.4, wow: 0.0014, flutter: 0.0007, mix: 0.7 } },
        { id: "ir1", type: "convolution", label: "Cathedral IR", x: 425, y: 135, bypassed: false, params: { space: "pantheon-cathedral", length: 1, predelay: 0.03, damping: 0.55, lowcut: 50, mix: 0.4, gain: 1 } },
        { id: "out", type: "output", label: "Master Out", x: 635, y: 150, bypassed: false, params: { volume: 0.9, limiter: true } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "tape1", toPort: 0 },
        { id: "c2", fromNodeId: "tape1", fromPort: 0, toNodeId: "ir1", toPort: 0 },
        { id: "c3", fromNodeId: "ir1", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
  {
    id: "drum_bus_punch",
    name: "Drum Bus Punch",
    vibe: "Noise gate + transient attack + 3-band glue + true-peak guard",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Drums In", x: 30, y: 150, bypassed: false, params: {} },
        { id: "gt1", type: "gate", label: "Room Gate", x: 220, y: 145, bypassed: false, params: { threshold: -48, range: 40, attack: 0.001, hold: 0.03, release: 0.09, hysteresis: 4, ratio: 2, hpf: 90, mode: "gate" } },
        { id: "trn1", type: "transient", label: "Attack Shaper", x: 430, y: 145, bypassed: false, params: { attackGain: 0.7, sustainGain: 0.2, sensitivity: 0.6, fastMs: 1.5, slowMs: 55, outputGain: 0 } },
        { id: "mb1", type: "multiband", label: "Drum 3-Band Glue", x: 650, y: 145, bypassed: false, params: { split1: 110, split2: 2600, lowThresh: -20, lowRatio: 4, lowAttack: 0.01, lowRelease: 0.14, lowMakeup: 1, midThresh: -24, midRatio: 3, midAttack: 0.004, midRelease: 0.1, midMakeup: 1, highThresh: -30, highRatio: 2, highAttack: 0.002, highRelease: 0.08, highMakeup: 1, mix: 1 } },
        { id: "lim1", type: "limiter", label: "Drum Ceiling", x: 890, y: 145, bypassed: false, params: { ceiling: -1.5, release: 0.06, lookahead: 4, inputGain: 2, stereoLink: true } },
        { id: "out", type: "output", label: "Bus Out", x: 1110, y: 150, bypassed: false, params: { volume: 0.95, limiter: false } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "gt1", toPort: 0 },
        { id: "c2", fromNodeId: "gt1", fromPort: 0, toNodeId: "trn1", toPort: 0 },
        { id: "c3", fromNodeId: "trn1", fromPort: 0, toNodeId: "mb1", toPort: 0 },
        { id: "c4", fromNodeId: "mb1", fromPort: 0, toNodeId: "lim1", toPort: 0 },
        { id: "c5", fromNodeId: "lim1", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
  {
    id: "vocal_android",
    name: "Vocal Android",
    vibe: "Pitch correction into a channel vocoder and spectral phase freeze",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Sampler In", x: 30, y: 150, bypassed: false, params: {} },
        { id: "tune1", type: "pitchcorrect", label: "Auto-Tune", x: 220, y: 135, bypassed: false, params: { key: "0", scale: "major", strength: 0.9, speed: 0.6, tolerance: 6, mix: 1 } },
        { id: "voc1", type: "vocoder", label: "Robot Vocoder", x: 420, y: 135, bypassed: false, params: { bands: "16", shift: 0, attack: 0.004, release: 0.07, mix: 0.95 } },
        { id: "spec1", type: "spectral", label: "Spectral Air", x: 620, y: 135, bypassed: false, params: { mode: "smear", fftSize: "1024", freeze: 0, smear: 0.45, shift: 0, mix: 0.35 } },
        { id: "out", type: "output", label: "Master Out", x: 825, y: 150, bypassed: false, params: { volume: 0.88, limiter: true } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "tune1", toPort: 0 },
        { id: "c2", fromNodeId: "tune1", fromPort: 0, toNodeId: "voc1", toPort: 0 },
        { id: "c3", fromNodeId: "voc1", fromPort: 0, toNodeId: "spec1", toPort: 0 },
        { id: "c4", fromNodeId: "spec1", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
  {
    id: "vocal_ride",
    name: "Vocal De-Ess Ride",
    vibe: "Dynamic presence + split de-esser + gentle vocal compression",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Vocal In", x: 30, y: 150, bypassed: false, params: {} },
        { id: "deq1", type: "dyneq", label: "Vocal Dynamic Air", x: 230, y: 145, bypassed: false, params: { lowFreq: 150, lowThresh: -36, lowRatio: 3, lowRange: 5, lowQ: 1.1, midFreq: 2200, midThresh: -28, midRatio: 2, midRange: 3, midQ: 1.4, highFreq: 8500, highThresh: -30, highRatio: 2, highRange: 4, highQ: 1.2, attack: 0.006, release: 0.14 } },
        { id: "ds1", type: "deesser", label: "Split De-Ess", x: 470, y: 145, bypassed: false, params: { freq: 7200, q: 1.4, threshold: -32, ratio: 5, attack: 0.0008, release: 0.06, range: 10, mode: "split" } },
        { id: "cmp1", type: "compressor", label: "Vocal Glue", x: 690, y: 145, bypassed: false, params: { threshold: -26, ratio: 3, attack: 0.012, release: 0.16, makeup: 1.15 } },
        { id: "eq1", type: "eq3", label: "Finish Air", x: 900, y: 145, bypassed: false, params: { low: -2, mid: 0.5, high: 2.5 } },
        { id: "out", type: "output", label: "Vocal Out", x: 1110, y: 150, bypassed: false, params: { volume: 0.95, limiter: true } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "deq1", toPort: 0 },
        { id: "c2", fromNodeId: "deq1", fromPort: 0, toNodeId: "ds1", toPort: 0 },
        { id: "c3", fromNodeId: "ds1", fromPort: 0, toNodeId: "cmp1", toPort: 0 },
        { id: "c4", fromNodeId: "cmp1", fromPort: 0, toNodeId: "eq1", toPort: 0 },
        { id: "c5", fromNodeId: "eq1", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
  {
    id: "glitch_cloud",
    name: "Glitch Cloud",
    vibe: "8-bit crush into a granular cloud and driven console",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Sampler In", x: 30, y: 150, bypassed: false, params: {} },
        { id: "crush1", type: "bitcrusher", label: "Glitch Crusher", x: 220, y: 135, bypassed: false, params: { bits: 7, downsample: 12, dither: 0.08, mix: 0.6 } },
        { id: "gran1", type: "granular", label: "Granular Cloud", x: 420, y: 135, bypassed: false, params: { position: 0.55, size: 0.06, density: 34, pitch: 0, spray: 0.3, mix: 0.55 } },
        { id: "cons1", type: "console", label: "Console Drive", x: 620, y: 135, bypassed: false, params: { drive: 0.4, transformer: 0.45, air: 0.3, mix: 0.6 } },
        { id: "out", type: "output", label: "Master Out", x: 820, y: 150, bypassed: false, params: { volume: 0.86, limiter: true } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "crush1", toPort: 0 },
        { id: "c2", fromNodeId: "crush1", fromPort: 0, toNodeId: "gran1", toPort: 0 },
        { id: "c3", fromNodeId: "gran1", fromPort: 0, toNodeId: "cons1", toPort: 0 },
        { id: "c4", fromNodeId: "cons1", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
  {
    id: "dry",
    name: "Clean Dry",
    vibe: "Direct signal path — build your own custom chain from scratch",
    graph: {
      nodes: [
        { id: "in", type: "input", label: "Sampler In", x: 80, y: 150, bypassed: false, params: {} },
        { id: "out", type: "output", label: "Master Out", x: 540, y: 150, bypassed: false, params: { volume: 0.95, limiter: true } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    },
  },
];

/**
 * Named node configurations used across the built-in FX presets (for example
 * "Half-Time Pump" is a `sidechain` node on a 1/2 division, and "Mike Dean
 * Tape" is a `saturation` node in tape mode). Exposing these in the Fusion
 * node library means every node a preset uses is directly addable by the same
 * name and parameters, without guessing which generic node it maps to.
 */
export interface PresetNodeVariant {
  id: string;
  type: NodeType;
  label: string;
  params: Record<string, any>;
}

export const PRESET_NODE_VARIANTS: PresetNodeVariant[] = (() => {
  const seen = new Set<string>();
  const out: PresetNodeVariant[] = [];
  for (const preset of FX_PRESETS) {
    for (const node of preset.graph.nodes) {
      if (node.type === "input" || node.type === "output") continue;
      const def = NODE_DEFINITIONS[node.type];
      if (!def?.deletable) continue;
      const key = `${node.type}::${node.label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        id: `${node.type}-${node.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`,
        type: node.type,
        label: node.label,
        params: { ...(node.params || {}) },
      });
    }
  }
  return out;
})();
