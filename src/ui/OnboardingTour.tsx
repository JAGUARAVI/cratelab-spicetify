/**
 * First-run onboarding tour. Five short steps, each anchored to a real control
 * via `data-tour` so the copy cannot point at something that moved away. The
 * spotlight is a plain ring around the element (no dimming of the whole UI) so
 * the user can still see the studio while learning it.
 */

import React, { useEffect, useRef, useState } from "react";
import { useFocusTrap } from "./focusTrap";
import { useOverlayLock } from "./overlayLock";

export type WorkspaceTabId = "sampler" | "sequencer" | "fusion" | "split";

interface TourStep {
  id: string;
  title: string;
  body: string;
  target?: string;
  tab?: WorkspaceTabId;
  placement?: "auto" | "center";
}

const STEPS: TourStep[] = [
  {
    id: "welcome",
    title: "Welcome to CrateLab",
    body: "A sampler, drum sequencer, synth and node FX studio that lives inside Spotify. Pick a template or start from whatever is playing.",
    placement: "center",
  },
  {
    id: "capture",
    title: "Pull in audio",
    body: "Capture the phrase that is playing, import a file, or load the demo loop. Capture needs the local bridge (npm run bridge); importing works everywhere.",
    target: '[data-tour="capture"]',
    placement: "auto",
  },
  {
    id: "pads",
    title: "Chop and play",
    body: "Slice by transients or to the grid, then play the pads with 1–8 / Q–I. Click a pad to audition, drag waveform markers to trim.",
    target: '[data-tour="pads"]',
    tab: "sampler",
    placement: "auto",
  },
  {
    id: "arrange",
    title: "Arrange the beat",
    body: "The Sequencer tab holds unlimited tracks. Arm Rec Keys to record your pad hits, toggle per-bar clips, loop and swing. Space starts and stops playback.",
    target: '[data-tour="tabs"]',
    placement: "auto",
  },
  {
    id: "help",
    title: "Find anything fast",
    body: "Ctrl/Cmd+K searches every action. Press ? for the full shortcut sheet, and open Help for settings, themes, reduced motion and high contrast.",
    target: '[data-tour="help"]',
    placement: "auto",
  },
];

interface TourRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface OnboardingTourProps {
  open: boolean;
  onClose: (completed: boolean) => void;
  onRequestTab?: (tab: WorkspaceTabId) => void;
  reducedMotion?: boolean;
}

export const OnboardingTour: React.FC<OnboardingTourProps> = ({
  open,
  onClose,
  onRequestTab,
  reducedMotion,
}) => {
  useOverlayLock(open);
  const trapRef = useFocusTrap<HTMLDivElement>(open);
  const [stepIndex, setStepIndex] = useState(0);
  const [rect, setRect] = useState<TourRect | null>(null);
  const [containerSize, setContainerSize] = useState({ width: 1200, height: 800 });
  const restoreFocusRef = useRef<HTMLElement | null>(null);

  const step = STEPS[Math.min(stepIndex, STEPS.length - 1)];

  useEffect(() => {
    if (!open) return;
    setStepIndex(0);
    restoreFocusRef.current = document.activeElement as HTMLElement | null;
    return () => {
      restoreFocusRef.current?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open || !step.tab) return;
    onRequestTab?.(step.tab);
  }, [open, step.tab, onRequestTab]);

  // Measure the anchored target (and keep it correct on resize / scroll).
  useEffect(() => {
    if (!open) return;
    const measure = () => {
      const root = document.querySelector(".cl-root") as HTMLElement | null;
      const rootRect = root?.getBoundingClientRect();
      setContainerSize({
        width: rootRect?.width || window.innerWidth,
        height: rootRect?.height || window.innerHeight,
      });
      if (!step.target) {
        setRect(null);
        return;
      }
      const el = document.querySelector(step.target) as HTMLElement | null;
      if (!el) {
        setRect(null);
        return;
      }
      const r = el.getBoundingClientRect();
      // Elements that are display:none / zero-sized fall back to a centred card.
      if (r.width < 8 || r.height < 8) {
        setRect(null);
        return;
      }
      const ox = rootRect?.left || 0;
      const oy = rootRect?.top || 0;
      setRect({
        top: r.top - oy - 6,
        left: r.left - ox - 6,
        width: r.width + 12,
        height: r.height + 12,
      });
    };
    measure();
    const el = step.target ? (document.querySelector(step.target) as HTMLElement | null) : null;
    el?.scrollIntoView({ block: "nearest", behavior: reducedMotion ? "auto" : "smooth" });
    const timer = window.setTimeout(measure, reducedMotion ? 0 : 320);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, stepIndex, step.target, reducedMotion]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose(false);
        return;
      }
      if (e.key === "Enter") {
        // Let a focused button (Skip / Back / Next) activate natively.
        if ((e.target as HTMLElement | null)?.tagName === "BUTTON") return;
        e.preventDefault();
        if (stepIndex >= STEPS.length - 1) onClose(true);
        else setStepIndex((i) => i + 1);
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        if (stepIndex >= STEPS.length - 1) onClose(true);
        else setStepIndex((i) => i + 1);
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setStepIndex((i) => Math.max(0, i - 1));
      }
    };
    window.addEventListener("keydown", onKey, true);
    const focusTimer = window.setTimeout(() => {
      trapRef.current?.querySelector<HTMLElement>("[data-tour-primary]")?.focus();
    }, 30);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.clearTimeout(focusTimer);
    };
  }, [open, stepIndex, onClose]);

  if (!open) return null;

  const isLast = stepIndex >= STEPS.length - 1;
  const cardWidth = 364;
  const cardHeightEstimate = 250;

  let cardStyle: React.CSSProperties;
  if (!rect || step.placement === "center") {
    cardStyle = {
      left: Math.max(12, (containerSize.width - cardWidth) / 2),
      top: Math.max(12, (containerSize.height - cardHeightEstimate) / 2),
      width: cardWidth,
    };
  } else {
    const spaceBelow = containerSize.height - (rect.top + rect.height);
    const below = spaceBelow > cardHeightEstimate + 24;
    const left = Math.min(
      Math.max(12, rect.left + rect.width / 2 - cardWidth / 2),
      Math.max(12, containerSize.width - cardWidth - 12)
    );
    cardStyle = {
      left,
      top: below ? rect.top + rect.height + 14 : Math.max(12, rect.top - cardHeightEstimate - 14),
      width: cardWidth,
    };
  }

  return (
    <div className="cl-tour-layer">
      <div className={`cl-tour-dim ${rect ? "" : "cl-tour-dim-solid"}`} aria-hidden="true" />
      {rect && (
        <div
          className="cl-tour-spotlight"
          style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
          aria-hidden="true"
        />
      )}
      <div
        ref={trapRef}
        className="cl-tour-card"
        style={cardStyle}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cl-tour-title"
        aria-describedby="cl-tour-body"
      >
        <div className="cl-tour-progress" aria-hidden="true">
          {STEPS.map((s, i) => (
            <span key={s.id} className={`cl-tour-dot ${i === stepIndex ? "active" : i < stepIndex ? "done" : ""}`} />
          ))}
        </div>
        <div className="cl-modal-kicker">
          Step {stepIndex + 1} of {STEPS.length}
        </div>
        <h2 id="cl-tour-title" className="cl-modal-title">
          {step.title}
        </h2>
        <p id="cl-tour-body" className="cl-tour-body">
          {step.body}
        </p>
        <div className="cl-tour-actions">
          <button className="cl-btn cl-btn-sm cl-btn-ghost" onClick={() => onClose(false)}>
            Skip
          </button>
          <div className="cl-tour-nav">
            {stepIndex > 0 && (
              <button className="cl-btn cl-btn-sm" onClick={() => setStepIndex((i) => i - 1)}>
                Back
              </button>
            )}
            <button
              data-tour-primary
              className="cl-btn cl-btn-sm cl-btn-primary"
              onClick={() => (isLast ? onClose(true) : setStepIndex((i) => i + 1))}
            >
              {isLast ? "Start producing" : "Next"}
            </button>
          </div>
        </div>
        <div className="cl-tour-hint">
          <kbd>←</kbd>
          <kbd>→</kbd> move · <kbd>esc</kbd> skip
        </div>
      </div>
    </div>
  );
};
