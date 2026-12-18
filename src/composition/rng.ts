/**
 * Deterministic pseudo-random helpers for composition tools.
 *
 * Every generative operation (humanize, probability bake, random arp order)
 * takes an explicit seed so the same inputs always produce the same notes.
 * There is deliberately no Math.random() anywhere in this module: the exact
 * notes a generator writes are what gets rendered both live and offline.
 */

/** FNV-1a style 32-bit string hash (stable across platforms). */
export function hashString(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** Hashes any list of primitives into a stable 32-bit integer. */
export function hashParts(...parts: Array<string | number | boolean | undefined | null>): number {
  return hashString(parts.map((p) => (p === undefined || p === null ? "" : String(p))).join("|"));
}

/** Uniform [0, 1) value from a list of primitives. */
export function hashUnit(...parts: Array<string | number | boolean | undefined | null>): number {
  return hashParts(...parts) / 4294967296;
}

export type Seed = number | string;

function seedValue(seed: Seed | undefined): number {
  if (typeof seed === "number" && Number.isFinite(seed)) return seed >>> 0;
  if (typeof seed === "string") return hashString(seed);
  return hashString("cratelab");
}

export interface Rng {
  /** Uniform float in [0, 1). */
  next(): number;
  /** Integer in [min, max] inclusive. */
  int(min: number, max: number): number;
  /** Float in [min, max). */
  range(min: number, max: number): number;
  /** true with probability p (p <= 0 never, p >= 1 always). */
  chance(p: number): boolean;
  /** Picks one element (empty list returns undefined). */
  pick<T>(items: readonly T[]): T | undefined;
  /** Fisher-Yates copy. */
  shuffle<T>(items: readonly T[]): T[];
}

/** mulberry32: small, fast, deterministic PRNG with a 32-bit state. */
export function createRng(seed: Seed | undefined): Rng {
  let state = seedValue(seed) || 0x9e3779b9;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(min: number, max: number): number {
      if (max <= min) return Math.round(min);
      return Math.floor(next() * (max - min + 1)) + Math.floor(min);
    },
    range(min: number, max: number): number {
      return min + next() * (max - min);
    },
    chance(p: number): boolean {
      if (p <= 0) return false;
      if (p >= 1) return true;
      return next() < p;
    },
    pick<T>(items: readonly T[]): T | undefined {
      if (items.length === 0) return undefined;
      return items[Math.floor(next() * items.length)];
    },
    shuffle<T>(items: readonly T[]): T[] {
      const out = items.slice();
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        const tmp = out[i];
        out[i] = out[j];
        out[j] = tmp;
      }
      return out;
    },
  };
}
