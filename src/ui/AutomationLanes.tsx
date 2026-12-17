import React, { useMemo, useRef, useState } from "react";
import { PlayheadCursor, PlayheadValue } from "./Playhead";
import { readPlayheadBeat } from "./playheadStore";
import {
  AutomationLane,
  AutomationParam,
  AutomationPoint,
  DawTrack,
} from "../types";
import {
  AUTOMATION_PARAMS,
  AUTOMATION_PARAM_LIST,
  addAutomationPoint,
  clampParamValue,
  defaultParamValue,
  evalAutomationLane,
  formatParamValue,
  makeAutomationPoint,
  normToParamValue,
  paramValueToNorm,
  removeAutomationLane,
  removeAutomationPoint,
  resolveTrackParams,
  setAutomationLane,
  updateAutomationPoint,
} from "../automation/automation";

/** Drawn automation editor: one lane per track/parameter, breakpoint editing. */

interface AutomationLanesProps {
  tracks: DawTrack[];
  lanes: AutomationLane[];
  bars: number;
  beatsPerBar: number;
  /** Optional: when omitted the playhead follows the shared playhead store. */
  currentBeat?: number;
  onChange: (lanes: AutomationLane[]) => void;
  onBeginEdit?: () => void;
  onSeekBeat?: (beat: number) => void;
}

const LANE_H = 58;

const AutomationLanesInner: React.FC<AutomationLanesProps> = ({
  tracks,
  lanes,
  bars,
  beatsPerBar,
  currentBeat,
  onChange,
  onBeginEdit,
  onSeekBeat,
}) => {
  const totalBeats = Math.max(1, bars * beatsPerBar);
  const [newTrackId, setNewTrackId] = useState<string>(tracks[0]?.id || "");
  const [newParam, setNewParam] = useState<AutomationParam>("volume");
  const [selected, setSelected] = useState<{ laneId: string; pointId: string } | null>(null);
  const [openEditor, setOpenEditor] = useState(true);
  const [foldedLanes, setFoldedLanes] = useState<Set<string>>(() => new Set());
  const dragRef = useRef<(() => void) | null>(null);

  const lanesForTracks = useMemo(
    () => lanes.filter((l) => tracks.some((t) => t.id === l.trackId)),
    [lanes, tracks]
  );

  const trackName = (id: string) => tracks.find((t) => t.id === id)?.name || "Track";
  const trackFor = (id: string) => tracks.find((t) => t.id === id) || null;
  const paramOptionsFor = (trackId: string): AutomationParam[] => {
    const track = trackFor(trackId);
    return AUTOMATION_PARAM_LIST.filter(
      (p) => p !== "filterCutoff" || track?.type === "synth"
    );
  };

  const addLane = () => {
    if (!newTrackId) return;
    const param = paramOptionsFor(newTrackId).includes(newParam) ? newParam : "volume";
    const exists = lanes.find((l) => l.trackId === newTrackId && l.param === param);
    onBeginEdit?.();
    if (exists) {
      onChange(lanes.map((l) => (l === exists ? { ...l, enabled: true } : l)));
      setSelected(null);
      return;
    }
    const track = trackFor(newTrackId);
    const base = clampParamValue(param, defaultParamValue(param, track));
    const lane: AutomationLane = {
      id: `lane-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      trackId: newTrackId,
      param,
      enabled: true,
      // A default two-point flat envelope gives the user something to grab.
      points: [
        makeAutomationPoint(0, base, param, "linear"),
        makeAutomationPoint(totalBeats, base, param, "linear"),
      ],
    };
    onChange([...lanes, lane]);
    setSelected({ laneId: lane.id, pointId: lane.points[0].id });
  };

  const valueFromClientY = (clientY: number, rect: DOMRect, param: AutomationParam): number => {
    const norm = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return clampParamValue(param, normToParamValue(param, norm));
  };

  const beatFromClientX = (clientX: number, rect: DOMRect): number => {
    const norm = Math.max(0, Math.min(0.999999, (clientX - rect.left) / rect.width));
    return Math.round(norm * totalBeats * 4) / 4;
  };

  const beginPlayheadDrag = (e: React.MouseEvent) => {
    if (!onSeekBeat) return;
    e.preventDefault();
    e.stopPropagation();
    const laneEl = (e.currentTarget as HTMLElement).closest(".cl-auto-lane") as HTMLElement | null;
    if (!laneEl) return;
    const rect = laneEl.getBoundingClientRect();
    const seek = (clientX: number) => {
      const beat = beatFromClientX(clientX, rect);
      onSeekBeat(Math.min(totalBeats - 0.25, beat));
    };
    seek(e.clientX);
    const onMove = (me: MouseEvent) => seek(me.clientX);
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      dragRef.current = null;
    };
    dragRef.current?.();
    dragRef.current = onUp;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const beginPointDrag = (
    e: React.MouseEvent,
    lane: AutomationLane,
    point: AutomationPoint,
    rect: DOMRect,
    undoOnMove = true,
    initialLanes?: AutomationLane[]
  ) => {
    setSelected({ laneId: lane.id, pointId: point.id });
    let began = false;
    let latest = initialLanes || lanes;

    const onMove = (me: MouseEvent) => {
      if (!began) {
        began = true;
        if (undoOnMove) onBeginEdit?.();
      }
      const beat = beatFromClientX(me.clientX, rect);
      const value = valueFromClientY(me.clientY, rect, lane.param);
      latest = updateAutomationPoint(latest, lane.id, point.id, { beat, value });
      onChange(latest);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      dragRef.current = null;
    };
    dragRef.current?.();
    dragRef.current = onUp;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const startPointDrag = (
    e: React.MouseEvent,
    lane: AutomationLane,
    point: AutomationPoint
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const laneEl = (e.currentTarget as HTMLElement).closest(".cl-auto-lane") as HTMLElement | null;
    if (!laneEl) return;
    const rect = laneEl.getBoundingClientRect();
    if (e.altKey) {
      onBeginEdit?.();
      onChange(removeAutomationPoint(lanes, lane.id, point.id));
      setSelected(null);
      return;
    }
    beginPointDrag(e, lane, point, rect);
  };

  const onLaneClick = (e: React.MouseEvent, lane: AutomationLane) => {
    const laneEl = e.currentTarget as HTMLElement;
    const rect = laneEl.getBoundingClientRect();
    const beat = beatFromClientX(e.clientX, rect);
    const value = valueFromClientY(e.clientY, rect, lane.param);
    onBeginEdit?.();
    const res = addAutomationPoint(lanes, lane.trackId, lane.param, beat, value, "linear");
    onChange(res.lanes);
    beginPointDrag(e, lane, res.point, rect, false, res.lanes);
  };

  const cycleCurve = (lane: AutomationLane, point: AutomationPoint) => {
    const order: AutomationPoint["curve"][] = ["linear", "ease", "hold"];
    const next = order[(order.indexOf(point.curve) + 1) % order.length];
    onBeginEdit?.();
    onChange(updateAutomationPoint(lanes, lane.id, point.id, { curve: next }));
  };

  const resizeFromPoint = (lane: AutomationLane, point: AutomationPoint, value: number) => {
    onChange(updateAutomationPoint(lanes, lane.id, point.id, { value }));
  };

  const fadePreset = (lane: AutomationLane, dir: "in" | "out") => {
    const track = trackFor(lane.trackId);
    const base = clampParamValue(lane.param, defaultParamValue(lane.param, track));
    const floor =
      lane.param === "pan" ? base : lane.param === "filterCutoff" ? 160 : 0;
    onBeginEdit?.();
    const points =
      dir === "in"
        ? [
            makeAutomationPoint(0, floor, lane.param, "ease"),
            makeAutomationPoint(totalBeats, base, lane.param, "linear"),
          ]
        : [
            makeAutomationPoint(0, base, lane.param, "linear"),
            makeAutomationPoint(totalBeats, floor, lane.param, "ease"),
          ];
    onChange(setAutomationLane(lanes, lane.trackId, lane.param, points, true));
    setSelected(null);
  };

  const toggleLane = (laneId: string) => {
    setFoldedLanes((prev) => {
      const next = new Set(prev);
      if (next.has(laneId)) next.delete(laneId);
      else next.add(laneId);
      return next;
    });
  };

  const setAllFolded = (folded: boolean) => {
    setFoldedLanes(folded ? new Set(lanesForTracks.map((l) => l.id)) : new Set());
  };

  const selectedPoint = useMemo(() => {
    if (!selected) return null;
    const lane = lanes.find((l) => l.id === selected.laneId);
    const point = lane?.points.find((p) => p.id === selected.pointId);
    return lane && point ? { lane, point } : null;
  }, [lanes, selected]);

  if (!openEditor) {
    return (
      <div className="cl-daw-section">
        <div className="cl-daw-sec-hdr">
          <span className="cl-daw-sec-title">Automation ({lanesForTracks.length} lanes)</span>
          <button className="cl-btn cl-btn-xs" onClick={() => setOpenEditor(true)}>
            Open
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="cl-daw-section">
      <div className="cl-daw-sec-hdr">
        <span className="cl-daw-sec-title">
          Automation Lanes ({lanesForTracks.length})
          <span className="cl-daw-sec-hint" style={{ marginLeft: 8 }}>
            Click lane to add a point · drag to shape · double-click a point to cycle linear/ease/hold · Alt+click deletes
          </span>
        </span>
        <div className="cl-strip-group">
          <select
            className="cl-select cl-select-xs"
            value={newTrackId}
            onChange={(e) => setNewTrackId(e.target.value)}
          >
            {tracks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <select
            className="cl-select cl-select-xs"
            value={paramOptionsFor(newTrackId).includes(newParam) ? newParam : "volume"}
            onChange={(e) => setNewParam(e.target.value as AutomationParam)}
          >
            {paramOptionsFor(newTrackId).map((p) => (
              <option key={p} value={p}>
                {AUTOMATION_PARAMS[p].label}
              </option>
            ))}
          </select>
          <button className="cl-btn cl-btn-xs cl-btn-primary" onClick={addLane}>
            + Lane
          </button>
          {lanesForTracks.length > 0 && (
            <button
              className="cl-btn cl-btn-xs"
              onClick={() => setAllFolded(foldedLanes.size < lanesForTracks.length)}
              title={foldedLanes.size < lanesForTracks.length ? "Fold every lane to just its header" : "Expand every lane"}
            >
              {foldedLanes.size < lanesForTracks.length ? "Fold all" : "Expand all"}
            </button>
          )}
          <button className="cl-btn cl-btn-xs" onClick={() => setOpenEditor(false)}>
            Collapse
          </button>
        </div>
      </div>

      {lanesForTracks.length === 0 ? (
        <div className="cl-daw-sec-hint" style={{ padding: "8px 2px" }}>
          No drawn automation yet. Pick a track and parameter above to add a lane, or keep using the LFO/Pump
          controllers below — both can coexist (drawn automation wins for the parameters it targets).
        </div>
      ) : (
        <div className="cl-auto-stack">
          {lanesForTracks.map((lane) => {
            const spec = AUTOMATION_PARAMS[lane.param];
            const track = trackFor(lane.trackId);
            const baseValue = clampParamValue(lane.param, defaultParamValue(lane.param, track));
            // Sampled polyline: exact curve shape for linear/ease/hold segments.
            const samples = Math.max(2, Math.min(256, Math.ceil(totalBeats * 4)));
            const points: string[] = [];
            for (let i = 0; i <= samples; i++) {
              const beat = (i / samples) * totalBeats;
              const value = evalAutomationLane(lane, beat) ?? baseValue;
              const x = (beat / totalBeats) * 100;
              const y = (1 - paramValueToNorm(lane.param, value)) * 100;
              points.push(`${x.toFixed(3)},${y.toFixed(3)}`);
            }
            const isSelectedLane = selected?.laneId === lane.id;
            const isFolded = foldedLanes.has(lane.id);
            return (
              <div key={lane.id} className={`cl-auto-row ${isSelectedLane ? "selected" : ""} ${isFolded ? "folded" : ""} ${lane.enabled ? "" : "disabled"}`}>
                <div className="cl-auto-head">
                  <button
                    type="button"
                    className="cl-btn cl-btn-xs cl-auto-collapse"
                    aria-expanded={!isFolded}
                    onClick={() => toggleLane(lane.id)}
                    title={isFolded ? "Expand this automation lane" : "Fold this automation lane"}
                  >
                    {isFolded ? "▸" : "▾"}
                  </button>
                  <span
                    className="cl-track-color"
                    style={{ background: track?.color || "#38bdf8", width: 7, height: 7, borderRadius: 2 }}
                  />
                  <span className="cl-auto-name">
                    {trackName(lane.trackId)} · {spec.label}
                  </span>
                  {lane.param === "send" && track && !track.sendToFx && (!track.fxBusId || track.fxBusId === "dry") && (
                    <span className="cl-auto-readout" title="This track is routed dry — choose an FX bus in the track header to hear send automation.">
                      route to FX bus
                    </span>
                  )}
                  <button
                    className={`cl-btn cl-btn-xs ${lane.enabled ? "cl-btn-active" : ""}`}
                    onClick={() => {
                      onBeginEdit?.();
                      onChange(lanes.map((l) => (l === lane ? { ...l, enabled: !l.enabled } : l)));
                    }}
                    title="Enable/disable this automation lane"
                  >
                    {lane.enabled ? "On" : "Off"}
                  </button>
                  <PlayheadValue
                    className="cl-auto-readout"
                    beat={currentBeat}
                    format={(b) =>
                      `now ${formatParamValue(lane.param, evalAutomationLane(lane, b) ?? baseValue)}`
                    }
                  />
                  {lane.param !== "pan" && (
                    <>
                      <button className="cl-btn cl-btn-xs" onClick={() => fadePreset(lane, "in")} title="Two-point fade in">
                        Fade In
                      </button>
                      <button className="cl-btn cl-btn-xs" onClick={() => fadePreset(lane, "out")} title="Two-point fade out">
                        Fade Out
                      </button>
                    </>
                  )}
                  <button
                    className="cl-btn cl-btn-xs"
                    onClick={() => {
                      onBeginEdit?.();
                      onChange(removeAutomationLane(lanes, lane.id));
                      setSelected(null);
                    }}
                    title="Remove this automation lane"
                  >
                    ✕
                  </button>
                </div>

                {!isFolded && (
                <div
                  className="cl-auto-lane"
                  style={{ height: LANE_H }}
                  onMouseDown={(e) => {
                    if ((e.target as HTMLElement).classList.contains("cl-auto-point")) return;
                    if (e.button !== 0) return;
                    onLaneClick(e, lane);
                  }}
                  title={`Click to add a ${spec.label} point`}
                >
                  {[0.25, 0.5, 0.75].map((g) => (
                    <div key={g} className="cl-auto-grid" style={{ bottom: `${g * 100}%` }} />
                  ))}
                  {Array.from({ length: bars + 1 }, (_, b) => (
                    <div
                      key={b}
                      className="cl-auto-barline"
                      style={{ left: `${(b / bars) * 100}%` }}
                    />
                  ))}

                  <svg
                    className="cl-auto-svg"
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <polyline points={points.join(" ")} className="cl-auto-line" />
                  </svg>

                  {lane.points.map((p) => {
                    const x = (p.beat / totalBeats) * 100;
                    const y = (1 - paramValueToNorm(lane.param, p.value)) * 100;
                    const isSelected = selected?.laneId === lane.id && selected?.pointId === p.id;
                    return (
                      <div
                        key={p.id}
                        className={`cl-auto-point ${isSelected ? "selected" : ""} curve-${p.curve}`}
                        style={{ left: `${x}%`, top: `${y}%` }}
                        onMouseDown={(e) => startPointDrag(e, lane, p)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          onBeginEdit?.();
                          onChange(removeAutomationPoint(lanes, lane.id, p.id));
                          setSelected(null);
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          cycleCurve(lane, p);
                        }}
                        title={`${formatParamValue(lane.param, p.value)} @ beat ${p.beat.toFixed(2)} · ${p.curve} (double-click to change shape)`}
                      />
                    );
                  })}

                  <PlayheadCursor className="cl-auto-playhead" totalBeats={totalBeats} beat={currentBeat} />
                  {onSeekBeat ? (
                    <div
                      className="cl-auto-playhead-hit"
                      style={{
                        left: `${Math.max(
                          0,
                          Math.min(100, ((currentBeat ?? readPlayheadBeat(currentBeat)) / totalBeats) * 100)
                        )}%`,
                      }}
                      title="Drag the playhead"
                      onMouseDown={beginPlayheadDrag}
                    />
                  ) : null}
                </div>
                )}

                {!isFolded && isSelectedLane && selectedPoint && selectedPoint.lane.id === lane.id && (
                  <div className="cl-auto-point-editor">
                    <span className="cl-mini-label">Point</span>
                    <span className="cl-auto-readout">
                      beat {selectedPoint.point.beat.toFixed(2)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.001}
                      value={paramValueToNorm(lane.param, selectedPoint.point.value)}
                      onPointerDown={() => onBeginEdit?.()}
                      onChange={(e) =>
                        resizeFromPoint(
                          lane,
                          selectedPoint.point,
                          normToParamValue(lane.param, Number(e.target.value))
                        )
                      }
                      title="Point value"
                    />
                    <span className="cl-auto-readout">
                      {formatParamValue(lane.param, selectedPoint.point.value)}
                    </span>
                    {(["linear", "ease", "hold"] as const).map((curve) => (
                      <button
                        key={curve}
                        className={`cl-chip ${selectedPoint.point.curve === curve ? "active" : ""}`}
                        onClick={() => {
                          onBeginEdit?.();
                          onChange(
                            updateAutomationPoint(lanes, lane.id, selectedPoint.point.id, { curve })
                          );
                        }}
                      >
                        {curve}
                      </button>
                    ))}
                    <button
                      className="cl-btn cl-btn-xs"
                      onClick={() => {
                        onBeginEdit?.();
                        onChange(removeAutomationPoint(lanes, lane.id, selectedPoint.point.id));
                        setSelected(null);
                      }}
                    >
                      Delete Point
                    </button>
                    <button
                      className="cl-btn cl-btn-xs"
                      onClick={() => {
                        const t = trackFor(lane.trackId);
                        const atBeat = readPlayheadBeat(currentBeat);
                        const params = resolveTrackParams(
                          t || ({} as DawTrack),
                          atBeat,
                          undefined,
                          [lane]
                        );
                        const v =
                          lane.param === "volume"
                            ? params.volume
                            : lane.param === "pan"
                              ? params.pan
                              : lane.param === "send"
                                ? params.send
                                : params.filterCutoffHz ?? baseValue;
                        onBeginEdit?.();
                        const res = addAutomationPoint(
                          lanes,
                          lane.trackId,
                          lane.param,
                          Math.round(atBeat * 4) / 4,
                          v,
                          "linear"
                        );
                        onChange(res.lanes);
                        setSelected({ laneId: lane.id, pointId: res.point.id });
                      }}
                      title="Add a point at the current playhead using this lane's current value"
                    >
                      + At Playhead
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const AutomationLanes = React.memo(AutomationLanesInner);
