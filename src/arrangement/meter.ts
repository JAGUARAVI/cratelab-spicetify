import { DEFAULT_TIME_SIGNATURE, TimeSignature } from "../types";

/**
 * Meter helpers shared by the transport, sequencer, piano roll and MIDI I/O.
 *
 * CrateLab stores musical time in *beats* (quarter notes). A bar contains
 * `numerator * 4 / denominator` beats, so 4/4 = 4 beats, 3/4 = 3 beats,
 * 6/8 = 3 beats and 7/8 = 3.5 beats. The 16th-note grid uses
 * `beatsPerBar * 4` steps per bar (4/4 = 16 steps, 6/8 = 12 steps).
 *
 * Every helper defaults to 4/4 so legacy projects (which assumed 4 beats and
 * 16 steps per bar everywhere) behave exactly as before.
 */
export function normalizeTimeSignature(sig?: TimeSignature | null): TimeSignature {
  if (!sig || !Number.isFinite(sig.numerator) || !Number.isFinite(sig.denominator)) {
    return { ...DEFAULT_TIME_SIGNATURE };
  }
  const numerator = Math.max(1, Math.min(16, Math.round(sig.numerator)));
  const denominator = [1, 2, 4, 8, 16].includes(Math.round(sig.denominator))
    ? Math.round(sig.denominator)
    : 4;
  // Denominators below a quarter note (1/2, 1/1) are musically unusual and can
  // produce fractional 16th grids; clamp those to /4 to keep editing sane.
  return { numerator, denominator: denominator >= 4 ? denominator : 4 };
}

export function beatsPerBar(sig?: TimeSignature | null): number {
  const s = normalizeTimeSignature(sig);
  return (s.numerator * 4) / s.denominator;
}

export function stepsPerBar(sig?: TimeSignature | null): number {
  // Steps are 16th notes => 4 per quarter-note beat.
  return Math.max(1, Math.round(beatsPerBar(sig) * 4));
}

export function totalBeats(bars: number, sig?: TimeSignature | null): number {
  return Math.max(1, Math.round(bars || 1)) * beatsPerBar(sig);
}

export function barIndexAtBeat(beat: number, sig?: TimeSignature | null): number {
  const bpb = beatsPerBar(sig);
  return Math.max(0, Math.floor(beat / bpb));
}

export function beatInBar(beat: number, sig?: TimeSignature | null): number {
  const bpb = beatsPerBar(sig);
  return ((beat % bpb) + bpb) % bpb;
}

export function stepInBar(beat: number, sig?: TimeSignature | null): number {
  return Math.min(stepsPerBar(sig) - 1, Math.max(0, Math.floor(beatInBar(beat, sig) * 4)));
}

/** One canonical step index across the whole song (16th notes). */
export function absStep(beat: number): number {
  return Math.round(beat * 4);
}

/** Wrap an absolute 16th step into a looping pattern of `patternSteps`. */
export function patternStepFor(
  beat: number,
  patternSteps: number,
  sig?: TimeSignature | null
): number {
  if (!Number.isFinite(patternSteps) || patternSteps < 1) return 0;
  const bar = barIndexAtBeat(beat, sig);
  const inBar = stepInBar(beat, sig);
  return (bar * stepsPerBar(sig) + inBar) % patternSteps;
}

/** Human label such as `4/4` or `7/8`. */
export function labelTimeSignature(sig?: TimeSignature | null): string {
  const s = normalizeTimeSignature(sig);
  return `${s.numerator}/${s.denominator}`;
}

export const TIME_SIGNATURE_PRESETS: TimeSignature[] = [
  { numerator: 4, denominator: 4 },
  { numerator: 3, denominator: 4 },
  { numerator: 5, denominator: 4 },
  { numerator: 6, denominator: 8 },
  { numerator: 7, denominator: 8 },
  { numerator: 12, denominator: 8 },
];

/** Swing should only displace the odd 16th of each *bar*, not of the song. */
export function isSwungStep(beat: number, sig?: TimeSignature | null): boolean {
  return stepInBar(beat, sig) % 2 === 1;
}
