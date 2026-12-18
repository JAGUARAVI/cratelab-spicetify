import type {
  AutomationClip,
  AutomationMode,
  AutomationParam,
  AutomationPoint,
  MacroKnob,
  MacroTarget,
  ModRoute,
  ModSource,
  ParameterLink,
} from "../types";
import { clampParamValue, isAutomationParam } from "./paramSpec";

/**
 * Persistence sanitizers for automation clips, macros, parameter links and the
 * modulation matrix. Every loader runs through these so a hand-edited project
 * file or a future version cannot inject stale references or out-of-range
 * values into the engine.
 */

export function isAutomationMode(value: unknown): value is AutomationMode {
  return (
    value === "read" ||
    value === "write" ||
    value === "latch" ||
    value === "touch" ||
    value === "trim"
  );
}

export function sanitizeAutomationMode(value: unknown, fallback: AutomationMode = "read"): AutomationMode {
  return isAutomationMode(value) ? value : fallback;
}

function sanitizePoint(raw: unknown, param: AutomationParam, maxBeat: number): AutomationPoint | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<AutomationPoint>;
  const beat = Number(item.beat);
  const value = Number(item.value);
  if (!Number.isFinite(beat) || !Number.isFinite(value)) return null;
  return {
    id:
      typeof item.id === "string" && item.id
        ? item.id
        : `pt-${Math.round(Math.max(0, Math.min(maxBeat, beat)) * 1e6).toString(36)}-${Math.round(
            value * 1e6
          ).toString(36)}`,
    beat: Math.max(0, Math.min(maxBeat, beat)),
    value: clampParamValue(param, value),
    curve: item.curve === "ease" || item.curve === "hold" ? item.curve : "linear",
  };
}

export function sanitizeAutomationClips(
  input: unknown,
  trackIds: Set<string>,
  totalBeats: number
): AutomationClip[] {
  if (!Array.isArray(input)) return [];
  const clips: AutomationClip[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Partial<AutomationClip>;
    if (typeof item.trackId !== "string" || !trackIds.has(item.trackId)) continue;
    if (!isAutomationParam(item.param)) continue;
    const startBeat = Number(item.startBeat);
    const lengthBeats = Number(item.lengthBeats);
    if (!Number.isFinite(startBeat) || !Number.isFinite(lengthBeats) || lengthBeats <= 0) continue;
    const length = Math.max(0.25, Math.min(Math.max(0.25, totalBeats), lengthBeats));
    const repeats = Math.max(1, Math.min(64, Math.round(Number(item.repeats) || 1)));
    const points = (Array.isArray(item.points) ? item.points : [])
      .map((p) => sanitizePoint(p, item.param as AutomationParam, length))
      .filter((p): p is AutomationPoint => p !== null)
      .sort((a, b) => a.beat - b.beat)
      .filter((p, index, arr) => index === 0 || Math.abs(p.beat - arr[index - 1].beat) > 1e-6);
    if (points.length === 0) continue;
    clips.push({
      id:
        typeof item.id === "string" && item.id
          ? item.id
          : `aclip-${Math.round(Math.max(0, startBeat) * 1e6).toString(36)}-${clips.length}`,
      trackId: item.trackId,
      param: item.param as AutomationParam,
      startBeat: Math.max(0, Math.min(Math.max(0, totalBeats - 0.25), startBeat)),
      lengthBeats: length,
      repeats,
      enabled: item.enabled !== false,
      points,
    });
  }
  return clips;
}

function sanitizeMacroTarget(raw: unknown, trackIds: Set<string>): MacroTarget | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<MacroTarget>;
  if (typeof item.trackId !== "string" || !trackIds.has(item.trackId)) return null;
  if (!isAutomationParam(item.param)) return null;
  const min = Number(item.min);
  const max = Number(item.max);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return {
    trackId: item.trackId,
    param: item.param,
    min: clampParamValue(item.param, min),
    max: clampParamValue(item.param, max),
    curve: item.curve === "log" ? "log" : "linear",
  };
}

export function sanitizeMacros(input: unknown, trackIds: Set<string>): MacroKnob[] {
  if (!Array.isArray(input)) return [];
  const macros: MacroKnob[] = [];
  const used = new Set<string>();
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Partial<MacroKnob>;
    const targets = (Array.isArray(item.targets) ? item.targets : [])
      .map((t) => sanitizeMacroTarget(t, trackIds))
      .filter((t): t is MacroTarget => t !== null);
    const baseId =
      typeof item.id === "string" && item.id ? item.id : `macro-${macros.length + 1}`;
    let id = baseId;
    let suffix = 2;
    while (used.has(id)) id = `${baseId}-${suffix++}`;
    used.add(id);
    macros.push({
      id,
      name:
        typeof item.name === "string" && item.name.trim()
          ? item.name.trim().slice(0, 80)
          : `Macro ${macros.length + 1}`,
      value: Math.max(0, Math.min(1, Number(item.value) || 0)),
      targets,
    });
  }
  return macros;
}

function sanitizeModSource(raw: unknown, macroIds: Set<string>): ModSource | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Partial<ModSource>;
  if (item.type === "macro") {
    if (typeof item.macroId !== "string" || !macroIds.has(item.macroId)) return null;
    return { type: "macro", macroId: item.macroId };
  }
  if (item.type === "lfo") {
    const wave =
      item.wave === "triangle" ||
      item.wave === "saw" ||
      item.wave === "square" ||
      item.wave === "pump" ||
      item.wave === "custom"
        ? item.wave
        : "sine";
    return {
      type: "lfo",
      wave,
      rateBeats: Math.max(0.25, Math.min(64, Number(item.rateBeats) || 4)),
      phase: Math.max(0, Math.min(1, Number(item.phase) || 0)),
    };
  }
  return null;
}

export function sanitizeModRoutes(
  input: unknown,
  trackIds: Set<string>,
  macroIds: Set<string>
): ModRoute[] {
  if (!Array.isArray(input)) return [];
  const routes: ModRoute[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Partial<ModRoute>;
    if (typeof item.targetTrackId !== "string" || !trackIds.has(item.targetTrackId)) continue;
    if (!isAutomationParam(item.targetParam)) continue;
    const source = sanitizeModSource(item.source, macroIds);
    if (!source) continue;
    const mode = item.mode === "multiply" || item.mode === "replace" ? item.mode : "add";
    routes.push({
      id:
        typeof item.id === "string" && item.id
          ? item.id
          : `route-${routes.length + 1}`,
      enabled: item.enabled !== false,
      source,
      targetTrackId: item.targetTrackId,
      targetParam: item.targetParam,
      amount: Math.max(0, Math.min(1, Number(item.amount) || 0)),
      mode,
    });
  }
  return routes;
}

export function sanitizeParameterLinks(input: unknown, trackIds: Set<string>): ParameterLink[] {
  if (!Array.isArray(input)) return [];
  const links: ParameterLink[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Partial<ParameterLink>;
    if (typeof item.sourceTrackId !== "string" || !trackIds.has(item.sourceTrackId)) continue;
    if (typeof item.targetTrackId !== "string" || !trackIds.has(item.targetTrackId)) continue;
    if (!isAutomationParam(item.sourceParam) || !isAutomationParam(item.targetParam)) continue;
    links.push({
      id:
        typeof item.id === "string" && item.id
          ? item.id
          : `link-${links.length + 1}`,
      enabled: item.enabled !== false,
      sourceTrackId: item.sourceTrackId,
      sourceParam: item.sourceParam,
      targetTrackId: item.targetTrackId,
      targetParam: item.targetParam,
      amount: Math.max(-1, Math.min(1, Number(item.amount) || 0)),
    });
  }
  return links;
}
