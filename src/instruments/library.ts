import { INSTRUMENTS, getInstrument, INSTRUMENT_FAMILIES } from "./definitions";
import { BASE_PRESETS, getPreset, searchPresets } from "./presets";
import { getUserPresets } from "./userPresets";
import type { InstrumentDefinition, InstrumentPreset } from "./types";

export const FAVORITES_KEY = "cratelab_instrument_favorites_v1";
export const RECENT_PRESETS_KEY = "cratelab_instrument_recent_v1";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function store(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  return typeof localStorage !== "undefined" ? localStorage : null;
}

function readJson<T>(key: string, fallback: T, storage?: StorageLike | null): T {
  const s = store(storage);
  if (!s) return fallback;
  try {
    const text = s.getItem(key);
    if (!text) return fallback;
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown, storage?: StorageLike | null): void {
  const s = store(storage);
  if (!s) return;
  try {
    s.setItem(key, JSON.stringify(value));
  } catch {}
}

export function loadFavoriteInstruments(storage?: StorageLike | null): string[] {
  const list = readJson<unknown>(FAVORITES_KEY, [], storage);
  return Array.isArray(list)
    ? list.filter((id): id is string => typeof id === "string" && Boolean(getInstrument(id)))
    : [];
}

export function isFavoriteInstrument(id: string, storage?: StorageLike | null): boolean {
  return loadFavoriteInstruments(storage).includes(id);
}

export function toggleFavoriteInstrument(id: string, storage?: StorageLike | null): boolean {
  const list = loadFavoriteInstruments(storage);
  const next = list.includes(id) ? list.filter((item) => item !== id) : [id, ...list];
  writeJson(FAVORITES_KEY, next, storage);
  return next.includes(id);
}

export function loadRecentPresetIds(storage?: StorageLike | null): string[] {
  const list = readJson<unknown>(RECENT_PRESETS_KEY, [], storage);
  return Array.isArray(list)
    ? list.filter((id): id is string => typeof id === "string" && Boolean(getPreset(id))).slice(0, 12)
    : [];
}

export function recordRecentPreset(id: string, storage?: StorageLike | null): void {
  const list = loadRecentPresetIds(storage).filter((item) => item !== id);
  writeJson(RECENT_PRESETS_KEY, [id, ...list].slice(0, 12), storage);
}

export function clearRecentPresets(storage?: StorageLike | null): void {
  writeJson(RECENT_PRESETS_KEY, [], storage);
}

export interface InstrumentFilter {
  query?: string;
  family?: InstrumentDefinition["family"] | "all";
  engine?: InstrumentDefinition["engine"] | "all";
  favoritesOnly?: boolean;
}

export function searchInstruments(
  filter: InstrumentFilter = {},
  storage?: StorageLike | null
): InstrumentDefinition[] {
  const q = (filter.query || "").trim().toLowerCase();
  const favorites = filter.favoritesOnly ? new Set(loadFavoriteInstruments(storage)) : null;
  return INSTRUMENTS.filter((instrument) => {
    if (filter.family && filter.family !== "all" && instrument.family !== filter.family) return false;
    if (filter.engine && filter.engine !== "all" && instrument.engine !== filter.engine) return false;
    if (favorites && !favorites.has(instrument.id)) return false;
    if (!q) return true;
    return [
      instrument.name,
      instrument.description,
      instrument.family,
      instrument.engine,
      instrument.license.author,
      ...instrument.tags,
    ]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });
}

export interface PresetBrowserFilter {
  query?: string;
  instrumentId?: string;
  category?: string;
  engine?: InstrumentDefinition["engine"] | "all";
  favoritesOnly?: boolean;
}

/** Base + user presets, with optional favorites filtering. */
export function searchAllPresets(
  filter: PresetBrowserFilter = {},
  storage?: StorageLike | null
): InstrumentPreset[] {
  const base = searchPresets(filter.query || "", {
    instrumentId: filter.instrumentId,
    category: filter.category,
    engine: filter.engine && filter.engine !== "all" ? filter.engine : undefined,
  });
  const q = (filter.query || "").trim().toLowerCase();
  const user = getUserPresets().filter((preset) => {
    if (filter.instrumentId && preset.instrumentId !== filter.instrumentId) return false;
    if (filter.category && preset.category !== filter.category) return false;
    if (!q) return true;
    return [preset.name, preset.description, preset.category, ...preset.tags]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });
  const favorites = filter.favoritesOnly
    ? new Set(loadFavoriteInstruments(storage))
    : null;
  return [...user, ...base].filter((preset) => !favorites || favorites.has(preset.instrumentId));
}

export function presetsForInstrumentAll(instrumentId: string): InstrumentPreset[] {
  return [
    ...getUserPresets().filter((preset) => preset.instrumentId === instrumentId),
    ...BASE_PRESETS.filter((preset) => preset.instrumentId === instrumentId),
  ];
}

/** All presets including user ones, grouped for the browser. */
export function allPresets(): InstrumentPreset[] {
  return [...getUserPresets(), ...BASE_PRESETS];
}

export function instrumentFamilyLabel(family: InstrumentDefinition["family"]): string {
  return INSTRUMENT_FAMILIES.find((item) => item.id === family)?.label || family;
}

export function licenseLabelForInstrument(instrument: InstrumentDefinition): string {
  switch (instrument.license.license) {
    case "CC0-1.0":
      return "CC0 1.0 · real recordings";
    case "public-domain":
      return "Public domain · real recordings";
    case "original":
      return "Original synthesis";
    case "user-import":
      return "Local import";
    default:
      return instrument.license.license;
  }
}

export function presetLicenseLabel(preset: InstrumentPreset): string {
  return preset.user ? "Your preset" : preset.license === "original" ? "CrateLab original" : preset.license;
}
