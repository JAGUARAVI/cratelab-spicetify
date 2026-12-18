/**
 * FX-node parameter automation targets.
 *
 * Until this workstream, only track volume/pan/cutoff/send could be automated.
 * Every numeric FX parameter now exposes a stable target id (`fx:<node>:<param>`)
 * and a real beat-based envelope that the live transport and the offline
 * renderer both evaluate. Select/toggle parameters are intentionally not
 * automatable (they rebuild circuits and cannot be interpolated).
 */
import { NODE_DEFINITIONS, ParamSpec } from "../NodeDefinitions";
import {
  FxGraphState,
  FxNodeData,
  FxParamAutomationLane,
  FxParamAutomationPoint,
  NodeType,
} from "../../types";

export interface FxAutomationTarget {
  /** Stable id: `fx:<nodeId>:<param>`. */
  id: string;
  nodeId: string;
  nodeLabel: string;
  nodeType: NodeType;
  param: string;
  label: string;
  spec: ParamSpec;
}

export function isAutomatableSpec(spec: ParamSpec): boolean {
  return spec.type === "range" && spec.automatable !== false;
}

export function automatableParams(type: NodeType): ParamSpec[] {
  return NODE_DEFINITIONS[type].params.filter(isAutomatableSpec);
}

export function fxParamTargetId(nodeId: string, param: string): string {
  return `fx:${nodeId}:${param}`;
}

export function parseFxParamTargetId(id: string): { nodeId: string; param: string } | null {
  const parts = id.split(":");
  if (parts.length !== 3 || parts[0] !== "fx") return null;
  return { nodeId: parts[1], param: parts[2] };
}

export function findParamSpec(type: NodeType, param: string): ParamSpec | undefined {
  return NODE_DEFINITIONS[type].params.find((p) => p.key === param);
}

export function listFxAutomationTargets(graph: FxGraphState): FxAutomationTarget[] {
  const out: FxAutomationTarget[] = [];
  for (const node of graph.nodes) {
    for (const spec of automatableParams(node.type)) {
      out.push({
        id: fxParamTargetId(node.id, spec.key),
        nodeId: node.id,
        nodeLabel: node.label,
        nodeType: node.type,
        param: spec.key,
        label: `${node.label} · ${spec.label}`,
        spec,
      });
    }
  }
  return out;
}

function clampToSpec(spec: ParamSpec, value: number): number {
  const min = spec.min ?? 0;
  const max = spec.max ?? 1;
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function evalFxAutomationLane(
  lane: FxParamAutomationLane,
  beat: number,
  spec?: ParamSpec
): number | null {
  if (!lane.enabled || lane.points.length === 0) return null;
  const points = [...lane.points].sort((a, b) => a.beat - b.beat);
  const b = Math.max(0, Number.isFinite(beat) ? beat : 0);
  if (b <= points[0].beat) return points[0].value;
  const last = points[points.length - 1];
  if (b >= last.beat) return last.value;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const c = points[i + 1];
    if (b >= a.beat && b <= c.beat) {
      const span = Math.max(1e-9, c.beat - a.beat);
      const t = (b - a.beat) / span;
      const value = a.curve === "hold" ? a.value : a.value + (c.value - a.value) * t;
      return spec ? clampToSpec(spec, value) : value;
    }
  }
  return last.value;
}

/** Lanes for one node, optionally filtered to a single parameter. */
export function nodeAutomationLanes(
  graph: FxGraphState,
  nodeId: string,
  param?: string
): FxParamAutomationLane[] {
  return (graph.paramAutomation || []).filter(
    (lane) => lane.nodeId === nodeId && (!param || lane.param === param)
  );
}

export function hasParamAutomation(graph: FxGraphState): boolean {
  return Boolean(
    graph.paramAutomation?.some((lane) => lane.enabled && lane.points.length > 0)
  );
}

/**
 * Returns the effective parameter values for a node at a beat, with active
 * automation overriding the static value. Callers pass this to the normal node
 * parameter update path, so smoothing and DSP rebuild rules stay identical.
 */
export function effectiveNodeParamsAtBeat(
  node: FxNodeData,
  graph: FxGraphState,
  beat: number
): Record<string, number | string | boolean> {
  const lanes = nodeAutomationLanes(graph, node.id).filter(
    (lane) => lane.enabled && lane.points.length > 0
  );
  if (lanes.length === 0) return node.params;
  const next = { ...node.params };
  for (const lane of lanes) {
    const spec = findParamSpec(node.type, lane.param);
    if (!spec) continue;
    const value = evalFxAutomationLane(lane, beat, spec);
    if (value !== null) next[lane.param] = value;
  }
  return next;
}

let pointSeq = 0;
function nextPointId(): string {
  pointSeq += 1;
  return `fxpt-${Date.now().toString(36)}-${pointSeq.toString(36)}`;
}

export function makeFxParamLane(
  node: FxNodeData,
  param: string,
  startValue?: number
): FxParamAutomationLane {
  const spec = findParamSpec(node.type, param);
  const value = startValue ?? Number(node.params[param] ?? spec?.defaultValue ?? 0);
  return {
    id: `fxauto-${Date.now().toString(36)}-${(pointSeq += 1).toString(36)}`,
    nodeId: node.id,
    param,
    enabled: true,
    points: [
      { id: nextPointId(), beat: 0, value: Number.isFinite(value) ? value : 0, curve: "linear" },
      { id: nextPointId(), beat: 4, value: Number.isFinite(value) ? value : 0, curve: "linear" },
    ],
  };
}

export function addFxParamPoint(
  lane: FxParamAutomationLane,
  beat: number,
  value: number
): FxParamAutomationLane {
  const point: FxParamAutomationPoint = {
    id: nextPointId(),
    beat: Math.max(0, Number.isFinite(beat) ? beat : 0),
    value: Number.isFinite(value) ? value : 0,
    curve: "linear",
  };
  const points = [...lane.points, point].sort((a, b) => a.beat - b.beat);
  return { ...lane, points };
}

export function moveFxParamPoint(
  lane: FxParamAutomationLane,
  pointId: string,
  beat: number,
  value: number
): FxParamAutomationLane {
  const points = lane.points.map((p) =>
    p.id === pointId
      ? {
          ...p,
          beat: Math.max(0, Number.isFinite(beat) ? beat : 0),
          value: Number.isFinite(value) ? value : 0,
        }
      : p
  );
  points.sort((a, b) => a.beat - b.beat);
  return { ...lane, points };
}

export function removeFxParamPoint(
  lane: FxParamAutomationLane,
  pointId: string
): FxParamAutomationLane {
  return { ...lane, points: lane.points.filter((p) => p.id !== pointId) };
}

/** 0..1 position of a value inside its spec (log-aware for frequency params). */
export function paramValueToNorm(spec: ParamSpec, value: number): number {
  const min = spec.min ?? 0;
  const max = spec.max ?? 1;
  const v = clampToSpec(spec, value);
  if (spec.scale === "log" && min > 0) {
    return Math.log(v / min) / Math.log(max / min);
  }
  return max === min ? 0 : (v - min) / (max - min);
}

export function normToParamValue(spec: ParamSpec, norm: number): number {
  const min = spec.min ?? 0;
  const max = spec.max ?? 1;
  const n = Math.max(0, Math.min(1, Number.isFinite(norm) ? norm : 0));
  if (spec.scale === "log" && min > 0) return min * Math.pow(max / min, n);
  return min + n * (max - min);
}

export function formatParamForSpec(spec: ParamSpec, value: number): string {
  const decimals = spec.step && spec.step < 0.01 ? 4 : spec.step && spec.step < 1 ? 2 : 0;
  return `${value.toFixed(decimals)}${spec.unit || ""}`;
}
