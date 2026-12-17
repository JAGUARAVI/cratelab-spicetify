/**
 * Lightweight tooltip for dense controls.
 *
 * The bubble is rendered in a document body portal with fixed positioning so
 * it is never clipped by the app's scroll containers or panel edges. Native
 * `title` still exists on most controls; this adds a styled, accessible bubble
 * where the label needs more than one short phrase.
 */

import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface TipProps {
  label: string;
  side?: "top" | "bottom";
  className?: string;
  children: React.ReactNode;
}

export const Tip: React.FC<TipProps> = ({ label, side = "top", className, children }) => {
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const anchor = anchorRef.current;
      const bubble = bubbleRef.current;
      if (!anchor || !bubble) return;
      const a = anchor.getBoundingClientRect();
      const b = bubble.getBoundingClientRect();
      const gap = 8;
      let top = side === "bottom" ? a.bottom + gap : a.top - b.height - gap;
      if (top < 8) top = a.bottom + gap;
      if (top + b.height > window.innerHeight - 8) {
        top = Math.max(8, a.top - b.height - gap);
      }
      const left = Math.max(
        8,
        Math.min(window.innerWidth - b.width - 8, a.left + a.width / 2 - b.width / 2)
      );
      setPos({ left: Math.round(left), top: Math.round(top) });
    };
    place();
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [open, side, label]);

  const hide = () => {
    setOpen(false);
    setPos(null);
  };

  return (
    <span
      ref={anchorRef}
      className={`cl-tip cl-tip-${side} ${className || ""}`}
      data-tip={label}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={hide}
      onFocus={() => setOpen(true)}
      onBlur={hide}
    >
      {children}
      {open && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={bubbleRef}
              className="cl-tip-bubble"
              role="tooltip"
              style={
                pos
                  ? { left: pos.left, top: pos.top }
                  : { left: -9999, top: -9999 }
              }
            >
              {label}
            </div>,
            document.body
          )
        : null}
    </span>
  );
};
