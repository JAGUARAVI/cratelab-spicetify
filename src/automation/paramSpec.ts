import type { AutomationParam, DawTrack } from "../types";

/**
 * Parameter metadata, value mapping and formatting shared by drawn automation,
 * macros, parameter links and the modulation matrix. Kept dependency-free so
 * the automation resolver and the modulation modules can share one definition
 * of what each parameter means.
 */

export interface AutomationParamSpec {
  id: AutomationParam;
  label: string;
  min: number;
  max: number;
  /** Log scaling for frequency-style parameters (filter cutoff). */
  scale: "linear" | "log";
  unit: string;
  decimals: number;
}

export const AUTOMATION_PARAMS: Record<AutomationParam, AutomationParamSpec> = {
  volume: { id: "volume", label: "Volume", min: 0, max: 1.4, scale: "linear", unit: "", decimals: 2 },
  pan: { id: "pan", label: "Pan", min: -1, max: 1, scale: "linear", unit: "", decimals: 2 },
  filterCutoff: {
    id: "filterCutoff",
    label: "Filter Cutoff",
    min: 40,
    max: 18000,
    scale: "log",
    unit: "Hz",
    decimals: 0,
  },
  send: { id: "send", label: "FX Send", min: 0, max: 1, scale: "linear", unit: "", decimals: 2 },
};

export const AUTOMATION_PARAM_LIST: AutomationParam[] = [
  "volume",
  "pan",
  "filterCutoff",
  "send",
];

export function isAutomationParam(value: unknown): value is AutomationParam {
  return value === "volume" || value === "pan" || value === "filterCutoff" || value === "send";
}

export function clampParamValue(param: AutomationParam, value: number): number {
  const spec = AUTOMATION_PARAMS[param];
  if (!Number.isFinite(value)) return spec.min;
  return Math.max(spec.min, Math.min(spec.max, value));
}

export function paramValueToNorm(param: AutomationParam, value: number): number {
  const spec = AUTOMATION_PARAMS[param];
  const v = clampParamValue(param, value);
  if (spec.scale === "log") {
    return Math.log(v / spec.min) / Math.log(spec.max / spec.min);
  }
  return (v - spec.min) / (spec.max - spec.min);
}

export function normToParamValue(param: AutomationParam, norm: number): number {
  const spec = AUTOMATION_PARAMS[param];
  const n = Math.max(0, Math.min(1, norm));
  if (spec.scale === "log") {
    return spec.min * Math.pow(spec.max / spec.min, n);
  }
  return spec.min + n * (spec.max - spec.min);
}

export function formatParamValue(param: AutomationParam, value: number): string {
  const spec = AUTOMATION_PARAMS[param];
  const v = clampParamValue(param, value);
  if (param === "pan") {
    if (Math.abs(v) < 0.02) return "C";
    return v < 0 ? `L${Math.round(Math.abs(v) * 100)}` : `R${Math.round(v * 100)}`;
  }
  if (param === "volume") return `${Math.round(v * 100)}%`;
  if (param === "send") return `${Math.round(v * 100)}%`;
  return `${Math.round(v)} Hz`;
}

export function defaultParamValue(param: AutomationParam, track?: DawTrack | null): number {
  if (!track) return param === "filterCutoff" ? 1200 : param === "pan" ? 0 : 1;
  if (param === "volume") return track.volume;
  if (param === "pan") return track.pan;
  if (param === "send") return track.fxSendLevel ?? 1;
  return track.synthPatch?.filterCutoff ?? 1200;
}

/** Raw parameter span, used to scale normalized trim/link amounts. */
export function paramSpan(param: AutomationParam): number {
  const spec = AUTOMATION_PARAMS[param];
  return spec.max - spec.min;
}
