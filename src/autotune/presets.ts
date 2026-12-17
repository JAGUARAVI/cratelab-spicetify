/**
 * Real Auto-Tune preset parameter sets.
 *
 * Presets only touch the correction character (retune, transition, humanize,
 * vibrato, formant, mix, tracking, range). The musical target - mode, key and
 * scale - always stays with the session so loading "Hard Tune" never silently
 * changes the song's key.
 */

import {
  AUTOTUNE_DEFAULT_PARAMS,
  AutotuneParams,
  sanitizeAutotuneParams,
} from "./types";

/** Fields a preset is allowed to change. */
export type AutotunePresetParams = Pick<
  AutotuneParams,
  | "retuneMs"
  | "humanize"
  | "transitionMs"
  | "vibrato"
  | "formantSemitones"
  | "mix"
  | "transposeSemitones"
  | "tracking"
  | "rangeSemitones"
>;

export interface AutotunePreset {
  id: string;
  name: string;
  /** One-line character used on the preset button/tooltip. */
  tagline: string;
  /** What the preset does and when to use it. */
  description: string;
  params: AutotunePresetParams;
}

export const AUTOTUNE_PRESETS: AutotunePreset[] = [
  {
    id: "hard-tune",
    name: "Hard Tune",
    tagline: "Instant snap · zero drift",
    description:
      "Zero retune time and no humanize. Every voiced frame is pinned to the scale target, which is the classic hard-tune sound for hooks and ad-libs.",
    params: {
      retuneMs: 1,
      humanize: 0,
      transitionMs: 4,
      vibrato: 0,
      formantSemitones: 0,
      mix: 1,
      transposeSemitones: 0,
      tracking: 0.7,
      rangeSemitones: 12,
    },
  },
  {
    id: "melodic-trap",
    name: "Melodic Trap",
    tagline: "Fast snap · tight hooks",
    description:
      "Near-instant correction with a short transition and a touch of humanize, so fast melodic runs lock to the scale without machine-gunning every syllable.",
    params: {
      retuneMs: 4,
      humanize: 0.08,
      transitionMs: 14,
      vibrato: 0.05,
      formantSemitones: 0.4,
      mix: 1,
      transposeSemitones: 0,
      tracking: 0.64,
      rangeSemitones: 12,
    },
  },
  {
    id: "natural",
    name: "Natural",
    tagline: "Smooth · keeps vibrato",
    description:
      "Moderate retune and a long transition preserve vibrato and scoops, so the take still sounds sung rather than generated. Good default for lead vocals.",
    params: {
      retuneMs: 55,
      humanize: 0.45,
      transitionMs: 90,
      vibrato: 0.75,
      formantSemitones: 0,
      mix: 1,
      transposeSemitones: 0,
      tracking: 0.5,
      rangeSemitones: 7,
    },
  },
  {
    id: "subtle-polish",
    name: "Subtle Polish",
    tagline: "Light touch · 55% mix",
    description:
      "Slow correction at a parallel mix. It pulls sustained notes into the key while leaving consonants, breath and fast movement mostly untouched.",
    params: {
      retuneMs: 110,
      humanize: 0.65,
      transitionMs: 140,
      vibrato: 0.9,
      formantSemitones: 0,
      mix: 0.55,
      transposeSemitones: 0,
      tracking: 0.45,
      rangeSemitones: 4,
    },
  },
  {
    id: "robot",
    name: "Robot",
    tagline: "Formant-down · flat pitch",
    description:
      "Maximum-speed correction with no vibrato or humanize and a darker formant. Use it for vocoder-adjacent robot hooks and deliberately artificial textures.",
    params: {
      retuneMs: 0,
      humanize: 0,
      transitionMs: 0,
      vibrato: 0,
      formantSemitones: -2,
      mix: 1,
      transposeSemitones: 0,
      tracking: 0.75,
      rangeSemitones: 12,
    },
  },
  {
    id: "bright-pop",
    name: "Bright Pop",
    tagline: "Lifted · bright formant",
    description:
      "Fast modern-pop correction with a +1 semitone lift and a +2.5 semitone formant shift. Adds presence without a separate pitch-shifter.",
    params: {
      retuneMs: 18,
      humanize: 0.12,
      transitionMs: 30,
      vibrato: 0.25,
      formantSemitones: 2.5,
      mix: 1,
      transposeSemitones: 1,
      tracking: 0.6,
      rangeSemitones: 9,
    },
  },
];

export function getAutotunePreset(id: string | null | undefined): AutotunePreset | null {
  if (!id) return null;
  return AUTOTUNE_PRESETS.find((preset) => preset.id === id) ?? null;
}

/** Apply a preset's character while preserving the session target. */
export function applyAutotunePreset(
  current: AutotuneParams,
  preset: AutotunePreset | string
): AutotuneParams {
  const resolved = typeof preset === "string" ? getAutotunePreset(preset) : preset;
  if (!resolved) return sanitizeAutotuneParams(current);
  return sanitizeAutotuneParams({
    ...current,
    ...resolved.params,
    mode: current.mode,
    key: current.key,
    scale: current.scale,
  });
}

function nearlyEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-6);
}

/** The preset whose character exactly matches `params`, or null for a custom mix. */
export function matchAutotunePreset(params: AutotuneParams): AutotunePreset | null {
  const keys = Object.keys(AUTOTUNE_PRESETS[0]?.params ?? {}) as Array<
    keyof AutotunePresetParams
  >;
  for (const preset of AUTOTUNE_PRESETS) {
    if (keys.every((key) => nearlyEqual(params[key], preset.params[key]))) {
      return preset;
    }
  }
  return null;
}

/** Default character for a fresh Auto-Tune node (shared contract defaults). */
export const AUTOTUNE_DEFAULT_PRESET_ID =
  matchAutotunePreset(AUTOTUNE_DEFAULT_PARAMS)?.id ?? null;
