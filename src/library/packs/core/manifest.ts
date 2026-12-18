import type { DrumLaneId } from "../../../types";
import { ASSET_CATEGORIES, AssetType, DRUM_LANE_IDS, SampleAsset, SamplePack } from "../../types";
import { CORE_ASSET_DEFS, CORE_AUDIO } from "./generated";

/**
 * The built-in, legally clean DAWgify Core pack.
 *
 * Assets are either original synthesis from `scripts/generate-library-audio.py`
 * or accepted real recordings whose licence permits commercial use and raw-file
 * redistribution (CC0/public-domain, or CC BY with attribution). Per-asset
 * provenance comes from `generated.ts`; see `src/library/packs/LICENSES.md` and
 * `NOTICE.md`. Audio is imported as data URLs at build time, so the library
 * works offline inside Spotify with no asset server.
 */

export const CORE_AUTHOR = "DAWgify";
export const CORE_SOURCE = "Procedurally synthesized by DAWgify (scripts/generate-library-audio.py)";
export const CORE_MIXED_LICENSE_NOTE =
  "Mixed licences: original DAWgify synthesis plus licensed real recordings. See LICENSES.md.";

type CorePackKind = "drums" | "instruments" | "loops" | "fx" | "vocals";

const PACK_META: Record<
  CorePackKind,
  {
    id: string;
    name: string;
    description: string;
    tags: string[];
  }
> = {
  drums: {
    id: "dawgify-core-drums",
    name: "DAWgify Core — Drum Kits",
    description:
      "Six drum kits (TR-808 Trap, TR-909 House, MPC60 Boom-Bap, Acoustic Room, Lo-Fi Tape, Stadium 808) with six lanes each. Acoustic Room, MPC60 Boom-Bap and Lo-Fi Tape use real CC0 drum recordings; the 808/909 electronic kits and every sub lane are synthesized.",
    tags: ["drums", "kits", "808", "909", "boom-bap", "lofi", "acoustic"],
  },
  instruments: {
    id: "dawgify-core-instruments",
    name: "DAWgify Core — Instruments",
    description:
      "42 melodic and bass one-shots: sub/reese/upright/FM/acid basses, Rhodes, Wurlitzer, Juno pads, bells, plucks, marimba, kalimba, brass, guitars and synth leads. Real recordings replace acoustic, electromechanical and plucked instruments; pure synth voices stay synthesized.",
    tags: ["one-shots", "bass", "keys", "pads", "plucks", "brass", "melodic"],
  },
  loops: {
    id: "dawgify-core-loops",
    name: "DAWgify Core — Loops",
    description:
      "Twelve tempo-tagged loops: boom-bap, trap, house and lo-fi drums, Rhodes/Juno/Wurlitzer chord loops, sub and acid bass loops, a pluck melody, vocal chops and an ambient pad. Performed material uses accepted real recordings where the source is acoustic or electromechanical.",
    tags: ["loops", "drums", "chords", "bass", "melodic", "vocal"],
  },
  fx: {
    id: "dawgify-core-fx",
    name: "DAWgify Core — FX",
    description:
      "Eighteen transition and texture effects: risers, downlifters, impacts, sub drops, reverse cymbal, tape stop, vinyl crackle, whooshes, glitches, drones and sparkles. Inherently synthetic effects stay synthesized; natural foley and vinyl textures use real recordings.",
    tags: ["fx", "riser", "impact", "transition", "texture", "foley"],
  },
  vocals: {
    id: "dawgify-core-vocals",
    name: "DAWgify Core — Vocal Chops",
    description:
      "Twelve vocal chops: oohs, aahs, hums, hooks, stacked harmonies and two short riffs, built from real sung recordings with their source and licence recorded per asset.",
    tags: ["vocals", "chops", "hooks", "harmony", "soul"],
  },
};

interface KitDefinition {
  kitId: string;
  name: string;
  description: string;
  tags: string[];
}

export const CORE_KITS: KitDefinition[] = [
  {
    kitId: "808-trap",
    name: "TR-808 Trap",
    description: "Dark long-tail trap kit with booming 808 sub, tight snare and metallic hats.",
    tags: ["trap", "808", "dark", "modern"],
  },
  {
    kitId: "909-house",
    name: "TR-909 House",
    description: "Punchy club kit with clap-layered snare and bright open hats.",
    tags: ["house", "909", "club", "punchy"],
  },
  {
    kitId: "mpc60-boombap",
    name: "MPC60 Boom-Bap",
    description: "Dusty 12-bit boom-bap kit with a fat kick and woody snare.",
    tags: ["boom-bap", "mpc60", "dusty", "90s"],
  },
  {
    kitId: "acoustic-room",
    name: "Acoustic Room",
    description: "Natural room-style kit with a woody kick, roomy snare and airy hats.",
    tags: ["acoustic", "live", "room", "organic"],
  },
  {
    kitId: "lofi-tape",
    name: "Lo-Fi Tape",
    description: "Warm cassette kit with soft saturated kick and muffled snare.",
    tags: ["lofi", "tape", "warm", "chill"],
  },
  {
    kitId: "stadium-808",
    name: "Stadium 808",
    description: "Huge arena 808 kit with long booms, gated snare and soaring hats.",
    tags: ["stadium", "808", "huge", "anthem"],
  },
];

function laneAssetId(kitId: string, lane: DrumLaneId): string {
  return `core.drums.${kitId}-${lane}`;
}

const CORE_ASSETS_BY_PACK: Record<CorePackKind, SampleAsset[]> = {
  drums: [],
  instruments: [],
  loops: [],
  fx: [],
  vocals: [],
};

const CORE_FILES_BY_PACK: Record<CorePackKind, string[]> = {
  drums: [],
  instruments: [],
  loops: [],
  fx: [],
  vocals: [],
};

for (const def of CORE_ASSET_DEFS) {
  const packKind = def.pack as CorePackKind;
  if (!PACK_META[packKind]) continue;
  const meta = PACK_META[packKind];
  const asset: SampleAsset = {
    id: def.id,
    packId: meta.id,
    name: def.name,
    type: def.type as AssetType,
    file: def.file,
    durationSec: def.durationSec,
    bpm: def.bpm,
    key: def.key,
    rootNote: def.rootNote,
    tags: def.tags,
    license: def.license ?? "original",
    author: def.author ?? CORE_AUTHOR,
    source: def.source ?? CORE_SOURCE,
    sourceUrl: def.sourceUrl,
    attribution: def.attribution,
    licenseUrl: def.licenseUrl,
    description: def.description,
    waveformPeaks: def.waveformPeaks,
    drumLane: def.drumLane as DrumLaneId | undefined,
    channels: def.channels,
    sampleRate: def.sampleRate,
    sizeBytes: def.sizeBytes,
  };
  CORE_ASSETS_BY_PACK[packKind].push(asset);
  CORE_FILES_BY_PACK[packKind].push(def.file);
}

// Drum-kit definition assets map each lane to the generated one-shot id.
for (const kit of CORE_KITS) {
  const kitLanes: Partial<Record<DrumLaneId, string>> = {};
  for (const lane of DRUM_LANE_IDS) {
    kitLanes[lane] = laneAssetId(kit.kitId, lane);
  }
  const kitIsMixed = Object.values(kitLanes).some((assetId) => {
    const laneAsset = CORE_ASSETS_BY_PACK.drums.find((asset) => asset.id === assetId);
    return laneAsset ? laneAsset.license !== "original" : false;
  });
  CORE_ASSETS_BY_PACK.drums.push({
    id: `core.kits.${kit.kitId}`,
    packId: PACK_META.drums.id,
    name: kit.name,
    type: "drumkit",
    file: `kits/${kit.kitId}`,
    tags: [...kit.tags, "kit", "drumkit"],
    license: kitIsMixed ? "mixed" : "original",
    author: CORE_AUTHOR,
    source: kitIsMixed ? CORE_MIXED_LICENSE_NOTE : CORE_SOURCE,
    description: `${kit.description} Six lanes: kick, 808 sub, snare, closed hat, open hat and perc.`,
    kitLanes,
  });
}

function audioForPack(kind: CorePackKind): Record<string, string> {
  const audio: Record<string, string> = {};
  for (const file of CORE_FILES_BY_PACK[kind]) {
    const url = CORE_AUDIO[file];
    if (typeof url === "string" && url) audio[file] = url;
  }
  return audio;
}

export const CORE_PACKS: SamplePack[] = (Object.keys(PACK_META) as CorePackKind[]).map((kind) => {
  const meta = PACK_META[kind];
  const assets = CORE_ASSETS_BY_PACK[kind];
  const isMixed = assets.some((asset) => asset.license !== "original");
  return {
    id: meta.id,
    name: meta.name,
    version: "1.0.0",
    schemaVersion: 1,
    description: meta.description,
    author: CORE_AUTHOR,
    license: isMixed ? "mixed" : "original",
    tags: meta.tags,
    builtin: true,
    createdAt: 1797379200000, // 2026-12-16: stable build timestamp for sorting
    audio: audioForPack(kind),
    assets,
  };
});

/** Asset ids grouped by lane for each core kit (used by the pack manager UI). */
export function getCoreKitLaneMap(kitAssetId: string): Partial<Record<DrumLaneId, string>> {
  for (const pack of CORE_PACKS) {
    const kit = pack.assets.find((a) => a.id === kitAssetId && a.type === "drumkit");
    if (kit?.kitLanes) return kit.kitLanes;
  }
  return {};
}

export const CORE_STATS = {
  packs: CORE_PACKS.length,
  assets: CORE_PACKS.reduce((sum, p) => sum + p.assets.length, 0),
  audioBytes: CORE_ASSET_DEFS.reduce((sum, a) => sum + a.sizeBytes, 0),
  kits: CORE_KITS.length,
  categories: ASSET_CATEGORIES.map((c) => ({
    id: c.id,
    count: CORE_PACKS.reduce(
      (sum, p) => sum + p.assets.filter((a) => c.types.includes(a.type)).length,
      0
    ),
  })),
};
