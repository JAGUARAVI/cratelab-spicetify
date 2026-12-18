import type {
  AutomationLane,
  AutomationMode,
  AutomationParam,
  AutomationPoint,
} from "../types";
import {
  clampParamValue,
  evalAutomationLane,
  makeAutomationLane,
  makeAutomationPoint,
  paramValueToNorm,
} from "./automation";

/**
 * Automation recording (write / latch / touch / trim) on top of the drawn
 * envelope model.
 *
 * The recorder is pure: it receives the current transport beat and the value a
 * control was moved to, and returns updated lanes. The live shell owns *when* a
 * gesture starts/ends; the offline renderer and tests use the exact same rules.
 *
 *  - write:  from the first touch onward, existing points are replaced.
 *  - latch:  like write, but after release the last value keeps being written
 *            until playback stops.
 *  - touch:  writes only while the control is held, then returns to the
 *            pre-existing curve.
 *  - trim:   shifts the whole envelope by a normalized offset (relative trim)
 *            instead of replacing points.
 *  - read:   never writes.
 */

interface ActiveGesture {
  trackId: string;
  param: AutomationParam;
  startBeat: number;
  /** Lanes snapshot at gesture start for touch mode. */
  original: AutomationLane | null;
  lastValue: number;
  lastBeat: number;
  latched: boolean;
  /** Trim offset present before this gesture started. */
  initialTrim: number;
}

const EPS = 1e-6;

function keyFor(trackId: string, param: AutomationParam): string {
  return `${trackId}::${param}`;
}

function clampBeat(beat: number): number {
  return Math.max(0, Number.isFinite(beat) ? beat : 0);
}

function findLane(lanes: AutomationLane[], trackId: string, param: AutomationParam): AutomationLane | null {
  return lanes.find((lane) => lane.trackId === trackId && lane.param === param) ?? null;
}

function sortPoints(points: AutomationPoint[]): AutomationPoint[] {
  return [...points].sort((a, b) => a.beat - b.beat);
}

export interface AutomationRecorderOptions {
  mode?: AutomationMode;
  /** Quantize recorded positions to this beat grid (0 = free). */
  quantizeBeats?: number;
}

export class AutomationRecorder {
  private mode: AutomationMode;
  private lanes: AutomationLane[];
  private readonly gestures = new Map<string, ActiveGesture>();
  private readonly quantizeBeats: number;

  constructor(
    lanes: AutomationLane[],
    mode: AutomationMode = "read",
    options: AutomationRecorderOptions = {}
  ) {
    this.lanes = lanes.map((lane) => ({ ...lane, points: lane.points.map((p) => ({ ...p })) }));
    this.mode = mode;
    this.quantizeBeats = Math.max(0, Number(options.quantizeBeats) || 0);
  }

  getMode(): AutomationMode {
    return this.mode;
  }

  setMode(mode: AutomationMode): void {
    if (this.mode === mode) return;
    this.finishAll(this.lastKnownBeat());
    this.mode = mode;
  }

  getLanes(): AutomationLane[] {
    return this.lanes;
  }

  /** Starts (or restarts) a touch gesture on one track parameter. */
  beginTouch(trackId: string, param: AutomationParam, beat: number, value?: number): void {
    if (this.mode === "read") return;
    const key = keyFor(trackId, param);
    const lane = findLane(this.lanes, trackId, param);
    const startBeat = this.snap(clampBeat(beat));
    this.gestures.set(key, {
      trackId,
      param,
      startBeat,
      original: lane
        ? { ...lane, points: lane.points.map((point) => ({ ...point })) }
        : null,
      lastValue:
        value !== undefined
          ? clampParamValue(param, value)
          : (lane ? evalAutomationLane(lane, startBeat) : null) ?? clampParamValue(param, 0),
      lastBeat: startBeat,
      latched: false,
      initialTrim: Math.max(-1, Math.min(1, Number(lane?.trim) || 0)),
    });
    if (this.mode === "write" || this.mode === "latch") {
      // A write pass starts by anchoring the pre-touch value so the curve
      // before the gesture is not destroyed.
      const anchor =
        value !== undefined
          ? clampParamValue(param, value)
          : (lane ? evalAutomationLane(lane, startBeat) : null);
      if (anchor !== null && anchor !== undefined) {
        this.write(trackId, param, startBeat, anchor);
      }
    }
  }

  /** Records a control value at `beat` for an active (or new) gesture. */
  write(trackId: string, param: AutomationParam, beat: number, value: number): void {
    if (this.mode === "read") return;
    const safeBeat = this.snap(clampBeat(beat));
    const safeValue = clampParamValue(param, value);
    const key = keyFor(trackId, param);
    let gesture = this.gestures.get(key);
    if (!gesture) {
      this.beginTouch(trackId, param, safeBeat, safeValue);
      gesture = this.gestures.get(key);
      if (!gesture) return;
    }
    gesture.lastValue = safeValue;
    gesture.lastBeat = Math.max(gesture.lastBeat, safeBeat);

    if (this.mode === "trim") {
      this.applyTrim(trackId, param, safeBeat, safeValue, gesture.initialTrim);
      return;
    }
    if (this.mode === "touch") {
      this.writeTouch(gesture, safeBeat, safeValue);
      return;
    }
    // write / latch: replace everything at/after the current position.
    this.writeReplace(trackId, param, safeBeat, safeValue);
    if (this.mode === "latch") gesture.latched = true;
  }

  /**
   * Called by the transport clock (~20 ms). Only latch mode writes without new
   * control movement: after release it keeps laying down the last value.
   */
  tick(beat: number): void {
    if (this.mode !== "latch") return;
    const safeBeat = clampBeat(beat);
    for (const gesture of this.gestures.values()) {
      if (!gesture.latched) continue;
      this.writeReplace(gesture.trackId, gesture.param, safeBeat, gesture.lastValue);
    }
  }

  /** Ends one gesture. Touch mode restores the pre-existing curve after release. */
  endTouch(trackId: string, param: AutomationParam, beat: number): void {
    const key = keyFor(trackId, param);
    const gesture = this.gestures.get(key);
    if (!gesture) return;
    const endBeat = Math.max(gesture.startBeat, this.snap(clampBeat(beat)));
    if (this.mode === "touch") {
      this.finishTouch(gesture, endBeat);
      this.gestures.delete(key);
      return;
    }
    if (this.mode === "latch") {
      // Keep the gesture alive; the transport tick continues writing.
      gesture.lastBeat = Math.max(gesture.lastBeat, endBeat);
      return;
    }
    if (this.mode === "trim") {
      // Trim keeps the offset applied; the gesture simply ends.
      this.gestures.delete(key);
      return;
    }
    this.gestures.delete(key);
  }

  /** Finishes every gesture (transport stop / mode change). */
  stop(beat?: number): AutomationLane[] {
    if (typeof beat === "number") this.finishAll(clampBeat(beat));
    this.gestures.clear();
    return this.lanes;
  }

  private lastKnownBeat(): number {
    let last = 0;
    for (const gesture of this.gestures.values()) last = Math.max(last, gesture.lastBeat);
    return last;
  }

  private finishAll(beat: number): void {
    for (const [key, gesture] of Array.from(this.gestures.entries())) {
      if (this.mode === "touch") this.finishTouch(gesture, Math.max(gesture.startBeat, beat));
      this.gestures.delete(key);
    }
  }

  private snap(beat: number): number {
    if (this.quantizeBeats <= 0) return Math.round(beat * 1e6) / 1e6;
    return Math.round(beat / this.quantizeBeats) * this.quantizeBeats;
  }

  private ensureLane(trackId: string, param: AutomationParam): AutomationLane {
    let lane = findLane(this.lanes, trackId, param);
    if (!lane) {
      lane = makeAutomationLane(trackId, param);
      this.lanes = [...this.lanes, lane];
    }
    return lane;
  }

  private writeReplace(trackId: string, param: AutomationParam, beat: number, value: number): void {
    const lane = this.ensureLane(trackId, param);
    const point = makeAutomationPoint(beat, value, param, "linear");
    const points = lane.points.filter((p) => p.beat < beat - EPS);
    const deduped = points.filter((p) => Math.abs(p.beat - beat) > EPS);
    const next = sortPoints([...deduped, point]);
    this.lanes = this.lanes.map((l) => (l.id === lane.id ? { ...l, enabled: true, points: next } : l));
  }

  private writeTouch(gesture: ActiveGesture, beat: number, value: number): void {
    const lane = this.ensureLane(gesture.trackId, gesture.param);
    const point = makeAutomationPoint(beat, value, gesture.param, "linear");
    const start = gesture.startBeat;
    const points = lane.points.filter((p) => p.beat < start - EPS || p.beat > beat + EPS);
    const next = sortPoints([...points, point]);
    this.lanes = this.lanes.map((l) => (l.id === lane.id ? { ...l, enabled: true, points: next } : l));
  }

  private finishTouch(gesture: ActiveGesture, endBeat: number): void {
    const lane = findLane(this.lanes, gesture.trackId, gesture.param);
    if (!lane) return;
    const original = gesture.original;
    const restore = original ? evalAutomationLane(original, endBeat) : null;
    if (restore === null) return;
    const restorePoint = makeAutomationPoint(endBeat, restore, gesture.param, "linear");
    // Keep the curve written during the touch, then bridge back to the original
    // envelope at the release position; original points after release win.
    const written = lane.points.filter(
      (p) => p.beat >= gesture.startBeat - EPS && p.beat < endBeat - EPS
    );
    const before = lane.points.filter((p) => p.beat < gesture.startBeat - EPS);
    const originalAfter = (original?.points || []).filter((p) => p.beat > endBeat + EPS);
    const next = sortPoints([...before, ...written, restorePoint, ...originalAfter]);
    const deduped = next.filter(
      (point, index, arr) => index === 0 || Math.abs(point.beat - arr[index - 1].beat) > EPS
    );
    this.lanes = this.lanes.map((l) => (l.id === lane.id ? { ...l, enabled: true, points: deduped } : l));
  }

  private applyTrim(
    trackId: string,
    param: AutomationParam,
    beat: number,
    value: number,
    initialTrim: number
  ): void {
    const lane = this.ensureLane(trackId, param);
    const base = evalAutomationLane(lane, beat) ?? value;
    const deltaNorm = paramValueToNorm(param, value) - paramValueToNorm(param, base);
    const trim = Math.max(-1, Math.min(1, initialTrim + deltaNorm));
    this.lanes = this.lanes.map((l) => (l.id === lane.id ? { ...l, trim } : l));
  }
}
