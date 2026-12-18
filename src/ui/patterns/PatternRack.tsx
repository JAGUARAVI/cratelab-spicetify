import React, { useEffect, useMemo, useState } from "react";
import { DawTrack, TrackPattern } from "../../types";
import { patternLengthBeats } from "../../patterns/model";

/**
 * Pattern rack/browser: one track's named patterns plus library actions.
 * Presentation only — AppShell owns state and undo semantics.
 */

interface PatternRackProps {
  tracks: DawTrack[];
  selectedTrackId: string;
  selectedPatternId: string | null;
  onSelectTrack: (trackId: string) => void;
  onSelectPattern: (trackId: string, patternId: string) => void;
  onCreatePattern: (trackId: string, fromTrack: boolean) => void;
  onDuplicatePattern: (trackId: string, patternId: string) => void;
  onRenamePattern: (trackId: string, patternId: string, name: string) => void;
  onDeletePattern: (trackId: string, patternId: string) => void;
  onConvertTrack: (trackId: string, patternId: string) => void;
  /** Project meter, used for friendly bar counts. */
  beatsPerBar?: number;
}

const INDEX_COLORS = [
  "#38bdf8",
  "#a78bfa",
  "#34d399",
  "#fb923c",
  "#f472b6",
  "#facc15",
];

function contentSummary(pattern: TrackPattern): string {
  const content = pattern.content || {};
  const parts: string[] = [];
  const events = (content.events || []).length;
  if (events > 0) parts.push(`${events} chop${events === 1 ? "" : "s"}`);
  if (content.drumGrid) {
    let hits = 0;
    for (const lane of Object.values(content.drumGrid)) {
      hits += (lane || []).filter(Boolean).length;
    }
    parts.push(`${hits} drum hit${hits === 1 ? "" : "s"}`);
  }
  const notes = (content.synthSteps || []).length;
  if (notes > 0) parts.push(`${notes} note${notes === 1 ? "" : "s"}`);
  if (parts.length === 0) parts.push("empty");
  return parts.join(" · ");
}

export const PatternRack: React.FC<PatternRackProps> = ({
  tracks,
  selectedTrackId,
  selectedPatternId,
  onSelectTrack,
  onSelectPattern,
  onCreatePattern,
  onDuplicatePattern,
  onRenamePattern,
  onDeletePattern,
  onConvertTrack,
  beatsPerBar: beatsPerBarProp = 4,
}) => {
  const beatsPerBarValue = Math.max(1, beatsPerBarProp);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const track = tracks.find((t) => t.id === selectedTrackId) || tracks[0] || null;
  const patterns = useMemo(() => track?.patterns || [], [track]);
  const patternsById = useMemo(
    () => new Map(patterns.map((pattern) => [pattern.id, pattern] as const)),
    [patterns]
  );
  const selected = selectedPatternId
    ? patternsById.get(selectedPatternId) || null
    : patterns[0] || null;

  useEffect(() => {
    setRenamingId(null);
  }, [selectedTrackId]);

  const beginRename = (pattern: TrackPattern) => {
    setRenamingId(pattern.id);
    setRenameValue(pattern.name);
  };
  const commitRename = () => {
    if (!track || !renamingId) return;
    onRenamePattern(track.id, renamingId, renameValue);
    setRenamingId(null);
  };

  return (
    <section className="cl-pattern-rack" aria-label="Pattern rack">
      <header className="cl-pattern-rack-head">
        <div>
          <h4>Pattern Rack</h4>
          <p className="cl-pattern-rack-sub">
            {track
              ? `${track.name} · ${track.type} track · ${patterns.length} pattern${
                  patterns.length === 1 ? "" : "s"
                }`
              : "No track selected"}
          </p>
        </div>
        <div className="cl-pattern-rack-actions">
          {track && (
            <>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() => onCreatePattern(track.id, false)}
                data-testid="pattern-new-empty"
              >
                + Empty
              </button>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() => onCreatePattern(track.id, true)}
                data-testid="pattern-new-from-track"
                title="Snapshot the track's current events/drums/notes into a named pattern"
              >
                + From Track
              </button>
            </>
          )}
        </div>
      </header>

      <label className="cl-pattern-track-picker">
        <span>Track</span>
        <select
          value={track?.id || ""}
          onChange={(e) => onSelectTrack(e.target.value)}
          data-testid="pattern-track-select"
        >
          {tracks.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name} ({entry.type})
            </option>
          ))}
        </select>
      </label>

      <div className="cl-pattern-list" role="listbox" aria-label="Patterns">
        {patterns.length === 0 && (
          <div className="cl-pattern-empty">
            No patterns yet. “+ From Track” turns the current track content into Pattern 1.
          </div>
        )}
        {patterns.map((pattern, index) => {
          const active = selected?.id === pattern.id;
          const length = patternLengthBeats(pattern);
          const bars = Math.max(0.25, length / beatsPerBarValue);
          return (
            <div
              key={pattern.id}
              role="option"
              aria-selected={active}
              tabIndex={0}
              className={`cl-pattern-row ${active ? "selected" : ""}`}
              onClick={() => onSelectPattern(pattern.trackId, pattern.id)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onSelectPattern(pattern.trackId, pattern.id);
                }
              }}
              data-testid={`pattern-row-${index}`}
            >
              <span
                className="cl-pattern-dot"
                style={{ background: pattern.color || INDEX_COLORS[index % INDEX_COLORS.length] }}
                aria-hidden
              />
              <div className="cl-pattern-row-main">
                {renamingId === pattern.id ? (
                  <input
                    autoFocus
                    className="cl-pattern-name-input"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename();
                      if (e.key === "Escape") setRenamingId(null);
                    }}
                    aria-label="Pattern name"
                  />
                ) : (
                  <span className="cl-pattern-name">{pattern.name}</span>
                )}
                <span className="cl-pattern-meta">
                  {bars.toFixed(bars % 1 === 0 ? 0 : 2)} bar{bars === 1 ? "" : "s"} · {length}b ·{" "}
                  {contentSummary(pattern)}
                  {pattern.automation.length > 0
                    ? ` · ${pattern.automation.length} auto lane${pattern.automation.length === 1 ? "" : "s"}`
                    : ""}
                </span>
              </div>
              <div className="cl-pattern-row-actions">
                <button
                  type="button"
                  className="cl-btn cl-btn-xs"
                  onClick={(e) => {
                    e.stopPropagation();
                    beginRename(pattern);
                  }}
                  aria-label={`Rename ${pattern.name}`}
                >
                  Rename
                </button>
                <button
                  type="button"
                  className="cl-btn cl-btn-xs"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDuplicatePattern(track!.id, pattern.id);
                  }}
                  aria-label={`Duplicate ${pattern.name}`}
                >
                  Dup
                </button>
                <button
                  type="button"
                  className="cl-btn cl-btn-xs cl-btn-danger"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeletePattern(track!.id, pattern.id);
                  }}
                  aria-label={`Delete ${pattern.name}`}
                >
                  Del
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {track && selected && (
        <div className="cl-pattern-rack-footer">
          <span>
            {track.patternClips && track.patternClips.length > 0
              ? `Arrangement plays ${track.patternClips.length} pattern clip${
                  track.patternClips.length === 1 ? "" : "s"
                }`
              : "Arrangement still uses the legacy timeline"}
          </span>
          <button
            type="button"
            className="cl-btn cl-btn-xs"
            onClick={() => onConvertTrack(track.id, selected.id)}
            title={
              track.patternClips && track.patternClips.length > 0
                ? "Replace the pattern arrangement with this pattern across the whole song"
                : "Stop playing the legacy timeline and arrange this pattern instead"
            }
          >
            {track.patternClips && track.patternClips.length > 0
              ? "Fill song with pattern"
              : "Convert track to patterns"}
          </button>
        </div>
      )}
    </section>
  );
};
