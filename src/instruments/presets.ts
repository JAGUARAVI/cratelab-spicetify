import { getInstrument, INSTRUMENTS } from "./definitions";
import { getUserPreset } from "./userPresets";
import type { InstrumentDefinition, InstrumentPreset } from "./types";

const CRATELAB_LICENSE = {
  license: "original" as const,
  author: "CrateLab",
};

function preset(
  instrumentId: string,
  id: string,
  name: string,
  category: string,
  description: string,
  tags: string[],
  macros: Record<string, number>,
  params: InstrumentPreset["params"] = {},
  modMatrix: InstrumentPreset["modMatrix"] = []
): InstrumentPreset {
  return {
    id,
    instrumentId,
    name,
    category,
    description,
    tags,
    macros,
    params,
    modMatrix,
    author: CRATELAB_LICENSE.author,
    license: CRATELAB_LICENSE.license,
  };
}

const lfoTo = (target: string, amount: number, source: "lfo1" | "lfo2" = "lfo1") => ({
  id: `${source}-${target}`,
  source,
  target,
  amount,
});

export const BASE_PRESETS: InstrumentPreset[] = [
  // --- Real sampled instruments -------------------------------------------
  preset(
    "cratelab.upright-piano",
    "piano.natural",
    "Concert Upright",
    "Acoustic",
    "Balanced upright with the full recorded dynamics and natural room tail.",
    ["natural", "acoustic", "balanced"],
    { tone: 0.72, attack: 0.04, release: 0.48, velocity: 0.85, level: 1 },
    { filterCutoff: 18000, ampRelease: 0.55, velocitySensitivity: 0.85 }
  ),
  preset(
    "cratelab.upright-piano",
    "piano.intimate",
    "Intimate Felt",
    "Acoustic",
    "Soft close-miked upright with a gentle top-end roll-off for ballads.",
    ["soft", "felt", "ballad"],
    { tone: 0.38, attack: 0.08, release: 0.65, velocity: 0.9, level: 0.95 },
    { filterCutoff: 4200, filterRes: 0.6, ampRelease: 0.8, velocitySensitivity: 0.9 }
  ),
  preset(
    "cratelab.upright-piano",
    "piano.bright",
    "Parlour Bright",
    "Acoustic",
    "Bright, percussive upright for pop and house chords.",
    ["bright", "pop", "percussive"],
    { tone: 0.9, attack: 0.02, release: 0.3, velocity: 0.75, level: 1 },
    { filterCutoff: 16500, ampRelease: 0.28, velocitySensitivity: 0.72 }
  ),
  preset(
    "cratelab.violin-section",
    "violin.ensemble",
    "Warm Ensemble",
    "Strings",
    "Full violin section with the recorded vibrato and a slight air boost.",
    ["ensemble", "warm", "cinematic"],
    { tone: 0.62, attack: 0.25, release: 0.6, velocity: 0.8, level: 0.95 },
    { filterCutoff: 12000, ampAttack: 0.18, ampRelease: 0.75, velocitySensitivity: 0.8 }
  ),
  preset(
    "cratelab.violin-section",
    "violin.cinematic",
    "Cinematic Swell",
    "Strings",
    "Slow-bowed section swell with a darker top and long release.",
    ["swell", "cinematic", "slow"],
    { tone: 0.34, attack: 0.6, release: 0.8225, velocity: 0.55, level: 0.9 },
    { filterCutoff: 6000, ampAttack: 0.55, ampRelease: 1.35, velocitySensitivity: 0.55 },
    [lfoTo("filterCutoff", 0.12)]
  ),
  preset(
    "cratelab.cello-section",
    "cello.deep",
    "Deep Cello",
    "Strings",
    "Dark, woody cello section for low pads and counter-lines.",
    ["cello", "low", "dark"],
    { tone: 0.45, attack: 0.2, release: 0.7, velocity: 0.85, level: 1 },
    { filterCutoff: 7600, ampAttack: 0.12, ampRelease: 0.9, velocitySensitivity: 0.85 }
  ),
  preset(
    "cratelab.cello-section",
    "cello.lead",
    "Cello Cantabile",
    "Strings",
    "More present midrange with a faster attack for melodic cello lines.",
    ["cello", "lead", "expressive"],
    { tone: 0.72, attack: 0.08, release: 0.45, velocity: 0.8, level: 0.95 },
    { filterCutoff: 10500, ampAttack: 0.07, ampRelease: 0.55, velocitySensitivity: 0.8 }
  ),
  preset(
    "cratelab.trumpet",
    "trumpet.solo",
    "Solo Trumpet",
    "Brass",
    "Direct solo trumpet with the natural recorded bite and two dynamics.",
    ["solo", "brass", "jazz"],
    { tone: 0.7, attack: 0.05, release: 0.35, velocity: 0.9, level: 1 },
    { filterCutoff: 14000, ampAttack: 0.04, ampRelease: 0.4, velocitySensitivity: 0.9 }
  ),
  preset(
    "cratelab.trumpet",
    "trumpet.mellow",
    "Mellow Trumpet",
    "Brass",
    "Rounded top end for section pads and horn-like stacks.",
    ["mellow", "brass", "section"],
    { tone: 0.4, attack: 0.1, release: 0.5, velocity: 0.7, level: 0.95 },
    { filterCutoff: 6200, ampAttack: 0.09, ampRelease: 0.55, velocitySensitivity: 0.7 }
  ),
  preset(
    "cratelab.french-horn",
    "horn.warm",
    "Warm Horn",
    "Brass",
    "Soft, round horn ensemble for cinematic beds.",
    ["warm", "cinematic", "horn"],
    { tone: 0.5, attack: 0.2, release: 0.8, velocity: 0.75, level: 1 },
    { filterCutoff: 8000, ampAttack: 0.16, ampRelease: 0.9, velocitySensitivity: 0.75 }
  ),
  preset(
    "cratelab.french-horn",
    "horn.epic",
    "Epic Horns",
    "Brass",
    "Wider, louder horn section with a longer tail for trailer-style swells.",
    ["epic", "horn", "trailer"],
    { tone: 0.68, attack: 0.3, release: 0.8598, velocity: 0.9, level: 1 },
    { filterCutoff: 11500, ampAttack: 0.24, ampRelease: 1.5, velocitySensitivity: 0.9 },
    [lfoTo("filterCutoff", 0.08)]
  ),
  preset(
    "cratelab.nylon-guitar",
    "guitar.nylon",
    "Nylon Classical",
    "Guitar",
    "Natural Spanish classical guitar with the full recorded body and decay.",
    ["nylon", "classical", "acoustic"],
    { tone: 0.75, attack: 0.02, release: 0.4, velocity: 0.85, level: 1 },
    { filterCutoff: 15000, ampRelease: 0.5, velocitySensitivity: 0.85 }
  ),
  preset(
    "cratelab.nylon-guitar",
    "guitar.soft",
    "Soft Nylon",
    "Guitar",
    "Finger-style softness with a darker body resonance.",
    ["soft", "fingerstyle", "warm"],
    { tone: 0.45, attack: 0.03, release: 0.55, velocity: 0.9, level: 0.95 },
    { filterCutoff: 7200, ampRelease: 0.7, velocitySensitivity: 0.9 }
  ),
  preset(
    "cratelab.kalimba",
    "kalimba.natural",
    "Kalimba Natural",
    "World",
    "The original kalimba tine sound with two recorded round robins per key.",
    ["kalimba", "natural", "organic"],
    { tone: 0.8, attack: 0.01, release: 0.35, velocity: 0.8, level: 1 },
    { filterCutoff: 16000, ampRelease: 0.4, velocitySensitivity: 0.8 }
  ),
  preset(
    "cratelab.kalimba",
    "kalimba.bright",
    "Kalimba Spark",
    "World",
    "Brighter, shorter kalimba pluck for melodic sprinkles.",
    ["kalimba", "bright", "short"],
    { tone: 0.95, attack: 0.005, release: 0.18, velocity: 0.7, level: 0.95 },
    { filterCutoff: 18000, ampRelease: 0.22, velocitySensitivity: 0.7 }
  ),
  preset(
    "cratelab.bagpipe",
    "bagpipe.chanter",
    "Bagpipe Chanter",
    "World",
    "The chanter with the recorded drones and a loopable continuous tail.",
    ["bagpipe", "chanter", "folk"],
    { tone: 0.7, attack: 0.05, release: 0.3, velocity: 0.75, level: 0.9 },
    { filterCutoff: 12000, ampAttack: 0.04, ampRelease: 0.35, velocitySensitivity: 0.75 }
  ),
  preset(
    "cratelab.bagpipe",
    "bagpipe.drone",
    "Bagpipe Drone Bed",
    "World",
    "Darker drone-focused treatment for sustained folk textures.",
    ["bagpipe", "drone", "texture"],
    { tone: 0.4, attack: 0.2, release: 0.8, velocity: 0.5, level: 0.85 },
    { filterCutoff: 5200, ampAttack: 0.18, ampRelease: 0.9, velocitySensitivity: 0.5 }
  ),

  // --- Wavetable -----------------------------------------------------------
  preset(
    "cratelab.wt-analog",
    "wt.analog-sweep",
    "Analog Sweep",
    "Lead",
    "Position scan through saw→square→sine with three unison voices.",
    ["wavetable", "sweep", "lead"],
    { position: 0.3, unison: 0.4, detune: 0.3111, tone: 0.6, attack: 0.15, release: 0.5 },
    { wtPosition: 0.28, wtUnison: 3, wtDetune: 14, filterCutoff: 5200, filterEnvAmount: 3800, ampAttack: 0.12, ampRelease: 0.55 }
  ),
  preset(
    "cratelab.wt-analog",
    "wt.analog-pad",
    "Analog Morph Pad",
    "Pad",
    "Slow morphing pad with six unison voices and a wide stereo field.",
    ["wavetable", "pad", "wide"],
    { position: 0.55, unison: 1, detune: 0.4889, tone: 0.42, attack: 0.55, release: 0.7909 },
    { wtPosition: 0.55, wtUnison: 6, wtDetune: 22, wtSpread: 0.95, filterCutoff: 3200, ampAttack: 0.5, ampRelease: 1.8, lfoDepth: 0.18, lfoRate: 0.35 },
    [{ id: "lfo-position", source: "lfo1", target: "wtPosition", amount: 0.28 }]
  ),
  preset(
    "cratelab.wt-analog",
    "wt.analog-pluck",
    "Analog Pluck",
    "Pluck",
    "Short wavetable pluck with a fast filter envelope.",
    ["wavetable", "pluck", "short"],
    { position: 0.1, unison: 0.2, detune: 0.1778, tone: 0.72, attack: 0.002, release: 0.22 },
    { wtPosition: 0.08, wtUnison: 2, wtDetune: 8, filterCutoff: 900, filterEnvAmount: 7000, filterAttack: 0.002, filterDecay: 0.2, filterSustain: 0.05, ampAttack: 0.003, ampDecay: 0.25, ampSustain: 0.1, ampRelease: 0.3 }
  ),
  preset(
    "cratelab.wt-vocal",
    "wt.vocal-ah",
    "Vowel Ah",
    "Pad",
    "Open ah vowel with a slow formant drift.",
    ["vocal", "formant", "pad"],
    { position: 0.12, unison: 0.6, detune: 0.2, tone: 0.55, attack: 0.4, release: 0.7253 },
    { wtPosition: 0.12, wtUnison: 4, filterCutoff: 7000, ampAttack: 0.35, ampRelease: 1.4, lfoDepth: 0.12, lfoRate: 0.25 },
    [{ id: "lfo-vowel", source: "lfo1", target: "wtPosition", amount: 0.22 }]
  ),
  preset(
    "cratelab.wt-vocal",
    "wt.vocal-ee",
    "Vowel Ee",
    "Lead",
    "Bright ee vowel with a tight formant and expressive vibrato.",
    ["vocal", "formant", "lead"],
    { position: 0.7, unison: 0.2, detune: 0.1333, tone: 0.75, attack: 0.05, release: 0.4 },
    { wtPosition: 0.7, wtUnison: 2, wtDetune: 6, filterCutoff: 11000, ampAttack: 0.04, ampRelease: 0.45, lfoDepth: 0.12, lfoRate: 5.4, lfoTarget: "pitch" }
  ),
  preset(
    "cratelab.wt-glass",
    "wt.glass-bell",
    "Glass Bell",
    "Bell",
    "Sparse high partials with a long shimmering tail.",
    ["wavetable", "bell", "glass"],
    { position: 0.35, unison: 0.4, detune: 0.2444, tone: 0.85, attack: 0.002, release: 0.7909 },
    { wtPosition: 0.35, wtUnison: 3, wtDetune: 11, filterCutoff: 15000, ampAttack: 0.002, ampDecay: 0.8, ampSustain: 0.08, ampRelease: 1.8, subLevel: 0 }
  ),
  preset(
    "cratelab.wt-glass",
    "wt.fold-lead",
    "Fold Lead",
    "Lead",
    "Wavefold-style high harmonics for an aggressive digital lead.",
    ["wavetable", "fold", "digital", "lead"],
    { position: 0.78, unison: 0.6, detune: 0.3556, tone: 0.7, attack: 0.01, release: 0.35 },
    { wtPosition: 0.78, wtUnison: 4, wtDetune: 16, filterCutoff: 6500, filterEnvAmount: 4200, filterAttack: 0.01, filterDecay: 0.3, filterSustain: 0.3, ampAttack: 0.008, ampRelease: 0.4 }
  ),

  // --- FM ------------------------------------------------------------------
  preset(
    "cratelab.fm-six",
    "fm.e-piano",
    "FM Electric Piano",
    "Keys",
    "Classic tine electric piano built from a 1:14 bell modulator and a soft body operator.",
    ["fm", "electric-piano", "keys"],
    { index: 0.72, tone: 0.7, attack: 0.004, release: 0.55, lfo: 0 },
    { fmOperatorSet: "fm-e-piano", fmAlgorithm: 1, fmIndexScale: 0.72, filterCutoff: 14000, ampRelease: 0.65 }
  ),
  preset(
    "cratelab.fm-six",
    "fm.glass-bell",
    "FM Glass Bell",
    "Bell",
    "Inharmonic 11:3:7 partial stack with a long bell decay.",
    ["fm", "bell", "glass", "digital"],
    { index: 0.575, tone: 0.9, attack: 0.001, release: 0.7782, lfo: 0 },
    { fmOperatorSet: "fm-glass-bell", fmAlgorithm: 2, fmIndexScale: 1.15, filterCutoff: 17000, ampRelease: 2.1 }
  ),
  preset(
    "cratelab.fm-six",
    "fm.brass",
    "FM Brass Section",
    "Brass",
    "Slow-attack brass built from stacked 1:2:3:4 operators.",
    ["fm", "brass", "section"],
    { index: 0.9, tone: 0.55, attack: 0.1, release: 0.5, lfo: 0.08 },
    { fmOperatorSet: "fm-brass", fmAlgorithm: 3, fmIndexScale: 0.9, filterCutoff: 9500, ampAttack: 0.08, ampRelease: 0.6, lfoDepth: 0.08, lfoRate: 5.2, lfoTarget: "pitch" }
  ),
  preset(
    "cratelab.fm-six",
    "fm.metal",
    "FM Metal Keys",
    "Keys",
    "Clangorous high-ratio operators for metallic keys and industrial plucks.",
    ["fm", "metal", "pluck"],
    { index: 0.675, tone: 0.8, attack: 0.002, release: 0.45, lfo: 0 },
    { fmOperatorSet: "fm-metal", fmAlgorithm: 4, fmIndexScale: 1.35, filterCutoff: 13000, ampRelease: 0.55 }
  ),
  preset(
    "cratelab.fm-six",
    "fm.sub-bass",
    "FM Sub Bass",
    "Bass",
    "One-carrier, low-ratio FM bass with a tight pitch-tracking filter.",
    ["fm", "bass", "sub"],
    { index: 0.45, tone: 0.3, attack: 0.005, release: 0.18, lfo: 0 },
    {
      fmOperatorSet: "fm-e-piano",
      fmAlgorithm: 8,
      fmIndexScale: 0.45,
      fmOp1Ratio: 0.5,
      fmOp2Ratio: 1,
      fmOp2Level: 0.3,
      fmOp3Level: 0,
      fmOp4Level: 0.12,
      fmOp5Level: 0,
      fmOp6Level: 0,
      filterCutoff: 1800,
      filterEnvAmount: 1200,
      ampRelease: 0.2,
    }
  ),

  // --- Granular ------------------------------------------------------------
  preset(
    "cratelab.granular",
    "gr.piano-cloud",
    "Piano Cloud",
    "Texture",
    "Slow cloud of piano grains with a wide stereo spray.",
    ["granular", "piano", "cloud", "ambient"],
    { position: 0.25, density: 0.2051, size: 0.3846, spray: 0.175, pitch: 0.5, tone: 0.65 },
    { grainSource: "piano.C3.hard", grainPosition: 0.25, grainDensity: 18, grainSizeMs: 160, grainSprayMs: 70, grainScan: 0.2, grainSpread: 0.7, ampAttack: 0.25, ampRelease: 1.6, filterCutoff: 8500 }
  ),
  preset(
    "cratelab.granular",
    "gr.violin-mist",
    "Violin Mist",
    "Texture",
    "Dense, short grains from the violin section with a shimmering top.",
    ["granular", "violin", "texture"],
    { position: 0.55, density: 0.5128, size: 0.1154, spray: 0.3, pitch: 0.5, tone: 0.75 },
    { grainSource: "violin.A3.hard", grainPosition: 0.55, grainDensity: 42, grainSizeMs: 55, grainSprayMs: 120, grainScan: -0.15, grainSpread: 0.85, grainPitchJitter: 0.15, ampRelease: 1.1, filterCutoff: 10500 }
  ),
  preset(
    "cratelab.granular",
    "gr.kalimba-spark",
    "Kalimba Spark",
    "Pluck",
    "Short, bright kalimba grains with a random reverse sprinkle.",
    ["granular", "kalimba", "spark"],
    { position: 0.2, density: 0.359, size: 0.0769, spray: 0.05, pitch: 0.75, tone: 0.9 },
    { grainSource: "kalimba.F3.rr1", grainPosition: 0.2, grainDensity: 30, grainSizeMs: 40, grainSprayMs: 20, grainPitchSemis: 12, grainPitchJitter: 0.02, grainReverse: 0.25, ampAttack: 0.005, ampRelease: 1.0, filterCutoff: 16000 }
  ),
  preset(
    "cratelab.granular",
    "gr.bagpipe-drone",
    "Bagpipe Drone",
    "Texture",
    "Low, slow grains from the bagpipe for a folk drone bed.",
    ["granular", "bagpipe", "drone"],
    { position: 0.45, density: 0.1282, size: 0.7436, spray: 0.1, pitch: 0.25, tone: 0.45 },
    { grainSource: "bagpipe.G4", grainPosition: 0.45, grainDensity: 12, grainSizeMs: 300, grainSprayMs: 40, grainPitchSemis: -12, grainScan: 0.05, grainSpread: 0.5, ampAttack: 0.4, ampRelease: 2.2, filterCutoff: 5000 }
  ),
];

export const PRESETS_BY_ID: Record<string, InstrumentPreset> = Object.fromEntries(
  BASE_PRESETS.map((p) => [p.id, p])
);

// Attach the authored presets to their instruments. Keeping this in one place
// means adding a preset never requires editing the instrument definition too.
for (const instrument of INSTRUMENTS) {
  const ids = BASE_PRESETS.filter((preset) => preset.instrumentId === instrument.id).map(
    (preset) => preset.id
  );
  if (ids.length > 0) instrument.presetIds = ids;
}

export function getPreset(id: string): InstrumentPreset | null {
  return PRESETS_BY_ID[id] || getUserPreset(id);
}

export function presetsForInstrument(instrumentId: string): InstrumentPreset[] {
  return BASE_PRESETS.filter((preset) => preset.instrumentId === instrumentId);
}

export function defaultPresetFor(instrument: InstrumentDefinition): InstrumentPreset | null {
  return getPreset(instrument.presetIds[0]) || presetsForInstrument(instrument.id)[0] || null;
}

export function presetCategories(): string[] {
  return Array.from(new Set(BASE_PRESETS.map((preset) => preset.category))).sort();
}

/** Search over name/tags/category/instrument; empty query returns everything. */
export function searchPresets(
  query: string,
  filters: { instrumentId?: string; category?: string; engine?: InstrumentDefinition["engine"] } = {}
): InstrumentPreset[] {
  const q = query.trim().toLowerCase();
  return BASE_PRESETS.filter((preset) => {
    if (filters.instrumentId && preset.instrumentId !== filters.instrumentId) return false;
    if (filters.category && preset.category !== filters.category) return false;
    if (filters.engine) {
      const instrument = getInstrument(preset.instrumentId);
      if (!instrument || instrument.engine !== filters.engine) return false;
    }
    if (!q) return true;
    const instrument = getInstrument(preset.instrumentId);
    const haystack = [
      preset.name,
      preset.description,
      preset.category,
      ...preset.tags,
      instrument?.name || "",
      instrument?.family || "",
      instrument?.engine || "",
      instrument?.description || "",
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });
}

/** Validates every preset's instrument and macro references; used by tests. */
export function validatePresetCatalogue(): string[] {
  const issues: string[] = [];
  const ids = new Set<string>();
  for (const preset of BASE_PRESETS) {
    if (ids.has(preset.id)) issues.push(`duplicate preset id ${preset.id}`);
    ids.add(preset.id);
    const instrument = getInstrument(preset.instrumentId);
    if (!instrument) {
      issues.push(`preset ${preset.id} references unknown instrument ${preset.instrumentId}`);
      continue;
    }
    for (const macroId of Object.keys(preset.macros)) {
      if (!instrument.macros.some((macro) => macro.id === macroId)) {
        issues.push(`preset ${preset.id} sets unknown macro ${macroId}`);
      }
    }

    for (const route of preset.modMatrix) {
      if (!route.id || !route.source || !route.target || !Number.isFinite(route.amount)) {
        issues.push(`preset ${preset.id} has an invalid mod route`);
      }
    }
  }
  for (const instrument of INSTRUMENTS) {
    for (const id of instrument.presetIds) {
      if (!PRESETS_BY_ID[id]) issues.push(`instrument ${instrument.id} references missing preset ${id}`);
    }
  }
  return issues;
}
