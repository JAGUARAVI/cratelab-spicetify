/**
 * Narrow bridge between the Auto-Tune node (owned by the live DSP workstream)
 * and this UI workstream.
 *
 * The node type is not part of `NodeType` in this branch yet, so the check is
 * deliberately string-based and the helpers accept the generic graph node
 * shape. Parameter keys are resolved from the node's own params (including
 * common aliases) so the panel can drive whichever naming the DSP node ships
 * with, without editing NodeDefinitions or the DSP files.
 */

import { NOTE_NAMES, SCALES } from "../arrangement/scales";
import {
  AutotuneParams,
  sanitizeAutotuneParams,
} from "./types";

export interface AutotuneNodeLike {
  type?: unknown;
  params?: Record<string, number | string | boolean>;
}

export const AUTOTUNE_NODE_TYPE = "autotune";

/** Every shared param plus the aliases a DSP node may reasonably use. */
const PARAM_ALIASES: Record<keyof AutotuneParams, string[]> = {
  mode: ["mode", "autotuneMode"],
  key: ["key", "root", "rootNote"],
  scale: ["scale", "scaleId"],
  retuneMs: ["retuneMs", "retune", "retuneSpeed"],
  humanize: ["humanize", "humanizeAmount"],
  transitionMs: ["transitionMs", "transition", "transitionTime"],
  vibrato: ["vibrato", "vibratoAmount", "vibratoPreserve"],
  formantSemitones: ["formantSemitones", "formant", "formantShift"],
  mix: ["mix", "wet", "wetMix"],
  transposeSemitones: ["transposeSemitones", "transpose", "transposeSemi"],
  tracking: ["tracking", "sensitivity", "trackingSensitivity"],
  rangeSemitones: ["rangeSemitones", "range", "correctionRange"],
};

export function isAutotuneNode(node: AutotuneNodeLike | null | undefined): boolean {
  return String(node?.type ?? "") === AUTOTUNE_NODE_TYPE;
}

function asScaleId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value in SCALES ? value : undefined;
}

function asKeyIndex(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric)) return numeric;
  // Accept scientific pitch names ("C4", "F#2") and bare pitch classes ("C#").
  const match = /^([A-Ga-g])([#b]?)/.exec(trimmed);
  if (!match) return undefined;
  const letter = match[1].toUpperCase();
  const accidental = match[2];
  const pitchClass = NOTE_NAMES.indexOf(letter);
  if (pitchClass < 0) return undefined;
  return pitchClass + (accidental === "#" ? 1 : accidental === "b" ? -1 : 0);
}

/** Read the shared contract out of a node's raw parameter bag. */
export function autotuneParamsFromNode(node: AutotuneNodeLike | null | undefined): AutotuneParams {
  const bag = node?.params ?? {};
  const raw: Record<string, unknown> = {};
  for (const sharedKey of Object.keys(PARAM_ALIASES) as Array<keyof AutotuneParams>) {
    for (const alias of PARAM_ALIASES[sharedKey]) {
      if (alias in bag) {
        raw[sharedKey] = bag[alias];
        break;
      }
    }
  }
  if ("key" in raw) {
    const key = asKeyIndex(raw.key);
    if (key !== undefined) raw.key = key;
    else delete raw.key;
  }
  if ("scale" in raw) {
    const scale = asScaleId(raw.scale);
    if (scale) raw.scale = scale;
    else delete raw.scale;
  }
  return sanitizeAutotuneParams(raw as Partial<Record<keyof AutotuneParams, unknown>>);
}

/** The concrete param key to write for a shared field on this node. */
export function autotuneNodeParamKey(
  node: AutotuneNodeLike | null | undefined,
  field: keyof AutotuneParams
): string {
  const bag = node?.params ?? {};
  for (const alias of PARAM_ALIASES[field]) {
    if (alias in bag) return alias;
  }
  return field;
}

/** Only changed fields, using this node's existing key names. */
export function autotuneNodeParamPatch(
  node: AutotuneNodeLike | null | undefined,
  next: AutotuneParams
): Record<string, number | string> {
  const current = autotuneParamsFromNode(node);
  const patch: Record<string, number | string> = {};
  for (const field of Object.keys(current) as Array<keyof AutotuneParams>) {
    if (current[field] === next[field]) continue;
    patch[autotuneNodeParamKey(node, field)] = next[field];
  }
  return patch;
}

/** Default parameter bag used when inserting a new node from the UI helper. */
export function autotuneNodeDefaults(params: AutotuneParams): Record<string, number | string> {
  return { ...params };
}
