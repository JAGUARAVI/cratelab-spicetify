/** Musical scale tables shared by the piano roll, synth studio and MIDI import. */

export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export const BLACK_KEY_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);

export type ScaleId = "chromatic" | "major" | "minor" | "dorian" | "phrygian" | "lydian" | "mixolydian" | "harmonicMinor" | "pentatonic" | "minorPent" | "blues";

export const SCALES: Record<ScaleId, number[]> = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  pentatonic: [0, 2, 4, 7, 9],
  minorPent: [0, 3, 5, 7, 10],
  blues: [0, 3, 5, 6, 7, 10],
};

export const SCALE_LABELS: Record<ScaleId, string> = {
  chromatic: "Chromatic",
  major: "Major",
  minor: "Natural Minor",
  dorian: "Dorian",
  phrygian: "Phrygian",
  lydian: "Lydian",
  mixolydian: "Mixolydian",
  harmonicMinor: "Harmonic Minor",
  pentatonic: "Major Pentatonic",
  minorPent: "Minor Pentatonic",
  blues: "Blues",
};

export function midiName(midi: number): string {
  const name = NOTE_NAMES[((midi % 12) + 12) % 12];
  const oct = Math.floor(midi / 12) - 1;
  return `${name}${oct}`;
}

export function pitchClass(midi: number): number {
  return ((midi % 12) + 12) % 12;
}

export function isBlackKey(midi: number): boolean {
  return BLACK_KEY_PITCH_CLASSES.has(pitchClass(midi));
}

export function isInScale(midi: number, root: number, scale: ScaleId): boolean {
  return SCALES[scale].includes(((pitchClass(midi) - root) % 12 + 12) % 12);
}

/** Move `midi` to the nearest pitch in the scale (ties resolve upward). */
export function snapToScale(midi: number, root: number, scale: ScaleId): number {
  if (scale === "chromatic") return midi;
  for (let delta = 0; delta <= 12; delta++) {
    if (isInScale(midi + delta, root, scale)) return midi + delta;
    if (isInScale(midi - delta, root, scale)) return midi - delta;
  }
  return midi;
}

/** Nearest scale degree below `midi` (used for "force scale" filtering). */
export function scaleDegreeAtOrBelow(midi: number, root: number, scale: ScaleId): number {
  for (let delta = 0; delta <= 12; delta++) {
    if (isInScale(midi - delta, root, scale)) return midi - delta;
  }
  return midi;
}
