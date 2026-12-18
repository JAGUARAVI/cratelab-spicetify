import React, { useMemo, useState } from "react";
import { SCALE_LABELS, ScaleId, NOTE_NAMES } from "../arrangement/scales";
import type { ChordTrackState } from "../types";
import {
  PROGRESSION_PRESETS,
  chordEventSymbol,
  padChords,
  type ChordRhythm,
} from "../composition/chords";

export interface ChordTrackPanelProps {
  chordTrack?: ChordTrackState | null;
  bars: number;
  beatsPerBar: number;
  currentBeat: number;
  hasSynthTrack: boolean;
  onUpdate: (patch: Partial<ChordTrackState>) => void;
  onGenerate: (options: {
    presetId: string;
    degrees?: number[];
    barsPerChord: number;
    rhythm: ChordRhythm;
    octave: number;
    bars: number;
    seed: string;
    replace: boolean;
  }) => void;
  onDetect: () => void;
  onSaveSet: () => void;
  onAuditionNote: (midi: number) => void;
  onStampPad: (notes: number[], beat: number) => void;
  onSeekBeat?: (beat: number) => void;
}

const RHYTHMS: Array<{ id: ChordRhythm; label: string }> = [
  { id: "hold", label: "Hold" },
  { id: "pulse", label: "Pulse" },
  { id: "stab", label: "Stab" },
  { id: "arpUp", label: "Arp ↑" },
  { id: "arpDown", label: "Arp ↓" },
];

const KEY_NAMES = NOTE_NAMES;

/**
 * Chord track lane + generator + pad performance.
 *
 * The lane shows the actual project chord events at their beat positions; the
 * generator writes real notes through the same deterministic composition core
 * used by the MCP tools, so UI and agent output are identical.
 */
export const ChordTrackPanel: React.FC<ChordTrackPanelProps> = ({
  chordTrack: chordTrackProp,
  bars,
  beatsPerBar,
  currentBeat,
  hasSynthTrack,
  onUpdate,
  onGenerate,
  onDetect,
  onSaveSet,
  onAuditionNote,
  onStampPad,
  onSeekBeat,
}) => {
  const chordTrack = chordTrackProp || {
    enabled: true,
    key: 0,
    scale: "major",
    events: [],
    sets: [],
    activeSetId: "",
    padMode: "degrees" as const,
  };
  const [presetId, setPresetId] = useState<string>(PROGRESSION_PRESETS[0].id);
  const [barsPerChord, setBarsPerChord] = useState(1);
  const [rhythm, setRhythm] = useState<ChordRhythm>("hold");
  const [octave, setOctave] = useState(3);
  const [replace, setReplace] = useState(true);
  const [writePads, setWritePads] = useState(false);
  const [status, setStatus] = useState("");

  const totalBeats = Math.max(1, bars * beatsPerBar);
  const pads = useMemo(() => padChords(chordTrack), [chordTrack]);
  const activeSet = chordTrack.sets.find((set) => set.id === chordTrack.activeSetId) || null;

  const flash = (message: string) => {
    setStatus(message);
    window.setTimeout(() => setStatus((cur) => (cur === message ? "" : cur)), 2200);
  };

  const generate = () => {
    if (!hasSynthTrack) {
      flash("Add a synth track first — the generator writes notes to one.");
      return;
    }
    onGenerate({
      presetId,
      barsPerChord,
      rhythm,
      octave,
      bars,
      seed: `ui-${Date.now()}`,
      replace,
    });
    flash(`Generated ${PROGRESSION_PRESETS.find((p) => p.id === presetId)?.name || presetId}`);
  };

  return (
    <div className="cl-daw-section cl-chord-section" role="region" aria-label="Chord track">
      <div className="cl-daw-sec-hdr">
        <span className="cl-daw-sec-title">Chord Track</span>
        <div className="cl-strip-group">
          <span className="cl-strip-label">Key</span>
          <select
            className="cl-select cl-select-xs"
            value={chordTrack.key}
            aria-label="Chord track key"
            onChange={(e) => onUpdate({ key: Number(e.target.value) })}
          >
            {KEY_NAMES.map((name, index) => (
              <option key={name} value={index}>
                {name}
              </option>
            ))}
          </select>
          <select
            className="cl-select cl-select-xs"
            value={chordTrack.scale}
            aria-label="Chord track scale"
            onChange={(e) => onUpdate({ scale: e.target.value })}
          >
            {(Object.keys(SCALE_LABELS) as ScaleId[]).map((id) => (
              <option key={id} value={id}>
                {SCALE_LABELS[id]}
              </option>
            ))}
          </select>
          <span className="cl-strip-label">Pads</span>
          <select
            className="cl-select cl-select-xs"
            value={chordTrack.padMode}
            aria-label="Pad perform source"
            onChange={(e) => onUpdate({ padMode: e.target.value === "set" ? "set" : "degrees" })}
          >
            <option value="degrees">Scale degrees</option>
            <option value="set">Chord set</option>
          </select>
          {chordTrack.padMode === "set" && chordTrack.sets.length > 0 && (
            <select
              className="cl-select cl-select-xs"
              value={chordTrack.activeSetId}
              aria-label="Active chord set"
              onChange={(e) => onUpdate({ activeSetId: e.target.value })}
            >
              {chordTrack.sets.map((set) => (
                <option key={set.id} value={set.id}>
                  {set.name}
                </option>
              ))}
            </select>
          )}
          <button
            className={`cl-chip ${chordTrack.enabled ? "active" : ""}`}
            aria-pressed={chordTrack.enabled}
            onClick={() => onUpdate({ enabled: !chordTrack.enabled })}
            title="Show chord-aware highlighting in the piano roll"
          >
            {chordTrack.enabled ? "Chord-aware" : "Chord-aware off"}
          </button>
        </div>
      </div>

      <div className="cl-chord-lane" role="group" aria-label="Chord events">
        {chordTrack.events.length === 0 && (
          <span className="cl-chord-empty">
            No chords yet — generate a progression or detect chords from a synth track.
          </span>
        )}
        {chordTrack.events.map((event) => {
          const left = Math.max(0, Math.min(100, (event.beat / totalBeats) * 100));
          const width = Math.max(2, Math.min(100 - left, (event.durationBeats / totalBeats) * 100));
          const symbol = chordEventSymbol(event);
          return (
            <div
              key={event.id}
              className={`cl-chord-chip ${event.beat <= currentBeat && event.beat + event.durationBeats > currentBeat ? "now" : ""}`}
              style={{ left: `${left}%`, width: `${width}%` }}
              title={`${symbol} — beat ${event.beat + 1} (${event.durationBeats} beats)`}
            >
              <button
                type="button"
                className="cl-chord-chip-face"
                onClick={() => onSeekBeat?.(event.beat)}
                title={`Seek to ${symbol}`}
              >
                {symbol}
              </button>
              <button
                type="button"
                className="cl-chord-chip-del"
                aria-label={`Remove chord ${symbol}`}
                title={`Remove ${symbol}`}
                onClick={() => onUpdate({ events: chordTrack.events.filter((e) => e.id !== event.id) })}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>

      <div className="cl-chord-controls">
        <div className="cl-pr-group">
          <span className="cl-pr-tool-lbl">Progression</span>
          <select
            className="cl-select cl-select-xs"
            value={presetId}
            aria-label="Progression preset"
            onChange={(e) => setPresetId(e.target.value)}
          >
            {PROGRESSION_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name}
              </option>
            ))}
          </select>
          <span className="cl-pr-tool-lbl">Bars/chord</span>
          <select
            className="cl-select cl-select-xs"
            value={barsPerChord}
            aria-label="Bars per chord"
            onChange={(e) => setBarsPerChord(Number(e.target.value))}
          >
            {[1, 2, 4, 8].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <span className="cl-pr-tool-lbl">Rhythm</span>
          <select
            className="cl-select cl-select-xs"
            value={rhythm}
            aria-label="Chord rhythm"
            onChange={(e) => setRhythm(e.target.value as ChordRhythm)}
          >
            {RHYTHMS.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
          <span className="cl-pr-tool-lbl">Oct</span>
          <select
            className="cl-select cl-select-xs"
            value={octave}
            aria-label="Chord octave"
            onChange={(e) => setOctave(Number(e.target.value))}
          >
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <label className="cl-chord-check" title="Replace the target synth pattern instead of merging">
            <input
              type="checkbox"
              checked={replace}
              onChange={(e) => setReplace(e.target.checked)}
            />
            Replace
          </label>
          <button
            className="cl-btn cl-btn-sm cl-btn-primary"
            onClick={generate}
            disabled={!hasSynthTrack}
            title={hasSynthTrack ? "Generate this progression into the selected synth" : "Add a synth track first"}
          >
            Generate
          </button>
          <button
            className="cl-btn cl-btn-sm"
            onClick={onDetect}
            disabled={!hasSynthTrack}
            title="Detect chords from the sounding notes on the selected synth"
          >
            Detect
          </button>
          <button
            className="cl-btn cl-btn-sm"
            onClick={onSaveSet}
            disabled={chordTrack.events.length === 0}
            title="Save the chord track as a reusable chord set"
          >
            Save Set
          </button>
          <button
            className="cl-btn cl-btn-sm"
            onClick={() => onUpdate({ events: [] })}
            disabled={chordTrack.events.length === 0}
            title="Clear the chord track (notes stay in the arrangement)"
          >
            Clear
          </button>
        </div>
      </div>

      <div className="cl-chord-pads">
        <div className="cl-chord-pads-head">
          <span>
            Pad Perform — {activeSet && chordTrack.padMode === "set" ? activeSet.name : "scale degrees"}
          </span>
          <label className="cl-chord-check" title="Clicking a pad also writes the chord at the playhead">
            <input
              type="checkbox"
              checked={writePads}
              onChange={(e) => setWritePads(e.target.checked)}
            />
            Write at playhead
          </label>
        </div>
        <div className="cl-chord-pad-grid" role="group" aria-label="Chord pads">
          {pads.map((pad) => (
            <button
              key={pad.index}
              type="button"
              className="cl-chord-pad"
              title={`${pad.symbol} — ${pad.notes.length} notes`}
              onClick={() => {
                pad.notes.forEach((midi) => onAuditionNote(midi));
                if (writePads) {
                  onStampPad(pad.notes, currentBeat);
                  flash(`Wrote ${pad.symbol} at the playhead`);
                }
              }}
            >
              <span className="cl-chord-pad-symbol">{pad.symbol}</span>
              <span className="cl-chord-pad-notes">{pad.notes.join(" ")}</span>
            </button>
          ))}
        </div>
      </div>

      {status && <div className="cl-chord-status" role="status">{status}</div>}
    </div>
  );
};
