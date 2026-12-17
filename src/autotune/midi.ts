/**
 * MIDI / instrument Auto-Tune.
 *
 * This module is the deterministic offline counterpart to the live Auto-Tune
 * node. It answers two related questions:
 *
 *   1. "Which scale/chord note should this MIDI note be?"  (scale-snap)
 *   2. "What melody should the live node follow?"           (target timeline)
 *
 * Everything here is pure: no DOM, no audio context, no randomness. The same
 * input always produces the same output, which makes piano-roll edits
 * undoable and testable. The shared contract in `./types` owns the key/scale
 * targeting and the simple target lookup; this module builds on it for
 * strength, correction range, humanize, chord awareness and note timelines.
 */

import {
  NOTE_NAMES,
  SCALES,
  SCALE_LABELS,
  ScaleId,
  isInScale,
  pitchClass,
} from "../arrangement/scales";
import type { AutotuneMidiTargetNote, AutotuneMode } from "./types";
import { midiTargetAtBeat, nearestAutotuneMidi } from "./types";
import type { DawTrack, SequencerEvent, SynthStep, DawTrackType } from "../types";

/** A note supplied to the scale-snap engine. */
export interface AutotuneSnapNote {
  midi: number;
  /** Absolute song position in beats. Used for deterministic humanize. */
  startBeat?: number;
  /** Held length in beats. Sustained notes are relaxed by humanize. */
  durationBeats?: number;
  /** 16th-note step, for the deterministic hash and stable sorting. */
  step?: number;
  velocity?: number;
}

export interface AutotuneMidiSnapSettings {
  mode: AutotuneMode;
  /** Pitch class 0..11. */
  key: number;
  scale: ScaleId;
  /** 0..1. 0 = leave the performance alone, 1 = full scale correction. */
  strength: number;
  /** Maximum correction distance in semitones (0..12). */
  rangeSemitones: number;
  /** 0..1. Relaxes sustained notes and adds deterministic note-to-note variation. */
  humanize: number;
  /** Glide length advertised to the live node for MIDI-follow targets. */
  transitionMs: number;
  /** Optional global transpose applied after the scale target (shared contract semantics). */
  transposeSemitones: number;
  /** Absolute pitch classes that act as chord tones in addition to the scale. */
  chordPitchClasses: number[];
  /**
   * Extra pull toward chord tones in semitones. 0 keeps chord tones as ties
   * only (a chord tone wins when it is as close as the nearest scale note).
   */
  chordToneBias: number;
}

export const DEFAULT_AUTOTUNE_MIDI_SETTINGS: AutotuneMidiSnapSettings = {
  mode: "scale",
  key: 0,
  scale: "minor",
  strength: 1,
  rangeSemitones: 6,
  humanize: 0.15,
  transitionMs: 32,
  transposeSemitones: 0,
  chordPitchClasses: [],
  chordToneBias: 0,
};

function clamp(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min;
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function isScaleId(value: unknown): value is ScaleId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SCALES, value);
}

export function sanitizeAutotuneMidiSettings(
  raw: Partial<Record<keyof AutotuneMidiSnapSettings, unknown>> | null | undefined
): AutotuneMidiSnapSettings {
  const p = raw || {};
  const key = Math.round(finite(p.key, DEFAULT_AUTOTUNE_MIDI_SETTINGS.key));
  const scale = isScaleId(p.scale) ? p.scale : DEFAULT_AUTOTUNE_MIDI_SETTINGS.scale;
  const mode: AutotuneMode =
    p.mode === "chromatic" || scale === "chromatic" ? "chromatic" : "scale";
  const chords = Array.isArray(p.chordPitchClasses)
    ? Array.from(
        new Set(
          p.chordPitchClasses
            .map((pc) => Math.round(finite(pc, Number.NaN)))
            .filter((pc) => Number.isFinite(pc))
            .map((pc) => ((pc % 12) + 12) % 12)
        )
      ).sort((a, b) => a - b)
    : [];
  return {
    mode,
    key: ((key % 12) + 12) % 12,
    scale,
    strength: clamp(finite(p.strength, DEFAULT_AUTOTUNE_MIDI_SETTINGS.strength), 0, 1),
    rangeSemitones: clamp(
      finite(p.rangeSemitones, DEFAULT_AUTOTUNE_MIDI_SETTINGS.rangeSemitones),
      0,
      12
    ),
    humanize: clamp(finite(p.humanize, DEFAULT_AUTOTUNE_MIDI_SETTINGS.humanize), 0, 1),
    transitionMs: clamp(
      finite(p.transitionMs, DEFAULT_AUTOTUNE_MIDI_SETTINGS.transitionMs),
      0,
      250
    ),
    transposeSemitones: clamp(
      finite(p.transposeSemitones, DEFAULT_AUTOTUNE_MIDI_SETTINGS.transposeSemitones),
      -12,
      12
    ),
    chordPitchClasses: chords,
    chordToneBias: clamp(
      finite(p.chordToneBias, DEFAULT_AUTOTUNE_MIDI_SETTINGS.chordToneBias),
      0,
      2
    ),
  };
}

export function autotuneMidiScaleLabel(
  settings: Pick<AutotuneMidiSnapSettings, "mode" | "key" | "scale">
): string {
  if (settings.mode === "chromatic" || settings.scale === "chromatic") return "Chromatic";
  const root = NOTE_NAMES[((settings.key % 12) + 12) % 12];
  return `${root} ${SCALE_LABELS[settings.scale]}`;
}

/**
 * Nearest note from an arbitrary set of pitch classes. Ties resolve upward,
 * matching the shared `nearestAutotuneMidi`/`snapToScale` convention.
 */
export function nearestPitchClassMidi(
  midi: number,
  pitchClasses: ReadonlySet<number>
): number | null {
  if (!Number.isFinite(midi) || pitchClasses.size === 0) return null;
  const center = Math.round(midi);
  for (let delta = 0; delta <= 12; delta++) {
    if (pitchClasses.has(pitchClass(center + delta))) return center + delta;
    if (delta > 0 && pitchClasses.has(pitchClass(center - delta))) return center - delta;
  }
  return null;
}

/**
 * Scale + chord target for one note. Returns `null` when the note is outside
 * the correction range or the scale is chromatic.
 *
 * Chord tones are additional allowed targets. When a chord tone and a scale
 * tone are equally close, the chord tone wins (musical intent). A positive
 * `chordToneBias` lets chord tones win when they are up to `bias` semitones
 * further away, which is useful for borrowed chords.
 */
export function autotuneMidiTarget(
  midi: number,
  rawSettings: AutotuneMidiSnapSettings
): number | null {
  if (!Number.isFinite(midi)) return null;
  const settings = sanitizeAutotuneMidiSettings(rawSettings);
  if (settings.mode === "chromatic" || settings.scale === "chromatic") return null;

  const scaleTarget = nearestAutotuneMidi(midi, settings);
  if (!Number.isFinite(scaleTarget)) return null;

  let target = scaleTarget;
  const chordSet = new Set(settings.chordPitchClasses);
  if (chordSet.size > 0) {
    const chordTarget = nearestPitchClassMidi(midi, chordSet);
    if (chordTarget !== null) {
      const scaleDistance = Math.abs(scaleTarget - midi);
      const chordDistance = Math.abs(chordTarget - midi);
      const scaleIsChord = chordSet.has(pitchClass(scaleTarget));
      const chordWins =
        chordDistance + 1e-9 < scaleDistance ||
        (Math.abs(chordDistance - scaleDistance) <= 1e-9 && !scaleIsChord) ||
        (settings.chordToneBias > 0 && !scaleIsChord && chordDistance <= scaleDistance + settings.chordToneBias + 1e-9);
      if (chordWins) target = chordTarget;
    }
  }

  if (Math.abs(target - midi) > settings.rangeSemitones + 1e-9) return null;
  return target + settings.transposeSemitones;
}

function hash01(parts: number[]): number {
  // FNV-1a over a decimal key. Integer operations are deterministic across
  // engines; no Math.random/Date/seed state is involved.
  let hash = 0x811c9dc5;
  const text = parts.map((p) => Math.round(p * 1000)).join(":");
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash / 0x100000000;
}

/**
 * Deterministic humanize factor.
 *
 * - At 0 it returns the configured strength exactly.
 * - Sustained notes (one beat or longer) are relaxed more than short notes,
 *   matching the live node's "humanize relaxes sustained notes" rule.
 * - A tiny deterministic note-to-note variation avoids every note receiving
 *   the identical amount of correction.
 *
 * For discrete MIDI notes the final pitch is rounded to a semitone, so the
 * relaxation is audible at the boundary: with `humanize=1`, a sustained
 * one-semitone error is deliberately left alone instead of being quantised.
 */
export function autotuneEffectiveStrength(
  rawSettings: Pick<AutotuneMidiSnapSettings, "strength" | "humanize">,
  note?: Pick<AutotuneSnapNote, "step" | "startBeat" | "midi" | "durationBeats">
): number {
  const strength = clamp(finite(rawSettings.strength, 1), 0, 1);
  const humanize = clamp(finite(rawSettings.humanize, 0), 0, 1);
  if (strength <= 0) return 0;
  if (humanize <= 0) return strength;
  const duration = Math.max(0, finite(note?.durationBeats, 0));
  const sustained = duration >= 1 ? 1 : 0;
  const relax = humanize * (sustained ? 0.7 : 0.2);
  const seed = note
    ? hash01([
        finite(note.step, 0),
        finite(note.startBeat, 0),
        finite(note.midi, 0),
        duration,
      ])
    : 0.5;
  const jitter = humanize * (seed - 0.5) * 0.3;
  return clamp(strength * (1 - relax) + jitter, 0, 1);
}

function roundStrengthResult(value: number, original: number): number {
  const lower = Math.floor(value);
  const fraction = value - lower;
  // A perfect 50% correction is a tie: keep the original note rather than
  // biasing every tie upward. This makes strength symmetric for sharps/flats.
  if (fraction > 0.5 + 1e-9) return lower + 1;
  if (fraction < 0.5 - 1e-9) return lower;
  return Math.round(original);
}

/**
 * Scale-snap a single MIDI note. Out-of-range notes and chromatic mode are
 * returned unchanged (rounded), never guessed into a different key.
 */
export function snapAutotuneMidiNote(
  midi: number,
  rawSettings: AutotuneMidiSnapSettings,
  note?: Pick<AutotuneSnapNote, "step" | "startBeat" | "midi" | "durationBeats">
): number {
  if (!Number.isFinite(midi)) return midi;
  const settings = sanitizeAutotuneMidiSettings(rawSettings);
  const original = Math.round(midi);
  const target = autotuneMidiTarget(midi, settings);
  if (target === null) return clamp(original, 0, 127);
  const strength = autotuneEffectiveStrength(settings, note ? { ...note, midi } : undefined);
  if (strength <= 0) return clamp(original, 0, 127);
  const corrected = midi + (target - midi) * strength;
  return clamp(roundStrengthResult(corrected, midi), 0, 127);
}

/**
 * Report what a note would do without mutating it. Used by the UI preview and
 * by tests for range/strength behaviour.
 */
export interface AutotuneNoteAnalysis {
  midi: number;
  target: number | null;
  snapped: number;
  distance: number;
  strength: number;
  changed: boolean;
  reason: "chromatic" | "out-of-range" | "in-tune" | "corrected";
}

export function analyseAutotuneMidiNote(
  midi: number,
  rawSettings: AutotuneMidiSnapSettings,
  note?: Pick<AutotuneSnapNote, "step" | "startBeat" | "midi" | "durationBeats">
): AutotuneNoteAnalysis {
  const settings = sanitizeAutotuneMidiSettings(rawSettings);
  const original = Math.round(midi);
  if (settings.mode === "chromatic" || settings.scale === "chromatic") {
    return {
      midi: original,
      target: null,
      snapped: original,
      distance: 0,
      strength: 0,
      changed: false,
      reason: "chromatic",
    };
  }
  const target = autotuneMidiTarget(midi, settings);
  const strength = autotuneEffectiveStrength(settings, note ? { ...note, midi } : undefined);
  if (target === null) {
    return {
      midi: original,
      target: null,
      snapped: original,
      distance: 0,
      strength,
      changed: false,
      reason: "out-of-range",
    };
  }
  const snapped = snapAutotuneMidiNote(midi, settings, note);
  return {
    midi: original,
    target,
    snapped,
    distance: Math.abs(target - midi),
    strength,
    changed: snapped !== original,
    reason: snapped === original ? "in-tune" : "corrected",
  };
}

// ---------------------------------------------------------------------------
// Piano-roll (NovaSynth) transforms
// ---------------------------------------------------------------------------

export function synthStepKey(note: Pick<SynthStep, "step" | "midi">): string {
  return `${note.step}:${note.midi}`;
}

export type AutotuneTransformScope = "track" | "selection";

export interface AutotuneSynthTransformOptions {
  scope?: AutotuneTransformScope;
  /** Keys (`step:midi`) to transform when scope is "selection". */
  selection?: ReadonlySet<string>;
}

export interface AutotuneTransformResult<T> {
  before: T[];
  after: T[];
  /** Notes whose pitch/glide actually changed. */
  changed: number;
  /** Notes examined by the transform (selection size or track size). */
  examined: number;
  /** Notes left alone because they were already in tune. */
  inTune: number;
  /** Notes skipped because the correction distance exceeded the range. */
  outsideRange: number;
  /** New `step:midi` keys for the transformed notes that survived collisions. */
  selection: Set<string>;
}

function sortSynthSteps(notes: SynthStep[]): SynthStep[] {
  return notes
    .slice()
    .sort((a, b) => a.step - b.step || a.midi - b.midi || (a.lengthSteps ?? 0) - (b.lengthSteps ?? 0));
}

function copySynthSteps(notes: SynthStep[]): SynthStep[] {
  return notes.map((n) => ({
    ...n,
    ...(n.pitchCurve ? { pitchCurve: n.pitchCurve.slice() } : {}),
  }));
}

/**
 * Scale-snap NovaSynth steps. Selected notes win collisions with unselected
 * notes, and the output is sorted exactly like the piano roll's normalizer.
 */
export function snapAutotuneSynthSteps(
  steps: SynthStep[],
  rawSettings: AutotuneMidiSnapSettings,
  options: AutotuneSynthTransformOptions = {}
): AutotuneTransformResult<SynthStep> {
  const settings = sanitizeAutotuneMidiSettings(rawSettings);
  const input = Array.isArray(steps) ? steps : [];
  const before = copySynthSteps(input);
  const scope = options.scope ?? "track";
  const selection = options.selection ?? new Set<string>();
  const shouldTransform = (note: SynthStep) =>
    scope === "track" || selection.has(synthStepKey(note));

  const transformed: SynthStep[] = [];
  let changed = 0;
  let examined = 0;
  let inTune = 0;
  let outsideRange = 0;

  for (const note of input) {
    if (!shouldTransform(note)) continue;
    examined += 1;
    // Live NovaSynth playback treats a missing length as 2.5 steps.
    const durationBeats = Math.max(0.0001, (note.lengthSteps ?? 2.5) * 0.25);
    const context = {
      step: note.step,
      startBeat: note.step * 0.25,
      midi: note.midi,
      durationBeats,
    };
    const analysis = analyseAutotuneMidiNote(note.midi, settings, context);
    if (analysis.reason === "out-of-range") outsideRange += 1;
    else if (!analysis.changed) inTune += 1;

    const next: SynthStep = { ...note, midi: clamp(analysis.snapped, 12, 108) };
    if (typeof note.slideToMidi === "number" && Number.isFinite(note.slideToMidi)) {
      const slide = snapAutotuneMidiNote(note.slideToMidi, settings, {
        ...context,
        midi: note.slideToMidi,
      });
      if (slide === next.midi) {
        delete next.slideToMidi;
        delete next.slideCurve;
      } else {
        next.slideToMidi = clamp(slide, 12, 108);
      }
    }
    if (analysis.changed || next.slideToMidi !== note.slideToMidi) changed += 1;
    transformed.push(next);
  }

  // Unselected notes are kept first; selected notes are appended afterwards so
  // they win a collision (the same rule used by the piano roll's Fit action).
  const result = new Map<string, SynthStep>();
  for (const note of input) {
    if (shouldTransform(note)) continue;
    const key = synthStepKey(note);
    if (!result.has(key)) result.set(key, { ...note });
  }
  const survivingSelection = new Set<string>();
  for (const note of transformed) {
    const key = synthStepKey(note);
    const existing = result.get(key);
    if (existing) {
      // Two transformed notes that collide: keep the first stable note, but
      // preserve the louder velocity/longer length so the musical accent is
      // not lost.
      result.set(key, {
        ...existing,
        velocity: Math.max(existing.velocity, note.velocity),
        lengthSteps: Math.max(existing.lengthSteps ?? 1, note.lengthSteps ?? 1),
      });
    } else {
      result.set(key, note);
    }
    survivingSelection.add(key);
  }

  const after = sortSynthSteps(Array.from(result.values()));
  // Filter the returned selection to keys that still exist.
  const alive = new Set(after.map(synthStepKey));
  const keptSelection = new Set(Array.from(survivingSelection).filter((k) => alive.has(k)));

  return {
    before,
    after,
    changed,
    examined,
    inTune,
    outsideRange,
    selection: keptSelection,
  };
}

// ---------------------------------------------------------------------------
// Sampler (step / chop events)
// ---------------------------------------------------------------------------

/**
 * The sampler's chromatic playback maps MIDI note 60 to `chromaticOffset: 0`
 * (see the live Web MIDI/chromatic keyboard path). Offsets are therefore
 * semitones from C4, which gives the step sequence a stable MIDI identity
 * without inventing a root note for every slice.
 */
export const SAMPLER_AUTOTUNE_BASE_MIDI = 60;
export const SAMPLER_AUTOTUNE_MIN_OFFSET = -48;
export const SAMPLER_AUTOTUNE_MAX_OFFSET = 48;

export function samplerEventMidi(
  event: Pick<SequencerEvent, "chromaticOffset">,
  baseMidi = SAMPLER_AUTOTUNE_BASE_MIDI
): number {
  return baseMidi + (Number.isFinite(event.chromaticOffset) ? event.chromaticOffset : 0);
}

export function samplerEventWithMidi(
  event: SequencerEvent,
  midi: number,
  baseMidi = SAMPLER_AUTOTUNE_BASE_MIDI
): SequencerEvent {
  return {
    ...event,
    chromaticOffset: clamp(
      Math.round(midi) - baseMidi,
      SAMPLER_AUTOTUNE_MIN_OFFSET,
      SAMPLER_AUTOTUNE_MAX_OFFSET
    ),
  };
}

export interface AutotuneSamplerTransformOptions {
  scope?: AutotuneTransformScope;
  /** Event ids to transform when scope is "selection". */
  selection?: ReadonlySet<string>;
  baseMidi?: number;
}

/**
 * Scale-snap a sampler sequence by rewriting each event's chromatic offset.
 * Slice pitch/detune is never changed: the transform is a per-step note edit,
 * so it can be undone and re-applied without touching sample assets.
 */
export function snapAutotuneSamplerEvents(
  events: SequencerEvent[],
  rawSettings: AutotuneMidiSnapSettings,
  options: AutotuneSamplerTransformOptions = {}
): AutotuneTransformResult<SequencerEvent> {
  const settings = sanitizeAutotuneMidiSettings(rawSettings);
  const input = Array.isArray(events) ? events : [];
  const before = input.map((ev) => ({ ...ev }));
  const scope = options.scope ?? "track";
  const selection = options.selection ?? new Set<string>();
  const baseMidi = options.baseMidi ?? SAMPLER_AUTOTUNE_BASE_MIDI;
  const after: SequencerEvent[] = [];
  const resultSelection = new Set<string>();
  let changed = 0;
  let examined = 0;
  let inTune = 0;
  let outsideRange = 0;

  for (const event of input) {
    if (scope === "selection" && !selection.has(event.id)) {
      after.push({ ...event });
      continue;
    }
    examined += 1;
    const midi = samplerEventMidi(event, baseMidi);
    const durationBeats = Math.max(0.0001, finite(event.durationBeats, 0.25));
    const analysis = analyseAutotuneMidiNote(midi, settings, {
      startBeat: Math.max(0, finite(event.beatStart, 0)),
      midi,
      durationBeats,
    });
    if (analysis.reason === "out-of-range") outsideRange += 1;
    else if (!analysis.changed) inTune += 1;
    if (analysis.changed) changed += 1;
    after.push(
      analysis.changed ? samplerEventWithMidi(event, analysis.snapped, baseMidi) : { ...event }
    );
    resultSelection.add(event.id);
  }

  return { before, after, changed, examined, inTune, outsideRange, selection: resultSelection };
}

export function selectedSynthKeys(notes: Pick<SynthStep, "step" | "midi">[]): Set<string> {
  return new Set(notes.map(synthStepKey));
}

/**
 * Pitch classes present in a set of notes. Used by the UI's chord-aware mode:
 * select a chord voicing, then snap other notes against those chord tones.
 */
export function chordPitchClassesFromNotes(
  notes: Array<Pick<AutotuneSnapNote, "midi">>
): number[] {
  return Array.from(
    new Set(
      (notes || [])
        .filter((note) => note && Number.isFinite(note.midi))
        .map((note) => pitchClass(Math.round(note.midi)))
    )
  ).sort((a, b) => a - b);
}

// ---------------------------------------------------------------------------
// MIDI-follow target timelines
// ---------------------------------------------------------------------------

/** A target note with the extra context the live node/UI needs. */
export interface AutotuneTargetNote extends AutotuneMidiTargetNote {
  velocity?: number;
  /** Glide time advertised for this target (ms). */
  transitionMs?: number;
  source?: "synth" | "sampler";
  /** Original step for synthesizer notes (undefined for sampler events). */
  step?: number;
  /** Original event id for sampler clips. */
  eventId?: string;
}

export interface AutotuneTargetTimeline {
  notes: AutotuneTargetNote[];
  source: "synth" | "sampler" | "mixed" | "empty";
  sourceTrackId?: string;
  transitionMs: number;
}

export interface TargetTimelineOptions {
  transitionMs?: number;
  /** Optional base note for sampler chromatic offsets. */
  baseMidi?: number;
  velocity?: boolean;
}

function sanitizeTargetNote(note: AutotuneTargetNote): AutotuneTargetNote | null {
  if (!note || !Number.isFinite(note.midi)) return null;
  const midi = Math.round(note.midi);
  if (midi < 0 || midi > 127) return null;
  const startBeat = Math.max(0, finite(note.startBeat, 0));
  const durationBeats = Math.max(0.0001, finite(note.durationBeats, 0.25));
  return {
    ...note,
    midi,
    startBeat,
    durationBeats,
    velocity: Number.isFinite(note.velocity) ? clamp(note.velocity!, 0, 1) : undefined,
  };
}

/** Sort, dedupe and sanitize notes so callers can rely on a stable order. */
export function normalizeTargetNotes(
  notes: AutotuneTargetNote[],
  transitionMs = DEFAULT_AUTOTUNE_MIDI_SETTINGS.transitionMs
): AutotuneTargetNote[] {
  const map = new Map<string, AutotuneTargetNote>();
  for (const raw of notes || []) {
    const note = sanitizeTargetNote(raw);
    if (!note) continue;
    const key = `${note.startBeat.toFixed(6)}:${note.midi}`;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, {
        ...note,
        transitionMs: Number.isFinite(note.transitionMs) ? note.transitionMs : transitionMs,
      });
    } else {
      // Same pitch at the same start: keep the longest phrase, highest
      // velocity. This keeps overlapping duplicates deterministic.
      map.set(key, {
        ...existing,
        durationBeats: Math.max(existing.durationBeats, note.durationBeats),
        velocity:
          existing.velocity === undefined
            ? note.velocity
            : note.velocity === undefined
              ? existing.velocity
              : Math.max(existing.velocity, note.velocity),
        transitionMs:
          existing.transitionMs ??
          (Number.isFinite(note.transitionMs) ? note.transitionMs : transitionMs),
      });
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => a.startBeat - b.startBeat || a.midi - b.midi
  );
}

export function buildTargetTimelineFromSynthSteps(
  steps: SynthStep[],
  options: TargetTimelineOptions = {}
): AutotuneTargetNote[] {
  const transitionMs = options.transitionMs ?? DEFAULT_AUTOTUNE_MIDI_SETTINGS.transitionMs;
  const notes: AutotuneTargetNote[] = [];
  for (const step of steps || []) {
    if (!Number.isFinite(step.step) || !Number.isFinite(step.midi)) continue;
    if (step.step < 0) continue;
    notes.push({
      midi: Math.round(step.midi),
      startBeat: step.step * 0.25,
      // Live NovaSynth playback treats a missing length as 2.5 steps.
      durationBeats: Math.max(0.0001, (step.lengthSteps ?? 2.5) * 0.25),
      velocity: step.velocity,
      transitionMs,
      source: "synth",
      step: step.step,
    });
  }
  return normalizeTargetNotes(notes, transitionMs);
}

export function buildTargetTimelineFromSamplerEvents(
  events: SequencerEvent[],
  options: TargetTimelineOptions = {}
): AutotuneTargetNote[] {
  const transitionMs = options.transitionMs ?? DEFAULT_AUTOTUNE_MIDI_SETTINGS.transitionMs;
  const baseMidi = options.baseMidi ?? SAMPLER_AUTOTUNE_BASE_MIDI;
  const notes: AutotuneTargetNote[] = [];
  for (const event of events || []) {
    if (!Number.isFinite(event.beatStart)) continue;
    notes.push({
      midi: samplerEventMidi(event, baseMidi),
      startBeat: Math.max(0, event.beatStart),
      durationBeats: Math.max(0.0001, event.durationBeats),
      velocity: event.velocity,
      transitionMs,
      source: "sampler",
      eventId: event.id,
    });
  }
  return normalizeTargetNotes(notes, transitionMs);
}

export interface TrackTargetTimeline {
  notes: AutotuneTargetNote[];
  source: "synth" | "sampler" | "empty";
  sourceTrackId?: string;
  sourceTrackType: DawTrackType;
}

/**
 * Build the follow target from a track's real notes. Drums and empty tracks
 * return an empty timeline — no notes are invented.
 */
export function buildTargetTimelineFromTrack(
  track: Pick<DawTrack, "id" | "type" | "synthSteps" | "events"> | null | undefined,
  options: TargetTimelineOptions = {}
): TrackTargetTimeline {
  if (!track) {
    return { notes: [], source: "empty", sourceTrackType: "synth" };
  }
  if (track.type === "synth") {
    return {
      notes: buildTargetTimelineFromSynthSteps(track.synthSteps || [], options),
      source: track.synthSteps && track.synthSteps.length > 0 ? "synth" : "empty",
      sourceTrackId: track.id,
      sourceTrackType: track.type,
    };
  }
  if (track.type === "sampler") {
    return {
      notes: buildTargetTimelineFromSamplerEvents(track.events || [], options),
      source: track.events && track.events.length > 0 ? "sampler" : "empty",
      sourceTrackId: track.id,
      sourceTrackType: track.type,
    };
  }
  return {
    notes: [],
    source: "empty",
    sourceTrackId: track.id,
    sourceTrackType: track.type,
  };
}

/**
 * Return the active target note at a beat. Overlapping notes resolve to the
 * latest start (then highest pitch), which is the last note the performer
 * actually triggered. For monophonic melodic material this is unambiguous.
 */
export function targetNoteAtBeat<T extends AutotuneMidiTargetNote>(
  notes: T[],
  beat: number
): T | null {
  if (!Array.isArray(notes) || !Number.isFinite(beat)) return null;
  let best: T | null = null;
  for (const note of notes) {
    if (!note || !Number.isFinite(note.midi)) continue;
    const start = Number.isFinite(note.startBeat) ? note.startBeat : 0;
    const length = Math.max(0.0001, Number.isFinite(note.durationBeats) ? note.durationBeats : 0);
    if (beat < start - 1e-6 || beat >= start + length - 1e-6) continue;
    if (
      !best ||
      start > best.startBeat + 1e-9 ||
      (Math.abs(start - best.startBeat) <= 1e-9 && note.midi > best.midi)
    ) {
      best = note;
    }
  }
  return best;
}

/** Target MIDI note at a beat, using the shared lookup for non-overlap cases. */
export function targetMidiAtBeat(
  notes: AutotuneMidiTargetNote[],
  beat: number
): number | null {
  const note = targetNoteAtBeat(notes, beat);
  if (note) return Math.round(note.midi);
  // Fall back to the shared implementation so callers that only use the
  // shared contract keep identical results for empty/invalid input.
  return midiTargetAtBeat(notes, beat);
}

export interface TargetTransition {
  note: AutotuneTargetNote;
  /** MIDI note the target is coming from (previous phrase, or the note itself). */
  fromMidi: number;
  toMidi: number;
  /** 0..1 glide progress; 1 means the target note is fully established. */
  progress: number;
  /** True while the target is still gliding in. */
  entering: boolean;
}

/**
 * Resolve the target note and its glide progress at a beat. `transitionMs`
 * is converted with the project tempo. This is the value the live node should
 * use for MIDI-follow smoothing: target pitch plus a real transition window.
 */
export function targetTransitionAtBeat(
  notes: AutotuneTargetNote[],
  beat: number,
  bpm: number,
  transitionMs = DEFAULT_AUTOTUNE_MIDI_SETTINGS.transitionMs
): TargetTransition | null {
  const note = targetNoteAtBeat(notes, beat);
  if (!note) return null;
  let previous: AutotuneTargetNote | null = null;
  for (const candidate of notes) {
    if (!candidate || candidate === note) continue;
    if (candidate.startBeat >= note.startBeat - 1e-9) continue;
    if (!previous || candidate.startBeat > previous.startBeat) previous = candidate;
  }
  const transitionBeats = (Math.max(0, transitionMs) * Math.max(20, bpm || 94)) / 60000;
  const progress =
    transitionBeats > 0
      ? clamp((beat - note.startBeat) / transitionBeats, 0, 1)
      : 1;
  return {
    note,
    fromMidi: previous ? previous.midi : note.midi,
    toMidi: note.midi,
    progress,
    entering: progress < 1 - 1e-9 && previous !== null && previous.midi !== note.midi,
  };
}

export function targetTimelineDurationBeats(notes: AutotuneMidiTargetNote[]): number {
  let max = 0;
  for (const note of notes || []) {
    if (!note || !Number.isFinite(note.startBeat) || !Number.isFinite(note.durationBeats)) continue;
    max = Math.max(max, note.startBeat + Math.max(0, note.durationBeats));
  }
  return max;
}

/** Compact JSON form for FX-node params / project hand-off. */
export function serializeTargetTimeline(notes: AutotuneMidiTargetNote[]): string {
  return JSON.stringify(
    (notes || [])
      .filter(
        (note) =>
          note &&
          Number.isFinite(note.midi) &&
          Number.isFinite(note.startBeat) &&
          Number.isFinite(note.durationBeats)
      )
      .map((note) => [
        Math.round(note.midi),
        Number(note.startBeat.toFixed(4)),
        Number(note.durationBeats.toFixed(4)),
      ])
  );
}

export function parseTargetTimeline(json: string | null | undefined): AutotuneTargetNote[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return normalizeTargetNotes(
      parsed
        .map((entry): AutotuneTargetNote | null => {
          if (Array.isArray(entry) && entry.length >= 3) {
            return {
              midi: Number(entry[0]),
              startBeat: Number(entry[1]),
              durationBeats: Number(entry[2]),
            };
          }
          if (entry && typeof entry === "object") {
            return {
              midi: Number((entry as any).midi),
              startBeat: Number((entry as any).startBeat),
              durationBeats: Number((entry as any).durationBeats),
            };
          }
          return null;
        })
        .filter((n): n is AutotuneTargetNote => n !== null)
    );
  } catch {
    return [];
  }
}

/** Utility used by the UI: note label for a target row. */
export function targetNoteLabel(note: Pick<AutotuneMidiTargetNote, "midi">): string {
  if (!note || !Number.isFinite(note.midi)) return "—";
  const midi = Math.round(note.midi);
  const pc = ((midi % 12) + 12) % 12;
  return `${NOTE_NAMES[pc]}${Math.floor(midi / 12) - 1}`;
}

/** Re-exported for callers that only import this module. */
export { isInScale };
