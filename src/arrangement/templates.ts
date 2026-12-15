import { DawTrack, Marker, SynthStep, TimeSignature } from "../types";
import { createNewDawTrack } from "../audio/DawTransport";
import { getDefaultSynthPatch } from "../audio/ProSynthEngine";

/**
 * Arrangement templates — complete, musically usable starting points rather
 * than empty tracks. Each template owns its tracks (fresh IDs, so applying one
 * twice never cross-links events) plus tempo, meter, swing and section markers.
 */

export interface ArrangementTemplate {
  id: string;
  name: string;
  description: string;
  bpm: number;
  bars: number;
  swing: number;
  timeSignature: TimeSignature;
  markers: Marker[];
  build: () => DawTrack[];
  /** Optional suggested drum kit id. */
  drumKit?: string;
}

function grid(spec: Partial<Record<keyof ReturnType<typeof emptyGrid>, number[]>>, length = 32) {
  const out = emptyGrid(length);
  for (const [lane, steps] of Object.entries(spec)) {
    if (!steps) continue;
    for (const s of steps) {
      if (s >= 0 && s < length) out[lane as keyof typeof out][s] = true;
    }
  }
  return out;
}

function emptyGrid(length = 32) {
  return {
    kick: new Array<boolean>(length).fill(false),
    sub808: new Array<boolean>(length).fill(false),
    snare: new Array<boolean>(length).fill(false),
    hatClosed: new Array<boolean>(length).fill(false),
    hatOpen: new Array<boolean>(length).fill(false),
    perc: new Array<boolean>(length).fill(false),
  };
}

function notes(list: [step: number, midi: number, length: number, velocity?: number][]): SynthStep[] {
  return list.map(([step, midi, length, velocity]) => ({
    step,
    midi,
    lengthSteps: length,
    velocity: velocity ?? 0.82,
  }));
}

function marker(beat: number, name: string, kind: Marker["kind"] = "section"): Marker {
  return {
    id: `mk-${kind}-${beat}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    beat,
    name,
    kind,
  };
}

export const ARRANGEMENT_TEMPLATES: ArrangementTemplate[] = [
  {
    id: "boombap-90",
    name: "Boom-Bap Starter (8 bars)",
    description: "90 BPM MPC swing, dusty keys, warm 808 sub and a sampled-chop lane ready for audio.",
    bpm: 90,
    bars: 8,
    swing: 0.12,
    timeSignature: { numerator: 4, denominator: 4 },
    drumKit: "boombap-mpc",
    markers: [
      marker(0, "Intro"),
      marker(8, "Verse 1"),
      marker(16, "Hook"),
      marker(24, "Verse 2"),
    ],
    build: () => {
      const tracks: DawTrack[] = [];
      const chops = createNewDawTrack("sampler", 0, "Main Chops");
      const drums = createNewDawTrack("drums", 1, "Boom-Bap Drums");
      const bass = createNewDawTrack("synth", 2, "Upright Sub");
      const keys = createNewDawTrack("synth", 3, "Dusty Keys");

      drums.drumGrid = grid({
        kick: [0, 6, 10, 16, 22, 26],
        snare: [4, 12, 20, 28],
        hatClosed: [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30],
        hatOpen: [7, 15, 23, 31],
        perc: [3, 11, 19, 27],
      });
      drums.volume = 0.72;

      bass.synthVoice = "moog808";
      bass.synthPatch = {
        ...getDefaultSynthPatch("moog808"),
        filterCutoff: 780,
        ampRelease: 0.35,
        glideMs: 35,
      };
      bass.volume = 0.62;
      bass.synthSteps = notes([
        [0, 33, 6, 0.86],
        [6, 36, 4, 0.78],
        [12, 31, 6, 0.8],
        [18, 33, 4, 0.74],
        [24, 29, 8, 0.82],
        [34, 31, 5, 0.76],
        [44, 33, 4, 0.8],
        [48, 36, 8, 0.84],
      ]);

      keys.synthVoice = "lofiKeys";
      keys.synthPatch = {
        ...getDefaultSynthPatch("lofiKeys"),
        filterCutoff: 2600,
        lfoRate: 0.3,
        lfoDepth: 0.18,
        chorusMix: 0.35,
      };
      keys.volume = 0.5;
      keys.sendToFx = true;
      keys.synthSteps = notes([
        [0, 57, 8, 0.7],
        [0, 60, 8, 0.66],
        [0, 64, 8, 0.64],
        [0, 67, 8, 0.6],
        [16, 55, 8, 0.68],
        [16, 59, 8, 0.62],
        [16, 62, 8, 0.6],
        [16, 65, 8, 0.58],
        [32, 53, 8, 0.7],
        [32, 57, 8, 0.64],
        [32, 60, 8, 0.62],
        [32, 64, 8, 0.6],
        [48, 55, 8, 0.68],
        [48, 59, 8, 0.62],
        [48, 62, 8, 0.6],
        [48, 67, 8, 0.58],
        [64, 57, 8, 0.7],
        [64, 60, 8, 0.64],
        [64, 64, 8, 0.62],
        [64, 67, 8, 0.6],
        [80, 55, 8, 0.68],
        [80, 59, 8, 0.62],
        [80, 62, 8, 0.6],
        [80, 65, 8, 0.58],
        [96, 53, 8, 0.7],
        [96, 57, 8, 0.64],
        [96, 60, 8, 0.62],
        [96, 64, 8, 0.6],
        [112, 55, 8, 0.68],
        [112, 59, 8, 0.62],
        [112, 62, 8, 0.6],
        [112, 67, 8, 0.58],
      ]);
      keys.synthSteps!.forEach((n) => {
        if (n.step >= 64) n.lengthSteps = 8;
      });

      tracks.push(chops, drums, bass, keys);
      return tracks;
    },
  },
  {
    id: "trap-808-140",
    name: "Trap 808 (8 bars)",
    description: "140 BPM trap drums, sliding 808 bass and a sparse pluck melody with FX sends.",
    bpm: 140,
    bars: 8,
    swing: 0,
    timeSignature: { numerator: 4, denominator: 4 },
    drumKit: "trap-808",
    markers: [marker(0, "Intro"), marker(8, "Drop"), marker(24, "Switch-Up")],
    build: () => {
      const tracks: DawTrack[] = [];
      const chops = createNewDawTrack("sampler", 0, "Vocal Chops");
      const drums = createNewDrumTrap();
      const bass = createNewDawTrack("synth", 2, "808 Slide");
      const pluck = createNewDawTrack("synth", 3, "Bell Pluck");

      bass.synthVoice = "donSub";
      bass.synthPatch = {
        ...getDefaultSynthPatch("donSub"),
        filterCutoff: 1400,
        glideMs: 90,
        ampRelease: 0.5,
      };
      bass.volume = 0.7;
      bass.synthSteps = notes([
        [0, 29, 8],
        [8, 29, 4],
        [12, 31, 4],
        [16, 29, 6],
        [24, 26, 8],
        [32, 24, 8],
        [40, 26, 4],
        [44, 29, 4],
        [48, 31, 8],
        [56, 29, 8],
        [64, 29, 6],
        [72, 31, 6],
        [80, 33, 8],
        [96, 31, 8],
        [112, 29, 8],
      ]);

      pluck.synthVoice = "crystalBell";
      pluck.synthPatch = {
        ...getDefaultSynthPatch("crystalBell"),
        filterCutoff: 5200,
        ampRelease: 1.2,
        shimmerMix: 0.4,
        lfoRate: 0.22,
        lfoDepth: 0.3,
      };
      pluck.volume = 0.4;
      pluck.sendToFx = true;
      pluck.synthSteps = notes([
        [4, 72, 2, 0.62],
        [7, 76, 2, 0.55],
        [11, 79, 3, 0.6],
        [18, 74, 2, 0.55],
        [22, 77, 3, 0.58],
        [36, 72, 2, 0.6],
        [39, 76, 2, 0.54],
        [43, 81, 3, 0.58],
        [52, 79, 3, 0.56],
        [68, 74, 2, 0.6],
        [71, 77, 2, 0.54],
        [75, 81, 3, 0.58],
        [84, 76, 3, 0.56],
        [100, 72, 2, 0.6],
        [103, 76, 2, 0.55],
        [107, 79, 3, 0.6],
        [116, 77, 3, 0.56],
      ]);

      tracks.push(chops, drums, bass, pluck);
      return tracks;
    },
  },
  {
    id: "lofi-82",
    name: "Lo-Fi Keys (8 bars)",
    description: "82 BPM swung lo-fi chords, soft drums and a mellow sub — perfect for chopping over.",
    bpm: 82,
    bars: 8,
    swing: 0.2,
    timeSignature: { numerator: 4, denominator: 4 },
    drumKit: "boombap-mpc",
    markers: [marker(0, "Intro"), marker(8, "Verse"), marker(24, "Outro")],
    build: () => {
      const tracks: DawTrack[] = [];
      const chops = createNewDawTrack("sampler", 0, "Sample Chop");
      const drums = createNewDawTrack("drums", 1, "Soft Drums");
      const keys = createNewDawTrack("synth", 2, "Lo-Fi Keys");
      const bass = createNewDawTrack("synth", 3, "Sub");

      drums.drumGrid = grid({
        kick: [0, 10, 16, 26],
        snare: [4, 12, 20, 28],
        hatClosed: [0, 3, 6, 9, 12, 15, 18, 21, 24, 27, 30],
        perc: [14, 31],
      });
      drums.volume = 0.58;

      keys.synthVoice = "lofiKeys";
      keys.synthPatch = {
        ...getDefaultSynthPatch("lofiKeys"),
        filterCutoff: 1900,
        lfoRate: 0.18,
        lfoDepth: 0.22,
        chorusMix: 0.5,
        ampRelease: 1.1,
      };
      keys.volume = 0.58;
      keys.sendToFx = true;
      const chords: number[][] = [
        [53, 57, 60, 64],
        [55, 59, 62, 65],
        [53, 57, 60, 64],
        [51, 55, 58, 62],
        [48, 52, 55, 59],
        [50, 53, 57, 60],
        [48, 52, 55, 59],
        [46, 50, 53, 57],
      ];
      const steps: SynthStep[] = [];
      chords.forEach((chord, bar) => {
        chord.forEach((midi, toneIndex) =>
          steps.push({
            step: bar * 16 + 2,
            midi,
            lengthSteps: 12,
            velocity: 0.6 + ((bar + toneIndex) % 3) * 0.025,
          })
        );
      });
      keys.synthSteps = steps;

      bass.synthVoice = "junoPad";
      bass.synthPatch = { ...getDefaultSynthPatch("junoPad"), filterCutoff: 420, ampRelease: 0.6 };
      bass.volume = 0.42;
      bass.synthSteps = notes([
        [0, 41, 14, 0.7],
        [16, 43, 14, 0.66],
        [32, 41, 14, 0.68],
        [48, 39, 14, 0.64],
        [64, 36, 14, 0.7],
        [80, 38, 14, 0.66],
        [96, 36, 14, 0.68],
        [112, 34, 16, 0.64],
      ]);

      tracks.push(chops, drums, keys, bass);
      return tracks;
    },
  },
  {
    id: "empty-8",
    name: "Empty 8-Bar Session",
    description: "One sampler, one drum and one synth track, 8 bars at 120 BPM.",
    bpm: 120,
    bars: 8,
    swing: 0,
    timeSignature: { numerator: 4, denominator: 4 },
    markers: [],
    build: () => [
      createNewDawTrack("sampler", 0, "Chops"),
      createNewDawTrack("drums", 1, "Drums"),
      createNewDawTrack("synth", 2, "Synth"),
    ],
  },
  {
    id: "waltz-3-4",
    name: "3/4 Waltz Idea (8 bars)",
    description: "3/4 meter demo: brushed hats, upright bass and a simple melody in F minor.",
    bpm: 104,
    bars: 8,
    swing: 0.08,
    timeSignature: { numerator: 3, denominator: 4 },
    markers: [marker(0, "A"), marker(12, "B"), marker(24, "A'")],
    build: () => {
      const tracks: DawTrack[] = [];
      const chops = createNewDawTrack("sampler", 0, "Chops");
      const drums = createNewDawTrack("drums", 1, "Waltz Drums");
      const bass = createNewDawTrack("synth", 2, "Upright Bass");
      const lead = createNewDawTrack("synth", 3, "Lead");

      // 3/4 = 12 sixteenth steps per bar; 2-bar pattern = 24 steps.
      drums.drumGrid = grid(
        {
          kick: [0, 12],
          snare: [4, 8, 16, 20],
          hatClosed: [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22],
        },
        24
      );
      drums.volume = 0.55;

      bass.synthVoice = "junoPad";
      bass.synthPatch = { ...getDefaultSynthPatch("junoPad"), filterCutoff: 520, ampRelease: 0.5 };
      bass.volume = 0.6;
      bass.synthSteps = notes([
        [0, 41, 6],
        [6, 48, 6],
        [12, 41, 6],
        [18, 44, 6],
        [24, 39, 6],
        [30, 46, 6],
        [36, 39, 6],
        [42, 43, 6],
        [48, 41, 4],
        [54, 48, 4],
        [60, 41, 4],
        [66, 44, 4],
      ]);

      lead.synthVoice = "rhodes";
      lead.synthPatch = { ...getDefaultSynthPatch("rhodes"), filterCutoff: 3400, chorusMix: 0.3 };
      lead.volume = 0.48;
      lead.sendToFx = true;
      lead.synthSteps = notes([
        [2, 72, 4, 0.7],
        [6, 75, 4, 0.66],
        [10, 77, 3, 0.64],
        [14, 75, 4, 0.62],
        [20, 72, 4, 0.68],
        [26, 70, 4, 0.62],
        [32, 68, 6, 0.66],
        [38, 72, 4, 0.6],
        [44, 75, 4, 0.64],
        [50, 77, 4, 0.62],
        [56, 75, 4, 0.6],
        [62, 72, 6, 0.58],
      ]);

      tracks.push(chops, drums, bass, lead);
      return tracks;
    },
  },
];

function createNewDrumTrap(): DawTrack {
  const drums = createNewDawTrack("drums", 1, "Trap Drums");
  drums.drumGrid = grid({
    kick: [0, 7, 10, 16, 20, 23, 26, 30],
    sub808: [0, 12, 24],
    snare: [4, 12, 20, 28],
    hatClosed: [
      0, 2, 3, 5, 6, 8, 9, 11, 12, 14, 15, 17, 18, 20, 21, 23, 24, 26, 27, 29, 30, 31,
    ],
    hatOpen: [7, 15, 23],
    perc: [10, 26],
  });
  drums.volume = 0.68;
  return drums;
}

export function findTemplate(id: string): ArrangementTemplate | null {
  return ARRANGEMENT_TEMPLATES.find((t) => t.id === id) ?? null;
}
