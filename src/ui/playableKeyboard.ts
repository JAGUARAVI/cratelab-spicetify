/**
 * Musical QWERTY keyboard for the synth/instrument detail views.
 *
 * The lower row (Z–M) and upper row (Q–P) follow the common DAW layout. The
 * focused studio handles these keys before the global sampler shortcuts, so
 * typing notes while editing a piano roll cannot trigger slice pads.
 */

export type PlayChordMode =
  | "single"
  | "octave"
  | "fifth"
  | "major"
  | "minor"
  | "maj7"
  | "min7"
  | "dom7"
  | "sus2"
  | "sus4";

export const PLAY_CHORD_OPTIONS: Array<{
  id: PlayChordMode;
  label: string;
  intervals: number[];
}> = [
  { id: "single", label: "Single note", intervals: [0] },
  { id: "octave", label: "Octave", intervals: [0, 12] },
  { id: "fifth", label: "Power (5th)", intervals: [0, 7, 12] },
  { id: "major", label: "Major", intervals: [0, 4, 7] },
  { id: "minor", label: "Minor", intervals: [0, 3, 7] },
  { id: "maj7", label: "Major 7", intervals: [0, 4, 7, 11] },
  { id: "min7", label: "Minor 7", intervals: [0, 3, 7, 10] },
  { id: "dom7", label: "Dominant 7", intervals: [0, 4, 7, 10] },
  { id: "sus2", label: "Sus 2", intervals: [0, 2, 7] },
  { id: "sus4", label: "Sus 4", intervals: [0, 5, 7] },
];

const KEY_OFFSETS: Record<string, number> = {
  z: 0, s: 1, x: 2, d: 3, c: 4, v: 5, g: 6, b: 7, h: 8, n: 9, j: 10,
  m: 11, ",": 12, l: 13, ".": 14, ";": 15, "/": 16,
  q: 12, "2": 13, w: 14, "3": 15, e: 16, r: 17, "5": 18, t: 19,
  "6": 20, y: 21, "7": 22, u: 23, i: 24, "9": 25, o: 26, "0": 27, p: 28,
};

export function isPlayableKeyboardKey(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(KEY_OFFSETS, key.toLowerCase());
}

export function playableOffsetFor(key: string): number | null {
  return isPlayableKeyboardKey(key) ? KEY_OFFSETS[key.toLowerCase()] : null;
}

export function chordNotesFor(rootMidi: number, mode: PlayChordMode): number[] {
  const intervals =
    PLAY_CHORD_OPTIONS.find((entry) => entry.id === mode)?.intervals || [0];
  return intervals.map((semi) => Math.max(0, Math.min(127, rootMidi + semi)));
}

export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export function isPlayableSurfaceTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return Boolean(el?.closest?.(".cl-playable-surface"));
}
