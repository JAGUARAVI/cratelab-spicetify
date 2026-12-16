/**
 * Session templates and their empty-state copy. Each template returns a fresh
 * track array (never shared) so applying one twice cannot alias state.
 */

import { DawTrack, DrumLaneId, DrumStepGrid, SynthStep, SynthVoiceType } from "../types";

export type TemplateId = "spotify-flip" | "drum-loop" | "synth-beat" | "empty";

export interface ProjectTemplate {
  id: TemplateId;
  name: string;
  tagline: string;
  description: string;
  bpm: number;
  bars: number;
  tags: string[];
  /** True when the template is meant to be filled with captured/imported audio. */
  needsSample: boolean;
  build: () => DawTrack[];
}

function samplerTrack(id: string, name: string, opts: Partial<DawTrack> = {}): DawTrack {
  return {
    id,
    name,
    type: "sampler",
    color: "#e2e8f0",
    volume: 1,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: true,
    mutedBars: [],
    events: [],
    slices: [],
    noSample: true,
    ...opts,
  };
}

function drumTrack(id: string, name: string, grid: DrumStepGrid, opts: Partial<DawTrack> = {}): DawTrack {
  return {
    id,
    name,
    type: "drums",
    color: "#38bdf8",
    volume: 0.72,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    mutedBars: [],
    drumGrid: grid,
    mutedDrums: [],
    ...opts,
  };
}

function synthTrack(
  id: string,
  name: string,
  voice: SynthVoiceType,
  steps: SynthStep[],
  opts: Partial<DawTrack> = {}
): DawTrack {
  return {
    id,
    name,
    type: "synth",
    color: "#a78bfa",
    volume: 0.6,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    mutedBars: [],
    synthVoice: voice,
    synthSteps: steps,
    ...opts,
  };
}

/** Local groove grids — the UI layer never reaches into the audio engine. */
function emptyGrid(): DrumStepGrid {
  return {
    kick: Array(16).fill(false),
    sub808: Array(16).fill(false),
    snare: Array(16).fill(false),
    hatClosed: Array(16).fill(false),
    hatOpen: Array(16).fill(false),
    perc: Array(16).fill(false),
  };
}

function presetGrid(preset: "graduation" | "boombap" | "empty"): DrumStepGrid {
  const grid = emptyGrid();
  const set = (lane: DrumLaneId, steps: number[]) => {
    steps.forEach((step) => {
      if (step >= 0 && step < 16) grid[lane][step] = true;
    });
  };
  if (preset === "graduation") {
    set("kick", [0, 7, 10]);
    set("snare", [4, 12]);
    set("hatClosed", [0, 2, 4, 6, 8, 10, 12, 14]);
    set("hatOpen", [14]);
    set("perc", [3, 11]);
  } else if (preset === "boombap") {
    set("kick", [0, 3, 10]);
    set("snare", [4, 12]);
    set("hatClosed", [0, 2, 4, 6, 8, 10, 12, 14]);
    set("perc", [7, 15]);
  }
  return grid;
}

function gridWith(lanes: Partial<Record<DrumLaneId, number[]>>): DrumStepGrid {
  const grid = emptyGrid();
  (Object.keys(lanes) as DrumLaneId[]).forEach((lane) => {
    lanes[lane]?.forEach((step) => {
      if (step >= 0 && step < 16) grid[lane][step] = true;
    });
  });
  return grid;
}

export const TEMPLATES: ProjectTemplate[] = [
  {
    id: "spotify-flip",
    name: "Spotify flip",
    tagline: "Capture · chop · flip",
    description:
      "Pull a phrase from whatever is playing, chop it to the grid, then sit drums and a sub underneath. The classic crate-dig flip.",
    bpm: 94,
    bars: 8,
    tags: ["Sampler", "Hip-hop", "8 bars"],
    needsSample: true,
    build: () => [
      samplerTrack("trk-tpl-chops", "Main Chops", { sendToFx: true }),
      drumTrack("trk-tpl-drums", "Main Drums", presetGrid("graduation")),
      synthTrack(
        "trk-tpl-bass",
        "Moog 808 Bass",
        "moog808",
        [
          { step: 0, midi: 41, velocity: 0.85, lengthSteps: 4 },
          { step: 6, midi: 44, velocity: 0.78, lengthSteps: 3 },
          { step: 10, midi: 48, velocity: 0.82, lengthSteps: 5 },
        ],
        { volume: 0.65 }
      ),
    ],
  },
  {
    id: "drum-loop",
    name: "Drum loop",
    tagline: "Boom-bap skeleton",
    description:
      "A swung boom-bap kit, sub bass and a thin perc lane. Drop your own one-shots on the lanes or swap the kit and keep going.",
    bpm: 92,
    bars: 4,
    tags: ["Drums", "Boom-bap", "4 bars"],
    needsSample: false,
    build: () => [
      drumTrack("trk-tpl-drums", "Boom-Bap Kit", presetGrid("boombap")),
      drumTrack("trk-tpl-perc", "Perc Lane", gridWith({ perc: [3, 11, 14] }), {
        volume: 0.42,
        color: "#34d399",
      }),
      synthTrack(
        "trk-tpl-bass",
        "Sub Bass",
        "moog808",
        [
          { step: 0, midi: 36, velocity: 0.9, lengthSteps: 6 },
          { step: 8, midi: 34, velocity: 0.75, lengthSteps: 4 },
        ],
        { volume: 0.55, color: "#fbbf24" }
      ),
    ],
  },
  {
    id: "synth-beat",
    name: "Synth beat",
    tagline: "Chords · sub · hats",
    description:
      "No samples required: Rhodes chords, a Moog sub and closed hats. A clean bed for writing topline or testing NovaSynth presets.",
    bpm: 110,
    bars: 4,
    tags: ["Synth", "NovaSynth", "No samples"],
    needsSample: false,
    build: () => [
      synthTrack(
        "trk-tpl-keys",
        "Rhodes Chords",
        "rhodes",
        [
          { step: 0, midi: 53, velocity: 0.7, lengthSteps: 6 },
          { step: 0, midi: 57, velocity: 0.6, lengthSteps: 6 },
          { step: 0, midi: 60, velocity: 0.62, lengthSteps: 6 },
          { step: 8, midi: 51, velocity: 0.68, lengthSteps: 6 },
          { step: 8, midi: 55, velocity: 0.58, lengthSteps: 6 },
          { step: 8, midi: 58, velocity: 0.6, lengthSteps: 6 },
        ],
        { color: "#a78bfa" }
      ),
      synthTrack(
        "trk-tpl-bass",
        "Moog Sub",
        "moog808",
        [
          { step: 0, midi: 41, velocity: 0.8, lengthSteps: 4 },
          { step: 8, midi: 39, velocity: 0.72, lengthSteps: 4 },
        ],
        { volume: 0.5, color: "#38bdf8" }
      ),
      drumTrack("trk-tpl-hats", "Closed Hats", gridWith({ hatClosed: [0, 2, 4, 6, 8, 10, 12, 14] }), {
        volume: 0.3,
        color: "#fb7185",
      }),
    ],
  },
  {
    id: "empty",
    name: "Empty session",
    tagline: "Three blank tracks",
    description:
      "A sampler, a drum track and a synth, all empty. Build from scratch without inheriting anyone else's groove.",
    bpm: 120,
    bars: 4,
    tags: ["Blank", "4 bars"],
    needsSample: false,
    build: () => [
      samplerTrack("trk-tpl-chops", "Sampler 1"),
      drumTrack("trk-tpl-drums", "Drums 1", presetGrid("empty")),
      synthTrack("trk-tpl-synth", "Synth 1", "junoPad", []),
    ],
  },
];

export function getTemplate(id: TemplateId): ProjectTemplate {
  return TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0];
}
