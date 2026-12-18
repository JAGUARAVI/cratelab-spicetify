/** Small, dependency-free helpers shared by the instrument engines. */

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

export function finiteOr(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function centsToRatio(cents: number): number {
  return Math.pow(2, cents / 1200);
}

export function semitonesToRatio(semitones: number): number {
  return Math.pow(2, semitones / 12);
}

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function gainToDb(gain: number): number {
  return 20 * Math.log10(Math.max(1e-6, gain));
}

/** Standard voice velocity curve: soft notes fall away faster than linear. */
export function velocityGain(velocity: number, curve = 1.35): number {
  return Math.pow(clamp(velocity, 0.01, 1), curve);
}

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export function midiName(midi: number): string {
  const note = Math.round(clamp(midi, 0, 127));
  return `${NOTE_NAMES[note % 12]}${Math.floor(note / 12) - 1}`;
}

/**
 * Deterministic PRNG (mulberry32). Instrument playback and offline bounces must
 * agree, so "random" round robin/grain choices are always seeded.
 */
export function makeRng(seed: number): () => number {
  let a = (seed | 0) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Equal-power crossfade gains for a 0..1 morph position. */
export function crossfadeGains(position: number): [number, number] {
  const p = clamp01(position);
  return [Math.cos((p * Math.PI) / 2), Math.sin((p * Math.PI) / 2)];
}

/** Linear map from a normalised macro value (0..1) to a parameter range. */
export function mapMacro(
  value: number,
  min: number,
  max: number,
  curve: "linear" | "exp" = "linear"
): number {
  const v = clamp01(value);
  if (curve === "exp") {
    const safeMin = Math.max(1e-4, min);
    return safeMin * Math.pow(Math.max(1e-4, max) / safeMin, v);
  }
  return min + (max - min) * v;
}

/** Unmap a parameter value back to 0..1 (for UI display of a preset value). */
export function unmapMacro(
  value: number,
  min: number,
  max: number,
  curve: "linear" | "exp" = "linear"
): number {
  if (curve === "exp") {
    const safeMin = Math.max(1e-4, min);
    const ratio = Math.max(1e-4, max) / safeMin;
    return clamp01(Math.log(Math.max(1e-4, value) / safeMin) / Math.log(ratio));
  }
  if (Math.abs(max - min) < 1e-9) return 0;
  return clamp01((value - min) / (max - min));
}
