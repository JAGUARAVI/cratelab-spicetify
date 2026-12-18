import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AutomationLane,
  DawTrack,
  PatternClip,
  TrackPattern,
} from "../../types";
import { clampPatternBeats, MIN_PATTERN_BEATS, patternLengthBeats } from "../../patterns/model";
import { AutomationLanes } from "../AutomationLanes";
import { EditableNumber } from "../EditableNumber";

/**
 * Pattern clip editor: arrangement occurrences for the selected track plus the
 * pattern/clip automation editors. Pure props; the shell owns persistence.
 */

interface PatternClipEditorProps {
  track: DawTrack | null;
  patterns: TrackPattern[];
  selectedPatternId: string | null;
  /** Current transport/playhead beat (pattern-local snapping uses song beats). */
  currentBeat: number;
  bars: number;
  beatsPerBar: number;
  onSelectPattern: (patternId: string) => void;
  onAddClip: (trackId: string, patternId: string, startBeat: number) => void;
  onUpdateClip: (trackId: string, clipId: string, patch: Partial<PatternClip>) => void;
  onRemoveClip: (trackId: string, clipId: string) => void;
  onSetClipAutomation: (
    trackId: string,
    clipId: string,
    lanes: AutomationLane[] | null
  ) => void;
  onUpdatePatternAutomation: (
    trackId: string,
    patternId: string,
    lanes: AutomationLane[]
  ) => void;
  onBeginEdit?: () => void;
}

function snap(beat: number, grid = 0.25): number {
  return Math.max(0, Math.round(beat / grid) * grid);
}

export const PatternClipEditor: React.FC<PatternClipEditorProps> = ({
  track,
  patterns,
  selectedPatternId,
  currentBeat,
  bars,
  beatsPerBar,
  onSelectPattern,
  onAddClip,
  onUpdateClip,
  onRemoveClip,
  onSetClipAutomation,
  onUpdatePatternAutomation,
  onBeginEdit,
}) => {
  const totalBeats = Math.max(1, bars * Math.max(1, beatsPerBar));
  const clips = track?.patternClips || [];
  const selectedPattern =
    patterns.find((pattern) => pattern.id === selectedPatternId) ||
    patterns[0] ||
    null;
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [automationOpen, setAutomationOpen] = useState(true);
  const [clipAutomationOpen, setClipAutomationOpen] = useState(false);
  const dragRef = useRef<(() => void) | null>(null);
  const knownClipIdsRef = useRef<string[]>([]);

  useEffect(() => {
    const ids = clips.map((clip) => clip.id);
    const added = ids.find((id) => !knownClipIdsRef.current.includes(id));
    knownClipIdsRef.current = ids;
    if (added) {
      setSelectedClipId(added);
      return;
    }
    if (selectedClipId && !ids.includes(selectedClipId)) {
      setSelectedClipId(ids[0] || null);
    }
  }, [clips, selectedClipId]);
  useEffect(() => {
    setSelectedClipId(null);
    setClipAutomationOpen(false);
    knownClipIdsRef.current = [];
  }, [track?.id]);

  useEffect(() => {
    return () => {
      dragRef.current?.();
      dragRef.current = null;
    };
  }, []);

  const selectedClip = selectedClipId
    ? clips.find((clip) => clip.id === selectedClipId) || null
    : null;
  const selectedClipPattern = selectedClip
    ? patterns.find((pattern) => pattern.id === selectedClip.patternId) || null
    : null;

  const laneRef = useRef<HTMLDivElement | null>(null);
  const beatAtClientX = (clientX: number): number => {
    const el = laneRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(0.9999, (clientX - rect.left) / Math.max(1, rect.width)));
    return snap(ratio * totalBeats);
  };

  const beginDrag = (
    e: React.MouseEvent,
    clip: PatternClip,
    mode: "move" | "resize"
  ) => {
    if (!track) return;
    e.preventDefault();
    e.stopPropagation();
    onBeginEdit?.();
    const startX = e.clientX;
    const originalStart = clip.startBeat;
    const originalEnd = clip.endBeat;
    const onMove = (ev: MouseEvent) => {
      const beat = beatAtClientX(ev.clientX);
      const startDelta = beat - beatAtClientX(startX);
      if (mode === "move") {
        const length = originalEnd - originalStart;
        const startBeat = Math.max(0, Math.min(totalBeats - length, originalStart + startDelta));
        onUpdateClip(track.id, clip.id, { startBeat, endBeat: startBeat + length });
      } else {
        const endBeat = Math.max(originalStart + MIN_PATTERN_BEATS, Math.min(totalBeats, originalEnd + startDelta));
        onUpdateClip(track.id, clip.id, { endBeat });
      }
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      dragRef.current = null;
    };
    dragRef.current = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const addAtPlayhead = () => {
    if (!track || !selectedPattern) return;
    onBeginEdit?.();
    const startBeat = snap(currentBeat);
    const length = patternLengthBeats(selectedPattern);
    onAddClip(track.id, selectedPattern.id, Math.min(startBeat, Math.max(0, totalBeats - MIN_PATTERN_BEATS)));
    void length;
  };

  const automationTrack = useMemo(
    () => (track ? [{ ...track, patterns: undefined, patternClips: undefined }] : []),
    [track]
  );
  const patternAutomation = selectedPattern?.automation || [];
  const patternBars = selectedPattern
    ? Math.max(0.25, patternLengthBeats(selectedPattern) / Math.max(1, beatsPerBar))
    : 1;

  return (
    <section className="cl-pattern-clips" aria-label="Pattern clip editor">
      <header className="cl-pattern-clips-head">
        <div>
          <h4>Pattern Clips</h4>
          <p className="cl-pattern-clips-sub">
            {track
              ? `${clips.length} clip${clips.length === 1 ? "" : "s"} on ${track.name}`
              : "No track selected"}
          </p>
        </div>
        <div className="cl-pattern-clips-actions">
          <label className="cl-pattern-pattern-picker">
            <span>Pattern</span>
            <select
              value={selectedPattern?.id || ""}
              onChange={(e) => onSelectPattern(e.target.value)}
              data-testid="clip-pattern-select"
            >
              {patterns.map((pattern) => (
                <option key={pattern.id} value={pattern.id}>
                  {pattern.name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="cl-btn cl-btn-xs"
            onClick={addAtPlayhead}
            disabled={!track || !selectedPattern}
            data-testid="pattern-add-clip"
          >
            + Clip at playhead
          </button>
        </div>
      </header>

      <div
        className="cl-pattern-timeline"
        ref={laneRef}
        data-testid="pattern-clip-timeline"
        onDoubleClick={(e) => {
          if (!track || !selectedPattern) return;
          if ((e.target as HTMLElement).closest(".cl-pattern-block")) return;
          onBeginEdit?.();
          const beat = beatAtClientX(e.clientX);
          onAddClip(track.id, selectedPattern.id, Math.min(beat, Math.max(0, totalBeats - MIN_PATTERN_BEATS)));
        }}
      >
        <div className="cl-pattern-timeline-bars" aria-hidden>
          {Array.from({ length: Math.max(1, Math.ceil(bars)) }, (_, index) => (
            <span key={index} style={{ left: `${(index / Math.max(1, bars)) * 100}%` }}>
              {index + 1}
            </span>
          ))}
        </div>
        <div className="cl-pattern-timeline-lane">
          {Array.from({ length: Math.max(1, Math.ceil(bars)) }, (_, index) => (
            <i
              key={index}
              className="cl-pattern-gridline"
              style={{ left: `${(index / Math.max(1, bars)) * 100}%` }}
            />
          ))}
          {clips.map((clip) => {
            const pattern = patterns.find((entry) => entry.id === clip.patternId);
            const left = (clip.startBeat / totalBeats) * 100;
            const width = ((clip.endBeat - clip.startBeat) / totalBeats) * 100;
            return (
              <div
                role="button"
                tabIndex={0}
                key={clip.id}
                className={`cl-pattern-block ${selectedClipId === clip.id ? "selected" : ""} ${
                  clip.muted ? "muted" : ""
                }`}
                style={{
                  left: `${left}%`,
                  width: `${Math.max(0.5, width)}%`,
                  background: clip.color || pattern?.color || "#38bdf8",
                }}
                onMouseDown={(e) => beginDrag(e, clip, "move")}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedClipId(clip.id);
                  if (clip.patternId !== selectedPattern?.id) onSelectPattern(clip.patternId);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setSelectedClipId(clip.id);
                  }
                }}
                title={`${clip.name || pattern?.name || "Pattern"} · beats ${clip.startBeat}–${
                  clip.endBeat
                }`}
                data-testid="pattern-clip-block"
              >
                <span className="cl-pattern-block-label">
                  {clip.name || pattern?.name || "Pattern"}
                </span>
                <span className="cl-pattern-block-meta">
                  {clip.loop ? "loop" : "once"}
                  {clip.transposeSemitones ? ` · ${clip.transposeSemitones > 0 ? "+" : ""}${clip.transposeSemitones}st` : ""}
                  {clip.gain !== 1 ? ` · ${Math.round(clip.gain * 100)}%` : ""}
                </span>
                <span
                  className="cl-pattern-block-resize"
                  onMouseDown={(e) => beginDrag(e, clip, "resize")}
                  aria-hidden
                />
              </div>
            );
          })}
          {clips.length === 0 && (
            <div className="cl-pattern-timeline-empty">
              Double-click to place “{selectedPattern?.name || "the selected pattern"}”.
            </div>
          )}
        </div>
        <div
          className="cl-pattern-playhead"
          style={{ left: `${Math.max(0, Math.min(100, (currentBeat / totalBeats) * 100))}%` }}
          aria-hidden
        />
      </div>

      {selectedClip && (
        <div className="cl-pattern-clip-inspector" data-testid="pattern-clip-inspector">
          <div className="cl-pattern-inspector-head">
            <strong>{selectedClip.name || selectedClipPattern?.name || "Clip"}</strong>
            <div className="cl-pattern-inspector-actions">
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() => {
                  onBeginEdit?.();
                  onUpdateClip(track!.id, selectedClip.id, { muted: !selectedClip.muted });
                }}
              >
                {selectedClip.muted ? "Unmute" : "Mute"}
              </button>
              <button
                type="button"
                className="cl-btn cl-btn-xs cl-btn-danger"
                onClick={() => {
                  onBeginEdit?.();
                  onRemoveClip(track!.id, selectedClip.id);
                  setSelectedClipId(null);
                }}
              >
                Delete clip
              </button>
            </div>
          </div>
          <div className="cl-pattern-inspector-grid">
            <label>
              <span>Start</span>
              <EditableNumber
                value={selectedClip.startBeat}
                min={0}
                max={Math.max(0, totalBeats - MIN_PATTERN_BEATS)}
                step={0.25}
                ariaLabel="Clip start beat"
                suffix="b"
                onBeginEdit={onBeginEdit}
                onChange={(value) =>
                  onUpdateClip(track!.id, selectedClip.id, {
                    startBeat: value,
                    endBeat: Math.max(value + MIN_PATTERN_BEATS, selectedClip.endBeat),
                  })
                }
              />
            </label>
            <label>
              <span>End</span>
              <EditableNumber
                value={selectedClip.endBeat}
                min={selectedClip.startBeat + MIN_PATTERN_BEATS}
                max={totalBeats}
                step={0.25}
                ariaLabel="Clip end beat"
                suffix="b"
                onBeginEdit={onBeginEdit}
                onChange={(value) => onUpdateClip(track!.id, selectedClip.id, { endBeat: value })}
              />
            </label>
            <label>
              <span>Gain</span>
              <EditableNumber
                value={selectedClip.gain}
                min={0}
                max={2}
                step={0.01}
                ariaLabel="Clip gain"
                format={(value) => `${Math.round(value * 100)}%`}
                onBeginEdit={onBeginEdit}
                onChange={(value) => onUpdateClip(track!.id, selectedClip.id, { gain: value })}
              />
            </label>
            <label>
              <span>Velocity</span>
              <EditableNumber
                value={selectedClip.velocityScale}
                min={0}
                max={2}
                step={0.01}
                ariaLabel="Clip velocity scale"
                format={(value) => `${Math.round(value * 100)}%`}
                onBeginEdit={onBeginEdit}
                onChange={(value) =>
                  onUpdateClip(track!.id, selectedClip.id, { velocityScale: value })
                }
              />
            </label>
            <label>
              <span>Transpose</span>
              <EditableNumber
                value={selectedClip.transposeSemitones}
                min={-48}
                max={48}
                step={1}
                ariaLabel="Clip transpose semitones"
                suffix="st"
                onBeginEdit={onBeginEdit}
                onChange={(value) =>
                  onUpdateClip(track!.id, selectedClip.id, { transposeSemitones: value })
                }
              />
            </label>
            <label className="cl-pattern-toggle">
              <input
                type="checkbox"
                checked={selectedClip.loop}
                onChange={(e) => {
                  onBeginEdit?.();
                  onUpdateClip(track!.id, selectedClip.id, { loop: e.target.checked });
                }}
              />
              <span>Loop pattern</span>
            </label>
            <label className="cl-pattern-toggle">
              <input
                type="checkbox"
                checked={Boolean(selectedClip.automation)}
                onChange={(e) => {
                  onBeginEdit?.();
                  if (e.target.checked) {
                    const source = selectedClipPattern?.automation || [];
                    onSetClipAutomation(
                      track!.id,
                      selectedClip.id,
                      source.map((lane) => ({
                        ...lane,
                        points: lane.points.map((point) => ({ ...point })),
                      }))
                    );
                    setClipAutomationOpen(true);
                  } else {
                    onSetClipAutomation(track!.id, selectedClip.id, null);
                    setClipAutomationOpen(false);
                  }
                }}
              />
              <span>Clip automation override</span>
            </label>
          </div>
          {selectedClip.automation && (
            <div className="cl-pattern-clip-automation">
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() => setClipAutomationOpen((open) => !open)}
                aria-expanded={clipAutomationOpen}
              >
                {clipAutomationOpen ? "Hide clip automation" : "Edit clip automation"}
              </button>
              {clipAutomationOpen && track && (
                <AutomationLanes
                  tracks={automationTrack}
                  lanes={selectedClip.automation}
                  bars={Math.max(
                    0.25,
                    (selectedClip.endBeat - selectedClip.startBeat) /
                      Math.max(1, beatsPerBar)
                  )}
                  beatsPerBar={Math.max(1, beatsPerBar)}
                  onChange={(lanes) => onSetClipAutomation(track.id, selectedClip.id, lanes)}
                  onBeginEdit={onBeginEdit}
                  onSeekBeat={() => {}}
                />
              )}
            </div>
          )}
        </div>
      )}

      <div className="cl-pattern-automation">
        <button
          type="button"
          className="cl-btn cl-btn-xs"
          onClick={() => setAutomationOpen((open) => !open)}
          aria-expanded={automationOpen}
          disabled={!selectedPattern}
          data-testid="pattern-automation-toggle"
        >
          {automationOpen ? "Hide pattern automation" : "Edit pattern automation"}
        </button>
        {automationOpen && selectedPattern && track && (
          <>
            <p className="cl-pattern-auto-hint">
              Pattern automation overrides the track&apos;s arrangement automation while this
              pattern plays. Time is pattern-local ({patternLengthBeats(selectedPattern)} beats).
            </p>
            <AutomationLanes
              tracks={automationTrack}
              lanes={patternAutomation}
              bars={patternBars}
              beatsPerBar={Math.max(1, beatsPerBar)}
              onChange={(lanes) =>
                onUpdatePatternAutomation(track.id, selectedPattern.id, lanes)
              }
              onBeginEdit={onBeginEdit}
              onSeekBeat={() => {}}
            />
          </>
        )}
      </div>
    </section>
  );
};
