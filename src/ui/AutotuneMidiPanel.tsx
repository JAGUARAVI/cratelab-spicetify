import React from "react";
import { EditableNumber } from "./EditableNumber";
import { NOTE_NAMES, SCALES, SCALE_LABELS, ScaleId, midiName } from "../arrangement/scales";
import {
  AutotuneMidiSnapSettings,
  AutotuneTargetNote,
  autotuneMidiScaleLabel,
  targetNoteAtBeat,
} from "../autotune/midi";

/**
 * Auto-Tune MIDI panel shared by the NovaSynth piano roll and the sampler chop
 * timeline. It is deliberately presentational: the owning surface computes
 * previews using the pure transforms in `src/autotune/midi.ts`, then applies
 * them through its normal undoable track update.
 */

export interface AutotuneMidiPreview {
  selectionChanged: number;
  trackChanged: number;
  selectionTotal: number;
  trackTotal: number;
  outsideRange: number;
}

export interface AutotuneMidiPanelProps {
  keyRoot: number;
  scale: ScaleId;
  onKeyChange?: (key: number) => void;
  onScaleChange?: (scale: ScaleId) => void;
  settings: AutotuneMidiSnapSettings;
  onSettingsChange: (patch: Partial<AutotuneMidiSnapSettings>) => void;
  /** Pitch classes of the current selection, used by the chord-aware mode. */
  selectedPitchClasses?: number[];
  selectedCount: number;
  totalCount: number;
  onApplySelection: () => void;
  onApplyTrack: () => void;
  preview: AutotuneMidiPreview;
  followEnabled: boolean;
  onFollowChange: (enabled: boolean) => void;
  followSource: "track" | "selection";
  onFollowSourceChange: (source: "track" | "selection") => void;
  followNotes: AutotuneTargetNote[];
  currentBeat?: number;
  message?: string;
  compact?: boolean;
}

const TRANSITION_OPTIONS = [0, 10, 22, 32, 50, 80, 120, 180, 250];

export const AutotuneMidiPanel: React.FC<AutotuneMidiPanelProps> = ({
  keyRoot,
  scale,
  onKeyChange,
  onScaleChange,
  settings,
  onSettingsChange,
  selectedPitchClasses = [],
  selectedCount,
  totalCount,
  onApplySelection,
  onApplyTrack,
  preview,
  followEnabled,
  onFollowChange,
  followSource,
  onFollowSourceChange,
  followNotes,
  currentBeat = 0,
  message,
  compact = false,
}) => {
  const chromatic =
    settings.mode === "chromatic" || settings.scale === "chromatic" || scale === "chromatic";
  const chordOn = settings.chordPitchClasses.length > 0;
  const targetNow = targetNoteAtBeat(followNotes, currentBeat);
  const followReady = followSource === "selection" ? selectedCount > 0 : totalCount > 0;
  const followToggleDisabled = !followEnabled && (!followReady || chromatic);
  const scaleLabel = autotuneMidiScaleLabel({
    mode: chromatic ? "chromatic" : "scale",
    key: keyRoot,
    scale,
  });

  return (
    <div className={`cl-at-midi ${compact ? "compact" : ""}`}>
      <div className="cl-at-midi-head">
        <div className="cl-at-midi-title">
          <span className="cl-at-midi-badge">AUTO-TUNE MIDI</span>
          <span className="cl-at-midi-scale">{scaleLabel}</span>
          <span className="cl-at-midi-hint">scale-snap notes, or follow them with the live node</span>
        </div>
        <div className="cl-at-midi-actions">
          <button
            className="cl-btn cl-btn-xs"
            onClick={onApplySelection}
            disabled={selectedCount === 0 || chromatic}
            title={
              chromatic
                ? "Choose a key/scale first — chromatic mode does not pitch-correct"
                : "Scale-snap only the selected notes (undoable)"
            }
          >
            Apply selection ({selectedCount})
          </button>
          <button
            className="cl-btn cl-btn-xs"
            onClick={onApplyTrack}
            disabled={totalCount === 0 || chromatic}
            title="Scale-snap every note on this melodic track (undoable)"
          >
            Apply track ({totalCount})
          </button>
        </div>
      </div>

      <div className="cl-at-midi-row">
        <div className="cl-at-midi-group">
          <span className="cl-pr-tool-lbl">Key</span>
          <select
            className="cl-select cl-select-xs"
            value={keyRoot}
            onChange={(e) => {
              const value = Number(e.target.value);
              onKeyChange?.(value);
              onSettingsChange({ key: value });
            }}
            aria-label="Auto-Tune MIDI key"
          >
            {NOTE_NAMES.map((name, index) => (
              <option key={name} value={index}>
                {name}
              </option>
            ))}
          </select>
          <select
            className="cl-select cl-select-xs"
            value={scale}
            onChange={(e) => {
              const value = e.target.value as ScaleId;
              onScaleChange?.(value);
              onSettingsChange({
                scale: value,
                mode: value === "chromatic" ? "chromatic" : "scale",
              });
            }}
            aria-label="Auto-Tune MIDI scale"
          >
            {(Object.keys(SCALES) as ScaleId[]).map((id) => (
              <option key={id} value={id}>
                {SCALE_LABELS[id]}
              </option>
            ))}
          </select>
        </div>

        <div className="cl-at-midi-group">
          <span className="cl-pr-tool-lbl">Strength</span>
          <input
            type="range"
            className="cl-pan-slider"
            min={0}
            max={1}
            step={0.01}
            value={settings.strength}
            onChange={(e) => onSettingsChange({ strength: Number(e.target.value) })}
            aria-label="Auto-Tune MIDI strength"
            title="0 leaves the performance alone · 100% fully scale-corrects each note"
          />
          <EditableNumber
            className="cl-pr-badge"
            value={settings.strength}
            min={0}
            max={1}
            step={0.01}
            format={(v) => `${Math.round(v * 100)}%`}
            ariaLabel="Auto-Tune MIDI strength percentage"
            onChange={(v) => onSettingsChange({ strength: v })}
          />
        </div>

        <div className="cl-at-midi-group">
          <span className="cl-pr-tool-lbl">Range</span>
          <select
            className="cl-select cl-select-xs"
            value={settings.rangeSemitones}
            onChange={(e) => onSettingsChange({ rangeSemitones: Number(e.target.value) })}
            aria-label="Auto-Tune MIDI correction range"
            title="Notes further than this from the scale/chord are left alone"
          >
            {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                ±{n} st
              </option>
            ))}
          </select>
        </div>

        <div className="cl-at-midi-group">
          <span className="cl-pr-tool-lbl">Humanize</span>
          <input
            type="range"
            className="cl-pan-slider"
            min={0}
            max={1}
            step={0.01}
            value={settings.humanize}
            onChange={(e) => onSettingsChange({ humanize: Number(e.target.value) })}
            aria-label="Auto-Tune MIDI humanize"
            title="Relaxes sustained notes and adds deterministic note-to-note variation"
          />
          <EditableNumber
            className="cl-pr-badge"
            value={settings.humanize}
            min={0}
            max={1}
            step={0.01}
            format={(v) => `${Math.round(v * 100)}%`}
            ariaLabel="Auto-Tune MIDI humanize percentage"
            onChange={(v) => onSettingsChange({ humanize: v })}
          />
        </div>

        <div className="cl-at-midi-group">
          <span className="cl-pr-tool-lbl">Transition</span>
          <select
            className="cl-select cl-select-xs"
            value={settings.transitionMs}
            onChange={(e) => onSettingsChange({ transitionMs: Number(e.target.value) })}
            aria-label="Auto-Tune MIDI target transition"
            title="Glide time advertised to the live node when the target note changes"
          >
            {TRANSITION_OPTIONS.map((ms) => (
              <option key={ms} value={ms}>
                {ms} ms
              </option>
            ))}
            {!TRANSITION_OPTIONS.includes(settings.transitionMs) && (
              <option value={settings.transitionMs}>{settings.transitionMs} ms</option>
            )}
          </select>
        </div>

        <button
          className={`cl-chip ${chordOn ? "active" : ""}`}
          onClick={() =>
            onSettingsChange({
              chordPitchClasses: chordOn ? [] : selectedPitchClasses,
            })
          }
          disabled={!chordOn && selectedPitchClasses.length === 0}
          title={
            selectedPitchClasses.length > 0
              ? "Use the selected notes' pitch classes as chord tones"
              : "Select two or more notes to define a chord"
          }
          aria-pressed={chordOn}
        >
          Chord {chordOn ? `(${settings.chordPitchClasses.length})` : "off"}
        </button>
      </div>

      <div className="cl-at-midi-row cl-at-midi-follow">
        <label className={`cl-at-midi-follow-toggle ${followToggleDisabled ? "disabled" : ""}`}>
          <input
            type="checkbox"
            checked={followEnabled}
            disabled={followToggleDisabled}
            onChange={(e) => onFollowChange(e.target.checked)}
          />
          MIDI follow
        </label>
        <span className="cl-pr-tool-lbl">Target</span>
        <select
          className="cl-select cl-select-xs"
          value={followSource}
          onChange={(e) => onFollowSourceChange(e.target.value as "track" | "selection")}
          aria-label="Auto-Tune MIDI follow source"
          disabled={!followEnabled}
          title="Feed the live Auto-Tune node a target melody from this track or the selection"
        >
          <option value="track">Whole track</option>
          <option value="selection">Selection</option>
        </select>
        <span className="cl-at-midi-target">
          {!followEnabled
            ? "Off"
            : followNotes.length > 0
              ? `${followNotes.length} target note${followNotes.length === 1 ? "" : "s"}${
                  targetNow ? ` · now ${midiName(targetNow.midi)}` : ""
                }`
              : "No notes to follow"}
        </span>
        {followEnabled && followNotes.length > 0 && (
          <span className="cl-at-midi-badge live">LIVE TARGET</span>
        )}
      </div>

      <div className="cl-at-midi-row cl-at-midi-status" aria-live="polite">
        <span>
          Selection: {preview.selectionChanged} of {preview.selectionTotal} note
          {preview.selectionTotal === 1 ? "" : "s"} would change
        </span>
        <span>
          Track: {preview.trackChanged} of {preview.trackTotal} note
          {preview.trackTotal === 1 ? "" : "s"} would change
        </span>
        {preview.outsideRange > 0 && <span>{preview.outsideRange} outside ±{settings.rangeSemitones} st</span>}
        {chromatic && <span>Chromatic — no correction</span>}
        {message && <span className="cl-at-midi-message">{message}</span>}
      </div>
    </div>
  );
};

export default AutotuneMidiPanel;
