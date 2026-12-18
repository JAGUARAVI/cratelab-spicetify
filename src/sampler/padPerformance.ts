/**
 * Live pad performance: chord sets, drum layering and choke groups.
 *
 * Pad presses resolve through the same mapping/zone selection used by the
 * scheduler and then play through `AudioEngine` so pause, choke groups,
 * polyphony and stop-all behave like every other sampler voice.
 */

import type { SamplerMapping, Slice } from "../types";
import { audioEngine } from "../audio/AudioEngine";
import {
  createRoundRobinState,
  type RoundRobinState,
} from "./mappingModel";
import { resolveMappedPad, type MappedPadTick } from "./mappedEvent";

const padRoundRobin = new Map<string, RoundRobinState>();

function stateFor(key: string): RoundRobinState {
  let state = padRoundRobin.get(key);
  if (!state) {
    state = createRoundRobinState();
    padRoundRobin.set(key, state);
  }
  return state;
}

export function resetPadRoundRobin(key?: string): void {
  if (key) padRoundRobin.delete(key);
  else padRoundRobin.clear();
}

export interface PadPerformanceRuntime {
  trackId: string;
  mapping: SamplerMapping;
  slices: readonly Slice[];
  defaultBuffer: AudioBuffer | null;
  resolveBuffer: (assetId: string) => AudioBuffer | null;
  playbackSpeed?: number;
  /** Routing destination (defaults to the live Fusion graph input). */
  dest?: AudioNode;
  /** Schedule ahead of the clock (UI lookahead); defaults to now. */
  when?: number;
}

export interface PadPerformanceResult {
  padIndex: number;
  /** Pads that sounded after chord-set expansion. */
  padIndices: number[];
  keys: number[];
  voiceKeys: string[];
  ticks: MappedPadTick[];
}

/** Triggers a pad (and any chord-set siblings) with real zone selection. */
export function triggerPadPerformance(
  runtime: PadPerformanceRuntime,
  padIndex: number,
  options: { velocity?: number; chordSetId?: string | null } = {}
): PadPerformanceResult {
  const ticks = resolveMappedPad({
    mapping: runtime.mapping,
    padIndex,
    velocity: options.velocity,
    chordSetId: options.chordSetId,
    slices: runtime.slices,
    defaultBuffer: runtime.defaultBuffer,
    resolveBuffer: runtime.resolveBuffer,
    playbackSpeed: runtime.playbackSpeed,
    roundRobin: stateFor(runtime.trackId),
  });
  const when = runtime.when;
  const voiceKeys: string[] = [];
  const padIndices = new Set<number>();
  const keys: number[] = [];
  for (let i = 0; i < ticks.length; i++) {
    const tick = ticks[i];
    padIndices.add(tick.padIndex);
    keys.push(tick.key);
    const voiceKey = `map:pad:${runtime.trackId}:${tick.padIndex}:${tick.zone.id}:${Math.round(
      performance.now() * 1000
    )}-${i}`;
    const started = audioEngine.triggerMappedZone(tick.buffer, tick.play, {
      voiceKey,
      dest: runtime.dest,
      when,
      chokeGroup: tick.chokeGroup,
    });
    if (started) voiceKeys.push(started);
  }
  return {
    padIndex,
    padIndices: Array.from(padIndices),
    keys,
    voiceKeys,
    ticks,
  };
}

/** Releases held gate/loop pad voices. One-shot voices are left to finish. */
export function releasePadPerformance(
  result: PadPerformanceResult,
  triggerMode: "oneshot" | "gate" | "loop" = "gate"
): void {
  if (triggerMode === "oneshot") return;
  for (const key of result.voiceKeys) {
    audioEngine.releaseVoice(key, triggerMode);
  }
}
