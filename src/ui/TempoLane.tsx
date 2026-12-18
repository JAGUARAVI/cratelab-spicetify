import React, { useCallback, useMemo, useRef, useState } from "react";
import type { TempoCurve, TempoMap, TempoPoint } from "../types";
import {
  MAX_TEMPO_BPM,
  MIN_TEMPO_BPM,
  normalizeTempoMap,
  tempoAtBeat,
  tempoMapRange,
} from "../arrangement/tempoMap";
import { usePlayheadValue } from "./playheadStore";

/**
 * Global tempo map lane (Logic/Cubase/Ableton-style). This is NOT track
 * parameter automation: it drives the whole project clock, metres and MIDI.
 *
 * Controls:
 *  - click the lane to add a point (snapped to the 16th grid),
 *  - drag a point vertically for BPM and horizontally for its beat,
 *  - Ramp/Step toggles the curve that enters the selected point,
 *  - numeric BPM field for precise edits,
 *  - Delete / right-click removes a point; "Fixed tempo" resets the map,
 *  - arrow keys nudge beat (Left/Right) and BPM (Up/Down) when a point is focused.
 *
 * Limitation: audio clips are not time-stretched by tempo changes in this
 * phase. Only beat-based scheduling (sampler events, drums, synth, metronome,
 * swing, MIDI) follows the map.
 */

export interface TempoLaneProps {
  tempoMap: TempoMap;
  bpm: number;
  bars: number;
  beatsPerBar: number;
  /** Optional controlled playhead; otherwise the shared playhead store is used. */
  currentBeat?: number;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onChange: (next: TempoMap) => void;
  onBeginEdit?: () => void;
  onSeekBeat?: (beat: number) => void;
}

const SNAP_BEATS = 0.25;
const LANE_HEIGHT = 64;

function clampBpm(value: number): number {
  if (!Number.isFinite(value)) return 120;
  return Math.max(MIN_TEMPO_BPM, Math.min(MAX_TEMPO_BPM, value));
}

function snapBeat(beat: number): number {
  return Math.round(beat / SNAP_BEATS) * SNAP_BEATS;
}

function bpmToPct(bpm: number): number {
  return Math.max(
    0,
    Math.min(100, ((clampBpm(bpm) - MIN_TEMPO_BPM) / (MAX_TEMPO_BPM - MIN_TEMPO_BPM)) * 100)
  );
}

function bpmFromPct(pct: number): number {
  const raw = MIN_TEMPO_BPM + (Math.max(0, Math.min(100, pct)) / 100) * (MAX_TEMPO_BPM - MIN_TEMPO_BPM);
  return Math.round(clampBpm(raw) * 10) / 10;
}

/** SVG path for the map line (step = hold then jump; linear = ramp). */
function tempoPath(points: TempoPoint[], totalBeats: number): string {
  if (points.length === 0) return "";
  const x = (beat: number) => (totalBeats > 0 ? (beat / totalBeats) * 100 : 0);
  const y = (bpm: number) => 100 - bpmToPct(bpm);
  const parts: string[] = [`M ${x(points[0].beat).toFixed(4)} ${y(points[0].bpm).toFixed(4)}`];
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1];
    const point = points[i];
    if (point.curve === "step") {
      parts.push(`L ${x(point.beat).toFixed(4)} ${y(previous.bpm).toFixed(4)}`);
      parts.push(`L ${x(point.beat).toFixed(4)} ${y(point.bpm).toFixed(4)}`);
    } else {
      parts.push(`L ${x(point.beat).toFixed(4)} ${y(point.bpm).toFixed(4)}`);
    }
  }
  return parts.join(" ");
}

const TempoBpmReadout: React.FC<{
  tempoMap: TempoMap;
  bpm: number;
  currentBeat?: number;
}> = ({ tempoMap, bpm, currentBeat }) => {
  const live = usePlayheadValue(currentBeat);
  const beat = currentBeat ?? live.beat;
  const value = tempoAtBeat(tempoMap, beat, bpm);
  return (
    <span
      className="cl-tempo-current"
      aria-label={`Current tempo ${value.toFixed(1)} beats per minute`}
      title="Tempo at the playhead"
    >
      {value.toFixed(1)} BPM
    </span>
  );
};

export const TempoLane: React.FC<TempoLaneProps> = ({
  tempoMap,
  bpm,
  bars,
  beatsPerBar,
  currentBeat,
  collapsed,
  onToggleCollapsed,
  onChange,
  onBeginEdit,
  onSeekBeat,
}) => {
  const totalBeats = Math.max(1, bars * beatsPerBar);
  const laneRef = useRef<HTMLDivElement | null>(null);
  const numberEditStartedRef = useRef(false);
  const [selectedBeat, setSelectedBeat] = useState<number>(0);
  const [dragging, setDragging] = useState(false);
  const dragStateRef = useRef<{
    index: number;
    startBeat: number;
    startBpm: number;
    began: boolean;
    rect: DOMRect;
    points: TempoPoint[];
  } | null>(null);

  const points = useMemo(
    () => normalizeTempoMap(tempoMap, bpm, totalBeats),
    [tempoMap, bpm, totalBeats]
  );
  const range = useMemo(() => tempoMapRange(points, bpm), [points, bpm]);
  const selectedIndex = Math.max(
    0,
    points.findIndex((point) => Math.abs(point.beat - selectedBeat) < 1e-6)
  );
  const selectedPoint = points[selectedIndex] || points[0];

  const beatFromClientX = useCallback(
    (clientX: number, rect: DOMRect): number => {
      const ratio = Math.max(0, Math.min(0.999999, (clientX - rect.left) / Math.max(1, rect.width)));
      return Math.max(0, Math.min(totalBeats, snapBeat(ratio * totalBeats)));
    },
    [totalBeats]
  );

  const bpmFromClientY = useCallback((clientY: number, rect: DOMRect): number => {
    const ratio = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    return Math.max(MIN_TEMPO_BPM, Math.min(MAX_TEMPO_BPM, bpmFromPct(ratio * 100)));
  }, []);

  const addPointAt = useCallback(
    (beat: number, bpmValue: number) => {
      const snapped = Math.max(0, Math.min(totalBeats, snapBeat(beat)));
      onBeginEdit?.();
      const existing = points.findIndex((point) => Math.abs(point.beat - snapped) < 1e-6);
      const next = points.map((point) => ({ ...point }));
      if (snapped <= 1e-6) {
        next[0] = { beat: 0, bpm: clampBpm(bpmValue), curve: "step" };
      } else if (existing >= 0) {
        next[existing] = { ...next[existing], bpm: clampBpm(bpmValue) };
      } else {
        next.push({
          beat: snapped,
          bpm: clampBpm(bpmValue),
          curve: snapped > 0 ? "linear" : "step",
        });
      }
      next.sort((a, b) => a.beat - b.beat);
      setSelectedBeat(snapped);
      onChange(normalizeTempoMap(next, bpm, totalBeats));
    },
    [points, bpm, totalBeats, onBeginEdit, onChange]
  );

  const onLaneMouseDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      if ((event.target as HTMLElement).closest(".cl-tempo-point")) return;
      const rect = laneRef.current?.getBoundingClientRect();
      if (!rect) return;
      const beat = beatFromClientX(event.clientX, rect);
      const value = bpmFromClientY(event.clientY, rect);
      onSeekBeat?.(Math.min(totalBeats - 0.25, beat));
      addPointAt(beat, value);
    },
    [beatFromClientX, bpmFromClientY, totalBeats, onSeekBeat, addPointAt]
  );

  const startPointDrag = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>, index: number) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = laneRef.current?.getBoundingClientRect();
      if (!rect) return;
      const point = points[index];
      if (!point) return;
      setSelectedBeat(point.beat);
      (event.currentTarget as HTMLButtonElement).focus();
      dragStateRef.current = {
        index,
        startBeat: point.beat,
        startBpm: point.bpm,
        began: false,
        rect,
        points: points.map((entry) => ({ ...entry })),
      };
      setDragging(true);
      const onMove = (moveEvent: PointerEvent) => {
        const state = dragStateRef.current;
        if (!state) return;
        if (!state.began) {
          state.began = true;
          onBeginEdit?.();
        }
        const next = state.points.map((entry) => ({ ...entry }));
        const beat = index === 0 ? 0 : beatFromClientX(moveEvent.clientX, state.rect);
        const value = bpmFromClientY(moveEvent.clientY, state.rect);
        next[index] = { ...next[index], beat, bpm: value };
        // Keep strict ordering: clamp between the neighbours.
        if (index > 0) {
          const previousBeat = next[index - 1].beat;
          const nextBeat = index + 1 < next.length ? next[index + 1].beat : totalBeats;
          next[index].beat = Math.max(previousBeat + SNAP_BEATS, Math.min(nextBeat - SNAP_BEATS, beat));
        }
        next.sort((a, b) => a.beat - b.beat);
        setSelectedBeat(next[index].beat);
        onChange(normalizeTempoMap(next, bpm, totalBeats));
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        dragStateRef.current = null;
        setDragging(false);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [points, bpm, totalBeats, beatFromClientX, bpmFromClientY, onBeginEdit, onChange]
  );

  const updateSelected = useCallback(
    (patch: Partial<TempoPoint>, pushUndo = false) => {
      if (pushUndo) onBeginEdit?.();
      const next = points.map((point, index) =>
        index === selectedIndex ? { ...point, ...patch } : { ...point }
      );
      next.sort((a, b) => a.beat - b.beat);
      onChange(normalizeTempoMap(next, bpm, totalBeats));
    },
    [points, selectedIndex, bpm, totalBeats, onBeginEdit, onChange]
  );

  const deleteSelected = useCallback(() => {
    if (points.length <= 1) {
      onBeginEdit?.();
      onChange(normalizeTempoMap([], bpm, totalBeats));
      setSelectedBeat(0);
      return;
    }
    onBeginEdit?.();
    const next = points.filter((_, index) => index !== selectedIndex);
    const normalized = normalizeTempoMap(next, bpm, totalBeats);
    setSelectedBeat(normalized[Math.max(0, selectedIndex - 1)]?.beat ?? 0);
    onChange(normalized);
  }, [points, selectedIndex, bpm, totalBeats, onBeginEdit, onChange]);

  const resetFixed = useCallback(() => {
    onBeginEdit?.();
    onChange(normalizeTempoMap([], bpm, totalBeats));
    setSelectedBeat(0);
  }, [bpm, totalBeats, onBeginEdit, onChange]);

  const onPointKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
      const point = points[index];
      if (!point) return;
      const coarse = event.shiftKey;
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        deleteSelected();
        return;
      }
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (index === 0) return;
        event.preventDefault();
        const step = coarse ? 1 : SNAP_BEATS;
        const previousBeat = points[index - 1]?.beat ?? 0;
        const nextBeat = points[index + 1]?.beat ?? totalBeats;
        const beat = Math.max(
          previousBeat + SNAP_BEATS,
          Math.min(nextBeat - SNAP_BEATS, point.beat + (event.key === "ArrowRight" ? step : -step))
        );
        setSelectedBeat(beat);
        updateSelected({ beat }, true);
        return;
      }
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        const step = coarse ? 5 : 1;
        const value = clampBpm(point.bpm + (event.key === "ArrowUp" ? step : -step));
        updateSelected({ bpm: value }, true);
        return;
      }
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        setSelectedBeat(point.beat);
      }
    },
    [points, totalBeats, deleteSelected, updateSelected]
  );

  const selectedCurve: TempoCurve = selectedPoint?.curve === "step" ? "step" : "linear";
  const ariaLabel = collapsed
    ? "Expand global tempo map"
    : "Collapse global tempo map";
  const gridBpm = [60, 120, 180, 240];

  return (
    <section className="cl-tempo" aria-label="Global tempo map">
      <div className="cl-tempo-head">
        <button
          type="button"
          className={`cl-tempo-collapse ${collapsed ? "is-collapsed" : ""}`}
          aria-expanded={!collapsed}
          aria-controls={!collapsed ? "cl-tempo-lane" : undefined}
          aria-label={ariaLabel}
          title={ariaLabel}
          onClick={onToggleCollapsed}
        >
          <span aria-hidden="true">{collapsed ? "▸" : "▾"}</span>
          <span className="cl-mini-label">TEMPO</span>
        </button>
        <TempoBpmReadout tempoMap={points} bpm={bpm} currentBeat={currentBeat} />
        <span
          className="cl-tempo-range"
          title={`Map range ${range.min.toFixed(1)}–${range.max.toFixed(1)} BPM · supported ${MIN_TEMPO_BPM}–${MAX_TEMPO_BPM} BPM`}
        >
          {range.min.toFixed(0)}–{range.max.toFixed(0)} BPM · {points.length} pt
          {points.length === 1 ? "" : "s"}
        </span>
        <span className="cl-tempo-fixed-hint">
          {points.length <= 1 ? "Fixed tempo" : "Variable tempo"} · global, not track automation
        </span>
      </div>

      {!collapsed && (
        <>
          <div
            id="cl-tempo-lane"
            ref={laneRef}
            className={`cl-tempo-lane ${dragging ? "is-dragging" : ""}`}
            style={{ height: LANE_HEIGHT }}
            role="application"
            aria-label="Tempo map lane. Click to add a tempo point; drag points for BPM and beat."
            onMouseDown={onLaneMouseDown}
            onDoubleClick={(event) => {
              if ((event.target as HTMLElement).closest(".cl-tempo-point")) return;
              const rect = laneRef.current?.getBoundingClientRect();
              if (!rect) return;
              const beat = beatFromClientX(event.clientX, rect);
              onSeekBeat?.(Math.min(totalBeats - 0.25, beat));
            }}
          >
            <div className="cl-tempo-grid" aria-hidden="true">
              {gridBpm.map((value) => (
                <span
                  key={value}
                  className="cl-tempo-grid-line"
                  style={{ bottom: `${bpmToPct(value)}%` }}
                >
                  <span>{value}</span>
                </span>
              ))}
              {Array.from({ length: bars }, (_, bar) => (
                <span
                  key={`bar-${bar}`}
                  className={`cl-tempo-bar-line ${bar % 4 === 0 ? "is-major" : ""}`}
                  style={{ left: `${(bar / bars) * 100}%` }}
                />
              ))}
            </div>
            <svg
              className="cl-tempo-curve"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              aria-hidden="true"
              focusable="false"
            >
              <path d={tempoPath(points, totalBeats)} vectorEffect="non-scaling-stroke" />
            </svg>
            {points.map((point, index) => (
              <button
                type="button"
                key={`${index}-${point.beat}`}
                className={`cl-tempo-point ${index === selectedIndex ? "is-selected" : ""} ${
                  point.curve === "step" ? "is-step" : "is-ramp"
                }`}
                style={{
                  left: `${(point.beat / totalBeats) * 100}%`,
                  bottom: `${bpmToPct(point.bpm)}%`,
                }}
                aria-label={`Tempo point ${index + 1}: ${point.bpm.toFixed(1)} BPM at beat ${point.beat.toFixed(2)}, ${
                  point.curve === "step" ? "step" : "ramp"
                }. Arrow keys move beat, up/down change BPM.`}
                aria-pressed={index === selectedIndex}
                title={`${point.bpm.toFixed(1)} BPM · beat ${point.beat.toFixed(2)} · ${
                  point.curve === "step" ? "Step (jump)" : "Ramp (linear)"
                }`}
                data-beat={point.beat}
                data-bpm={point.bpm}
                onPointerDown={(event) => startPointDrag(event, index)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setSelectedBeat(point.beat);
                  deleteSelected();
                }}
                onKeyDown={(event) => onPointKeyDown(event, index)}
                onFocus={() => setSelectedBeat(point.beat)}
              >
                <span aria-hidden="true">{point.bpm.toFixed(0)}</span>
              </button>
            ))}
          </div>

          <div className="cl-tempo-controls">
            <span className="cl-strip-label">Selected</span>
            <span className="cl-tempo-selected-info">
              beat {selectedPoint?.beat.toFixed(2)} · {selectedPoint?.bpm.toFixed(1)} BPM
            </span>
            <label className="cl-tempo-field">
              <span>BPM</span>
              <input
                type="number"
                className="cl-tempo-number"
                min={MIN_TEMPO_BPM}
                max={MAX_TEMPO_BPM}
                step={0.1}
                value={selectedPoint ? Number(selectedPoint.bpm.toFixed(1)) : bpm}
                aria-label="Selected tempo point BPM"
                onFocus={() => {
                  numberEditStartedRef.current = false;
                }}
                onChange={(event) => {
                  const value = Number(event.target.value);
                  if (!Number.isFinite(value)) return;
                  if (!numberEditStartedRef.current) {
                    numberEditStartedRef.current = true;
                    onBeginEdit?.();
                  }
                  updateSelected({ bpm: clampBpm(value) });
                }}
              />
            </label>
            <button
              type="button"
              className="cl-chip"
              aria-pressed={selectedCurve === "linear"}
              title="Ramp: BPM interpolates linearly from the previous point"
              onClick={() => updateSelected({ curve: "linear" }, true)}
            >
              Ramp
            </button>
            <button
              type="button"
              className="cl-chip"
              aria-pressed={selectedCurve === "step"}
              title="Step: BPM holds until this point, then jumps"
              onClick={() => updateSelected({ curve: "step" }, true)}
            >
              Step
            </button>
            <button
              type="button"
              className="cl-btn cl-btn-xs"
              onClick={deleteSelected}
              title="Delete the selected tempo point"
            >
              Delete point
            </button>
            <button
              type="button"
              className="cl-btn cl-btn-xs"
              onClick={resetFixed}
              title={`Reset to a single fixed tempo at ${bpm} BPM`}
            >
              Fixed tempo
            </button>
            <span className="cl-tempo-note">
              Audio clips are not auto-warped; beat-based events follow the map.
            </span>
          </div>
        </>
      )}
    </section>
  );
};

export default TempoLane;
