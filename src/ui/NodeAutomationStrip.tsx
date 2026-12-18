import React, { useMemo, useRef, useState } from "react";
import {
  addFxParamPoint,
  automatableParams,
  formatParamForSpec,
  makeFxParamLane,
  moveFxParamPoint,
  nodeAutomationLanes,
  normToParamValue,
  paramValueToNorm,
  removeFxParamPoint,
} from "../audio/creative/fxAutomation";
import { NODE_DEFINITIONS } from "../audio/NodeDefinitions";
import { FxGraphState, FxNodeData, FxParamAutomationLane } from "../types";

interface NodeAutomationStripProps {
  graph: FxGraphState;
  node: FxNodeData;
  totalBeats: number;
  onChange: (lanes: FxParamAutomationLane[]) => void;
}

function replaceLane(
  graph: FxGraphState,
  lane: FxParamAutomationLane
): FxParamAutomationLane[] {
  return (graph.paramAutomation || []).map((candidate) =>
    candidate.id === lane.id ? lane : candidate
  );
}

export const NodeAutomationStrip: React.FC<NodeAutomationStripProps> = ({
  graph,
  node,
  totalBeats,
  onChange,
}) => {
  const lanes = nodeAutomationLanes(graph, node.id);
  const specs = automatableParams(node.type);
  const [selectedLaneId, setSelectedLaneId] = useState<string | null>(
    lanes[0]?.id ?? null
  );
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [addParam, setAddParam] = useState<string>(specs[0]?.key ?? "");
  const dragging = useRef<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const lane =
    lanes.find((l) => l.id === selectedLaneId) ?? lanes[0] ?? null;
  const spec = lane
    ? NODE_DEFINITIONS[node.type].params.find((p) => p.key === lane.param)
    : undefined;
  const selectedPoint = lane?.points.find((p) => p.id === selectedPointId) ?? null;

  const beats = Math.max(4, totalBeats || 4);

  const pointPositions = useMemo(() => {
    if (!lane || !spec) return [];
    return lane.points
      .slice()
      .sort((a, b) => a.beat - b.beat)
      .map((point) => ({
        point,
        x: Math.max(0, Math.min(1, point.beat / beats)) * 100,
        y: (1 - paramValueToNorm(spec, point.value)) * 100,
      }));
  }, [lane, spec, beats]);

  const commit = (next: FxParamAutomationLane[]) => onChange(next);

  const addLane = () => {
    if (!addParam) return;
    const existing = lanes.find((l) => l.param === addParam);
    if (existing) {
      setSelectedLaneId(existing.id);
      return;
    }
    const created = makeFxParamLane(node, addParam);
    commit([...(graph.paramAutomation || []), created]);
    setSelectedLaneId(created.id);
    setSelectedPointId(null);
  };

  const removeLane = (laneId: string) => {
    commit((graph.paramAutomation || []).filter((l) => l.id !== laneId));
    if (selectedLaneId === laneId) {
      setSelectedLaneId(null);
      setSelectedPointId(null);
    }
  };

  const pointerToValue = (event: React.PointerEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || !spec) return null;
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    return {
      beat: x * beats,
      value: normToParamValue(spec, 1 - y),
    };
  };

  const hitPoint = (event: React.PointerEvent<SVGSVGElement>) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return null;
    let best: { id: string; distance: number } | null = null;
    for (const { point, x, y } of pointPositions) {
      const px = rect.left + (x / 100) * rect.width;
      const py = rect.top + (y / 100) * rect.height;
      const distance = Math.hypot(event.clientX - px, event.clientY - py);
      if (!best || distance < best.distance) best = { id: point.id, distance };
    }
    return best && best.distance <= 14 ? best.id : null;
  };

  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!lane) return;
    const hit = hitPoint(event);
    if (hit) {
      dragging.current = hit;
      setSelectedPointId(hit);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    const pos = pointerToValue(event);
    if (!pos) return;
    const next = addFxParamPoint(lane, pos.beat, pos.value);
    const added = next.points.reduce((latest, point) =>
      Math.abs(point.beat - pos.beat) < Math.abs(latest.beat - pos.beat) ? point : latest
    );
    commit(replaceLane(graph, next));
    setSelectedPointId(added.id);
    dragging.current = added.id;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!lane || !dragging.current) return;
    const pos = pointerToValue(event);
    if (!pos) return;
    commit(replaceLane(graph, moveFxParamPoint(lane, dragging.current, pos.beat, pos.value)));
  };

  const onPointerUp = () => {
    dragging.current = null;
  };

  const updatePoint = (patch: { beat?: number; value?: number; curve?: "linear" | "hold" }) => {
    if (!lane || !selectedPoint) return;
    const beat = patch.beat ?? selectedPoint.beat;
    const value = patch.value ?? selectedPoint.value;
    let next = moveFxParamPoint(lane, selectedPoint.id, beat, value);
    if (patch.curve) {
      next = {
        ...next,
        points: next.points.map((p) =>
          p.id === selectedPoint.id ? { ...p, curve: patch.curve! } : p
        ),
      };
    }
    commit(replaceLane(graph, next));
  };

  return (
    <div className="cl-node-automation">
      <div className="cl-palette-cat" style={{ marginTop: 10 }}>
        Parameter Automation
      </div>
      {lanes.length === 0 && (
        <div className="cl-inspector-empty" style={{ padding: "4px 0" }}>
          No lanes yet. Automate wet mix, drive, grain size or any numeric parameter.
        </div>
      )}
      {lanes.map((l) => {
        const laneSpec = NODE_DEFINITIONS[node.type].params.find((p) => p.key === l.param);
        return (
          <div key={l.id} className="cl-strip-group" style={{ alignItems: "center" }}>
            <input
              type="checkbox"
              aria-label={`Enable ${laneSpec?.label || l.param} automation`}
              checked={l.enabled}
              onChange={(e) =>
                commit(
                  (graph.paramAutomation || []).map((candidate) =>
                    candidate.id === l.id ? { ...candidate, enabled: e.target.checked } : candidate
                  )
                )
              }
            />
            <button
              className={`cl-btn cl-btn-sm ${lane?.id === l.id ? "cl-btn-active" : ""}`}
              style={{ flex: 1, justifyContent: "flex-start" }}
              onClick={() => {
                setSelectedLaneId(l.id);
                setSelectedPointId(null);
              }}
            >
              {laneSpec?.label || l.param}
            </button>
            <button
              className="cl-btn cl-btn-sm cl-btn-danger"
              aria-label={`Delete ${laneSpec?.label || l.param} automation`}
              onClick={() => removeLane(l.id)}
            >
              ×
            </button>
          </div>
        );
      })}

      {specs.length > 0 && (
        <div className="cl-strip-group">
          <select
            className="cl-select"
            aria-label="Parameter to automate"
            value={addParam}
            onChange={(e) => setAddParam(e.target.value)}
          >
            {specs.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
          <button className="cl-btn cl-btn-sm cl-btn-primary" onClick={addLane}>
            Automate
          </button>
        </div>
      )}

      {lane && spec && (
        <>
          <svg
            ref={svgRef}
            role="application"
            aria-label={`${spec.label} automation envelope. Click to add a point, drag to move, double-click to remove.`}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onDoubleClick={(event) => {
              const hit = hitPoint(event as unknown as React.PointerEvent<SVGSVGElement>);
              if (hit && lane) {
                commit(replaceLane(graph, removeFxParamPoint(lane, hit)));
                setSelectedPointId(null);
              }
            }}
            style={{
              width: "100%",
              height: 96,
              marginTop: 6,
              background: "#080a0f",
              border: "1px solid #263041",
              borderRadius: 6,
              touchAction: "none",
              cursor: "crosshair",
            }}
          >
            {Array.from({ length: 9 }, (_, i) => (
              <line
                key={`h${i}`}
                x1={0}
                x2={100}
                y1={i * 12.5}
                y2={i * 12.5}
                stroke="#152033"
                strokeWidth={0.5}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {Array.from({ length: Math.min(17, Math.ceil(beats) + 1) }, (_, i) => (
              <line
                key={`v${i}`}
                x1={(i / Math.min(16, Math.ceil(beats))) * 100}
                x2={(i / Math.min(16, Math.ceil(beats))) * 100}
                y1={0}
                y2={100}
                stroke="#152033"
                strokeWidth={0.5}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {pointPositions.length > 1 && (
              <polyline
                fill="none"
                stroke="#38bdf8"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
                points={pointPositions.map((p) => `${p.x},${p.y}`).join(" ")}
              />
            )}
            {pointPositions.map(({ point, x, y }) => (
              <circle
                key={point.id}
                cx={x}
                cy={y}
                r={selectedPointId === point.id ? 4.5 : 3.5}
                fill={selectedPointId === point.id ? "#facc15" : "#38bdf8"}
                stroke="#04121f"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          <div className="cl-strip-group" style={{ marginTop: 4 }}>
            <span className="cl-zoom-readout" style={{ flex: 1 }}>
              {spec.label} · {lane.points.length} pts
            </span>
            {selectedPoint && (
              <button
                className="cl-btn cl-btn-sm"
                onClick={() => {
                  commit(replaceLane(graph, removeFxParamPoint(lane, selectedPoint.id)));
                  setSelectedPointId(null);
                }}
              >
                Remove Point
              </button>
            )}
          </div>
          {selectedPoint && (
            <div className="cl-strip-group" style={{ flexWrap: "wrap" }}>
              <label style={{ fontSize: 10, opacity: 0.75 }}>
                Beat{" "}
                <input
                  type="number"
                  className="cl-select"
                  style={{ width: 58 }}
                  min={0}
                  max={beats}
                  step={0.25}
                  value={Number(selectedPoint.beat.toFixed(2))}
                  onChange={(e) => updatePoint({ beat: Number(e.target.value) })}
                />
              </label>
              <label style={{ fontSize: 10, opacity: 0.75 }}>
                Value{" "}
                <input
                  type="number"
                  className="cl-select"
                  style={{ width: 68 }}
                  min={spec.min}
                  max={spec.max}
                  step={spec.step || 0.01}
                  value={Number(selectedPoint.value.toFixed(3))}
                  onChange={(e) => updatePoint({ value: Number(e.target.value) })}
                />
              </label>
              <label style={{ fontSize: 10, opacity: 0.75 }}>
                Curve{" "}
                <select
                  className="cl-select"
                  value={selectedPoint.curve}
                  onChange={(e) =>
                    updatePoint({ curve: e.target.value === "hold" ? "hold" : "linear" })
                  }
                >
                  <option value="linear">Linear</option>
                  <option value="hold">Hold</option>
                </select>
              </label>
              <span className="cl-zoom-readout">
                {formatParamForSpec(spec, selectedPoint.value)}
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
};
