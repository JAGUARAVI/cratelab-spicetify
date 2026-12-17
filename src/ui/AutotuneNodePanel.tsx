/**
 * Node-inspector wrapper for an `autotune` FX node.
 *
 * The AudioEngine owns the analyser for each DSP node (created by the live node
 * workstream). This wrapper polls it until the node is instantiated, then hands
 * the real AnalyserNode to AutotunePanel.
 *
 * If the DSP node does not expose an analyser (for example while the live node
 * is still being wired), the wrapper taps the same bus input feeding the node
 * with its own analyser. That is still the real audio path, never demo data.
 * Polling stops while the inspector is closed, so an unselected node costs
 * nothing.
 */

import React, { useEffect, useState } from "react";
import { audioEngine } from "../audio/AudioEngine";
import { AutotuneParams } from "../autotune/types";
import { AUTOTUNE_DETECTION_WINDOW } from "../autotune/tuner";
import type { PitchFrameSource } from "../autotune/tuner";
import { AutotunePanel } from "./AutotunePanel";

export interface AutotuneNodePanelProps {
  nodeId: string;
  busId?: string;
  params: AutotuneParams;
  onChange: (next: AutotuneParams) => void;
}

const ANALYSER_POLL_MS = 400;

interface FallbackTap {
  context: BaseAudioContext;
  input: AudioNode;
  analyser: AnalyserNode;
  sink: GainNode;
}

export const AutotuneNodePanel: React.FC<AutotuneNodePanelProps> = ({
  nodeId,
  busId,
  params,
  onChange,
}) => {
  const [analyser, setAnalyser] = useState<PitchFrameSource | null>(null);

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let previous: PitchFrameSource | null = null;
    let fallback: FallbackTap | null = null;

    const disposeFallback = () => {
      if (!fallback) return;
      try {
        fallback.input.disconnect(fallback.analyser);
      } catch {}
      try {
        fallback.analyser.disconnect();
      } catch {}
      try {
        fallback.sink.disconnect();
      } catch {}
      fallback = null;
    };

    const ensureFallback = (): AnalyserNode | null => {
      const context = audioEngine.getContext();
      const input = audioEngine.getBusInput(busId) ?? audioEngine.getFxInput();
      if (!context || !input || typeof context.createAnalyser !== "function") return null;
      if (fallback && fallback.context === context && fallback.input === input) {
        return fallback.analyser;
      }
      disposeFallback();
      try {
        const node = context.createAnalyser();
        node.fftSize = AUTOTUNE_DETECTION_WINDOW;
        node.smoothingTimeConstant = 0;
        // Zero-gain sink keeps the analyser branch pulled without adding level.
        const sink = context.createGain();
        sink.gain.value = 0;
        input.connect(node);
        node.connect(sink);
        sink.connect(context.destination);
        fallback = { context, input, analyser: node, sink };
        return node;
      } catch {
        return null;
      }
    };

    const poll = () => {
      if (stopped) return;
      const nodeAnalyser =
        audioEngine.getBusNodeAnalyser(busId, nodeId) ??
        audioEngine.getNodeAnalyser(nodeId) ??
        null;
      // A node analyser smaller than ~21 ms is too short for a stable YIN
      // window on low voices; prefer our full 2048-sample input tap then.
      const next =
        !nodeAnalyser || (nodeAnalyser.fftSize ?? 0) < 1024
          ? ensureFallback() ?? nodeAnalyser
          : nodeAnalyser;
      if (next !== fallback?.analyser) disposeFallback();
      if (next !== previous) {
        previous = next;
        setAnalyser(next);
      }
      timer = window.setTimeout(poll, ANALYSER_POLL_MS);
    };

    poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      disposeFallback();
    };
  }, [nodeId, busId]);

  return (
    <AutotunePanel
      params={params}
      onChange={onChange}
      analyser={analyser}
      sampleRate={analyser?.context?.sampleRate}
    />
  );
};
