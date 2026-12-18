import { getInstrument } from "./definitions";
import type { InstrumentPreset } from "./types";

export const USER_PRESET_STORAGE_KEY = "cratelab_instrument_presets_v1";
const MAX_USER_PRESETS = 200;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

let cache: InstrumentPreset[] = [];
let loaded = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Strict, non-throwing validation for locally saved presets. */
export function sanitizeUserPreset(raw: unknown): InstrumentPreset | null {
  if (!isRecord(raw)) return null;
  const instrumentId = typeof raw.instrumentId === "string" ? raw.instrumentId : "";
  if (!getInstrument(instrumentId)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id || !id.startsWith("user.")) return null;
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 80) : "";
  if (!name) return null;
  const macros: Record<string, number> = {};
  if (isRecord(raw.macros)) {
    for (const [key, value] of Object.entries(raw.macros)) {
      if (typeof value === "number" && Number.isFinite(value)) {
        macros[key] = Math.max(0, Math.min(1, value));
      }
    }
  }
  const params: Record<string, number | string | boolean> = {};
  if (isRecord(raw.params)) {
    for (const [key, value] of Object.entries(raw.params)) {
      if (
        (typeof value === "number" && Number.isFinite(value)) ||
        typeof value === "string" ||
        typeof value === "boolean"
      ) {
        params[key] = value as number | string | boolean;
      }
    }
  }
  const modMatrix = Array.isArray(raw.modMatrix)
    ? raw.modMatrix
        .filter(isRecord)
        .map((route, index) => ({
          id: typeof route.id === "string" ? route.id : `route-${index}`,
          source: (typeof route.source === "string" ? route.source : "lfo1") as InstrumentPreset["modMatrix"][number]["source"],
          target: typeof route.target === "string" ? route.target : "filterCutoff",
          amount: typeof route.amount === "number" && Number.isFinite(route.amount)
            ? Math.max(-1, Math.min(1, route.amount))
            : 0,
        }))
        .filter((route) => route.target)
    : [];
  return {
    id,
    instrumentId,
    name,
    description: typeof raw.description === "string" ? raw.description.slice(0, 240) : "",
    category: typeof raw.category === "string" ? raw.category.slice(0, 40) : "User",
    tags: Array.isArray(raw.tags)
      ? raw.tags.filter((tag): tag is string => typeof tag === "string").slice(0, 12)
      : ["user"],
    macros,
    params,
    modMatrix,
    author: "You",
    license: "user-import",
    user: true,
  };
}

export function loadUserPresets(storage?: StorageLike | null): InstrumentPreset[] {
  const store = storage === undefined ? (typeof localStorage !== "undefined" ? localStorage : null) : storage;
  if (!store) {
    loaded = true;
    return cache;
  }
  try {
    const text = store.getItem(USER_PRESET_STORAGE_KEY);
    if (!text) {
      cache = [];
      loaded = true;
      return cache;
    }
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : [];
    cache = list
      .map(sanitizeUserPreset)
      .filter((preset): preset is InstrumentPreset => Boolean(preset))
      .slice(0, MAX_USER_PRESETS);
  } catch {
    cache = [];
  }
  loaded = true;
  return cache;
}

function persist(storage?: StorageLike | null): void {
  const store = storage === undefined ? (typeof localStorage !== "undefined" ? localStorage : null) : storage;
  if (!store) return;
  try {
    store.setItem(USER_PRESET_STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Quota failures must not break the editor; the preset stays in memory.
  }
}

export function getUserPresets(): InstrumentPreset[] {
  if (!loaded) loadUserPresets();
  return cache;
}

export function getUserPreset(id: string): InstrumentPreset | null {
  return getUserPresets().find((preset) => preset.id === id) || null;
}

export function saveUserPreset(
  preset: Omit<InstrumentPreset, "user" | "author" | "license"> & {
    id?: string;
    user?: boolean;
    author?: string;
    license?: InstrumentPreset["license"];
  },
  storage?: StorageLike | null
): InstrumentPreset {
  const id = preset.id && preset.id.startsWith("user.")
    ? preset.id
    : `user.${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 6)}`;
  const candidate = sanitizeUserPreset({
    ...preset,
    id,
    user: true,
    author: preset.author || "You",
    license: "user-import",
  });
  if (!candidate) throw new Error("Preset is missing a valid instrument/name");
  const next = cache.filter((existing) => existing.id !== id);
  next.unshift(candidate);
  cache = next.slice(0, MAX_USER_PRESETS);
  persist(storage);
  return candidate;
}

export function deleteUserPreset(id: string, storage?: StorageLike | null): boolean {
  const next = cache.filter((preset) => preset.id !== id);
  if (next.length === cache.length) return false;
  cache = next;
  persist(storage);
  return true;
}

export function renameUserPreset(id: string, name: string, storage?: StorageLike | null): boolean {
  const preset = cache.find((item) => item.id === id);
  if (!preset) return false;
  const trimmed = name.trim().slice(0, 80);
  if (!trimmed) return false;
  preset.name = trimmed;
  persist(storage);
  return true;
}

/** Test helper: clears the in-memory cache without touching storage. */
export function resetUserPresetCacheForTests(): void {
  cache = [];
  loaded = false;
}
