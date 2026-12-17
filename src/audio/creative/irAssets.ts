/**
 * Real, measured impulse responses bundled with CrateLab.
 *
 * These are genuine room / plate / spring / loudspeaker captures, not
 * procedurally generated tails. Sources and licences are recorded here and in
 * `docs/audio-manifest.json`; the build inlines each WAV as a data URL so the
 * convolution engine works offline inside Spotify with no asset server.
 *
 * Processing applied for shipping: 48 kHz conversion, 16-bit PCM conversion,
 * tail truncation (with a short fade to avoid a click) and a fixed gain that
 * brings every capture to a comparable peak. No synthetic content was added.
 */
import royalBallroom from "../../assets/creative-fx/ir/royal-ballroom-hall.wav";
import pantheon from "../../assets/creative-fx/ir/pantheon-cathedral.wav";
import connerPlate from "../../assets/creative-fx/ir/conner-plate.wav";
import hgSpring from "../../assets/creative-fx/ir/hg-spring-tank.wav";
import jesterCab from "../../assets/creative-fx/ir/jester-4x12-v30.wav";

export type IrId =
  | "royal-ballroom"
  | "pantheon-cathedral"
  | "conner-plate"
  | "hg-spring-tank"
  | "jester-4x12-v30";

export type IrKind = "hall" | "cathedral" | "plate" | "spring" | "cabinet";

export interface IrAssetDef {
  id: IrId;
  name: string;
  kind: IrKind;
  description: string;
  /** Inlined WAV data URL (build loader: `.wav` -> dataurl). */
  dataUrl: string;
  /** Original capture sample rate. */
  sourceSampleRate: number;
  /** Channels in the shipped file. */
  channels: number;
  /** Shipped duration in seconds (after tail truncation). */
  durationSec: number;
  /** Peak-normalisation gain applied when the AudioBuffer is created. */
  gain: number;
  license: "MIT" | "CC0-1.0";
  author: string;
  source: string;
  sourceUrl: string;
}

export const IR_ASSETS: Record<IrId, IrAssetDef> = {
  "royal-ballroom": {
    id: "royal-ballroom",
    name: "Royal Ballroom",
    kind: "hall",
    description: "Warm hotel-ballroom tail with a broad, musical decay.",
    dataUrl: royalBallroom,
    sourceSampleRate: 48000,
    channels: 2,
    durationSec: 3.0,
    gain: 1.0439,
    license: "MIT",
    author: "Conner (itsmusician IR-Library)",
    source: "Rooms/Commercial/Hotels/Ballrooms/Royal Ballroom.wav",
    sourceUrl: "https://github.com/itsmusician/IR-Library",
  },
  "pantheon-cathedral": {
    id: "pantheon-cathedral",
    name: "The Pantheon, Rome",
    kind: "cathedral",
    description: "Vast stone rotunda: long, dark, cathedral-scale decay.",
    dataUrl: pantheon,
    sourceSampleRate: 48000,
    channels: 2,
    durationSec: 4.5,
    gain: 0.9059,
    license: "MIT",
    author: "Conner (itsmusician IR-Library)",
    source: "Rooms/Historical/Landmarks/The Pantheon (Rome)/The Pantheon Optimal.wav",
    sourceUrl: "https://github.com/itsmusician/IR-Library",
  },
  "conner-plate": {
    id: "conner-plate",
    name: "Vintage Plate I",
    kind: "plate",
    description: "Dense, bright metal-plate diffusion for vocals and drums.",
    dataUrl: connerPlate,
    sourceSampleRate: 192000,
    channels: 2,
    durationSec: 2.8,
    gain: 2.1156,
    license: "MIT",
    author: "Conner (itsmusician IR-Library)",
    source: "Plates/Conner Plate I/Conner Plate I Impacts/Conner Plate I Soft Mallet Medium.wav",
    sourceUrl: "https://github.com/itsmusician/IR-Library",
  },
  "hg-spring-tank": {
    id: "hg-spring-tank",
    name: "HG Spring Tank",
    kind: "spring",
    description: "Physical spring-tank capture with chirpy, boingy resonance.",
    dataUrl: hgSpring,
    sourceSampleRate: 96000,
    channels: 2,
    durationSec: 3.4,
    gain: 0.9008,
    license: "MIT",
    author: "Conner (itsmusician IR-Library)",
    source: "Springs/HG Spring/HG Spring Stereo Soft.wav",
    sourceUrl: "https://github.com/itsmusician/IR-Library",
  },
  "jester-4x12-v30": {
    id: "jester-4x12-v30",
    name: "4x12 Vintage 30",
    kind: "cabinet",
    description: "SM57 close-mic capture of a modified 4x12 (Celestion V30).",
    dataUrl: jesterCab,
    sourceSampleRate: 48000,
    channels: 1,
    durationSec: 1.19625,
    gain: 0.9,
    license: "CC0-1.0",
    author: "Jester Dyne Productions",
    source: "Jester's Brutal IR Pack 1.0 — Impulses/48kHz/1_Cookie_Monster.wav",
    sourceUrl: "https://jester-dyne-productions.com/brutal-ir-pack/",
  },
};

export const IR_LIST: IrAssetDef[] = Object.values(IR_ASSETS);

/** Space presets shown in the IR Convolution node. */
export const CONVOLUTION_SPACES: Array<{ value: IrId; label: string }> = [
  { value: "royal-ballroom", label: "Royal Ballroom" },
  { value: "pantheon-cathedral", label: "Pantheon Cathedral" },
  { value: "conner-plate", label: "Vintage Plate" },
  { value: "hg-spring-tank", label: "HG Spring Tank" },
];

export function isIrId(value: unknown): value is IrId {
  return typeof value === "string" && value in IR_ASSETS;
}
