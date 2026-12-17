/**
 * Scene/clip launcher runtime: quantized launch/stop, follow actions and the
 * recorded timeline that lets bounces replay a launcher performance.
 *
 * The class is deliberately transport-agnostic: it consumes beat/elapsed
 * positions and returns state changes. DawTransport feeds it real audio-clock
 * elapsed beats, which makes launch boundaries sample-accurate instead of
 * relying on React state updates.
 */

import {
  FollowActionConfig,
  LauncherActiveSlot,
  LauncherPerformance,
  LauncherScene,
  LauncherState,
  LauncherTimelineEvent,
} from "../types";
import { clampLauncherQuantum, followActionTarget } from "./model";

export interface LaunchPlan {
  /** Transport elapsed beats (monotonic) where the action must fire. */
  targetElapsed: number;
  /** Song beat where the action takes effect (loop-aware). */
  targetBeat: number;
}

export interface LaunchBoundaryInput {
  /** Monotonic elapsed beats since transport start (not song position). */
  currentElapsed: number;
  /** Current song beat (0..loop end, loop-wrapped). */
  currentBeat: number;
  quantumBeats: number;
  loopStart: number;
  loopEnd: number;
}

/**
 * Next musical boundary for a launch/stop.
 *
 * Quantization is anchored to the song grid. When the boundary falls on/after
 * the loop end it wraps to the loop start, and the elapsed target accounts for
 * the wrap so the runtime fires exactly at the wrap instant.
 */
export function planLaunchBoundary(input: LaunchBoundaryInput): LaunchPlan {
  const q = clampLauncherQuantum(input.quantumBeats, 4);
  const currentBeat = Number.isFinite(input.currentBeat) ? input.currentBeat : 0;
  const currentElapsed = Number.isFinite(input.currentElapsed) ? input.currentElapsed : 0;
  let loopStart = Number.isFinite(input.loopStart) ? input.loopStart : 0;
  let loopEnd = Number.isFinite(input.loopEnd) ? input.loopEnd : currentBeat + q;
  if (loopEnd <= loopStart + 1e-9) loopEnd = loopStart + q;

  const eps = 1e-4;
  let targetBeat = Math.ceil((currentBeat + eps) / q) * q;
  if (targetBeat - currentBeat <= eps) targetBeat += q;

  let delta = targetBeat - currentBeat;
  if (targetBeat >= loopEnd - eps) {
    // The boundary sits on/after the loop brace: fire at the wrap, not a
    // boundary that the playhead will never reach.
    const overshoot = Math.max(0, targetBeat - loopEnd);
    delta = Math.max(0, loopEnd - currentBeat) + overshoot;
    targetBeat = loopStart + overshoot;
  }

  return { targetElapsed: currentElapsed + delta, targetBeat };
}

export interface LauncherRuntimeSlot extends LauncherActiveSlot {
  sceneIndex: number;
  /** Elapsed transport beat at launch (used for follow-action durations). */
  startElapsed: number;
  followQueued?: boolean;
}

export interface PendingLaunch {
  kind: "launch" | "stop" | "stopAll";
  trackId?: string;
  sceneId?: string;
  patternId?: string;
  targetElapsed: number;
  targetBeat: number;
  reason: "user" | "follow";
}

export interface LauncherRuntimeSnapshot {
  active: LauncherActiveSlot[];
  pending: Array<{ kind: PendingLaunch["kind"]; trackId?: string; targetBeat: number }>;
  performanceMode: boolean;
  quantizeBeats: number;
  lastSceneId?: string;
}

export interface LauncherTickResult {
  changed: boolean;
  events: LauncherTimelineEvent[];
  snapshot: LauncherRuntimeSnapshot;
}

export interface LauncherRuntimeConfig {
  scenes: LauncherScene[];
  quantizeBeats: number;
  performanceMode: boolean;
  /** Meter, used to convert follow-action bars into beats. */
  beatsPerBar?: number;
}

export class SceneLauncherRuntime {
  private scenes: LauncherScene[] = [];
  private quantizeBeats = 4;
  private performanceMode = false;
  private beatsPerBar = 4;
  private active = new Map<string, LauncherRuntimeSlot>();
  private pending: PendingLaunch[] = [];
  private timeline: LauncherTimelineEvent[] = [];
  private initialActive: LauncherActiveSlot[] = [];
  private lastSceneId: string | undefined;

  constructor(config?: Partial<LauncherRuntimeConfig>) {
    if (config) this.setConfig(config);
  }

  setConfig(config: Partial<LauncherRuntimeConfig>): void {
    if (Array.isArray(config.scenes)) this.scenes = config.scenes;
    if (config.quantizeBeats !== undefined) {
      this.quantizeBeats = clampLauncherQuantum(config.quantizeBeats, this.quantizeBeats);
    }
    if (config.performanceMode !== undefined) this.performanceMode = Boolean(config.performanceMode);
    if (config.beatsPerBar !== undefined) {
      this.beatsPerBar = Math.max(1, Number(config.beatsPerBar) || 4);
    }
  }

  getConfig(): LauncherRuntimeConfig {
    return {
      scenes: this.scenes,
      quantizeBeats: this.quantizeBeats,
      performanceMode: this.performanceMode,
      beatsPerBar: this.beatsPerBar,
    };
  }

  isPerformanceMode(): boolean {
    return this.performanceMode;
  }

  getActive(): LauncherRuntimeSlot[] {
    return Array.from(this.active.values()).sort((a, b) => a.trackId.localeCompare(b.trackId));
  }

  getPending(): PendingLaunch[] {
    return this.pending.map((pending) => ({ ...pending }));
  }

  getSceneIndex(sceneId: string): number {
    return this.scenes.findIndex((scene) => scene.id === sceneId);
  }

  getSnapshot(): LauncherRuntimeSnapshot {
    return {
      active: this.getActive().map((slot) => ({
        trackId: slot.trackId,
        sceneId: slot.sceneId,
        patternId: slot.patternId,
        startBeat: slot.startBeat,
      })),
      pending: this.pending
        .slice()
        .sort((a, b) => a.targetBeat - b.targetBeat)
        .map((pending) => ({
          kind: pending.kind,
          trackId: pending.trackId,
          targetBeat: pending.targetBeat,
        })),
      performanceMode: this.performanceMode,
      quantizeBeats: this.quantizeBeats,
      ...(this.lastSceneId ? { lastSceneId: this.lastSceneId } : {}),
    };
  }

  /** Queues an entire scene. Empty cells stop their track at the boundary. */
  launchScene(sceneId: string, plan: LaunchPlan, reason: PendingLaunch["reason"] = "user"): void {
    const sceneIndex = this.getSceneIndex(sceneId);
    const scene = this.scenes[sceneIndex];
    if (!scene) throw new Error(`Unknown scene: ${sceneId}`);
    this.lastSceneId = sceneId;
    for (const [trackId, slot] of Object.entries(scene.slots || {})) {
      if (slot?.patternId) {
        this.queue({
          kind: "launch",
          trackId,
          sceneId: scene.id,
          patternId: slot.patternId,
          targetElapsed: plan.targetElapsed,
          targetBeat: plan.targetBeat,
          reason,
        });
      } else {
        this.queue({
          kind: "stop",
          trackId,
          targetElapsed: plan.targetElapsed,
          targetBeat: plan.targetBeat,
          reason,
        });
      }
    }
  }

  launchSlot(
    trackId: string,
    sceneId: string,
    plan: LaunchPlan,
    reason: PendingLaunch["reason"] = "user"
  ): void {
    const scene = this.scenes.find((entry) => entry.id === sceneId);
    const patternId = scene?.slots?.[trackId]?.patternId || null;
    if (!scene || !patternId) {
      // Launching an empty cell is a stop, matching hardware clip launchers.
      this.stopTrack(trackId, plan, reason);
      return;
    }
    this.lastSceneId = sceneId;
    this.queue({
      kind: "launch",
      trackId,
      sceneId,
      patternId,
      targetElapsed: plan.targetElapsed,
      targetBeat: plan.targetBeat,
      reason,
    });
  }

  stopTrack(
    trackId: string,
    plan: LaunchPlan,
    reason: PendingLaunch["reason"] = "user"
  ): void {
    this.queue({
      kind: "stop",
      trackId,
      targetElapsed: plan.targetElapsed,
      targetBeat: plan.targetBeat,
      reason,
    });
  }

  stopAll(plan: LaunchPlan, reason: PendingLaunch["reason"] = "user"): void {
    this.queue({
      kind: "stopAll",
      targetElapsed: plan.targetElapsed,
      targetBeat: plan.targetBeat,
      reason,
    });
  }

  /** Immediately activates a slot (transport not running yet). */
  activateNow(trackId: string, sceneId: string, beat: number, elapsed: number): boolean {
    const sceneIndex = this.getSceneIndex(sceneId);
    const scene = this.scenes[sceneIndex];
    const patternId = scene?.slots?.[trackId]?.patternId;
    if (!scene || !patternId) return false;
    const previous = this.active.get(trackId);
    if (previous) this.timeline.push({
      atBeat: Math.max(previous.startBeat, beat),
      kind: "stop",
      trackId,
    });
    this.active.set(trackId, {
      trackId,
      sceneId,
      patternId,
      startBeat: Math.max(0, beat),
      startElapsed: Math.max(0, elapsed),
      sceneIndex,
    });
    this.lastSceneId = sceneId;
    this.timeline.push({
      atBeat: Math.max(0, beat),
      kind: "launch",
      trackId,
      sceneId,
      patternId,
    });
    return true;
  }

  private queue(pending: PendingLaunch): void {
    // A newer action for a track supersedes its earlier pending action. This is
    // what makes "launch Scene 2 after Scene 1" play only the latest click and
    // prevents double-clicks from stacking duplicate launches.
    if (pending.trackId) {
      this.pending = this.pending.filter((entry) => entry.trackId !== pending.trackId);
    }
    this.pending.push({ ...pending });
  }

  /**
   * Advances the runtime. Called once per transport tick (20 ms) with monotonic
   * elapsed beats and the current song position.
   */
  tick(input: {
    nowElapsed: number;
    currentBeat: number;
    loopStart: number;
    loopEnd: number;
    totalBeats: number;
  }): LauncherTickResult {
    const events: LauncherTimelineEvent[] = [];
    const nowElapsed = Number.isFinite(input.nowElapsed) ? input.nowElapsed : 0;
    const currentBeat = Number.isFinite(input.currentBeat) ? input.currentBeat : 0;

    const due = this.pending
      .filter((pending) => pending.targetElapsed <= nowElapsed + 1e-6)
      .sort((a, b) => a.targetElapsed - b.targetElapsed);
    this.pending = this.pending.filter((pending) => pending.targetElapsed > nowElapsed + 1e-6);

    let changed = false;
    for (const pending of due) {
      if (pending.kind === "stopAll") {
        if (this.active.size === 0) continue;
        for (const slot of this.active.values()) {
          events.push({ atBeat: pending.targetBeat, kind: "stop", trackId: slot.trackId });
        }
        this.active.clear();
        changed = true;
        continue;
      }
      if (!pending.trackId) continue;
      if (pending.kind === "stop") {
        if (!this.active.has(pending.trackId)) continue;
        this.active.delete(pending.trackId);
        events.push({ atBeat: pending.targetBeat, kind: "stop", trackId: pending.trackId });
        changed = true;
        continue;
      }
      if (!pending.patternId || !pending.sceneId) continue;
      const sceneIndex = this.getSceneIndex(pending.sceneId);
      if (sceneIndex < 0) continue;
      this.active.set(pending.trackId, {
        trackId: pending.trackId,
        sceneId: pending.sceneId,
        patternId: pending.patternId,
        startBeat: Math.max(0, pending.targetBeat),
        startElapsed: Math.max(0, pending.targetElapsed),
        sceneIndex,
      });
      events.push({
        atBeat: pending.targetBeat,
        kind: "launch",
        trackId: pending.trackId,
        sceneId: pending.sceneId,
        patternId: pending.patternId,
      });
      changed = true;
    }
    this.timeline.push(...events);

    // Follow actions run after the configured number of bars of playback.
    const followEvents: LauncherTimelineEvent[] = [];
    for (const slot of this.active.values()) {
      if (slot.followQueued) continue;
      const scene = this.scenes[slot.sceneIndex];
      const follow = scene?.slots?.[slot.trackId]?.follow;
      if (!follow || follow.action === "none") continue;
      const playedBeats = Math.max(0, nowElapsed - slot.startElapsed);
      if (playedBeats + 1e-9 < follow.afterBars * this.beatsPerBar) continue;
      const alreadyPending = this.pending.some(
        (pending) =>
          pending.trackId === slot.trackId &&
          (pending.kind === "launch" || pending.kind === "stop")
      );
      if (alreadyPending) continue;
      const plan = planLaunchBoundary({
        currentElapsed: nowElapsed,
        currentBeat,
        quantumBeats: this.quantizeBeats,
        loopStart: input.loopStart,
        loopEnd: input.loopEnd,
      });
      const target = followActionTarget(
        slot.sceneIndex,
        Math.max(0, Object.keys(scene?.slots || {}).indexOf(slot.trackId)),
        this.scenes.length,
        this.scenes,
        slot.trackId,
        follow as FollowActionConfig
      );
      slot.followQueued = true;
      if (target.kind === "stop") {
        this.queue({
          kind: "stop",
          trackId: slot.trackId,
          targetElapsed: plan.targetElapsed,
          targetBeat: plan.targetBeat,
          reason: "follow",
        });
      } else if (target.kind === "scene" && target.sceneIndex !== undefined) {
        const targetScene = this.scenes[target.sceneIndex];
        if (!targetScene) continue;
        const patternId = targetScene.slots?.[slot.trackId]?.patternId;
        this.lastSceneId = targetScene.id;
        if (patternId) {
          this.queue({
            kind: "launch",
            trackId: slot.trackId,
            sceneId: targetScene.id,
            patternId,
            targetElapsed: plan.targetElapsed,
            targetBeat: plan.targetBeat,
            reason: "follow",
          });
        } else {
          this.queue({
            kind: "stop",
            trackId: slot.trackId,
            targetElapsed: plan.targetElapsed,
            targetBeat: plan.targetBeat,
            reason: "follow",
          });
        }
      }
      followEvents.push({
        atBeat: plan.targetBeat,
        kind: target.kind === "stop" ? "stop" : "launch",
        trackId: slot.trackId,
      });
    }

    return {
      changed: changed || followEvents.length > 0,
      events,
      snapshot: this.getSnapshot(),
    };
  }

  /** Recorded launch pass for offline replay. */
  getPerformance(): LauncherPerformance {
    return {
      quantizeBeats: this.quantizeBeats,
      performanceMode: this.performanceMode,
      events: this.timeline.map((event) => ({ ...event })),
      initialActive: this.initialActive.map((slot) => ({ ...slot })),
      finalActive: this.getActive().map((slot) => ({
        trackId: slot.trackId,
        sceneId: slot.sceneId,
        patternId: slot.patternId,
        startBeat: slot.startBeat,
      })),
    };
  }

  /** Clears runtime state (transport stop / new pass). */
  reset(keepPerformanceMode = true): void {
    this.active.clear();
    this.pending = [];
    this.timeline = [];
    this.initialActive = [];
    this.lastSceneId = undefined;
    if (!keepPerformanceMode) this.performanceMode = false;
  }
}

/** Config from a persisted launcher state with defensive defaults. */
export function launcherConfig(state: LauncherState | undefined, beatsPerBar = 4): LauncherRuntimeConfig {
  return {
    scenes: Array.isArray(state?.scenes) ? state!.scenes : [],
    quantizeBeats: clampLauncherQuantum(state?.quantizeBeats, 4),
    performanceMode: Boolean(state?.performanceMode),
    beatsPerBar,
  };
}

export const EMPTY_LAUNCHER_STATE: LauncherState = {
  scenes: [],
  quantizeBeats: 4,
  performanceMode: false,
};
