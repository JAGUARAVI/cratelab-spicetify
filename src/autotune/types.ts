/**
 * Shared Auto-Tune contract used by the live FX node, offline studio renderer,
 * MIDI scale-snap tools and the UI. Keep this module dependency-free so it can
 * run in the browser and in plain Node tests.
 */

import { ScaleId, NOTE_NAMES, isInScale } from "../arrangement/scales";

export type AutotuneMode = "scale" | "chromatic";

export interface AutotuneParams {
  mode: AutotuneMode;
  key: number; // pitch class 0..11
  scale: ScaleId;
  retuneMs: number;
  humanize: number; // 0..1
  transitionMs: number;
  vibrato: number; // 0..1 preserve amount
  formantSemitones: number; // -12..12
  mix: number; // 0..1
  transposeSemitones: number; // -12..12
  tracking: number; // 0..1 detector sensitivity
  rangeSemitones: number; // 1..12
}

export const AUTOTUNE_KEYS = NOTE_NAMES;

export const AUTOTUNE_DEFAULT_PARAMS: AutotuneParams = {
  mode: "scale",
  key: 0,
  scale: "chromatic",
  retuneMs: 22,
  humanize: 0.15,
  transitionMs: 32,
  vibrato: 0.2,
  formantSemitones: 0,
  mix: 1,
  transposeSemitones: 0,
  tracking: 0.55,
  rangeSemitones: 6,
};

export const AUTOTUNE_RANGES = {
  retuneMs: { min: 0, max: 250, step: 1 },
  humanize: { min: 0, max: 1, step: 0.01 },
  transitionMs: { min: 0, max: 250, step: 1 },
  vibrato: { min: 0, max: 1, step: 0.01 },
  formantSemitones: { min: -12, max: 12, step: 0.1 },
  mix: { min: 0, max: 1, step: 0.01 },
  transposeSemitones: { min: -12, max: 12, step: 0.1 },
  tracking: { min: 0, max: 1, step: 0.01 },
  rangeSemitones: { min: 1, max: 12, step: 0.5 },
} as const;

function clamp(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min;
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function sanitizeAutotuneParams(
  raw: Partial<Record<keyof AutotuneParams, unknown>> | null | undefined
): AutotuneParams {
  const p = raw || {};
  const scale = typeof p.scale === "string" ? (p.scale as ScaleId) : AUTOTUNE_DEFAULT_PARAMS.scale;
  const key = Math.round(finite(p.key, AUTOTUNE_DEFAULT_PARAMS.key));
  return {
    mode: p.mode === "chromatic" ? "chromatic" : "scale",
    key: ((key % 12) + 12) % 12,
    scale,
    retuneMs: clamp(finite(p.retuneMs, AUTOTUNE_DEFAULT_PARAMS.retuneMs), 0, 250),
    humanize: clamp(finite(p.humanize, AUTOTUNE_DEFAULT_PARAMS.humanize), 0, 1),
    transitionMs: clamp(
      finite(p.transitionMs, AUTOTUNE_DEFAULT_PARAMS.transitionMs),
      0,
      250
    ),
    vibrato: clamp(finite(p.vibrato, AUTOTUNE_DEFAULT_PARAMS.vibrato), 0, 1),
    formantSemitones: clamp(
      finite(p.formantSemitones, AUTOTUNE_DEFAULT_PARAMS.formantSemitones),
      -12,
      12
    ),
    mix: clamp(finite(p.mix, AUTOTUNE_DEFAULT_PARAMS.mix), 0, 1),
    transposeSemitones: clamp(
      finite(p.transposeSemitones, AUTOTUNE_DEFAULT_PARAMS.transposeSemitones),
      -12,
      12
    ),
    tracking: clamp(finite(p.tracking, AUTOTUNE_DEFAULT_PARAMS.tracking), 0, 1),
    rangeSemitones: clamp(
      finite(p.rangeSemitones, AUTOTUNE_DEFAULT_PARAMS.rangeSemitones),
      1,
      12
    ),
  };
}

export function frequencyToMidi(frequency: number, concertA = 440): number {
  if (!(frequency > 0) || !Number.isFinite(frequency)) return Number.NaN;
  return 69 + 12 * Math.log2(frequency / Math.max(1, concertA));
}

export function midiToFrequency(midi: number, concertA = 440): number {
  return Math.max(1, concertA) * Math.pow(2, (midi - 69) / 12);
}

/** Nearest allowed note, considering the configured key/scale/mode. */
export function nearestAutotuneMidi(
  midi: number,
  params: Pick<AutotuneParams, "mode" | "key" | "scale">
): number {
  if (!Number.isFinite(midi)) return Number.NaN;
  if (params.mode === "chromatic" || params.scale === "chromatic") return Math.round(midi);
  const center = Math.round(midi);
  for (let delta = 0; delta <= 12; delta++) {
    const up = center + delta;
    if (isInScale(up, params.key, params.scale)) return up;
    const down = center - delta;
    if (isInScale(down, params.key, params.scale)) return down;
  }
  return center;
}

/**
 * Target MIDI note for a detected pitch. Returns null when the note is outside
 * the configured correction range or the detector is too uncertain.
 */
export function autotuneTargetMidi(
  detectedMidi: number,
  params: Pick<AutotuneParams, "mode" | "key" | "scale" | "rangeSemitones" | "transposeSemitones">,
  confidence = 1
): number | null {
  if (!Number.isFinite(detectedMidi) || confidence <= 0) return null;
  const target = nearestAutotuneMidi(detectedMidi, params);
  if (!Number.isFinite(target)) return null;
  if (Math.abs(target - detectedMidi) > params.rangeSemitones + 0.0001) return null;
  return target + params.transposeSemitones;
}

export function autotuneTargetRatio(detectedMidi: number, targetMidi: number | null): number {
  if (targetMidi === null || !Number.isFinite(detectedMidi)) return 1;
  return Math.pow(2, (targetMidi - detectedMidi) / 12);
}

/** Direct MIDI-note target lookup for a beat position (used by MIDI-follow mode). */
export interface AutotuneMidiTargetNote {
  midi: number;
  startBeat: number;
  durationBeats: number;
}

export function midiTargetAtBeat(
  notes: AutotuneMidiTargetNote[],
  beat: number
): number | null {
  if (!Array.isArray(notes)) return null;
  for (const note of notes) {
    if (!note || !Number.isFinite(note.midi)) continue;
    const start = Number.isFinite(note.startBeat) ? note.startBeat : 0;
    const length = Math.max(0.0001, Number.isFinite(note.durationBeats) ? note.durationBeats : 0);
    if (beat >= start - 1e-6 && beat < start + length - 1e-6) return Math.round(note.midi);
  }
  return null;
}

export function autotuneNoteLabel(params: Pick<AutotuneParams, "key" | "scale" | "mode">): string {
  if (params.mode === "chromatic" || params.scale === "chromatic") return "Chromatic";
  return `${AUTOTUNE_KEYS[((params.key % 12) + 12) % 12]} ${params.scale}`;
}
