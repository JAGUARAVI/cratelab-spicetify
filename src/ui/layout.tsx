/**
 * Resizable panels + persisted sizes.
 *
 * Sizes are written straight to a CSS custom property on <html> while dragging.
 * That keeps the huge AppShell render tree out of the pointer-move hot path
 * (only one commit happens on release), which matters because AppShell already
 * re-renders on every transport tick.
 */

import React, { useEffect, useRef, useState } from "react";
import { readPanelSize, resetPanelSizes, writePanelSize } from "./uiPreferences";

interface PanelRegistration {
  cssVar: string;
  defaultValue: number;
}

const registry = new Map<string, PanelRegistration>();

/** Fired after a layout reset so mounted handles can re-read their defaults. */
export const PANEL_RESET_EVENT = "cratelab:panels-reset";

function setVar(cssVar: string, value: number) {
  if (typeof document === "undefined") return;
  document.documentElement.style.setProperty(cssVar, `${Math.round(value)}px`);
}

/** Restore every registered panel to its default size and forget stored sizes. */
export function resetPanelLayout(): void {
  registry.forEach((reg) => setVar(reg.cssVar, reg.defaultValue));
  resetPanelSizes();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(PANEL_RESET_EVENT));
  }
}

interface ResizeHandleProps {
  /** Preference key, e.g. "waveform". */
  storageKey: string;
  /** CSS custom property consumed by the panel's stylesheet rule. */
  cssVar: string;
  defaultSize: number;
  min: number;
  max: number;
  /** "y" = horizontal handle that resizes height; "x" = vertical handle resizing width. */
  axis: "x" | "y";
  /** True when the handle sits on the far edge (left/top), so dragging inward grows the panel. */
  invert?: boolean;
  label: string;
  className?: string;
  onCommit?: (size: number) => void;
}

export const ResizeHandle: React.FC<ResizeHandleProps> = ({
  storageKey,
  cssVar,
  defaultSize,
  min,
  max,
  axis,
  invert = false,
  label,
  className,
  onCommit,
}) => {
  const sizeRef = useRef<number>(defaultSize);
  const [ariaSize, setAriaSize] = useState<number>(defaultSize);
  const draggingRef = useRef(false);

  useEffect(() => {
    registry.set(storageKey, { cssVar, defaultValue: defaultSize });
    const stored = readPanelSize(storageKey, defaultSize);
    const clamped = Math.max(min, Math.min(max, stored));
    sizeRef.current = clamped;
    setAriaSize(clamped);
    setVar(cssVar, clamped);
    return () => {
      registry.delete(storageKey);
    };
  }, [storageKey, cssVar, defaultSize, min, max]);

  useEffect(() => {
    const onReset = () => {
      sizeRef.current = defaultSize;
      setAriaSize(defaultSize);
    };
    window.addEventListener(PANEL_RESET_EVENT, onReset);
    return () => window.removeEventListener(PANEL_RESET_EVENT, onReset);
  }, [defaultSize]);

  const commit = (next: number) => {
    const clamped = Math.max(min, Math.min(max, next));
    sizeRef.current = clamped;
    setAriaSize(clamped);
    setVar(cssVar, clamped);
    writePanelSize(storageKey, clamped);
    onCommit?.(clamped);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    draggingRef.current = true;
    const startPos = axis === "y" ? e.clientY : e.clientX;
    const startSize = sizeRef.current;
    const target = e.currentTarget;
    target.setPointerCapture?.(e.pointerId);
    target.classList.add("dragging");

    const move = (ev: PointerEvent) => {
      if (!draggingRef.current) return;
      const delta = (axis === "y" ? ev.clientY : ev.clientX) - startPos;
      const next = startSize + (invert ? -delta : delta);
      const clamped = Math.max(min, Math.min(max, next));
      sizeRef.current = clamped;
      setAriaSize(clamped);
      setVar(cssVar, clamped);
    };
    const up = () => {
      draggingRef.current = false;
      target.classList.remove("dragging");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      writePanelSize(storageKey, sizeRef.current);
      onCommit?.(sizeRef.current);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 32 : 8;
    const grow = invert ? -1 : 1;
    let delta = 0;
    if (axis === "y") {
      if (e.key === "ArrowDown") delta = step;
      else if (e.key === "ArrowUp") delta = -step;
    } else {
      if (e.key === "ArrowRight") delta = step;
      else if (e.key === "ArrowLeft") delta = -step;
    }
    if (e.key === "Home") {
      e.preventDefault();
      commit(defaultSize);
      return;
    }
    if (delta === 0) return;
    e.preventDefault();
    commit(sizeRef.current + delta * grow);
  };

  return (
    <div
      className={`cl-resize-handle cl-resize-${axis} ${className || ""}`}
      role="separator"
      aria-orientation={axis === "y" ? "horizontal" : "vertical"}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(ariaSize)}
      tabIndex={0}
      title={`${label} — drag or use arrow keys, double-click to reset`}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => commit(defaultSize)}
    >
      <span className="cl-resize-grip" aria-hidden="true" />
    </div>
  );
};
