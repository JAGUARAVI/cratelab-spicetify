import {
  INSTRUMENT_CONTENT_FILES,
  INSTRUMENT_CONTENT_VERSION,
} from "./content/generated";
import type {
  FmAlgorithm,
  FmContent,
  FmOperator,
  GranularContent,
  InstrumentDefinition,
  InstrumentMacro,
  InstrumentParams,
  InstrumentZone,
  SampledInstrumentContent,
  WavetableContent,
  WavetableFrame,
} from "./types";

/* -------------------------------------------------------------------------- */
/* Real multi-sampled content                                                  */
/* -------------------------------------------------------------------------- */

function keyRanges(roots: number[]): Array<{ low: number; high: number }> {
  const sorted = Array.from(new Set(roots)).sort((a, b) => a - b);
  return sorted.map((root, i) => {
    const low = i === 0 ? Math.max(0, root - 12) : Math.ceil((sorted[i - 1] + root) / 2);
    const high =
      i === sorted.length - 1 ? Math.min(127, root + 12) : Math.ceil((root + sorted[i + 1]) / 2) - 1;
    return { low, high: Math.max(low, high) };
  });
}

function sampledContent(instrumentId: string, displayName: string): SampledInstrumentContent {
  const files = INSTRUMENT_CONTENT_FILES.filter((file) => file.instrument === instrumentId);
  if (files.length === 0) {
    throw new Error(`No bundled content for instrument "${instrumentId}"`);
  }
  const roots = Array.from(new Set(files.map((file) => file.rootNote))).sort((a, b) => a - b);
  const ranges = keyRanges(roots);
  const zoneByRoot = new Map<number, { low: number; high: number }>(
    roots.map((root, i) => [root, ranges[i]])
  );
  const zones: InstrumentZone[] = files.map((file) => {
    const range = zoneByRoot.get(file.rootNote)!;
    return {
      assetId: file.key,
      rootNote: file.rootNote,
      keyLow: range.low,
      keyHigh: range.high,
      velocityLow: file.velocityLow,
      velocityHigh: file.velocityHigh,
      roundRobin: file.roundRobin,
      gainDb: 0,
      pan: 0,
      tuneCents: 0,
      loopStartSec: file.loop ? file.loopStartSec : undefined,
      loopEndSec: file.loop ? file.loopEndSec : undefined,
      loopCrossfadeMs: file.loopCrossfadeMs,
      sourceTuneCents: file.tuneCents,
    };
  });
  const velocityLayers = new Set(files.map((file) => file.velocityLow)).size;
  const rrCounts = new Map<string, number>();
  for (const file of files) {
    const key = `${file.rootNote}:${file.velocityLow}`;
    rrCounts.set(key, (rrCounts.get(key) || 0) + 1);
  }
  const roundRobins = Math.max(1, ...Array.from(rrCounts.values()));
  const first = files[0];
  return {
    kind: "sampled",
    zones,
    keyLow: ranges[0].low,
    keyHigh: ranges[ranges.length - 1].high,
    velocityLayers,
    roundRobins,
    contentBytes: files.reduce((sum, file) => sum + Math.round(file.durationSec * file.sampleRate * 4), 0),
    provenance: {
      license: first.license,
      author: first.author,
      sourceUrl: first.sourceUrl,
      source: `${displayName}: ${files.length} real recordings (${INSTRUMENT_CONTENT_VERSION})`,
    },
  };
}

const SAMPLED_CORE_MACROS: InstrumentMacro[] = [
  {
    id: "tone",
    name: "Tone",
    parameter: "filterCutoff",
    min: 600,
    max: 18000,
    defaultValue: 0.72,
    curve: "exp",
    unit: "Hz",
  },
  {
    id: "attack",
    name: "Attack",
    parameter: "ampAttack",
    min: 0.002,
    max: 0.8,
    defaultValue: 0.5, // ≈ 40 ms on the exponential knob
    curve: "exp",
    unit: "s",
  },
  {
    id: "release",
    name: "Release",
    parameter: "ampRelease",
    min: 0.04,
    max: 2.5,
    defaultValue: 0.5314, // ≈ 360 ms on the exponential knob
    curve: "exp",
    unit: "s",
  },
  {
    id: "velocity",
    name: "Velocity",
    parameter: "velocitySensitivity",
    min: 0,
    max: 1,
    defaultValue: 0.82,
  },
  {
    id: "level",
    name: "Level",
    parameter: "level",
    min: 0,
    max: 1.4,
    defaultValue: 0.7143, // unity gain
  },
];

function sampledDefaults(extra: InstrumentParams = {}): InstrumentParams {
  return {
    level: 1,
    pan: 0,
    sampleGainDb: 0,
    startOffsetSec: 0,
    reverse: false,
    filterCutoff: 18000,
    filterRes: 0.7,
    filterEnvAmount: 0,
    filterAttack: 0.002,
    filterDecay: 0.2,
    filterSustain: 0,
    filterRelease: 0.2,
    ampAttack: 0.004,
    ampDecay: 0.3,
    ampSustain: 1,
    ampRelease: 0.36,
    lfoRate: 5,
    lfoDepth: 0,
    lfoTarget: "filter",
    glideMs: 0,
    velocitySensitivity: 0.82,
    keyTrack: 0,
    ...extra,
  };
}

/* -------------------------------------------------------------------------- */
/* Wavetable content                                                           */
/* -------------------------------------------------------------------------- */

function normalizeFrame(harmonics: number[]): WavetableFrame {
  const cleaned = harmonics.map((h) => (Number.isFinite(h) ? h : 0));
  if (cleaned.length === 0) cleaned.push(0);
  cleaned[0] = 0;
  const peak = cleaned.reduce((sum, h) => sum + Math.abs(h), 0) || 1;
  return { harmonics: cleaned.map((h) => h / peak) };
}

function saw(n: number): number[] {
  return Array.from({ length: n + 1 }, (_, i) => (i === 0 ? 0 : 1 / i));
}

function square(n: number): number[] {
  return Array.from({ length: n + 1 }, (_, i) => (i === 0 ? 0 : i % 2 === 1 ? 1 / i : 0));
}

function triangle(n: number): number[] {
  return Array.from({ length: n + 1 }, (_, i) =>
    i === 0 ? 0 : i % 2 === 1 ? (1 / (i * i)) * (i % 4 === 1 ? 1 : -1) : 0
  );
}

function sine(n: number): number[] {
  const h = new Array(n + 1).fill(0);
  h[1] = 1;
  return h;
}

function blend(a: number[], b: number[], t: number): number[] {
  const n = Math.max(a.length, b.length);
  const out = new Array(n).fill(0);
  for (let i = 0; i < n; i++) out[i] = (a[i] || 0) * (1 - t) + (b[i] || 0) * t;
  return out;
}

function formantFrame(f1: number, f2: number, f3: number, tilt = 0.8): number[] {
  const n = 48;
  const out = new Array(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    const g = (center: number, width: number) =>
      Math.exp(-Math.pow((i - center) / width, 2)) * Math.pow(i, -tilt * 0.15);
    out[i] = g(f1, 2.2) + 0.7 * g(f2, 3.2) + 0.35 * g(f3, 4.5) + 0.08 / i;
  }
  return out;
}

function glassFrame(seed: number): number[] {
  const n = 64;
  const out = new Array(n + 1).fill(0);
  const partials = [1, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59];
  partials.forEach((p, i) => {
    if (p <= n) out[p] = Math.pow(0.82, i) * (i % 3 === seed % 3 ? 1 : 0.72);
  });
  return out;
}

export const WAVETABLE_TABLES: Record<string, WavetableContent> = {
  "analog-morph": {
    kind: "wavetable",
    tableId: "analog-morph",
    name: "Analog Morph",
    description:
      "Eight band-limited frames morphing from a full saw through hollow square and triangle shapes to a pure sine.",
    frames: [
      normalizeFrame(saw(64)),
      normalizeFrame(blend(saw(64), square(64), 0.35)),
      normalizeFrame(blend(saw(64), square(64), 0.75)),
      normalizeFrame(square(64)),
      normalizeFrame(blend(square(64), triangle(64), 0.45)),
      normalizeFrame(triangle(64)),
      normalizeFrame(blend(triangle(64), sine(64), 0.55)),
      normalizeFrame(sine(64)),
    ],
    framePeak: 1,
  },
  "vocal-formant": {
    kind: "wavetable",
    tableId: "vocal-formant",
    name: "Vocal Formant",
    description:
      "Vowel-like additive frames (ah → eh → ee → oo) built from moving formant peaks.",
    frames: [
      normalizeFrame(formantFrame(6, 11, 18)),
      normalizeFrame(formantFrame(5, 10, 16)),
      normalizeFrame(formantFrame(4, 8, 14)),
      normalizeFrame(formantFrame(3, 7, 12)),
      normalizeFrame(formantFrame(2, 5, 9)),
      normalizeFrame(formantFrame(2, 4, 7)),
      normalizeFrame(formantFrame(1.5, 3, 6)),
      normalizeFrame(formantFrame(1, 2.5, 5)),
    ],
    framePeak: 1,
  },
  "digital-glass": {
    kind: "wavetable",
    tableId: "digital-glass",
    name: "Digital Glass",
    description:
      "Sparse high-partial frames for bell and glass timbres; frame position sweeps the partial stack.",
    frames: Array.from({ length: 8 }, (_, i) => normalizeFrame(glassFrame(i))),
    framePeak: 1,
  },
  "fold-bank": {
    kind: "wavetable",
    tableId: "fold-bank",
    name: "Fold Bank",
    description:
      "Increasingly dense harmonic stacks that emulate a wavefolder's odd/even harmonic build-up.",
    frames: Array.from({ length: 8 }, (_, i) => {
      const n = 64;
      const out = new Array(n + 1).fill(0);
      const density = 1 + i * 0.9;
      for (let k = 1; k <= n; k++) {
        const fold = Math.sin(k * density * 0.7) * 0.5 + 0.5;
        out[k] = (fold * Math.pow(k, -0.85)) / (1 + i * 0.05);
      }
      return normalizeFrame(out);
    }),
    framePeak: 1,
  },
};

/* -------------------------------------------------------------------------- */
/* FM algorithms + operator presets                                            */
/* -------------------------------------------------------------------------- */

export const FM_ALGORITHMS = [
  { id: 1, name: "Chain 6→5→4→3→2→1", edges: [[6, 5], [5, 4], [4, 3], [3, 2], [2, 1]], carriers: [1] },
  { id: 2, name: "Dual stack 6→5→4 / 3→2→1", edges: [[6, 5], [5, 4], [3, 2], [2, 1]], carriers: [4, 1] },
  { id: 3, name: "Fan 6,5,4,3,2→1", edges: [[6, 1], [5, 1], [4, 1], [3, 1], [2, 1]], carriers: [1] },
  { id: 4, name: "Branch 6→5→1 + 4→3 + 2→1", edges: [[6, 5], [5, 1], [4, 3], [2, 1]], carriers: [1] },
  { id: 5, name: "Three arms 6→5, 4→3, 2→1", edges: [[6, 5], [4, 3], [2, 1]], carriers: [5, 3, 1] },
  { id: 6, name: "Stacked carriers 6→5→4 + 3→2→1", edges: [[6, 5], [5, 4], [3, 2], [2, 1]], carriers: [4, 1] },
  { id: 7, name: "Pyramid 6,5,4→3→1 + 2→1", edges: [[6, 3], [5, 3], [4, 3], [3, 1], [2, 1]], carriers: [1] },
  { id: 8, name: "Wide 6→5→4→1 + 3→2→1", edges: [[6, 5], [5, 4], [4, 1], [3, 2], [2, 1]], carriers: [1] },
] as const;

export function fmAlgorithm(id: number): FmAlgorithm {
  const found = FM_ALGORITHMS.find((algo) => algo.id === id) || FM_ALGORITHMS[0];
  return {
    id: found.id,
    name: found.name,
    edges: found.edges.map((edge) => [edge[0], edge[1]] as [number, number]),
    carriers: [...found.carriers],
  };
}

function operator(
  ratio: number,
  level: number,
  overrides: Partial<FmOperator> = {}
): FmOperator {
  return {
    ratio,
    level,
    attack: 0.004,
    decay: 0.3,
    sustain: 0.7,
    release: 0.4,
    velocitySensitivity: 0.65,
    keyScale: 0,
    detuneCents: 0,
    pan: 0,
    ...overrides,
  };
}

export const FM_OPERATOR_SETS: Record<string, FmOperator[]> = {
  "fm-e-piano": [
    operator(1, 1, { attack: 0.003, decay: 1.4, sustain: 0.12, release: 0.6 }),
    operator(14, 0.42, { attack: 0.002, decay: 0.5, sustain: 0.02, release: 0.25 }),
    operator(2, 0.5, { attack: 0.003, decay: 0.9, sustain: 0.08, release: 0.4 }),
    operator(1, 0.28, { attack: 0.004, decay: 1.2, sustain: 0.18, release: 0.5 }),
    operator(7, 0.16, { attack: 0.002, decay: 0.28, sustain: 0, release: 0.2 }),
    operator(1, 0.12, { attack: 0.003, decay: 0.6, sustain: 0.04, release: 0.3 }),
  ],
  "fm-glass-bell": [
    operator(1, 0.9, { attack: 0.001, decay: 1.8, sustain: 0.02, release: 1.1 }),
    operator(11, 0.48, { attack: 0.001, decay: 1.0, sustain: 0, release: 0.7 }),
    operator(3, 0.35, { attack: 0.001, decay: 0.8, sustain: 0, release: 0.6 }),
    operator(7, 0.22, { attack: 0.001, decay: 0.45, sustain: 0, release: 0.4 }),
    operator(19, 0.14, { attack: 0.001, decay: 0.3, sustain: 0, release: 0.25 }),
    operator(1, 0.1, { attack: 0.002, decay: 0.5, sustain: 0, release: 0.3 }),
  ],
  "fm-brass": [
    operator(1, 0.95, { attack: 0.05, decay: 0.3, sustain: 0.85, release: 0.35 }),
    operator(2, 0.55, { attack: 0.06, decay: 0.4, sustain: 0.7, release: 0.3 }),
    operator(3, 0.32, { attack: 0.07, decay: 0.5, sustain: 0.55, release: 0.3 }),
    operator(1, 0.3, { attack: 0.05, decay: 0.4, sustain: 0.8, release: 0.35 }),
    operator(4, 0.18, { attack: 0.1, decay: 0.5, sustain: 0.5, release: 0.3 }),
    operator(1, 0.22, { attack: 0.04, decay: 0.3, sustain: 0.8, release: 0.3 }),
  ],
  "fm-metal": [
    operator(1, 0.8, { attack: 0.001, decay: 0.9, sustain: 0.1, release: 0.5 }),
    operator(17, 0.6, { attack: 0.001, decay: 0.4, sustain: 0.05, release: 0.3 }),
    operator(5, 0.45, { attack: 0.001, decay: 0.7, sustain: 0.05, release: 0.4 }),
    operator(23, 0.3, { attack: 0.001, decay: 0.3, sustain: 0.02, release: 0.25 }),
    operator(0.5, 0.35, { attack: 0.002, decay: 0.9, sustain: 0.2, release: 0.5 }),
    operator(1, 0.15, { attack: 0.002, decay: 0.6, sustain: 0, release: 0.3 }),
  ],
};

function fmContent(
  operatorSet: string,
  algorithmId: number,
  overrides: Partial<FmContent> = {}
): FmContent {
  const ops = FM_OPERATOR_SETS[operatorSet];
  if (!ops) throw new Error(`Unknown FM operator set "${operatorSet}"`);
  return {
    kind: "fm",
    algorithmId,
    operators: ops.map((op) => ({ ...op })),
    filterCutoff: 16000,
    filterRes: 0.7,
    filterEnvAmount: 0,
    filterAttack: 0.01,
    filterDecay: 0.3,
    filterSustain: 0,
    filterRelease: 0.3,
    ampAttack: 0.004,
    ampDecay: 0.3,
    ampSustain: 0.9,
    ampRelease: 0.45,
    lfoRate: 5,
    lfoDepth: 0,
    lfoTarget: "pitch",
    glideMs: 0,
    ...overrides,
  };
}

/* -------------------------------------------------------------------------- */
/* Instrument catalogue                                                        */
/* -------------------------------------------------------------------------- */

const SYNTH_LICENSE = {
  license: "original" as const,
  author: "CrateLab",
  source: "CrateLab band-limited wavetable / six-operator FM synthesis",
};

function sampledInstrument(
  id: string,
  contentId: string,
  name: string,
  family: InstrumentDefinition["family"],
  description: string,
  tags: string[],
  macros: InstrumentMacro[] = SAMPLED_CORE_MACROS
): InstrumentDefinition {
  const content = sampledContent(contentId, name);
  if (!content.provenance.sourceUrl) {
    throw new Error(`Instrument ${id} has no provenance URL`);
  }
  return {
    id,
    name,
    engine: "sampled",
    family,
    description,
    tags,
    license: content.provenance,
    contentStatus: "bundled",
    content,
    macros,
    defaults: sampledDefaults(),
    presetIds: [],
    engineVersion: 1,
  };
}

export const INSTRUMENTS: InstrumentDefinition[] = [
  sampledInstrument(
    "cratelab.upright-piano",
    "piano",
    "Upright Piano KW",
    "piano",
    "Eight-key, two-velocity-layer upright piano from the FreePats CC0 session. Real recorded hammers, strings and pedal resonance.",
    ["acoustic", "piano", "upright", "real"]
  ),
  sampledInstrument(
    "cratelab.violin-section",
    "violin",
    "Violin Section",
    "strings",
    "Five-key, two-dynamic violin ensemble with pre-baked 45 ms crossfade loops for infinite sustained notes.",
    ["acoustic", "strings", "ensemble", "real", "sustained"]
  ),
  sampledInstrument(
    "cratelab.cello-section",
    "cello",
    "Cello Section",
    "strings",
    "Low string ensemble recorded by VSCO 2 CE, mapped across three keys with two dynamic layers.",
    ["acoustic", "strings", "cello", "real", "low"]
  ),
  sampledInstrument(
    "cratelab.trumpet",
    "trumpet",
    "Trumpet",
    "brass",
    "Solo trumpet sustain samples with two recorded dynamic layers and a loopable sustain tail.",
    ["acoustic", "brass", "trumpet", "real", "solo"]
  ),
  sampledInstrument(
    "cratelab.french-horn",
    "horn",
    "French Horn",
    "brass",
    "Four-key French horn ensemble with soft and loud recorded layers.",
    ["acoustic", "brass", "horn", "real", "cinematic"]
  ),
  sampledInstrument(
    "cratelab.nylon-guitar",
    "guitar",
    "Nylon Guitar",
    "guitar",
    "Five-key Spanish classical guitar from FreePats; single recorded dynamic layer with full natural decay.",
    ["acoustic", "guitar", "nylon", "real", "plucked"]
  ),
  sampledInstrument(
    "cratelab.kalimba",
    "kalimba",
    "Kalimba",
    "world",
    "Four keys with two real round-robin takes per key from the FreePats kalimba session.",
    ["world", "kalimba", "thumb-piano", "real", "round-robin"]
  ),
  sampledInstrument(
    "cratelab.bagpipe",
    "bagpipe",
    "Bagpipe",
    "world",
    "Four chanter notes recorded on a G bagpipe, with pre-baked loops so drones and melodies sustain.",
    ["world", "bagpipe", "folk", "real", "sustained"]
  ),
];

const wavetableInstrument = (config: {
  id: string;
  name: string;
  description: string;
  tags: string[];
  tableId: string;
  macros: InstrumentMacro[];
  defaults: InstrumentParams;
  presetIds: string[];
}): InstrumentDefinition => ({
  id: config.id,
  name: config.name,
  engine: "wavetable",
  family: "synth",
  description: config.description,
  tags: config.tags,
  license: SYNTH_LICENSE,
  contentStatus: "bundled",
  content: WAVETABLE_TABLES[config.tableId],
  macros: config.macros,
  defaults: config.defaults,
  presetIds: config.presetIds,
  engineVersion: 1,
});

const WT_MACROS: InstrumentMacro[] = [
  { id: "position", name: "Position", parameter: "wtPosition", min: 0, max: 1, defaultValue: 0.25 },
  { id: "unison", name: "Unison", parameter: "wtUnison", min: 1, max: 6, defaultValue: 0.4 },
  { id: "detune", name: "Detune", parameter: "wtDetune", min: 0, max: 45, defaultValue: 0.2667, unit: "¢" },
  { id: "tone", name: "Tone", parameter: "filterCutoff", min: 120, max: 18000, defaultValue: 0.7362, curve: "exp", unit: "Hz" },
  { id: "attack", name: "Attack", parameter: "ampAttack", min: 0.002, max: 2, defaultValue: 0.3333, curve: "exp", unit: "s" },
  { id: "release", name: "Release", parameter: "ampRelease", min: 0.05, max: 4, defaultValue: 0.5255, curve: "exp", unit: "s" },
];

const wtDefaults = (tableId: string, overrides: InstrumentParams = {}): InstrumentParams => ({
  wtTable: tableId,
  wtPosition: 0.25,
  wtUnison: 3,
  wtDetune: 12,
  wtSpread: 0.7,
  subLevel: 0.12,
  noiseLevel: 0.005,
  level: 1,
  pan: 0,
  filterCutoff: 4800,
  filterRes: 1.2,
  filterEnvAmount: 2200,
  filterAttack: 0.02,
  filterDecay: 0.5,
  filterSustain: 0.35,
  filterRelease: 0.4,
  ampAttack: 0.02,
  ampDecay: 0.4,
  ampSustain: 0.8,
  ampRelease: 0.5,
  lfoRate: 4.5,
  lfoDepth: 0,
  lfoTarget: "filter",
  glideMs: 0,
  velocitySensitivity: 0.6,
  keyTrack: 0.3,
  ...overrides,
});

INSTRUMENTS.push(
  wavetableInstrument({
    id: "cratelab.wt-analog",
    name: "WT Analog Morph",
    description: "Classic analogue wavetable scanning from saw to sine, with up to six unison voices.",
    tags: ["wavetable", "analog", "lead", "pad"],
    tableId: "analog-morph",
    macros: WT_MACROS,
    defaults: wtDefaults("analog-morph"),
    presetIds: ["wt.analog-sweep", "wt.analog-pad", "wt.analog-pluck"],
  }),
  wavetableInstrument({
    id: "cratelab.wt-vocal",
    name: "WT Vocal Formant",
    description: "Additive vowel frames morphed by the Position macro for vocal-like pads and leads.",
    tags: ["wavetable", "vocal", "formant", "pad"],
    tableId: "vocal-formant",
    macros: WT_MACROS,
    defaults: wtDefaults("vocal-formant", { wtPosition: 0.1, ampAttack: 0.25, ampRelease: 1.2 }),
    presetIds: ["wt.vocal-ah", "wt.vocal-ee"],
  }),
  wavetableInstrument({
    id: "cratelab.wt-glass",
    name: "WT Digital Glass",
    description: "Sparse high-partial wavetable frames for bells, mallets and crystalline textures.",
    tags: ["wavetable", "glass", "bell", "digital"],
    tableId: "digital-glass",
    macros: WT_MACROS,
    defaults: wtDefaults("digital-glass", { wtPosition: 0.3, ampAttack: 0.003, ampRelease: 1.4, filterCutoff: 12000 }),
    presetIds: ["wt.glass-bell", "wt.fold-lead"],
  })
);

const fmInstrument: InstrumentDefinition = {
  id: "cratelab.fm-six",
  name: "Six-Op FM",
  engine: "fm",
  family: "synth",
  description:
    "Six sine operators, eight routing algorithms and per-operator envelopes. Real phase-modulation synthesis, not sample playback.",
  tags: ["fm", "six-op", "digital", "keys", "bass"],
  license: SYNTH_LICENSE,
  contentStatus: "bundled",
  content: fmContent("fm-e-piano", 1),
  macros: [
    { id: "index", name: "FM Index", parameter: "fmIndexScale", min: 0, max: 2, defaultValue: 0.5 },
    { id: "tone", name: "Tone", parameter: "filterCutoff", min: 200, max: 18000, defaultValue: 0.9099, curve: "exp", unit: "Hz" },
    { id: "attack", name: "Attack", parameter: "ampAttack", min: 0.001, max: 2, defaultValue: 0.1445, curve: "exp", unit: "s" },
    { id: "release", name: "Release", parameter: "ampRelease", min: 0.05, max: 5, defaultValue: 0.5, curve: "exp", unit: "s" },
    { id: "lfo", name: "LFO", parameter: "lfoDepth", min: 0, max: 1, defaultValue: 0 },
  ],
  defaults: {
    fmAlgorithm: 1,
    fmIndexScale: 1,
    level: 1,
    pan: 0,
    filterCutoff: 12000,
    filterRes: 0.7,
    filterEnvAmount: 0,
    filterAttack: 0.01,
    filterDecay: 0.3,
    filterSustain: 0,
    filterRelease: 0.3,
    ampAttack: 0.003,
    ampDecay: 0.3,
    ampSustain: 0.9,
    ampRelease: 0.5,
    lfoRate: 5,
    lfoDepth: 0,
    lfoTarget: "pitch",
    glideMs: 0,
    velocitySensitivity: 0.7,
    keyTrack: 0,
  },
  presetIds: ["fm.e-piano", "fm.glass-bell", "fm.brass", "fm.metal", "fm.sub-bass"],
  engineVersion: 1,
};
INSTRUMENTS.push(fmInstrument);

const granularInstrument: InstrumentDefinition = {
  id: "cratelab.granular",
  name: "Grain Cloud",
  engine: "granular",
  family: "synth",
  description:
    "Granular engine that scrubs real recorded instruments. Presets use the bundled piano, violin, guitar, kalimba and bagpipe content.",
  tags: ["granular", "texture", "cloud", "sample"],
  license: {
    license: "CC0-1.0",
    author: "CrateLab (engine); source recordings by FreePats / VSCO 2 CE",
    sourceUrl: "https://github.com/sgossner/VSCO-2-CE",
  },
  contentStatus: "bundled",
  content: {
    kind: "granular",
    sourceAssetId: "piano.C3.hard",
    sourceLabel: "Upright Piano KW — C3 (hard)",
    provenance: { license: "CC0-1.0", author: "Gonzalo, Roberto (FreePats)" },
  },
  macros: [
    { id: "position", name: "Position", parameter: "grainPosition", min: 0, max: 1, defaultValue: 0.35 },
    { id: "density", name: "Density", parameter: "grainDensity", min: 2, max: 80, defaultValue: 0.2821, unit: "/s" },
    { id: "size", name: "Grain", parameter: "grainSizeMs", min: 10, max: 400, defaultValue: 0.2051, unit: "ms" },
    { id: "spray", name: "Spray", parameter: "grainSprayMs", min: 0, max: 400, defaultValue: 0.075, unit: "ms" },
    { id: "pitch", name: "Pitch", parameter: "grainPitchSemis", min: -24, max: 24, defaultValue: 0.5, unit: "st" },
    { id: "tone", name: "Tone", parameter: "filterCutoff", min: 200, max: 18000, defaultValue: 0.846, curve: "exp", unit: "Hz" },
  ],
  defaults: {
    grainSource: "piano.C3.hard",
    grainPosition: 0.35,
    grainScan: 0.15,
    grainSizeMs: 90,
    grainDensity: 24,
    grainSprayMs: 30,
    grainPitchSemis: 0,
    grainPitchJitter: 0.08,
    grainReverse: 0.1,
    grainWindow: "hann",
    grainSpread: 0.45,
    grainMax: 480,
    grainLevel: 0.9,
    level: 1,
    pan: 0,
    filterCutoff: 9000,
    filterRes: 1.0,
    filterEnvAmount: 0,
    filterAttack: 0.01,
    filterDecay: 0.3,
    filterSustain: 0,
    filterRelease: 0.3,
    ampAttack: 0.02,
    ampDecay: 0.3,
    ampSustain: 0.9,
    ampRelease: 0.6,
    lfoRate: 3,
    lfoDepth: 0,
    lfoTarget: "pan",
    glideMs: 0,
    velocitySensitivity: 0.6,
    keyTrack: 0.2,
  },
  presetIds: ["gr.piano-cloud", "gr.violin-mist", "gr.kalimba-spark", "gr.bagpipe-drone"],
  engineVersion: 1,
};
INSTRUMENTS.push(granularInstrument);

export const INSTRUMENT_LIBRARY_VERSION = "w13-2026.12.17-1";

export function getInstrument(id: string): InstrumentDefinition | null {
  return INSTRUMENTS.find((instrument) => instrument.id === id) || null;
}

export function instrumentIds(): string[] {
  return INSTRUMENTS.map((instrument) => instrument.id);
}

export function instrumentsByFamily(family: InstrumentDefinition["family"] | "all"): InstrumentDefinition[] {
  return family === "all" ? [...INSTRUMENTS] : INSTRUMENTS.filter((i) => i.family === family);
}

export const INSTRUMENT_FAMILIES: Array<{ id: InstrumentDefinition["family"]; label: string }> = [
  { id: "piano", label: "Piano" },
  { id: "strings", label: "Strings" },
  { id: "brass", label: "Brass" },
  { id: "guitar", label: "Guitar" },
  { id: "world", label: "World" },
  { id: "synth", label: "Synth Engines" },
];

export const INSTRUMENT_ENGINES: Array<{ id: InstrumentDefinition["engine"]; label: string }> = [
  { id: "sampled", label: "Multi-Sampled" },
  { id: "wavetable", label: "Wavetable" },
  { id: "granular", label: "Granular" },
  { id: "fm", label: "FM" },
];

/** Keys of every bundled content file an instrument can play. */
export function contentKeysForInstrument(instrument: InstrumentDefinition): string[] {
  if (instrument.content.kind === "sampled") {
    return instrument.content.zones.map((zone) => zone.assetId);
  }
  if (instrument.content.kind === "granular") {
    return [instrument.content.sourceAssetId];
  }
  return [];
}
