import React, { useRef, useState } from "react";
import { Marker, TimeSignature } from "../types";
import { labelTimeSignature, TIME_SIGNATURE_PRESETS } from "../arrangement/meter";
import { ARRANGEMENT_TEMPLATES } from "../arrangement/templates";
import { PlayheadCursor } from "./Playhead";

/**
 * Arrangement structure UI:
 *  - marker/section strip above the playlist (draggable flags, section bands,
 *    inline rename, add/delete),
 *  - meter + count-in controls and one-click arrangement templates.
 */

const SECTION_COLORS = ["#38bdf8", "#a78bfa", "#34d399", "#fb923c", "#f472b6", "#facc15"];

interface SectionStripProps {
  markers: Marker[];
  bars: number;
  beatsPerBar: number;
  /** Optional: when omitted the playhead follows the shared playhead store. */
  currentBeat?: number;
  onChange: (markers: Marker[]) => void;
  onBeginEdit?: () => void;
  onSeekBeat?: (beat: number) => void;
  onAddMarker?: (kind: Marker["kind"]) => void;
}

export const SectionStrip: React.FC<SectionStripProps> = ({
  markers,
  bars,
  beatsPerBar,
  currentBeat,
  onChange,
  onBeginEdit,
  onSeekBeat,
  onAddMarker,
}) => {
  const totalBeats = Math.max(1, bars * beatsPerBar);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [drag, setDrag] = useState<{ id: string; startBeat: number } | null>(null);
  const laneRef = useRef<HTMLDivElement | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  const sections = markers
    .filter((m) => m.kind === "section")
    .slice()
    .sort((a, b) => a.beat - b.beat);

  const moveMarker = (id: string, beat: number) => {
    const snapped = Math.max(0, Math.min(totalBeats - 0.25, Math.round(beat * 4) / 4));
    onChange(markers.map((m) => (m.id === id ? { ...m, beat: snapped } : m)));
  };

  const beginSectionDrag = (
    e: React.MouseEvent,
    section: Marker,
    mode: "move" | "resize"
  ) => {
    e.preventDefault();
    e.stopPropagation();
    if (!laneRef.current) return;
    const rect = laneRef.current.getBoundingClientRect();
    const startX = e.clientX;
    const startBeat = section.beat;
    const nextSection = markers
      .filter((m) => m.kind === "section" && m.beat > section.beat)
      .sort((a, b) => a.beat - b.beat)[0];
    const startEnd = Math.min(
      totalBeats,
      section.endBeat ?? nextSection?.beat ?? totalBeats
    );
    let began = false;
    const onMove = (me: MouseEvent) => {
      const delta = ((me.clientX - startX) / Math.max(1, rect.width)) * totalBeats;
      if (!began && Math.abs(delta) < 0.2) return;
      if (!began) {
        began = true;
        onBeginEdit?.();
      }
      if (mode === "move") {
        const nextBeat = Math.max(
          0,
          Math.min(totalBeats - 0.25, Math.round((startBeat + delta) * 4) / 4)
        );
        const shift = nextBeat - startBeat;
        onChange(
          markers.map((m) =>
            m.id === section.id
              ? { ...m, beat: nextBeat, endBeat: m.endBeat !== undefined ? Math.min(totalBeats, startEnd + shift) : m.endBeat }
              : m
          )
        );
      } else {
        const end = Math.max(
          section.beat + 0.25,
          Math.min(totalBeats, Math.round((startEnd + delta) * 4) / 4)
        );
        onChange(markers.map((m) => (m.id === section.id ? { ...m, endBeat: end } : m)));
      }
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      cleanupRef.current = null;
    };
    cleanupRef.current?.();
    cleanupRef.current = onUp;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const startDrag = (e: React.MouseEvent, marker: Marker) => {
    e.preventDefault();
    e.stopPropagation();
    if (!laneRef.current) return;
    const rect = laneRef.current.getBoundingClientRect();
    const startX = e.clientX;
    const startBeat = marker.beat;
    setDrag({ id: marker.id, startBeat });
    let began = false;
    const onMove = (me: MouseEvent) => {
      const delta = ((me.clientX - startX) / Math.max(1, rect.width)) * totalBeats;
      if (!began && Math.abs(delta) < 0.2) return;
      if (!began) {
        began = true;
        onBeginEdit?.();
      }
      moveMarker(marker.id, startBeat + delta);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      cleanupRef.current = null;
      setDrag(null);
    };
    cleanupRef.current?.();
    cleanupRef.current = onUp;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const commitRename = (marker: Marker) => {
    const name = draft.trim();
    if (name) {
      onBeginEdit?.();
      onChange(markers.map((m) => (m.id === marker.id ? { ...m, name } : m)));
    }
    setEditingId(null);
  };

  return (
    <div className="cl-sections">
      <div className="cl-sections-head">
        <span className="cl-mini-label">SECTIONS / MARKERS</span>
        <div className="cl-strip-group">
          <button className="cl-btn cl-btn-xs" onClick={() => onAddMarker?.("marker")} title="Add a marker at the playhead">
            + Mark
          </button>
          <button className="cl-btn cl-btn-xs" onClick={() => onAddMarker?.("section")} title="Add a 4-bar section at the playhead">
            + Section
          </button>
        </div>
      </div>

      <div className="cl-sections-lane" ref={laneRef}>
        {sections.map((section, idx) => {
          const next = sections[idx + 1];
          const nextBeat = next?.beat ?? totalBeats;
          const end = Math.min(totalBeats, Math.min(section.endBeat ?? nextBeat, nextBeat));
          const start = Math.max(0, Math.min(totalBeats, section.beat));
          const width = Math.max(0.4, end - start);
          const color = section.color || SECTION_COLORS[idx % SECTION_COLORS.length];
          return (
            <div
              key={section.id}
              className="cl-section-band"
              style={{
                left: `${(start / totalBeats) * 100}%`,
                width: `${(width / totalBeats) * 100}%`,
                borderColor: color,
                background: `${color}22`,
              }}
              onMouseDown={(e) => {
                onSeekBeat?.(start);
                beginSectionDrag(e, section, "move");
              }}
              title={`${section.name} · bar ${Math.floor(start / beatsPerBar) + 1} · drag to move, right edge to resize`}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setEditingId(section.id);
                setDraft(section.name);
              }}
            >
              <div
                className="cl-section-resize"
                title="Drag to resize section"
                onMouseDown={(e) => beginSectionDrag(e, section, "resize")}
              />
              {editingId === section.id ? (
                <input
                  className="cl-section-name-input"
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => commitRename(section)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename(section);
                    if (e.key === "Escape") setEditingId(null);
                  }}
                  onMouseDown={(e) => e.stopPropagation()}
                />
              ) : (
                <span className="cl-section-name">{section.name}</span>
              )}
            </div>
          );
        })}

        {markers
          .filter((m) => m.kind === "marker")
          .map((marker) => (
            <div
              key={marker.id}
              className={`cl-marker-flag ${drag?.id === marker.id ? "dragging" : ""}`}
              style={{ left: `${(Math.max(0, Math.min(totalBeats, marker.beat)) / totalBeats) * 100}%` }}
              onMouseDown={(e) => startDrag(e, marker)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setEditingId(marker.id);
                setDraft(marker.name);
              }}
              title={`${marker.name} · beat ${marker.beat.toFixed(2)} · drag to move, double-click to rename`}
            >
              <span className="cl-marker-flag-dot" />
              {editingId === marker.id ? (
                <input
                  className="cl-section-name-input"
                  autoFocus
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => commitRename(marker)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename(marker);
                    if (e.key === "Escape") setEditingId(null);
                  }}
                  onMouseDown={(e) => e.stopPropagation()}
                />
              ) : (
                <span className="cl-marker-flag-name">{marker.name}</span>
              )}
            </div>
          ))}

        <PlayheadCursor className="cl-section-playhead" totalBeats={totalBeats} beat={currentBeat} />
      </div>

      {markers.length > 0 && (
        <div className="cl-marker-chips">
          {markers
            .slice()
            .sort((a, b) => a.beat - b.beat)
            .map((m) => (
              <button
                key={m.id}
                className={`cl-chip ${m.kind === "section" ? "section" : ""}`}
                onClick={() => onSeekBeat?.(m.beat)}
                title={`Jump to ${m.name}`}
              >
                {m.kind === "section" ? "▭" : "⚑"} {m.name}
                <span
                  className="cl-marker-chip-del"
                  role="button"
                  title="Delete"
                  onClick={(e) => {
                    e.stopPropagation();
                    onBeginEdit?.();
                    onChange(markers.filter((x) => x.id !== m.id));
                  }}
                >
                  ×
                </span>
              </button>
            ))}
        </div>
      )}
    </div>
  );
};

interface ArrangementSettingsProps {
  bars: number;
  timeSignature: TimeSignature;
  countInBars: number;
  onChangeBars: (bars: number) => void;
  onChangeTimeSignature: (sig: TimeSignature) => void;
  onChangeCountIn: (bars: number) => void;
  onApplyTemplate: (id: string) => void;
}

export const ArrangementSettings: React.FC<ArrangementSettingsProps> = ({
  bars,
  timeSignature,
  countInBars,
  onChangeBars,
  onChangeTimeSignature,
  onChangeCountIn,
  onApplyTemplate,
}) => {
  const [templateId, setTemplateId] = useState<string>(ARRANGEMENT_TEMPLATES[0]?.id || "");
  const custom = !TIME_SIGNATURE_PRESETS.some(
    (s) => s.numerator === timeSignature.numerator && s.denominator === timeSignature.denominator
  );

  return (
    <div className="cl-arr-settings">
      <div className="cl-pr-group">
        <span className="cl-strip-label">Meter</span>
        <select
          className="cl-select cl-select-xs"
          value={`${timeSignature.numerator}/${timeSignature.denominator}`}
          onChange={(e) => {
            const [n, d] = e.target.value.split("/").map(Number);
            onChangeTimeSignature({ numerator: n, denominator: d });
          }}
          title="Project time signature"
        >
          {custom && (
            <option value={`${timeSignature.numerator}/${timeSignature.denominator}`}>
              {labelTimeSignature(timeSignature)}
            </option>
          )}
          {TIME_SIGNATURE_PRESETS.map((s) => (
            <option key={`${s.numerator}/${s.denominator}`} value={`${s.numerator}/${s.denominator}`}>
              {s.numerator}/{s.denominator}
            </option>
          ))}
        </select>

        <span className="cl-strip-label">Bars</span>
        <select
          className="cl-select cl-select-xs"
          value={bars}
          onChange={(e) => onChangeBars(Number(e.target.value))}
          title="Arrangement length in bars"
        >
          {![1, 2, 4, 8, 12, 16, 20, 24, 32, 48, 56, 64, 96, 128].includes(bars) && (
            <option value={bars}>{bars}</option>
          )}
          {[1, 2, 4, 8, 12, 16, 20, 24, 32, 48, 56, 64, 96, 128].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>

        <span className="cl-strip-label">Count-in</span>
        <select
          className="cl-select cl-select-xs"
          value={countInBars}
          onChange={(e) => onChangeCountIn(Number(e.target.value))}
          title="Metronome bars before playback starts"
        >
          <option value={0}>Off</option>
          <option value={1}>1 bar</option>
          <option value={2}>2 bars</option>
        </select>

        <span className="cl-strip-label" style={{ marginLeft: 6 }}>
          Template
        </span>
        <select
          className="cl-select cl-select-xs"
          style={{ maxWidth: 190 }}
          value={templateId}
          onChange={(e) => setTemplateId(e.target.value)}
          title="Replace the arrangement with a complete starter template"
        >
          {ARRANGEMENT_TEMPLATES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <button
          className="cl-btn cl-btn-xs cl-btn-primary"
          onClick={() => templateId && onApplyTemplate(templateId)}
          title="Apply template (undoable)"
        >
          Apply
        </button>
      </div>
      <span className="cl-arr-template-hint">
        {ARRANGEMENT_TEMPLATES.find((t) => t.id === templateId)?.description || ""}
      </span>
    </div>
  );
};
