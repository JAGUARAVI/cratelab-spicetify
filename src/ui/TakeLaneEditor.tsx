import React, { useMemo, useRef, useState } from "react";
import type { DawTrack, Take, TakeLane } from "../types";
import { projectAssets } from "../samples/assetRegistry";
import { clamp } from "../samples/clipModel";
import { snapBeat } from "../samples/clipScheduler";

export interface TakeLaneEditorProps {
  track: DawTrack;
  lanes: TakeLane[];
  totalBeats: number;
  bpm: number;
  recording: boolean;
  recordingStatus: string;
  onRecord: (trackId: string) => void;
  onStopRecord: () => void;
  onImport: (trackId: string, file: File) => void;
  onSetActiveTake: (trackId: string, laneId: string, takeId: string) => void;
  onCompRange: (
    trackId: string,
    laneId: string,
    takeId: string,
    startBeat: number,
    endBeat: number
  ) => void;
  onClearComp: (trackId: string, laneId: string) => void;
  onUpdateTake: (trackId: string, laneId: string, takeId: string, patch: Partial<Take>) => void;
  onRemoveTake: (trackId: string, laneId: string, takeId: string) => void;
  onUpdateLane: (trackId: string, laneId: string, patch: Partial<TakeLane>) => void;
  onRemoveLane: (trackId: string, laneId: string) => void;
}

interface CompDrag {
  laneId: string;
  takeId: string;
  startBeat: number;
  endBeat: number;
}

function TakeWaveform({ assetId, color }: { assetId: string; color: string }) {
  const points = useMemo(() => {
    const peaks = projectAssets.getPeaks(assetId, 64);
    if (peaks.length < 2) return "";
    const last = peaks.length - 1;
    const top: string[] = [];
    const bottom: string[] = [];
    for (let i = 0; i < peaks.length; i++) {
      top.push(`${(i / last) * 100},${10 - peaks[i] * 9}`);
      const p = peaks[last - i];
      bottom.push(`${100 - (i / last) * 100},${10 + p * 9}`);
    }
    return [...top, ...bottom].join(" ");
  }, [assetId]);
  if (!points) return null;
  return (
    <svg className="cl-take-wave" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points} fill={color} opacity="0.8" stroke="none" />
    </svg>
  );
}

/**
 * Take lanes and comping UI.
 *
 * Each lane stacks its takes on the arrangement timeline. "Comp" turns the lane
 * into a range painter: drag across a take to select that source for the range;
 * the selection is trimmed/split around existing segments. Crossfades between
 * adjacent comp segments are equal-power and configurable per lane.
 */
export const TakeLaneEditor: React.FC<TakeLaneEditorProps> = ({
  track,
  lanes,
  totalBeats,
  bpm,
  recording,
  recordingStatus,
  onRecord,
  onStopRecord,
  onImport,
  onSetActiveTake,
  onCompRange,
  onClearComp,
  onUpdateTake,
  onRemoveTake,
  onUpdateLane,
  onRemoveLane,
}) => {
  const importRef = useRef<HTMLInputElement | null>(null);
  const trackRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const [compLane, setCompLane] = useState<string | null>(null);
  const [drag, setDrag] = useState<CompDrag | null>(null);
  const [lastCommit, setLastCommit] = useState<string>("");

  const beatAt = (laneId: string, clientX: number): number => {
    const el = trackRefs.current.get(laneId);
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const rel = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 0.9999);
    return snapBeat(rel * totalBeats, 0.25);
  };

  const beginComp = (lane: TakeLane, take: Take, clientX: number) => {
    if (compLane !== lane.id) {
      onSetActiveTake(track.id, lane.id, take.id);
      return;
    }
    const initial = clamp(beatAt(lane.id, clientX), take.startBeat, take.endBeat);
    let dragStart = initial;
    let dragEnd = initial;
    setDrag({ laneId: lane.id, takeId: take.id, startBeat: initial, endBeat: initial });
    const move = (event: MouseEvent) => {
      const next = clamp(beatAt(lane.id, event.clientX), take.startBeat, take.endBeat);
      dragStart = Math.min(initial, next);
      dragEnd = Math.max(initial, next);
      setDrag({ laneId: lane.id, takeId: take.id, startBeat: dragStart, endBeat: dragEnd });
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      // Commit outside a state updater: calling another component's setState
      // from inside a React updater is a render-phase side effect and can be
      // dropped, which made drag-to-comp silently no-op.
      if (dragEnd - dragStart > 0.05) {
        onCompRange(track.id, lane.id, take.id, dragStart, dragEnd);
        setLastCommit(`${dragStart.toFixed(2)}–${dragEnd.toFixed(2)} beats`);
      }
      setDrag(null);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <div className="cl-take-panel" data-testid="take-lanes">
      <div className="cl-take-panel-gutter">
        <span className="cl-mini-label">TAKES</span>
        <span className="cl-take-panel-track">{track.name}</span>
      </div>
      <div className="cl-take-panel-main">
        <div className="cl-take-toolbar">
          <button
            className={`cl-btn cl-btn-xs ${recording ? "danger" : ""}`}
            onClick={() => (recording ? onStopRecord() : onRecord(track.id))}
            title={
              recording
                ? "Stop recording and place the take"
                : "Record a take from the microphone/input"
            }
          >
            {recording ? "■ Stop take" : "● Record take"}
          </button>
          <button
            className="cl-btn cl-btn-xs"
            onClick={() => importRef.current?.click()}
            title="Import an audio file as an editable take"
          >
            Import take
          </button>
          <input
            ref={importRef}
            type="file"
            accept="audio/*,.wav,.mp3,.ogg,.flac,.m4a,.webm"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImport(track.id, file);
              e.currentTarget.value = "";
            }}
          />
          {recording && <span className="cl-take-recording">{recordingStatus || "Recording…"}</span>}
          {!recording && lanes.length === 0 && (
            <span className="cl-take-hint">
              Record or import a take to comp between performances.
            </span>
          )}
        </div>

        {lanes.map((lane) => {
          const isComp = compLane === lane.id;
          return (
            <div className="cl-take-lane" key={lane.id} data-lane-id={lane.id}>
              <div className="cl-take-lane-controls">
                <input
                  className="cl-take-lane-name"
                  value={lane.name}
                  aria-label={`Rename take lane ${lane.name}`}
                  onChange={(e) => onUpdateLane(track.id, lane.id, { name: e.target.value })}
                />
                <div className="cl-take-lane-btns">
                  <button
                    className={`cl-icon-mini ${isComp ? "cl-take-comp-active" : ""}`}
                    title="Comp mode: drag across a take to select that range"
                    aria-pressed={isComp}
                    onClick={() => setCompLane(isComp ? null : lane.id)}
                  >
                    ✂
                  </button>
                  <button
                    className={`cl-icon-mini ${lane.muted ? "active" : ""}`}
                    title="Mute this take lane"
                    aria-pressed={Boolean(lane.muted)}
                    onClick={() => onUpdateLane(track.id, lane.id, { muted: !lane.muted })}
                  >
                    M
                  </button>
                  <button
                    className="cl-icon-mini danger"
                    title="Remove lane and its takes"
                    onClick={() => onRemoveLane(track.id, lane.id)}
                  >
                    ×
                  </button>
                </div>
              </div>
              <div
                className="cl-take-lane-track"
                ref={(el) => {
                  trackRefs.current.set(lane.id, el);
                }}
                style={{ background: isComp ? "rgba(56,189,248,0.06)" : undefined }}
              >
                {lane.takes.map((take, index) => {
                  const left = (take.startBeat / totalBeats) * 100;
                  const width = Math.max(0.6, ((take.endBeat - take.startBeat) / totalBeats) * 100);
                  const active = lane.activeTakeId === take.id && lane.comp.length === 0;
                  return (
                    <div
                      key={take.id}
                      className={`cl-take-bar ${active ? "active" : ""}`}
                      style={{
                        left: `${left}%`,
                        width: `${width}%`,
                        top: 3 + index * 21,
                        borderColor: lane.color || track.color,
                        background: `${lane.color || track.color}22`,
                        cursor: isComp ? "crosshair" : "pointer",
                      }}
                      title={`${take.name || take.assetId} · ${take.startBeat.toFixed(
                        2
                      )}–${take.endBeat.toFixed(2)} beats${take.source ? ` · ${take.source}` : ""}\n${
                        isComp ? "Drag to comp this range" : "Click to make active take"
                      }`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        beginComp(lane, take, e.clientX);
                      }}
                    >
                      <TakeWaveform assetId={take.assetId} color={lane.color || track.color} />
                      <span className="cl-take-bar-name">{take.name || take.assetId}</span>
                      <button
                        className="cl-take-bar-del"
                        title="Delete take"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveTake(track.id, lane.id, take.id);
                        }}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}

                {/* Committed comp selection overlay */}
                {lane.comp.map((segment) => {
                  const take = lane.takes.find((entry) => entry.id === segment.takeId);
                  const left = (segment.startBeat / totalBeats) * 100;
                  const width = Math.max(0.4, ((segment.endBeat - segment.startBeat) / totalBeats) * 100);
                  return (
                    <div
                      key={segment.id}
                      className="cl-take-comp-segment"
                      style={{
                        left: `${left}%`,
                        width: `${width}%`,
                        borderColor: lane.color || track.color,
                      }}
                      title={`Comp: ${take?.name || segment.takeId} · ${segment.startBeat.toFixed(
                        2
                      )}–${segment.endBeat.toFixed(2)}${
                        segment.crossfadeSec ? ` · xfade ${Math.round(segment.crossfadeSec * 1000)}ms` : ""
                      }`}
                    />
                  );
                })}

                {/* Drag preview range */}
                {drag && drag.laneId === lane.id && (
                  <div
                    className="cl-take-drag-range"
                    style={{
                      left: `${(drag.startBeat / totalBeats) * 100}%`,
                      width: `${Math.max(0.2, ((drag.endBeat - drag.startBeat) / totalBeats) * 100)}%`,
                    }}
                  />
                )}

                {lane.takes.length === 0 && <span className="cl-take-empty">No takes yet</span>}
              </div>
              <div className="cl-take-lane-foot">
                <span>
                  {lane.comp.length > 0
                    ? `${lane.comp.length} comp segment${lane.comp.length === 1 ? "" : "s"}`
                    : "Active take (no comp)"}
                </span>
                <label className="cl-take-xfade">
                  Xfade
                  <input
                    type="number"
                    min={0}
                    max={500}
                    step={5}
                    value={Math.round((lane.crossfadeSec ?? 0.012) * 1000)}
                    aria-label="Comp crossfade in milliseconds"
                    onChange={(e) =>
                      onUpdateLane(track.id, lane.id, {
                        crossfadeSec: clamp(Number(e.target.value) / 1000, 0, 0.5),
                      })
                    }
                  />
                  ms
                </label>
                {lane.comp.length > 0 && (
                  <button
                    className="cl-btn cl-btn-xs"
                    onClick={() => onClearComp(track.id, lane.id)}
                    title="Play the active take across the whole lane"
                  >
                    Clear comp
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {lanes.length > 0 && (
          <div className="cl-take-panel-help">
            Comp segments are sampled by the same clip scheduler as clips; × crossfades are equal-power.
            {lastCommit ? ` Last comp: ${lastCommit}.` : ""}
          </div>
        )}
      </div>
    </div>
  );
};
