import { DawTrackType, SynthVoiceType } from "../types";

export interface TemplateTrackSpec {
  type: DawTrackType;
  name: string;
  volume: number;
  pan?: number;
  stereoWidth?: number;
  sendToFx?: boolean;
  fxBusId?: string;
  muted?: boolean;
  synthVoice?: SynthVoiceType;
  /** Drum preset grid id, only used for drum tracks. */
  drumPreset?: "graduation" | "dontoliver" | "boombap" | "empty";
  synthNotes?: Array<{ step: number; midi: number; velocity?: number; lengthSteps?: number }>;
}

export interface ProjectTemplate {
  id: string;
  name: string;
  description: string;
  bpm: number;
  bars: number;
  swing: number;
  fxPresetId?: string;
  tracks: TemplateTrackSpec[];
}

/**
 * Arrangement templates that only rely on features present in every build.
 * Applying one replaces the arrangement (never the loaded audio).
 */
export const PROJECT_TEMPLATES: ProjectTemplate[] = [
  {
    id: "empty",
    name: "Empty 4-Bar",
    description: "One empty sampler track — start from your own captured sample.",
    bpm: 94,
    bars: 4,
    swing: 0,
    tracks: [{ type: "sampler", name: "Main Chops", volume: 1, sendToFx: true }],
  },
  {
    id: "boom-bap-4bar",
    name: "Boom-Bap 4-Bar",
    description: "MPC boom-bap drums, swung hats and a Moog sub bass. Great for soul flips.",
    bpm: 88,
    bars: 4,
    swing: 0.22,
    fxPresetId: "sp404_crate",
    tracks: [
      { type: "sampler", name: "Main Chops", volume: 1, sendToFx: true },
      { type: "drums", name: "Boom-Bap Drums", volume: 0.74, drumPreset: "boombap" },
      {
        type: "synth",
        name: "Moog Sub Bass",
        volume: 0.62,
        stereoWidth: 0,
        synthVoice: "moog808",
        synthNotes: [
          { step: 0, midi: 41, velocity: 0.86, lengthSteps: 6 },
          { step: 8, midi: 41, velocity: 0.8, lengthSteps: 6 },
        ],
      },
    ],
  },
  {
    id: "graduation-8bar",
    name: "Graduation 8-Bar",
    description: "Stadium soul: graduation drums, 808 sub, Juno pad and a pluck hook.",
    bpm: 96,
    bars: 8,
    swing: 0.12,
    fxPresetId: "stadium_soul",
    tracks: [
      { type: "sampler", name: "Main Chops", volume: 1, sendToFx: true },
      { type: "drums", name: "Stadium Drums", volume: 0.72, drumPreset: "graduation" },
      {
        type: "synth",
        name: "Moog 808 Bass",
        volume: 0.65,
        stereoWidth: 0,
        synthVoice: "moog808",
        synthNotes: [
          { step: 0, midi: 41, velocity: 0.85, lengthSteps: 4 },
          { step: 6, midi: 44, velocity: 0.78, lengthSteps: 3 },
          { step: 10, midi: 48, velocity: 0.82, lengthSteps: 5 },
        ],
      },
      {
        type: "synth",
        name: "Juno Pad",
        volume: 0.42,
        pan: -0.22,
        stereoWidth: 1.6,
        sendToFx: true,
        synthVoice: "junoPad",
        synthNotes: [
          { step: 0, midi: 53, velocity: 0.7, lengthSteps: 16 },
          { step: 16, midi: 51, velocity: 0.7, lengthSteps: 16 },
        ],
      },
      {
        type: "synth",
        name: "Pluck Hook",
        volume: 0.4,
        pan: 0.25,
        stereoWidth: 1.3,
        sendToFx: true,
        synthVoice: "pluck",
        synthNotes: [
          { step: 4, midi: 65, velocity: 0.7, lengthSteps: 2 },
          { step: 7, midi: 68, velocity: 0.65, lengthSteps: 2 },
          { step: 12, midi: 70, velocity: 0.72, lengthSteps: 2 },
        ],
      },
    ],
  },
  {
    id: "drill-8bar",
    name: "Drill 8-Bar",
    description: "Half-time drill drums, sliding Don sub and a dark lofi-key counter melody.",
    bpm: 142,
    bars: 8,
    swing: 0.08,
    fxPresetId: "ghost_drill",
    tracks: [
      { type: "sampler", name: "Main Chops", volume: 1, sendToFx: true },
      { type: "drums", name: "Drill Drums", volume: 0.75, drumPreset: "dontoliver" },
      {
        type: "synth",
        name: "Don Sub",
        volume: 0.7,
        stereoWidth: 0,
        synthVoice: "donSub",
        synthNotes: [
          { step: 0, midi: 37, velocity: 0.9, lengthSteps: 3 },
          { step: 6, midi: 37, velocity: 0.82, lengthSteps: 3 },
          { step: 10, midi: 40, velocity: 0.85, lengthSteps: 3 },
        ],
      },
      {
        type: "synth",
        name: "Lofi Keys",
        volume: 0.38,
        pan: 0.18,
        stereoWidth: 1.4,
        sendToFx: true,
        synthVoice: "lofiKeys",
        synthNotes: [
          { step: 0, midi: 56, velocity: 0.62, lengthSteps: 8 },
          { step: 8, midi: 60, velocity: 0.6, lengthSteps: 8 },
        ],
      },
    ],
  },
  {
    id: "synth-beat-8bar",
    name: "Synth Beat 8-Bar",
    description: "No sample needed: NovaSynth lead + pad, drums and sub bass.",
    bpm: 110,
    bars: 8,
    swing: 0.05,
    fxPresetId: "neon_tokyo",
    tracks: [
      { type: "drums", name: "Drums", volume: 0.72, drumPreset: "graduation" },
      {
        type: "synth",
        name: "Lead",
        volume: 0.55,
        pan: 0.1,
        stereoWidth: 1.2,
        sendToFx: true,
        synthVoice: "travisLead",
        synthNotes: [
          { step: 0, midi: 65, velocity: 0.72, lengthSteps: 2 },
          { step: 3, midi: 68, velocity: 0.7, lengthSteps: 2 },
          { step: 6, midi: 72, velocity: 0.74, lengthSteps: 4 },
          { step: 12, midi: 70, velocity: 0.68, lengthSteps: 2 },
        ],
      },
      {
        type: "synth",
        name: "Pad",
        volume: 0.36,
        stereoWidth: 1.7,
        sendToFx: true,
        synthVoice: "junoPad",
        synthNotes: [
          { step: 0, midi: 53, velocity: 0.6, lengthSteps: 16 },
          { step: 16, midi: 55, velocity: 0.6, lengthSteps: 16 },
        ],
      },
      {
        type: "synth",
        name: "Sub Bass",
        volume: 0.6,
        stereoWidth: 0,
        synthVoice: "moog808",
        synthNotes: [
          { step: 0, midi: 41, velocity: 0.85, lengthSteps: 8 },
          { step: 8, midi: 41, velocity: 0.8, lengthSteps: 8 },
        ],
      },
    ],
  },
];

export function getTemplate(id: string): ProjectTemplate | null {
  return PROJECT_TEMPLATES.find((t) => t.id === id) || null;
}

export function templateSummaries() {
  return PROJECT_TEMPLATES.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    bpm: t.bpm,
    bars: t.bars,
    swing: t.swing,
    fxPresetId: t.fxPresetId,
    tracks: t.tracks.map((tr) => `${tr.type}:${tr.name}`),
  }));
}
