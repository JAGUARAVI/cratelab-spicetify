import {
  AutomationClip,
  AutomationLane,
  AutomationParam,
  AutomationPoint,
  DawTrack,
  MacroKnob,
  ModController,
  ModRoute,
  ModSource,
  ParameterLink,
} from "../types";
import {
  AUTOMATION_PARAMS,
  AUTOMATION_PARAM_LIST,
  clampParamValue,
  defaultParamValue,
  formatParamValue,
  isAutomationParam,
  normToParamValue,
  paramSpan,
  paramValueToNorm,
} from "./paramSpec";

export {
  AUTOMATION_PARAMS,
  AUTOMATION_PARAM_LIST,
  clampParamValue,
  defaultParamValue,
  formatParamValue,
  isAutomationParam,
  normToParamValue,
  paramSpan,
  paramValueToNorm,
};
export type { AutomationParamSpec } from "./paramSpec";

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

/**
 * Value of the last matching automation clip at `beat`, or null when no clip
 * covers the position. Clip points are local beats and repeat for `repeats`
 * passes from `startBeat`.
 */
export function evalAutomationClip(clip: AutomationClip, beat: number): number | null {
  if (!clip.enabled || !clip.points || clip.points.length === 0) return null;
  const length = Number.isFinite(clip.lengthBeats) ? clip.lengthBeats : 0;
  const repeats = Math.max(1, Math.round(Number.isFinite(clip.repeats) ? clip.repeats : 1));
  if (!(length > 0)) return null;
  if (beat < clip.startBeat || beat >= clip.startBeat + length * repeats) return null;
  const local = (beat - clip.startBeat) % length;
  const synthetic: AutomationLane = {
    id: clip.id,
    trackId: clip.trackId,
    param: clip.param,
    enabled: true,
    points: clip.points,
  };
  return evalAutomationLane(synthetic, local);
}

export function evalAutomationClips(
  clips: AutomationClip[] | undefined,
  trackId: string,
  param: AutomationParam,
  beat: number
): number | null {
  if (!clips || clips.length === 0) return null;
  let result: number | null = null;
  for (const clip of clips) {
    if (clip.trackId !== trackId || clip.param !== param) continue;
    const value = evalAutomationClip(clip, beat);
    if (value !== null) result = value;
  }
  return result;
}

export function evalModSource(source: ModSource | undefined, macros: MacroKnob[] | undefined, beat: number): number {
  if (!source) return 0;
  if (source.type === "macro") {
    const macro = (macros || []).find((m) => m.id === source.macroId);
    return macro ? Math.max(0, Math.min(1, macro.value)) : 0;
  }
  const rate = Math.max(0.25, Number(source.rateBeats) || 4);
  const phase = ((((beat / rate) + (Number(source.phase) || 0)) % 1) + 1) % 1;
  switch (source.wave) {
    case "triangle":
      return phase < 0.5 ? phase * 2 : 2 - phase * 2;
    case "saw":
      return phase;
    case "square":
      return phase < 0.5 ? 1 : 0;
    case "pump":
      return Math.pow(phase, 0.55);
    case "custom":
    case "sine":
    default:
      return 0.5 + 0.5 * Math.sin(phase * Math.PI * 2);
  }
}

/** Raw value a macro knob contributes to a parameter, or null if untargeted. */
export function macroValueForParam(
  macros: MacroKnob[] | undefined,
  trackId: string,
  param: AutomationParam
): number | null {
  if (!macros || macros.length === 0) return null;
  let result: number | null = null;
  for (const macro of macros) {
    for (const target of macro.targets || []) {
      if (target.trackId !== trackId || target.param !== param) continue;
      const knob = Math.max(0, Math.min(1, macro.value));
      const min = Number.isFinite(target.min) ? target.min : AUTOMATION_PARAMS[param].min;
      const max = Number.isFinite(target.max) ? target.max : AUTOMATION_PARAMS[param].max;
      let value: number;
      if (target.curve === "log" && min > 0 && max > 0) {
        value = min * Math.pow(max / min, knob);
      } else {
        value = min + (max - min) * knob;
      }
      result = clampParamValue(param, value);
    }
  }
  return result;
}

export interface ModulationContext {
  /** Automation clips (blocks) for this project. */
  clips?: AutomationClip[];
  /** Macro knobs and their targets. */
  macros?: MacroKnob[];
  /** Modulation-matrix routes. */
  routes?: ModRoute[];
  /** Parameter links (one parameter follows another). */
  links?: ParameterLink[];
  /** All project tracks, required to evaluate cross-track links. */
  tracks?: DawTrack[];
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

function baseRawParam(track: DawTrack, param: AutomationParam): number {
  if (param === "volume") return track.volume;
  if (param === "pan") return track.pan;
  if (param === "send") return track.fxSendLevel ?? 1;
  return track.synthPatch?.filterCutoff ?? 1200;
}

interface BaseParamResult {
  value: number;
  automated: boolean;
  /** True when a macro knob supplied the value. */
  macro: boolean;
  /** Raw base before macro contribution (for modulation routing). */
  base: number;
}

function resolveBaseParam(
  track: DawTrack,
  param: AutomationParam,
  beat: number,
  lanes: AutomationLane[] | undefined,
  ctx?: ModulationContext
): BaseParamResult {
  const base = baseRawParam(track, param);
  const clipValue = evalAutomationClips(ctx?.clips, track.id, param, beat);
  if (clipValue !== null) return { value: clipValue, automated: true, macro: false, base };
  const lane = activeAutomationLane(lanes, track.id, param);
  if (lane) {
    const value = evalAutomationLane(lane, beat);
    if (value !== null) {
      const trimmed = lane.trim ? value + lane.trim * paramSpan(param) : value;
      return { value: clampParamValue(param, trimmed), automated: true, macro: false, base };
    }
  }
  const macro = macroValueForParam(ctx?.macros, track.id, param);
  return { value: macro ?? base, automated: false, macro: macro !== null, base };
}

/** Applies parameter links in normalized space (source 0..1 → target offset). */
function applyParameterLinks(
  track: DawTrack,
  param: AutomationParam,
  value: number,
  beat: number,
  lanes: AutomationLane[] | undefined,
  ctx?: ModulationContext
): number {
  const links = ctx?.links;
  if (!links || links.length === 0) return value;
  let norm = paramValueToNorm(param, value);
  for (const link of links) {
    if (!link.enabled || link.targetTrackId !== track.id || link.targetParam !== param) continue;
    const sourceTrack = (ctx?.tracks || []).find((t) => t.id === link.sourceTrackId);
    if (!sourceTrack) continue;
    // Source links are evaluated one level deep (no recursive link chains),
    // which keeps the resolver deterministic and cycle-free.
    const source = resolveBaseParam(sourceTrack, link.sourceParam, beat, lanes, {
      clips: ctx?.clips,
      macros: ctx?.macros,
      tracks: ctx?.tracks,
    });
    const sourceNorm = paramValueToNorm(link.sourceParam, source.value);
    const amount = Math.max(-1, Math.min(1, Number(link.amount) || 0));
    norm += (sourceNorm * 2 - 1) * amount;
  }
  return normToParamValue(param, Math.max(0, Math.min(1, norm)));
}

function applyModRoutes(
  track: DawTrack,
  param: AutomationParam,
  value: number,
  beat: number,
  ctx?: ModulationContext
): number {
  const routes = ctx?.routes;
  if (!routes || routes.length === 0) return value;
  let norm = paramValueToNorm(param, value);
  for (const route of routes) {
    if (!route.enabled || route.targetTrackId !== track.id || route.targetParam !== param) continue;
    const amount = Math.max(0, Math.min(1, Number(route.amount) || 0));
    if (amount <= 0.0001) continue;
    const source = Math.max(0, Math.min(1, evalModSource(route.source, ctx?.macros, beat)));
    if (route.mode === "add") {
      norm += (source * 2 - 1) * amount;
    } else if (route.mode === "multiply") {
      norm *= 1 - amount + amount * source;
    } else {
      norm = norm * (1 - amount) + source * amount;
    }
    norm = Math.max(0, Math.min(1, norm));
  }
  return normToParamValue(param, norm);
}

/**
 * Effective per-track parameters at `beat`.
 * Drawn automation replaces the static value for that parameter; ModControllers,
 * macros and links are only applied to parameters without an active envelope.
 * The modulation matrix is applied last, on top of whatever the track plays.
 */
export function resolveTrackParams(
  track: DawTrack,
  beat: number,
  controllers?: ModController[],
  lanes?: AutomationLane[],
  modulation?: ModulationContext
): TrackParamValues {
  const volumeBase = resolveBaseParam(track, "volume", beat, lanes, modulation);
  const panBase = resolveBaseParam(track, "pan", beat, lanes, modulation);
  const cutoffBase = resolveBaseParam(track, "filterCutoff", beat, lanes, modulation);
  const sendBase = resolveBaseParam(track, "send", beat, lanes, modulation);

  let volume = volumeBase.value;
  let pan = panBase.value;
  let filterCutoffMult = 1;
  let filterCutoffHz: number | undefined =
    cutoffBase.automated || cutoffBase.macro ? cutoffBase.value : undefined;
  let send = sendBase.value;

  if (controllers && controllers.length > 0) {
    for (const c of controllers) {
      if (!c.enabled || c.targetTrackId !== track.id || c.depth <= 0.005) continue;
      const val = evalModController(c, beat); // 0 .. 1
      if (c.targetParam === "volume" && !volumeBase.automated) {
        volume *= 1 - c.depth + c.depth * val;
      } else if (c.targetParam === "pan" && !panBase.automated) {
        pan = Math.max(-1, Math.min(1, pan + (val * 2 - 1) * c.depth));
      } else if (c.targetParam === "filterCutoff" && !cutoffBase.automated) {
        filterCutoffMult *= 1 - c.depth * 0.75 + val * c.depth * 1.8;
      }
    }
  }

  volume = applyParameterLinks(track, "volume", volume, beat, lanes, modulation);
  pan = applyParameterLinks(track, "pan", pan, beat, lanes, modulation);
  send = applyParameterLinks(track, "send", send, beat, lanes, modulation);

  // Cutoff links/routes work on the effective absolute Hz value, so log scaling
  // stays musical even when the patch cutoff itself is modulated by an LFO.
  const cutoffAbs =
    cutoffBase.automated || cutoffBase.macro
      ? cutoffBase.value
      : Math.max(60, Math.min(18000, (track.synthPatch?.filterCutoff ?? 1200) * filterCutoffMult));
  const routedCutoff = applyParameterLinks(
    track,
    "filterCutoff",
    cutoffAbs,
    beat,
    lanes,
    modulation
  );
  if (routedCutoff !== cutoffAbs) {
    filterCutoffHz = routedCutoff;
    filterCutoffMult = 1;
  }

  volume = applyModRoutes(track, "volume", volume, beat, modulation);
  pan = applyModRoutes(track, "pan", pan, beat, modulation);
  send = applyModRoutes(track, "send", send, beat, modulation);
  if (filterCutoffHz !== undefined) {
    filterCutoffHz = applyModRoutes(track, "filterCutoff", filterCutoffHz, beat, modulation);
  } else if ((modulation?.routes || []).some(
    (r) => r.enabled && r.targetTrackId === track.id && r.targetParam === "filterCutoff"
  )) {
    filterCutoffHz = applyModRoutes(track, "filterCutoff", cutoffAbs, beat, modulation);
    filterCutoffMult = 1;
  }

  return {
    volume: Math.max(0, Math.min(1.5, volume)),
    pan: Math.max(-1, Math.min(1, pan)),
    filterCutoffHz,
    filterCutoffMult,
    send: Math.max(0, Math.min(1, send)),
    volumeAutomated: volumeBase.automated,
    panAutomated: panBase.automated,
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

// ---------------------------------------------------------------------------
// Clips, macros, links and matrix factories
// ---------------------------------------------------------------------------

export function makeAutomationClip(
  trackId: string,
  param: AutomationParam,
  startBeat: number,
  lengthBeats: number,
  points: AutomationPoint[] = []
): AutomationClip {
  pointSeq += 1;
  return {
    id: `aclip-${Date.now().toString(36)}-${pointSeq.toString(36)}`,
    trackId,
    param,
    startBeat: Math.max(0, Number.isFinite(startBeat) ? startBeat : 0),
    lengthBeats: Math.max(0.25, Number.isFinite(lengthBeats) ? lengthBeats : 4),
    repeats: 1,
    enabled: true,
    points: sortPoints(
      points.map((p) => ({ ...p, value: clampParamValue(param, p.value), beat: Math.max(0, p.beat) }))
    ),
  };
}

export function makeMacroKnob(name: string, targets: MacroKnob["targets"] = []): MacroKnob {
  pointSeq += 1;
  return {
    id: `macro-${Date.now().toString(36)}-${pointSeq.toString(36)}`,
    name: name || "Macro",
    value: 0,
    targets: targets.map((t) => ({ ...t })),
  };
}

export function makeModRoute(
  source: ModSource,
  targetTrackId: string,
  targetParam: AutomationParam,
  amount = 0.5,
  mode: ModRoute["mode"] = "add"
): ModRoute {
  pointSeq += 1;
  return {
    id: `route-${Date.now().toString(36)}-${pointSeq.toString(36)}`,
    enabled: true,
    source: { ...source },
    targetTrackId,
    targetParam,
    amount: Math.max(0, Math.min(1, amount)),
    mode,
  };
}

export function makeParameterLink(
  sourceTrackId: string,
  sourceParam: AutomationParam,
  targetTrackId: string,
  targetParam: AutomationParam,
  amount = 0.5
): ParameterLink {
  pointSeq += 1;
  return {
    id: `link-${Date.now().toString(36)}-${pointSeq.toString(36)}`,
    enabled: true,
    sourceTrackId,
    sourceParam,
    targetTrackId,
    targetParam,
    amount: Math.max(-1, Math.min(1, amount)),
  };
}
