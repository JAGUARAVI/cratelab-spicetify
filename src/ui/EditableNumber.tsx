/**
 * Editable numeric readout for slider-driven parameters.
 *
 * Displays the same value as the slider's formatted readout, but lets the user
 * click it and type an exact number. The scale is inferred from the formatted
 * maximum (e.g. 0..1 shown as "0%..100%" => scale 100), with explicit
 * `scale`/`suffix` overrides for controls whose display is not numeric.
 */

import React, { useMemo, useState } from "react";

export interface EditableNumberProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  format?: (value: number) => string;
  className?: string;
  ariaLabel: string;
  title?: string;
  /** Stored -> displayed multiplier (e.g. 100 for percentages). */
  scale?: number;
  /** Displayed unit shown after the input. */
  suffix?: string;
  disabled?: boolean;
  onBeginEdit?: () => void;
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function decimalsFor(step: number): number {
  if (step >= 1) return 0;
  if (step >= 0.1) return 1;
  if (step >= 0.01) return 2;
  return 3;
}

function numericText(value: number, decimals: number): string {
  if (!Number.isFinite(value)) return "0";
  return String(roundTo(value, decimals));
}

export const EditableNumber: React.FC<EditableNumberProps> = ({
  value,
  min,
  max,
  step = 1,
  onChange,
  format,
  className,
  ariaLabel,
  title,
  scale,
  suffix,
  disabled,
  onBeginEdit,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");

  const derived = useMemo(() => {
    const formattedMax = format ? format(max) : String(max);
    const match = formattedMax.match(/-?\d+(?:[.,]\d+)?/);
    let inferredScale = 1;
    if (scale === undefined && match && Math.abs(max) > 1e-9) {
      const shown = Number(match[0].replace(",", "."));
      if (Number.isFinite(shown)) {
        const raw = Math.abs(shown / max);
        if (raw > 1.5 && raw < 100000) {
          // Snap to the nearest common display multiplier.
          inferredScale = [10, 100, 1000, 10000].reduce((best, candidate) =>
            Math.abs(candidate - raw) < Math.abs(best - raw) ? candidate : best
          );
        }
      }
    }
    const inferredSuffix =
      suffix ??
      (formattedMax
        .replace(match?.[0] ?? "", "")
        .replace(/\s+/g, " ")
        .trim() || "");
    return {
      scale: scale ?? inferredScale,
      suffix: inferredSuffix,
      decimals: decimalsFor(Math.abs(step * (scale ?? inferredScale))),
    };
  }, [format, max, scale, step, suffix]);

  const displayValue = Number.isFinite(value) ? value * derived.scale : 0;
  const displayA = min * derived.scale;
  const displayB = max * derived.scale;
  const displayMin = Math.min(displayA, displayB);
  const displayMax = Math.max(displayA, displayB);
  const text = editing ? draft : numericText(displayValue, derived.decimals);

  const commit = () => {
    const parsed = Number(draft.replace(",", ".").trim());
    if (Number.isFinite(parsed)) {
      const clamped = Math.max(displayMin, Math.min(displayMax, parsed));
      onChange(clamped / derived.scale);
    }
    setEditing(false);
  };

  return (
    <span className={`cl-num-edit ${className || ""}`} title={title}>
      <input
        type="text"
        inputMode="decimal"
        className="cl-num-input"
        value={text}
        aria-label={ariaLabel}
        disabled={disabled}
        onFocus={(event) => {
          onBeginEdit?.();
          setDraft(numericText(displayValue, derived.decimals));
          setEditing(true);
          requestAnimationFrame(() => event.target.select());
        }}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setDraft(numericText(displayValue, derived.decimals));
            event.currentTarget.blur();
          }
        }}
      />
      {derived.suffix ? <span className="cl-num-suffix">{derived.suffix}</span> : null}
    </span>
  );
};
