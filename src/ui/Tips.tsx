/**
 * Contextual tip strip. One suggestion at a time, tied to a stable id so that
 * dismissing it is remembered across sessions. Deliberately quiet: a single
 * line above the workspace, never a modal.
 */

import React from "react";

export interface ContextualTip {
  id: string;
  title: string;
  body: string;
  actionLabel: string;
  action: "slice" | "sequencer" | "addLfo" | "palette" | "help";
}

interface TipState {
  hasBuffer: boolean;
  sliceCount: number;
  hasArrangement: boolean;
  activeTab:
    | "sampler"
    | "library"
    | "analyze"
    | "sequencer"
    | "patterns"
    | "score"
    | "pro"
    | "fusion"
    | "split"
    | "mixer";
  controllerCount: number;
  isCapturing: boolean;
}

export function selectContextualTip(state: TipState, dismissed: string[]): ContextualTip | null {
  const tips: ContextualTip[] = [];

  if (!state.hasBuffer) {
    tips.push({
      id: "tip.templates",
      title: "Pick a starting point",
      body: "Templates give you drums, sub and a loop length instantly — or load the demo to hear the sampler first.",
      actionLabel: "Open templates",
      action: "help",
    });
  } else if (state.sliceCount === 0) {
    tips.push({
      id: "tip.slice",
      title: "Chop the sample",
      body: "Transient slicing follows the attacks in the audio; grid slicing keeps chops musically even.",
      actionLabel: "Slice by transients",
      action: "slice",
    });
  }

  if (state.hasBuffer && state.sliceCount > 0 && !state.hasArrangement) {
    tips.push({
      id: "tip.record",
      title: "Record your chops",
      body: "Arm Rec Keys, play the pads, and every hit lands on the selected sampler track in the sequencer.",
      actionLabel: "Open sequencer",
      action: "sequencer",
    });
  }

  if (state.activeTab === "fusion" && state.controllerCount === 0 && state.hasBuffer) {
    tips.push({
      id: "tip.lfo",
      title: "Make the FX move",
      body: "An LFO controller can pump the filter or volume in tempo — try a 1-beat pump on the synth track.",
      actionLabel: "Add LFO",
      action: "addLfo",
    });
  }

  if (state.hasArrangement && !state.isCapturing) {
    tips.push({
      id: "tip.palette",
      title: "Work from the keyboard",
      body: "Ctrl/Cmd+K searches every action by name. ? shows every binding, including arranger and export.",
      actionLabel: "Try the palette",
      action: "palette",
    });
  }

  return tips.find((tip) => !dismissed.includes(tip.id)) || null;
}

interface TipBarProps {
  tip: ContextualTip;
  onDismiss: () => void;
  onAction: () => void;
}

export const TipBar: React.FC<TipBarProps> = ({ tip, onDismiss, onAction }) => (
  <div className="cl-tipbar" role="note" aria-label="Tip">
    <span className="cl-tipbar-dot" aria-hidden="true" />
    <div className="cl-tipbar-text">
      <strong>{tip.title}</strong>
      <span>{tip.body}</span>
    </div>
    <button className="cl-btn cl-btn-sm" onClick={onAction}>
      {tip.actionLabel}
    </button>
    <button className="cl-icon-btn cl-tipbar-close" onClick={onDismiss} aria-label="Dismiss tip">
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
        <line x1="5" y1="5" x2="19" y2="19" />
        <line x1="19" y1="5" x2="5" y2="19" />
      </svg>
    </button>
  </div>
);
