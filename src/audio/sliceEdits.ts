import { Slice } from "../types";

/** Normalizes a keyboard trigger to a single lowercase character ("" clears). */
export function sanitizeTriggerKey(value: unknown): string {
  const clean = String(value ?? "").trim().toLowerCase();
  return clean ? clean.slice(-1) : "";
}

/**
 * Applies a partial edit to one slice without mutating the input bank.
 * - start/end are clamped to the source duration and never inverted.
 * - assigning an ordinal/key already used by another slice swaps owners, so
 *   stable slice numbers and keyboard triggers stay unique.
 */
export function applySlicePatch(
  slices: Slice[],
  id: string,
  patch: Partial<Slice>,
  maxDuration: number = Number.POSITIVE_INFINITY
): Slice[] {
  const target = slices.find((s) => s.id === id);
  if (!target) return slices;

  const nextPatch: Partial<Slice> = { ...patch };
  if (patch.ordinal !== undefined) {
    const n = Math.floor(Number(patch.ordinal));
    if (Number.isFinite(n) && n >= 1) nextPatch.ordinal = n;
    else delete nextPatch.ordinal;
  }
  if (patch.keyBinding !== undefined) {
    nextPatch.keyBinding = sanitizeTriggerKey(patch.keyBinding);
  }

  const targetOrdinal = target.ordinal ?? target.index + 1;
  const targetKey = target.keyBinding || "";
  let next = slices.map((s) => {
    if (s.id !== id) return s;
    const merged = { ...s, ...nextPatch };
    if (nextPatch.start !== undefined || nextPatch.end !== undefined) {
      merged.start = Math.max(0, Math.min(merged.start, merged.end - 0.01));
      merged.end = Math.min(
        maxDuration,
        Math.max(merged.end, merged.start + 0.01)
      );
    }
    return merged;
  });

  if (nextPatch.ordinal !== undefined) {
    const other = next.find(
      (s) => s.id !== id && (s.ordinal ?? s.index + 1) === nextPatch.ordinal
    );
    if (other) {
      next = next.map((s) =>
        s.id === other.id ? { ...s, ordinal: targetOrdinal } : s
      );
    }
  }

  if (nextPatch.keyBinding) {
    const other = next.find(
      (s) => s.id !== id && s.keyBinding === nextPatch.keyBinding
    );
    if (other) {
      next = next.map((s) =>
        s.id === other.id ? { ...s, keyBinding: targetKey } : s
      );
    }
  }

  return next;
}
