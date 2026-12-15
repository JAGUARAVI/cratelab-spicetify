import {
  AutomationLane,
  AutomationParam,
  AutomationPoint,
  DawTrack,
  ModController,
} from "../types";

/**
 * Drawn automation (per-track/parameter breakpoint envelopes).
 *
 * This module owns the single source of truth for:
 *  - evaluating an envelope at a song beat (linear / eased / hold segments),
 *  - resolving the *effective* volume/pan/filter/send for a track by combining
 *    the static mixer value, LFO/pump ModControllers and drawn automation,
 *  - building UI-friendly normalized values.
 *
 * Both the live transport and the offline bounce call `resolveTrackParams`, so
 * what you hear during playback is exactly what gets rendered. Drawn automation
 * takes precedence per parameter; LFO/pump controllers keep modulating any
 * parameter that has no active envelope, so existing projects sound the same.
 */

export interface AutomationParamSpec {
  id: AutomationParam;
  label: string;
  min: number;
  max: number;
  /** Log scaling for frequency-style parameters (filter cutoff). */
  scale: "linear" | "log";
  unit: string;
  decimals: number;
}

export const AUTOMATION_PARAMS: Record<AutomationParam, AutomationParamSpec> = {
  volume: { id: "volume", label: "Volume", min: 0, max: 1.4, scale: "linear", unit: "", decimals: 2 },
  pan: { id: "pan", label: "Pan", min: -1, max: 1, scale: "linear", unit: "", decimals: 2 },
  filterCutoff: {
    id: "filterCutoff",
    label: "Filter Cutoff",
    min: 40,
    max: 18000,
    scale: "log",
    unit: "Hz",
    decimals: 0,
  },
  send: { id: "send", label: "FX Send", min: 0, max: 1, scale: "linear", unit: "", decimals: 2 },
};

export const AUTOMATION_PARAM_LIST: AutomationParam[] = ["volume", "pan", "filterCutoff", "send"];

export function isAutomationParam(value: unknown): value is AutomationParam {
  return value === "volume" || value === "pan" || value === "filterCutoff" || value === "send";
}

export function clampParamValue(param: AutomationParam, value: number): number {
  const spec = AUTOMATION_PARAMS[param];
  if (!Number.isFinite(value)) return spec.min;
  return Math.max(spec.min, Math.min(spec.max, value));
}

export function paramValueToNorm(param: AutomationParam, value: number): number {
  const spec = AUTOMATION_PARAMS[param];
  const v = clampParamValue(param, value);
  if (spec.scale === "log") {
    return Math.log(v / spec.min) / Math.log(spec.max / spec.min);
  }
  return (v - spec.min) / (spec.max - spec.min);
}

export function normToParamValue(param: AutomationParam, norm: number): number {
  const spec = AUTOMATION_PARAMS[param];
  const n = Math.max(0, Math.min(1, norm));
  if (spec.scale === "log") {
    return spec.min * Math.pow(spec.max / spec.min, n);
  }
  return spec.min + n * (spec.max - spec.min);
}

export function formatParamValue(param: AutomationParam, value: number): string {
  const spec = AUTOMATION_PARAMS[param];
  const v = clampParamValue(param, value);
  if (param === "pan") {
    if (Math.abs(v) < 0.02) return "C";
    return v < 0 ? `L${Math.round(Math.abs(v) * 100)}` : `R${Math.round(v * 100)}`;
  }
  if (param === "volume") return `${Math.round(v * 100)}%`;
  if (param === "send") return `${Math.round(v * 100)}%`;
  return `${Math.round(v)} Hz`;
}

export function defaultParamValue(param: AutomationParam, track?: DawTrack | null): number {
  if (!track) return param === "filterCutoff" ? 1200 : param === "pan" ? 0 : 1;
  if (param === "volume") return track.volume;
  if (param === "pan") return track.pan;
  if (param === "send") return track.fxSendLevel ?? 1;
  return track.synthPatch?.filterCutoff ?? 1200;
}

/** Legacy LFO/pump evaluation, kept here so automation and transport share it. */
export function evalModController(ctrl: ModController, beat: number): number {
  const rate = Math.max(0.25, ctrl.rateBeats || 4);
  const phase = (((beat / rate) % 1) + 1) % 1; // 0 .. 1
  if (ctrl.wave === "custom" && ctrl.curve && ctrl.curve.length >= 2) {
    const n = ctrl.curve.length;
    const x = phase * (n - 1);
    const i = Math.floor(x);
    const f = x - i;
    const a = ctrl.curve[i] ?? 0;
    const b = ctrl.curve[Math.min(n - 1, i + 1)] ?? a;
    return Math.max(0, Math.min(1, a + (b - a) * f));
  }
  if (ctrl.wave === "sine") return 0.5 + 0.5 * Math.sin(phase * Math.PI * 2);
  if (ctrl.wave === "triangle") return phase < 0.5 ? phase * 2 : 2 - phase * 2;
  if (ctrl.wave === "saw") return phase;
  if (ctrl.wave === "square") return phase < 0.5 ? 1 : 0;
  // "pump": classic sidechain ducking curve (ducks at beat start, recovers smoothly)
  return Math.pow(phase, 0.55);
}

function interpolate(curve: AutomationPoint["curve"], t: number): number {
  if (curve === "hold") return 0;
  if (curve === "ease") return t * t * (3 - 2 * t);
  return t;
}

/**
 * Value of one lane at `beat`, or `null` when the lane is disabled/empty.
 * Before the first point and after the last point the envelope holds its end
 * values (standard DAW behavior — no silent dropouts outside the drawn range).
 */
export function evalAutomationLane(lane: AutomationLane, beat: number): number | null {
  if (!lane.enabled) return null;
  const points = lane.points;
  if (!points || points.length === 0) return null;
  let sorted = points;
  for (let i = 1; i < points.length; i++) {
    if (points[i].beat < points[i - 1].beat) {
      sorted = [...points].sort((a, b) => a.beat - b.beat);
      break;
    }
  }
  if (beat <= sorted[0].beat) return clampParamValue(lane.param, sorted[0].value);
  const last = sorted[sorted.length - 1];
  if (beat >= last.beat) return clampParamValue(lane.param, last.value);
  // Linear scan: lanes are short (tens of points), called at most a few hundred
  // times per second.
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (beat >= a.beat && beat <= b.beat) {
      const span = b.beat - a.beat;
      if (span <= 1e-9) return clampParamValue(lane.param, b.value);
      const t = interpolate(a.curve, (beat - a.beat) / span);
      return clampParamValue(lane.param, a.value + (b.value - a.value) * t);
    }
  }
  return clampParamValue(lane.param, last.value);
}

export function activeAutomationLane(
  lanes: AutomationLane[] | undefined,
  trackId: string,
  param: AutomationParam
): AutomationLane | null {
  if (!lanes || lanes.length === 0) return null;
  for (const lane of lanes) {
    if (lane.trackId === trackId && lane.param === param && lane.enabled && lane.points.length > 0) {
      return lane;
    }
  }
  return null;
}

export interface TrackParamValues {
  volume: number;
  pan: number;
  /** Absolute filter cutoff when the project drives it, otherwise undefined. */
  filterCutoffHz?: number;
  /** Multiplier for the synth patch cutoff contributed by LFO controllers. */
  filterCutoffMult: number;
  /** 0..1 dry/wet send amount for tracks routed to an FX bus. */
  send: number;
  /** True when a drawn volume envelope is active (no LFO double-modulation). */
  volumeAutomated: boolean;
  panAutomated: boolean;
}

/**
 * Effective per-track parameters at `beat`.
 * Drawn automation replaces the static value for that parameter; ModControllers
 * are only applied to parameters without an active envelope.
 */
export function resolveTrackParams(
  track: DawTrack,
  beat: number,
  controllers?: ModController[],
  lanes?: AutomationLane[]
): TrackParamValues {
  const volumeLane = activeAutomationLane(lanes, track.id, "volume");
  const panLane = activeAutomationLane(lanes, track.id, "pan");
  const cutoffLane = activeAutomationLane(lanes, track.id, "filterCutoff");
  const sendLane = activeAutomationLane(lanes, track.id, "send");

  let volume = track.volume;
  let pan = track.pan;
  let filterCutoffMult = 1;
  let filterCutoffHz: number | undefined;

  if (volumeLane) {
    volume = evalAutomationLane(volumeLane, beat) ?? track.volume;
  }
  if (panLane) {
    pan = evalAutomationLane(panLane, beat) ?? track.pan;
  }
  if (cutoffLane) {
    filterCutoffHz = evalAutomationLane(cutoffLane, beat) ?? track.synthPatch?.filterCutoff ?? 1200;
    filterCutoffMult = 1;
  }

  if (controllers && controllers.length > 0) {
    for (const c of controllers) {
      if (!c.enabled || c.targetTrackId !== track.id || c.depth <= 0.005) continue;
      const val = evalModController(c, beat); // 0 .. 1
      if (c.targetParam === "volume" && !volumeLane) {
        volume *= 1 - c.depth + c.depth * val;
      } else if (c.targetParam === "pan" && !panLane) {
        pan = Math.max(-1, Math.min(1, pan + (val * 2 - 1) * c.depth));
      } else if (c.targetParam === "filterCutoff" && !cutoffLane) {
        filterCutoffMult *= 1 - c.depth * 0.75 + val * c.depth * 1.8;
      }
    }
  }

  const sendBase = track.fxSendLevel ?? 1;
  const send = sendLane ? evalAutomationLane(sendLane, beat) ?? sendBase : sendBase;

  return {
    volume: Math.max(0, Math.min(1.5, volume)),
    pan: Math.max(-1, Math.min(1, pan)),
    filterCutoffHz,
    filterCutoffMult,
    send: Math.max(0, Math.min(1, send)),
    volumeAutomated: Boolean(volumeLane),
    panAutomated: Boolean(panLane),
  };
}

// ---------------------------------------------------------------------------
// Editing helpers (pure; return a new lane array)
// ---------------------------------------------------------------------------

let pointSeq = 0;
export function makeAutomationPoint(
  beat: number,
  value: number,
  param: AutomationParam,
  curve: AutomationPoint["curve"] = "linear"
): AutomationPoint {
  pointSeq += 1;
  return {
    id: `pt-${Date.now().toString(36)}-${pointSeq.toString(36)}`,
    beat: Math.max(0, Number.isFinite(beat) ? beat : 0),
    value: clampParamValue(param, value),
    curve,
  };
}

export function makeAutomationLane(trackId: string, param: AutomationParam): AutomationLane {
  pointSeq += 1;
  return {
    id: `lane-${Date.now().toString(36)}-${pointSeq.toString(36)}`,
    trackId,
    param,
    enabled: true,
    points: [],
  };
}

function sortPoints(points: AutomationPoint[]): AutomationPoint[] {
  return [...points].sort((a, b) => a.beat - b.beat);
}

export function setAutomationLane(
  lanes: AutomationLane[],
  trackId: string,
  param: AutomationParam,
  points: AutomationPoint[],
  enabled = true
): AutomationLane[] {
  const existing = lanes.find((l) => l.trackId === trackId && l.param === param);
  const clean = sortPoints(
    points.map((p) => ({
      ...p,
      value: clampParamValue(param, p.value),
      beat: Math.max(0, p.beat),
    }))
  ).filter((p, i, arr) => i === 0 || Math.abs(p.beat - arr[i - 1].beat) > 1e-6);
  if (!existing) {
    if (clean.length === 0) return lanes;
    const lane = makeAutomationLane(trackId, param);
    return [...lanes, { ...lane, enabled, points: clean }];
  }
  return lanes.map((l) =>
    l === existing ? { ...l, enabled, points: clean } : l
  );
}

export function addAutomationPoint(
  lanes: AutomationLane[],
  trackId: string,
  param: AutomationParam,
  beat: number,
  value: number,
  curve: AutomationPoint["curve"] = "linear"
): { lanes: AutomationLane[]; point: AutomationPoint } {
  const existing = lanes.find((l) => l.trackId === trackId && l.param === param);
  const point = makeAutomationPoint(beat, value, param, curve);
  if (!existing) {
    const lane = makeAutomationLane(trackId, param);
    return { lanes: [...lanes, { ...lane, points: [point] }], point };
  }
  const points = [...existing.points.filter((p) => Math.abs(p.beat - point.beat) > 1e-6), point];
  return {
    lanes: lanes.map((l) => (l === existing ? { ...l, enabled: true, points: sortPoints(points) } : l)),
    point,
  };
}

export function updateAutomationPoint(
  lanes: AutomationLane[],
  laneId: string,
  pointId: string,
  patch: { beat?: number; value?: number; curve?: AutomationPoint["curve"] }
): AutomationLane[] {
  return lanes.map((lane) => {
    if (lane.id !== laneId) return lane;
    const points = lane.points.map((p) =>
      p.id === pointId
        ? {
            ...p,
            beat: patch.beat !== undefined ? Math.max(0, patch.beat) : p.beat,
            value: patch.value !== undefined ? clampParamValue(lane.param, patch.value) : p.value,
            curve: patch.curve ?? p.curve,
          }
        : p
    );
    return { ...lane, points: sortPoints(points) };
  });
}

export function removeAutomationPoint(
  lanes: AutomationLane[],
  laneId: string,
  pointId: string
): AutomationLane[] {
  return lanes.map((lane) =>
    lane.id === laneId ? { ...lane, points: lane.points.filter((p) => p.id !== pointId) } : lane
  );
}

export function removeAutomationLane(lanes: AutomationLane[], laneId: string): AutomationLane[] {
  return lanes.filter((l) => l.id !== laneId);
}

export function findAutomationLane(
  lanes: AutomationLane[],
  laneId: string
): AutomationLane | null {
  return lanes.find((l) => l.id === laneId) ?? null;
}
