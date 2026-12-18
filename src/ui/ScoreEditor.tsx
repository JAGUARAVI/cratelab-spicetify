import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Score } from "../notation/scoreModel";
import {
  addScoreNote,
  quantizeScorePart,
  removeScoreNote,
  renameScorePart,
  transposeScorePart,
  updateScoreNote,
} from "../notation/scoreEdit";
import {
  ScoreLayout,
  beatLabel,
  layoutScore,
  pitchFromStaffStep,
  staffStepFromY,
} from "../notation/scoreLayout";
import { scoreToSvg } from "../notation/scoreSvg";
import { beatInBar, beatsPerBar } from "../arrangement/meter";
import { spellPitch } from "../notation/scoreModel";
import { usePlayhead } from "./playheadStore";

/**
 * Interactive notation view/editor. The score is rendered as deterministic SVG
 * (the exact export geometry) and an absolutely-positioned overlay turns each
 * note into a hit target. Clicking empty staff adds a note at the snapped beat
 * and staff pitch; the inspector edits pitch/duration/velocity/voice.
 */

export interface ScoreEditorProps {
  score: Score;
  currentBeat: number;
  isPlaying: boolean;
  /** Dirty draft (edits not yet applied to the arrangement). */
  dirty: boolean;
  onChangeScore: (score: Score) => void;
  onBeginEdit?: () => void;
  onSeekBeat: (beat: number) => void;
  onApplyToArrangement: () => void;
  onRefreshFromArrangement: () => void;
  onExport: (format: "musicxml" | "midi" | "svg") => void;
  onPrint: () => void;
  statusMessage?: string;
}

const DURATION_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 4, label: "Whole" },
  { value: 3, label: "Dotted half" },
  { value: 2, label: "Half" },
  { value: 1.5, label: "Dotted quarter" },
  { value: 1, label: "Quarter" },
  { value: 0.75, label: "Dotted eighth" },
  { value: 0.5, label: "Eighth" },
  { value: 0.25, label: "16th" },
  { value: 0.125, label: "32nd" },
];

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

function midiLabel(pitch: number): string {
  return `${NOTE_NAMES[((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12) - 1}`;
}

function nearestDuration(value: number): number {
  let best = DURATION_OPTIONS[0];
  let delta = Infinity;
  for (const option of DURATION_OPTIONS) {
    const d = Math.abs(option.value - value);
    if (d < delta) {
      delta = d;
      best = option;
    }
  }
  return best.value;
}

export const ScoreEditor: React.FC<ScoreEditorProps> = ({
  score,
  currentBeat,
  isPlaying,
  dirty,
  onChangeScore,
  onBeginEdit,
  onSeekBeat,
  onApplyToArrangement,
  onRefreshFromArrangement,
  onExport,
  onPrint,
  statusMessage,
}) => {
  const [measuresPerSystem, setMeasuresPerSystem] = useState(4);
  const [selectedPartId, setSelectedPartId] = useState<string>(score.parts[0]?.id || "");
  const livePlayhead = usePlayhead();
  const playheadBeat = isPlaying || livePlayhead.beat !== 0 ? livePlayhead.beat : currentBeat;
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [gridBeats, setGridBeats] = useState(0.25);
  const [zoom, setZoom] = useState(1);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pageWidth = 1100;

  const layout: ScoreLayout = useMemo(
    () => layoutScore(score, { measuresPerSystem, pageWidth }),
    [score, measuresPerSystem]
  );
  const svg = useMemo(() => scoreToSvg(score, { layout }), [score, layout]);

  useEffect(() => {
    if (!score.parts.some((part) => part.id === selectedPartId)) {
      setSelectedPartId(score.parts[0]?.id || "");
      setSelectedNoteId(null);
    }
  }, [score.parts, selectedPartId]);

  const selectedPart = score.parts.find((part) => part.id === selectedPartId) || score.parts[0] || null;
  const selectedNote =
    selectedPart?.notes.find((note) => note.id === selectedNoteId) || null;

  const selectPart = useCallback((partId: string) => {
    setSelectedPartId(partId);
    setSelectedNoteId(null);
  }, []);

  const handleStageClick = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!stageRef.current || score.parts.length === 0) return;
      const rect = stageRef.current.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const x = ((event.clientX - rect.left) / rect.width) * layout.width;
      const y = ((event.clientY - rect.top) / rect.height) * layout.height;
      const system = layout.systems.find((entry) => y >= entry.y && y <= entry.y + entry.height);
      if (!system) return;
      const part = system.parts
        .slice()
        .sort(
          (a, b) =>
            Math.abs((a.staffTop + a.staffBottom) / 2 - y) -
            Math.abs((b.staffTop + b.staffBottom) / 2 - y)
        )[0];
      if (!part) return;
      const measure = system.measures.find((entry) => x >= entry.x && x <= entry.x + entry.width);
      if (!measure) return;
      const usable = Math.max(8, measure.width - 20);
      const ratio = Math.max(0, Math.min(1, (x - measure.x - 10) / usable));
      const rawBeat = measure.startBeat + ratio * measure.beats;
      const beat = Math.max(0, Math.round(rawBeat / gridBeats) * gridBeats);
      const staffStep = staffStepFromY(part.staffBottom, y);
      const pitch = pitchFromStaffStep(staffStep, part.part.clef);
      onBeginEdit?.();
      const result = addScoreNote(score, part.part.id, {
        beat,
        pitch,
        durationBeats: nearestDuration(gridBeats),
        velocity: 100,
      });
      if (!result.note) return;
      onChangeScore(result.score);
      setSelectedPartId(part.part.id);
      setSelectedNoteId(result.note.id);
      onSeekBeat(beat);
    },
    [gridBeats, layout, onBeginEdit, onChangeScore, onSeekBeat, score]
  );

  const patchSelected = useCallback(
    (patch: Partial<{ pitch: number; beat: number; durationBeats: number; velocity: number; voice: number }>) => {
      if (!selectedPart || !selectedNote) return;
      onBeginEdit?.();
      onChangeScore(updateScoreNote(score, selectedPart.id, selectedNote.id, patch));
    },
    [onBeginEdit, onChangeScore, score, selectedNote, selectedPart]
  );

  const deleteSelected = useCallback(() => {
    if (!selectedPart || !selectedNote) return;
    onBeginEdit?.();
    onChangeScore(removeScoreNote(score, selectedPart.id, selectedNote.id));
    setSelectedNoteId(null);
  }, [onBeginEdit, onChangeScore, score, selectedNote, selectedPart]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (!selectedNote) return;
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        deleteSelected();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        patchSelected({ pitch: selectedNote.pitch + (event.shiftKey ? 12 : 1) });
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        patchSelected({ pitch: selectedNote.pitch - (event.shiftKey ? 12 : 1) });
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        patchSelected({ beat: selectedNote.beat + gridBeats });
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        patchSelected({ beat: Math.max(0, selectedNote.beat - gridBeats) });
      }
    },
    [deleteSelected, gridBeats, patchSelected, selectedNote]
  );

  const perBar = beatsPerBar(score.timeSignature);
  const activePart = selectedPart;

  return (
    <div className="cl-score-panel">
      <div className="cl-score-toolbar" role="toolbar" aria-label="Score tools">
        <div className="cl-pr-group">
          <span className="cl-strip-label">Part</span>
          <select
            className="cl-select cl-select-xs"
            value={selectedPartId}
            onChange={(event) => selectPart(event.target.value)}
            aria-label="Score part"
          >
            {score.parts.length === 0 && <option value="">No parts</option>}
            {score.parts.map((part) => (
              <option key={part.id} value={part.id}>
                {part.name}
              </option>
            ))}
          </select>
          <span className="cl-strip-label">Bars/system</span>
          <select
            className="cl-select cl-select-xs"
            value={measuresPerSystem}
            onChange={(event) => setMeasuresPerSystem(Number(event.target.value))}
            aria-label="Measures per system"
          >
            {[2, 3, 4, 6, 8].map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          <span className="cl-strip-label">Grid</span>
          <select
            className="cl-select cl-select-xs"
            value={gridBeats}
            onChange={(event) => setGridBeats(Number(event.target.value))}
            aria-label="Notation grid"
          >
            {[1, 0.5, 0.25, 0.125].map((value) => (
              <option key={value} value={value}>
                1/{Math.round(1 / value)}
              </option>
            ))}
          </select>
        </div>
        <div className="cl-pr-group">
          <button className="cl-btn cl-btn-xs" onClick={() => setZoom((z) => Math.max(0.6, z - 0.1))} title="Zoom out">
            −
          </button>
          <span className="cl-mini-label">{Math.round(zoom * 100)}%</span>
          <button className="cl-btn cl-btn-xs" onClick={() => setZoom((z) => Math.min(2, z + 0.1))} title="Zoom in">
            +
          </button>
          {activePart && (
            <>
              <button
                className="cl-btn cl-btn-xs"
                onClick={() => {
                  onBeginEdit?.();
                  onChangeScore(transposeScorePart(score, activePart.id, -1));
                }}
                title="Transpose this part down a semitone"
              >
                −1 st
              </button>
              <button
                className="cl-btn cl-btn-xs"
                onClick={() => {
                  onBeginEdit?.();
                  onChangeScore(transposeScorePart(score, activePart.id, 1));
                }}
                title="Transpose this part up a semitone"
              >
                +1 st
              </button>
              <button
                className="cl-btn cl-btn-xs"
                onClick={() => {
                  onBeginEdit?.();
                  onChangeScore(quantizeScorePart(score, activePart.id, gridBeats, true));
                }}
                title="Quantize note starts and lengths to the grid"
              >
                Quantize
              </button>
            </>
          )}
        </div>
        <div className="cl-pr-group cl-score-actions">
          <button className="cl-btn cl-btn-xs" onClick={onRefreshFromArrangement} title="Rebuild the score from the arrangement">
            Refresh
          </button>
          <button
            className={`cl-btn cl-btn-xs ${dirty ? "cl-btn-primary" : ""}`}
            onClick={onApplyToArrangement}
            disabled={!dirty}
            title="Write the edited notation back into the arrangement"
          >
            Apply to arrangement
          </button>
          <button className="cl-btn cl-btn-xs" onClick={() => onExport("musicxml")} title="Export MusicXML 4.0">
            MusicXML
          </button>
          <button className="cl-btn cl-btn-xs" onClick={() => onExport("midi")} title="Export a Standard MIDI File">
            MIDI
          </button>
          <button className="cl-btn cl-btn-xs" onClick={() => onExport("svg")} title="Export a printable SVG score">
            SVG
          </button>
          <button className="cl-btn cl-btn-xs" onClick={onPrint} title="Print the score">
            Print
          </button>
        </div>
      </div>

      <div className="cl-score-status">
        <span>
          <strong>{score.title}</strong> · {score.parts.length} part{score.parts.length === 1 ? "" : "s"} ·{" "}
          {score.timeSignature.numerator}/{score.timeSignature.denominator} ·{" "}
          {score.tempoMap && score.tempoMap.length > 1
            ? `${Math.round(Math.min(...score.tempoMap.map((point) => point.bpm)))}–${Math.round(
                Math.max(...score.tempoMap.map((point) => point.bpm))
              )} BPM map`
            : `${Math.round(score.bpm)} BPM`}
        </span>
        <span>
          {isPlaying ? "▶ " : ""}
          {beatLabel(playheadBeat, score.timeSignature)} · bar {Math.floor(playheadBeat / perBar) + 1} · beat{" "}
          {(beatInBar(playheadBeat, score.timeSignature) + 1).toFixed(2)}
        </span>
        {dirty && <span className="cl-score-dirty">Unapplied notation edits</span>}
        {statusMessage && <span className="cl-score-note-status">{statusMessage}</span>}
      </div>

      <div className="cl-score-body">
        <div
          className="cl-score-stage-wrap"
          style={{ overflow: "auto", maxHeight: "calc(100vh - 260px)" }}
        >
          <div
            className="cl-score-stage"
            ref={stageRef}
            style={{ width: `${Math.round(layout.width * zoom)}px`, position: "relative" }}
            onClick={handleStageClick}
            onKeyDown={onKeyDown}
            tabIndex={0}
            role="application"
            aria-label={`Score editor for ${score.title}. Click a staff to add a note, click a note to edit it.`}
          >
            <div className="cl-score-svg" dangerouslySetInnerHTML={{ __html: svg }} />
            <div className="cl-score-overlay" aria-hidden={false}>
              {layout.notes.map((note) => {
                const selected = note.note.id === selectedNoteId && note.partId === selectedPartId;
                return (
                  <button
                    key={note.key}
                    type="button"
                    className={`cl-score-note ${selected ? "selected" : ""} ${
                      note.note.id === selectedNoteId ? "same-note" : ""
                    }`}
                    style={{
                      left: `${(note.x / layout.width) * 100}%`,
                      top: `${(note.y / layout.height) * 100}%`,
                    }}
                    aria-label={`${note.partId} ${midiLabel(note.note.pitch)} at ${beatLabel(note.beat, score.timeSignature)}`}
                    data-part-id={note.partId}
                    data-note-id={note.note.id}
                    title={`${midiLabel(note.note.pitch)} · ${beatLabel(note.beat, score.timeSignature)} · ${note.segment.type}${
                      note.dotCount ? " (dotted)" : ""
                    }`}
                    onClick={(event) => {
                      event.stopPropagation();
                      setSelectedPartId(note.partId);
                      setSelectedNoteId(note.note.id);
                      onSeekBeat(note.beat);
                    }}
                  />
                );
              })}
            </div>
          </div>
        </div>

        <div className="cl-score-inspector" aria-label="Note inspector">
          <div className="cl-score-inspector-head">
            <span className="cl-mini-label">NOTE</span>
            {selectedNote && selectedPart ? (
              <span className="cl-score-sel-pos">
                {beatLabel(selectedNote.beat, score.timeSignature)} · bar{" "}
                {Math.floor(selectedNote.beat / perBar) + 1}
              </span>
            ) : (
              <span className="cl-score-sel-pos">Select a note</span>
            )}
          </div>
          {selectedNote && selectedPart ? (
            <div className="cl-score-inspector-grid">
              <label>
                Pitch
                <input
                  type="number"
                  min={0}
                  max={127}
                  value={selectedNote.pitch}
                  onChange={(event) => patchSelected({ pitch: Number(event.target.value) })}
                  aria-label="Note pitch (MIDI)"
                />
              </label>
              <span className="cl-score-pitch-name">
                {midiLabel(selectedNote.pitch)} ·{" "}
                {(() => {
                  const spelled = spellPitch(selectedNote.pitch, score.key.fifths);
                  return `${spelled.letter}${spelled.alter === 1 ? "♯" : spelled.alter === -1 ? "♭" : ""}${spelled.octave}`;
                })()}
              </span>
              <label>
                Duration
                <select
                  value={nearestDuration(selectedNote.durationBeats)}
                  onChange={(event) => patchSelected({ durationBeats: Number(event.target.value) })}
                  aria-label="Note duration"
                >
                  {DURATION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Velocity
                <input
                  type="number"
                  min={1}
                  max={127}
                  value={selectedNote.velocity}
                  onChange={(event) => patchSelected({ velocity: Number(event.target.value) })}
                  aria-label="Note velocity"
                />
              </label>
              <label>
                Voice
                <input
                  type="number"
                  min={0}
                  max={7}
                  value={selectedNote.voice}
                  onChange={(event) => patchSelected({ voice: Number(event.target.value) })}
                  aria-label="Note voice"
                />
              </label>
              <label>
                Start beat
                <input
                  type="number"
                  min={0}
                  step={0.25}
                  value={Math.round(selectedNote.beat * 1000) / 1000}
                  onChange={(event) => patchSelected({ beat: Number(event.target.value) })}
                  aria-label="Note start beat"
                />
              </label>
              <div className="cl-score-inspector-actions">
                <button className="cl-btn cl-btn-xs" onClick={() => patchSelected({ pitch: selectedNote.pitch - 1 })}>
                  −1 st
                </button>
                <button className="cl-btn cl-btn-xs" onClick={() => patchSelected({ pitch: selectedNote.pitch + 1 })}>
                  +1 st
                </button>
                <button className="cl-btn cl-btn-xs" onClick={() => patchSelected({ pitch: selectedNote.pitch - 12 })}>
                  −8ve
                </button>
                <button className="cl-btn cl-btn-xs" onClick={() => patchSelected({ pitch: selectedNote.pitch + 12 })}>
                  +8ve
                </button>
                <button className="cl-btn cl-btn-xs cl-btn-danger" onClick={deleteSelected}>
                  Delete
                </button>
              </div>
            </div>
          ) : (
            <p className="cl-score-hint">
              Click a note to edit pitch, duration, velocity and voice. Click empty staff space to add a note.
              Arrow keys transpose/move the selected note; Delete removes it.
            </p>
          )}

          {selectedPart && (
            <div className="cl-score-part-info">
              <label>
                Part name
                <input
                  type="text"
                  value={selectedPart.name}
                  onChange={(event) => {
                    onBeginEdit?.();
                    onChangeScore(renameScorePart(score, selectedPart.id, event.target.value));
                  }}
                  aria-label="Part name"
                />
              </label>
              <div className="cl-score-part-meta">
                {selectedPart.clef} · channel {selectedPart.percussion ? "10 (GM drums)" : selectedPart.channel + 1} ·{" "}
                {selectedPart.notes.length} note{selectedPart.notes.length === 1 ? "" : "s"}
              </div>
            </div>
          )}
          {score.warnings.length > 0 && (
            <ul className="cl-score-warnings">
              {score.warnings.slice(0, 4).map((warning, index) => (
                <li key={`${warning}-${index}`}>{warning}</li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
};
