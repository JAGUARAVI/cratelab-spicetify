import type { SampleAnalysis, SampleRole } from "./types";
import { isPercussiveRole } from "./features";

/**
 * Automatic "smart collections".
 *
 * Each collection is a named predicate over measured analysis data. They are
 * computed on demand (never stored as arbitrary membership) so they always
 * reflect the current library and analysis records.
 */

export interface CollectionItem {
  id: string;
  /** Library asset type when known (authoritative for built-in packs). */
  assetType?: string;
  analysis: SampleAnalysis;
}

export interface AutoCollection {
  id: string;
  name: string;
  description: string;
  /** Higher priority collections are shown first. */
  order: number;
  matches: (item: CollectionItem) => boolean;
}

function roleIn(roles: SampleRole[]) {
  return (item: CollectionItem): boolean => roles.includes(item.analysis.role);
}

function tempoBetween(min: number, max: number) {
  return (item: CollectionItem): boolean => {
    const bpm = item.analysis.bpm;
    return bpm !== null && item.analysis.bpmConfidence >= 0.2 && bpm >= min && bpm < max;
  };
}

export const AUTO_COLLECTIONS: AutoCollection[] = [
  {
    id: "auto.loops",
    name: "Loops",
    description: "Material that reads as a musical loop (steady grid, multiple hits).",
    order: 1,
    matches: (item) => item.analysis.isLoop,
  },
  {
    id: "auto.one-shots",
    name: "One-shots",
    description: "Short single-hit samples.",
    order: 2,
    matches: (item) => !item.analysis.isLoop && item.analysis.durationSec <= 2,
  },
  {
    id: "auto.drums.kick",
    name: "Kicks & 808s",
    description: "Low drum one-shots (kick, sub/808).",
    order: 10,
    matches: roleIn(["kick", "808"]),
  },
  {
    id: "auto.drums.snare",
    name: "Snares & Claps",
    description: "Noisy mid-range drum one-shots.",
    order: 11,
    matches: roleIn(["snare"]),
  },
  {
    id: "auto.drums.hat",
    name: "Hats",
    description: "High-frequency drum one-shots.",
    order: 12,
    matches: roleIn(["hat"]),
  },
  {
    id: "auto.drums.perc",
    name: "Percussion",
    description: "Tonal or auxiliary percussion hits.",
    order: 13,
    matches: roleIn(["perc"]),
  },
  {
    id: "auto.bass",
    name: "Bass",
    description: "Low melodic material (below A2).",
    order: 20,
    matches: roleIn(["bass"]),
  },
  {
    id: "auto.keys",
    name: "Keys & Chords",
    description: "Polyphonic harmonic material.",
    order: 21,
    matches: roleIn(["keys"]),
  },
  {
    id: "auto.pluck",
    name: "Plucks & Mallets",
    description: "Short, fast-attack tonal one-shots.",
    order: 22,
    matches: roleIn(["pluck"]),
  },
  {
    id: "auto.pad",
    name: "Pads & Strings",
    description: "Slow-attack sustained material.",
    order: 23,
    matches: roleIn(["pad"]),
  },
  {
    id: "auto.brass",
    name: "Brass",
    description: "Sustained mid-range harmonic material.",
    order: 24,
    matches: roleIn(["brass"]),
  },
  {
    id: "auto.vocal",
    name: "Vocals",
    description: "Monophonic material with vocal-like vibrato.",
    order: 25,
    matches: roleIn(["vocal"]),
  },
  {
    id: "auto.fx",
    name: "FX & Textures",
    description: "Non-melodic risers, impacts and drones.",
    order: 26,
    matches: roleIn(["fx"]),
  },
  {
    id: "auto.tempo.60-80",
    name: "60–80 BPM",
    description: "Downtempo material.",
    order: 30,
    matches: tempoBetween(60, 80),
  },
  {
    id: "auto.tempo.80-100",
    name: "80–100 BPM",
    description: "Boom-bap / soul tempo range.",
    order: 31,
    matches: tempoBetween(80, 100),
  },
  {
    id: "auto.tempo.100-120",
    name: "100–120 BPM",
    description: "Mid-tempo range.",
    order: 32,
    matches: tempoBetween(100, 120),
  },
  {
    id: "auto.tempo.120-140",
    name: "120–140 BPM",
    description: "House / trap range.",
    order: 33,
    matches: tempoBetween(120, 140),
  },
  {
    id: "auto.tempo.140-180",
    name: "140–180 BPM",
    description: "Fast material.",
    order: 34,
    matches: tempoBetween(140, 180),
  },
  {
    id: "auto.key.minor",
    name: "Minor keys",
    description: "Material detected in a minor key.",
    order: 40,
    matches: (item) => item.analysis.key?.mode === "minor",
  },
  {
    id: "auto.key.major",
    name: "Major keys",
    description: "Material detected in a major key.",
    order: 41,
    matches: (item) => item.analysis.key?.mode === "major",
  },
  {
    id: "auto.texture.bright",
    name: "Bright",
    description: "High spectral centroid / airy material.",
    order: 50,
    matches: (item) => item.analysis.spectral.brightness === "bright",
  },
  {
    id: "auto.texture.dark",
    name: "Dark",
    description: "Low spectral centroid / bass-heavy material.",
    order: 51,
    matches: (item) => item.analysis.spectral.brightness === "dark",
  },
  {
    id: "auto.texture.swing",
    name: "Swung",
    description: "Grooves with measurable swing (off-beat 8th > 54%).",
    order: 52,
    matches: (item) => Boolean(item.analysis.groove && item.analysis.groove.confidence >= 0.4 && item.analysis.groove.swingRatio > 0.54),
  },
  {
    id: "auto.mix.mono",
    name: "Mono",
    description: "Effectively mono (width < 8%).",
    order: 60,
    matches: (item) => item.analysis.stereoWidth < 0.08,
  },
  {
    id: "auto.mix.wide",
    name: "Wide",
    description: "Wide stereo material (width > 35%).",
    order: 61,
    matches: (item) => item.analysis.stereoWidth > 0.35,
  },
  {
    id: "auto.mix.loud",
    name: "Loud / Compressed",
    description: "Low crest factor (already compressed).",
    order: 62,
    matches: (item) => item.analysis.loudness.crestFactorDb < 8 && !item.analysis.loudness.isSilent,
  },
  {
    id: "auto.mix.dynamic",
    name: "Dynamic",
    description: "High crest factor with healthy headroom.",
    order: 63,
    matches: (item) => item.analysis.loudness.crestFactorDb > 16,
  },
];

export interface CollectionMatch {
  collection: AutoCollection;
  items: CollectionItem[];
}

/** Groups items into every collection that matches, ordered by priority. */
export function buildAutoCollections(items: CollectionItem[]): CollectionMatch[] {
  return AUTO_COLLECTIONS.slice()
    .sort((a, b) => a.order - b.order)
    .map((collection) => ({
      collection,
      items: items.filter((item) => {
        try {
          return collection.matches(item);
        } catch {
          return false;
        }
      }),
    }))
    .filter((match) => match.items.length > 0);
}

/** Counts per collection id, for sidebar badges. */
export function collectionCounts(items: CollectionItem[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const match of buildAutoCollections(items)) {
    counts[match.collection.id] = match.items.length;
  }
  return counts;
}

/** Collections that treat percussion differently are still real predicates. */
export function isPercussiveCollection(collection: AutoCollection): boolean {
  return collection.id.startsWith("auto.drums.");
}

export { isPercussiveRole };

