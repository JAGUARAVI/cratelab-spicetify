import { contentKeysForInstrument, getInstrument, INSTRUMENT_LIBRARY_VERSION } from "./definitions";
import { InstrumentError } from "./errors";
import { getPreset, presetsForInstrument } from "./presets";
import { clamp, mapMacro } from "./music";
import type {
  InstrumentDefinition,
  InstrumentMacro,
  InstrumentMacroOverride,
  InstrumentModRoute,
  InstrumentModSource,
  InstrumentParams,
  InstrumentPreset,
  ResolvedInstrument,
  TrackInstrumentState,
} from "./types";

export function defaultTrackInstrument(instrumentId: string, presetId?: string): TrackInstrumentState {
  const instrument = getInstrument(instrumentId);
  if (!instrument) {
    throw new InstrumentError("unknown-instrument", `Unknown instrument "${instrumentId}"`, {
      instrumentId,
    });
  }
  const preset = presetId ? getPreset(presetId) : getPreset(instrument.presetIds[0]);
  if (!preset || preset.instrumentId !== instrument.id) {
    throw new InstrumentError(
      "unknown-preset",
      `No preset for instrument "${instrument.id}"${presetId ? ` (${presetId})` : ""}`,
      { instrumentId, presetId }
    );
  }
  return {
    instrumentId: instrument.id,
    presetId: preset.id,
    enabled: true,
    macros: { ...preset.macros },
    params: {},
    modMatrix: preset.modMatrix.map((route) => ({ ...route })),
    transpose: 0,
  };
}

function mergeParams(
  instrument: InstrumentDefinition,
  preset: InstrumentPreset,
  state: TrackInstrumentState
): InstrumentParams {
  return {
    ...instrument.defaults,
    ...preset.params,
    ...(state.params || {}),
  };
}

function resolveMacro(
  macro: InstrumentMacro,
  override: InstrumentMacroOverride | undefined,
  values: Record<string, number>,
  preset: InstrumentPreset
): number {
  const raw = values[macro.id] ?? preset.macros[macro.id] ?? macro.defaultValue;
  const min = override?.min ?? macro.min;
  const max = override?.max ?? macro.max;
  return mapMacro(clamp(raw, 0, 1), min, max, macro.curve || "linear");
}

/**
 * Resolves an instrument definition + preset + live track state into the exact
 * parameters the engines render. Pure and deterministic (render tests compare
 * live and offline output from this same resolver).
 */
export function resolveInstrument(state: TrackInstrumentState): ResolvedInstrument {
  const instrument = getInstrument(state.instrumentId);
  if (!instrument) {
    throw new InstrumentError("unknown-instrument", `Unknown instrument "${state.instrumentId}"`, {
      instrumentId: state.instrumentId,
    });
  }
  const preset = getPreset(state.presetId);
  if (!preset) {
    throw new InstrumentError("unknown-preset", `Unknown preset "${state.presetId}"`, {
      instrumentId: instrument.id,
      presetId: state.presetId,
    });
  }
  if (preset.instrumentId !== instrument.id) {
    throw new InstrumentError(
      "unknown-preset",
      `Preset "${preset.id}" belongs to ${preset.instrumentId}, not ${instrument.id}`,
      { instrumentId: instrument.id, presetId: preset.id }
    );
  }
  const macros: Record<string, number> = {};
  for (const macro of instrument.macros) {
    macros[macro.id] = clamp(
      state.macros[macro.id] ?? preset.macros[macro.id] ?? macro.defaultValue,
      0,
      1
    );
  }
  const macroMap: Record<string, InstrumentMacro> = {};
  for (const macro of instrument.macros) {
    const override = state.macroMap?.[macro.id];
    macroMap[macro.id] = override
      ? { ...macro, parameter: override.parameter, min: override.min ?? macro.min, max: override.max ?? macro.max }
      : macro;
  }
  const params = mergeParams(instrument, preset, state);
  // Macro targets are applied after the merged preset so the knobs always win.
  for (const macro of instrument.macros) {
    const target = macroMap[macro.id];
    params[target.parameter as keyof InstrumentParams] = resolveMacro(
      target,
      state.macroMap?.[macro.id],
      macros,
      preset
    );
  }
  const modMatrix: InstrumentModRoute[] = (state.modMatrix || preset.modMatrix).map((route) => ({
    ...route,
    amount: clamp(route.amount, -1, 1),
  }));
  return {
    definition: instrument,
    preset,
    params,
    macros,
    macroMap,
    modMatrix,
  };
}

/** Content asset keys an instrument state needs decoded. */
export function contentKeysForState(state: TrackInstrumentState): string[] {
  const instrument = getInstrument(state.instrumentId);
  if (!instrument) return [];
  const keys = new Set(contentKeysForInstrument(instrument));
  if (instrument.content.kind === "granular") {
    // Granular presets can point at any bundled recorded source, so preload
    // every source the instrument offers plus the current preset override.
    for (const preset of presetsForInstrument(instrument.id)) {
      const source = preset.params.grainSource;
      if (typeof source === "string") keys.add(source);
    }
    const active = getPreset(state.presetId);
    const activeSource = active?.params.grainSource;
    if (typeof activeSource === "string") keys.add(activeSource);
    const stateSource = state.params?.grainSource;
    if (typeof stateSource === "string") keys.add(stateSource);
  }
  return Array.from(keys);
}

/** Stable render fingerprint fragment for cache invalidation. */
export function instrumentFingerprint(state: TrackInstrumentState | undefined): string | null {
  if (!state || state.enabled === false) return null;
  const instrument = getInstrument(state.instrumentId);
  if (!instrument) return `missing:${state.instrumentId}`;
  return JSON.stringify({
    v: INSTRUMENT_LIBRARY_VERSION,
    engineVersion: instrument.engineVersion,
    instrumentId: state.instrumentId,
    presetId: state.presetId,
    enabled: state.enabled,
    macros: state.macros,
    macroMap: state.macroMap || null,
    params: state.params || null,
    modMatrix: state.modMatrix || null,
    transpose: state.transpose || 0,
    contentKeys: contentKeysForInstrument(instrument),
  });
}

/** Builds a user preset from the current track state. */
export function stateToPreset(
  state: TrackInstrumentState,
  name: string,
  description = "",
  category = "User",
  tags: string[] = ["user"]
): InstrumentPreset {
  const resolved = resolveInstrument(state);
  return {
    id: "",
    instrumentId: resolved.definition.id,
    name,
    description,
    category,
    tags,
    macros: { ...resolved.macros },
    params: { ...state.params },
    modMatrix: (state.modMatrix || []).map((route) => ({ ...route })),
    author: "You",
    license: "user-import",
    user: true,
  };
}

export function ensureInstrumentState(raw: unknown): TrackInstrumentState | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as Record<string, unknown>;
  if (typeof input.instrumentId !== "string" || typeof input.presetId !== "string") return null;
  const instrument = getInstrument(input.instrumentId);
  if (!instrument) return null;
  const preset = getPreset(input.presetId);
  if (!preset || preset.instrumentId !== instrument.id) return null;
  const macros: Record<string, number> = {};
  const rawMacros = (input.macros || {}) as Record<string, unknown>;
  for (const macro of instrument.macros) {
    const value = rawMacros[macro.id];
    if (typeof value === "number" && Number.isFinite(value)) {
      macros[macro.id] = clamp(value, 0, 1);
    }
  }
  const params: InstrumentParams = {};
  if (input.params && typeof input.params === "object" && !Array.isArray(input.params)) {
    for (const [key, value] of Object.entries(input.params as Record<string, unknown>)) {
      if (
        (typeof value === "number" && Number.isFinite(value)) ||
        typeof value === "string" ||
        typeof value === "boolean"
      ) {
        params[key] = value as number | string | boolean;
      }
    }
  }
  const modMatrix = Array.isArray(input.modMatrix)
    ? input.modMatrix
        .filter((route): route is Record<string, unknown> => Boolean(route && typeof route === "object"))
        .map((route, index) => ({
          id: typeof route.id === "string" ? route.id : `route-${index}`,
          source: (typeof route.source === "string" ? route.source : "lfo1") as InstrumentModSource,
          target: typeof route.target === "string" ? route.target : "filterCutoff",
          amount:
            typeof route.amount === "number" && Number.isFinite(route.amount)
              ? clamp(route.amount, -1, 1)
              : 0,
        }))
        .filter((route) => route.target)
    : undefined;
  const macroMap: Record<string, InstrumentMacroOverride> = {};
  if (input.macroMap && typeof input.macroMap === "object" && !Array.isArray(input.macroMap)) {
    for (const macro of instrument.macros) {
      const override = (input.macroMap as Record<string, unknown>)[macro.id];
      if (!override || typeof override !== "object") continue;
      const rec = override as Record<string, unknown>;
      const parameter = typeof rec.parameter === "string" ? rec.parameter : undefined;
      if (!parameter) continue;
      const next: InstrumentMacroOverride = { parameter };
      if (typeof rec.min === "number" && Number.isFinite(rec.min)) next.min = rec.min;
      if (typeof rec.max === "number" && Number.isFinite(rec.max)) next.max = rec.max;
      macroMap[macro.id] = next;
    }
  }
  return {
    instrumentId: instrument.id,
    presetId: preset.id,
    enabled: input.enabled !== false,
    macros,
    params,
    ...(Object.keys(macroMap).length > 0 ? { macroMap } : {}),
    ...(modMatrix ? { modMatrix } : {}),
    transpose:
      typeof input.transpose === "number" && Number.isFinite(input.transpose)
        ? clamp(Math.round(input.transpose), -24, 24)
        : 0,
  };
}

/** Human summary for UI/tooling: engine, content and preset. */
export function describeInstrumentState(state: TrackInstrumentState): string {
  const instrument = getInstrument(state.instrumentId);
  if (!instrument) return `Unknown instrument ${state.instrumentId}`;
  const preset = getPreset(state.presetId);
  return `${instrument.name} · ${preset?.name || state.presetId} · ${instrument.engine}`;
}
