import React from "react";
import { KeyboardLayout, PlayMode, Slice } from "../types";

interface PadKeyboardProps {
  slices: Slice[];
  selectedSliceId: string | null;
  activeSliceIds: Set<string>;
  activeChromaticNotes: Set<number>;
  playMode: PlayMode;
  layout: KeyboardLayout;
  octaveShift: number;
  cuePoints: number[];
  onPlayModeChange: (mode: PlayMode) => void;
  onLayoutChange: (layout: KeyboardLayout) => void;
  onOctaveShiftChange: (oct: number) => void;
  onPadDown: (slice: Slice) => void;
  onPadUp: (slice: Slice) => void;
  onChromaticDown: (semitone: number) => void;
  onChromaticUp: (semitone: number) => void;
  onStampCue: () => void;
  onTriggerCue: (sec: number) => void;
  onClearCues: () => void;
}

const CHROMATIC_NOTES = [
  { semi: 0, label: "C", key: "Z", black: false },
  { semi: 1, label: "C#", key: "S", black: true },
  { semi: 2, label: "D", key: "X", black: false },
  { semi: 3, label: "D#", key: "D", black: true },
  { semi: 4, label: "E", key: "C", black: false },
  { semi: 5, label: "F", key: "V", black: false },
  { semi: 6, label: "F#", key: "G", black: true },
  { semi: 7, label: "G", key: "B", black: false },
  { semi: 8, label: "G#", key: "H", black: true },
  { semi: 9, label: "A", key: "N", black: false },
  { semi: 10, label: "A#", key: "J", black: true },
  { semi: 11, label: "B", key: "M", black: false },
  { semi: 12, label: "C+", key: "Q", black: false },
  { semi: 13, label: "C#+", key: "2", black: true },
  { semi: 14, label: "D+", key: "W", black: false },
  { semi: 15, label: "D#+", key: "3", black: true },
  { semi: 16, label: "E+", key: "E", black: false },
  { semi: 17, label: "F+", key: "R", black: false },
  { semi: 18, label: "F#+", key: "5", black: true },
  { semi: 19, label: "G+", key: "T", black: false },
  { semi: 20, label: "G#+", key: "6", black: true },
  { semi: 21, label: "A+", key: "Y", black: false },
  { semi: 22, label: "A#+", key: "7", black: true },
  { semi: 23, label: "B+", key: "U", black: false },
];

export const PadKeyboard: React.FC<PadKeyboardProps> = ({
  slices,
  selectedSliceId,
  activeSliceIds,
  activeChromaticNotes,
  playMode,
  layout,
  octaveShift,
  cuePoints,
  onPlayModeChange,
  onLayoutChange,
  onOctaveShiftChange,
  onPadDown,
  onPadUp,
  onChromaticDown,
  onChromaticUp,
  onStampCue,
  onTriggerCue,
  onClearCues,
}) => {
  const padCount = layout === "mpc16" ? 16 : 32;

  return (
    <div className="cl-pads-panel" role="region" aria-label="Slice pads">
      <div className="cl-pads-toolbar">
        <div className="cl-segmented" role="group" aria-label="Pad mode">
          <button
            className={playMode === "slice" ? "active" : ""}
            aria-pressed={playMode === "slice"}
            onClick={() => onPlayModeChange("slice")}
          >
            Slice Pads
          </button>
          <button
            className={playMode === "chromatic" ? "active" : ""}
            aria-pressed={playMode === "chromatic"}
            onClick={() => onPlayModeChange("chromatic")}
          >
            Chromatic
          </button>
          <button
            className={playMode === "cue" ? "active" : ""}
            aria-pressed={playMode === "cue"}
            onClick={() => onPlayModeChange("cue")}
          >
            Spotify Cue
          </button>
        </div>

        {playMode === "slice" && (
          <div className="cl-segmented" role="group" aria-label="Pad layout">
            <button
              className={layout === "qwerty32" ? "active" : ""}
              aria-pressed={layout === "qwerty32"}
              onClick={() => onLayoutChange("qwerty32")}
            >
              32-Key
            </button>
            <button
              className={layout === "mpc16" ? "active" : ""}
              aria-pressed={layout === "mpc16"}
              onClick={() => onLayoutChange("mpc16")}
            >
              16-Pad
            </button>
          </div>
        )}

        {playMode === "chromatic" && (
          <div className="cl-octave-bar">
            <span>Octave {octaveShift >= 0 ? `+${octaveShift}` : octaveShift}</span>
            <button
              className="cl-btn cl-btn-sm"
              aria-label="Octave down"
              onClick={() => onOctaveShiftChange(Math.max(-2, octaveShift - 1))}
            >
              −
            </button>
            <button
              className="cl-btn cl-btn-sm"
              aria-label="Octave up"
              onClick={() => onOctaveShiftChange(Math.min(2, octaveShift + 1))}
            >
              +
            </button>
          </div>
        )}

        {playMode === "cue" && (
          <div className="cl-octave-bar">
            <button className="cl-btn cl-btn-sm cl-btn-primary" onClick={onStampCue}>
              + Stamp Cue
            </button>
            <button className="cl-btn cl-btn-sm" onClick={onClearCues}>
              Clear
            </button>
          </div>
        )}
      </div>

      {playMode === "slice" && (
        <div className={`cl-pad-grid ${layout === "mpc16" ? "cl-grid-4" : "cl-grid-8"}`}>
          {Array.from({ length: padCount }, (_, idx) => {
            const slice = slices[idx];
            if (!slice) {
              return (
                <div key={idx} className="cl-pad cl-pad-empty" aria-hidden="true">
                  <span className="cl-pad-idx">{idx + 1}</span>
                </div>
              );
            }
            const isActive = activeSliceIds.has(slice.id);
            const isSelected = slice.id === selectedSliceId;
            return (
              <button
                key={slice.id}
                className={`cl-pad ${isActive ? "cl-pad-lit" : ""} ${isSelected ? "cl-pad-selected" : ""}`}
                style={{
                  ["--pad-accent" as any]: slice.color,
                }}
                aria-label={`Pad ${idx + 1}: ${slice.name}, key ${slice.keyBinding ? slice.keyBinding.toUpperCase() : idx + 1}, ${(slice.end - slice.start).toFixed(2)} seconds`}
                aria-pressed={isActive}
                onMouseDown={() => onPadDown(slice)}
                onMouseUp={() => onPadUp(slice)}
                onMouseLeave={() => onPadUp(slice)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onPadDown(slice);
                  }
                }}
                onKeyUp={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onPadUp(slice);
                  }
                }}
              >
                <span className="cl-pad-bar" style={{ background: slice.color }} />
                <div className="cl-pad-top">
                  <kbd className="cl-pad-key">
                    {slice.keyBinding ? slice.keyBinding.toUpperCase() : idx + 1}
                  </kbd>
                  <div className="cl-pad-meta">
                    {slice.pitchSemitones !== 0 && (
                      <span className="cl-pad-pitch">
                        {slice.pitchSemitones > 0 ? `+${slice.pitchSemitones}` : slice.pitchSemitones}st
                      </span>
                    )}
                    {slice.reverse && <span className="cl-pad-rev">REV</span>}
                  </div>
                </div>
                <div className="cl-pad-name">{slice.name}</div>
                <div className="cl-pad-dur">{(slice.end - slice.start).toFixed(2)}s</div>
              </button>
            );
          })}
        </div>
      )}

      {playMode === "chromatic" && (
        <div className="cl-piano-wrap">
          <div className="cl-piano-hint">
            Play the selected chop across two octaves (Z–M lower, Q–P upper).
          </div>
          <div className="cl-piano-keys">
            {CHROMATIC_NOTES.map((n) => {
              const offset = n.semi + octaveShift * 12;
              const lit = activeChromaticNotes.has(offset);
              return (
                <button
                  key={n.semi}
                  className={`cl-piano-key ${n.black ? "black" : "white"} ${lit ? "lit" : ""}`}
                  aria-label={`Note ${n.label}, key ${n.key}${lit ? ", playing" : ""}`}
                  aria-pressed={lit}
                  onMouseDown={() => onChromaticDown(offset)}
                  onMouseUp={() => onChromaticUp(offset)}
                  onMouseLeave={() => onChromaticUp(offset)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onChromaticDown(offset);
                    }
                  }}
                  onKeyUp={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onChromaticUp(offset);
                    }
                  }}
                >
                  <span className="cl-piano-note">{n.label}</span>
                  <kbd>{n.key}</kbd>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {playMode === "cue" && (
        <div className="cl-cue-wrap">
          <p className="cl-piano-hint">
            Stamp timestamps from Spotify playback and trigger cues with keys 1–8 and Q–I.
          </p>
          <div className="cl-pad-grid cl-grid-8">
            {cuePoints.length === 0 ? (
              <div className="cl-cue-empty">No cue points stamped yet.</div>
            ) : (
              cuePoints.map((sec, i) => (
                <button
                  key={`${sec}-${i}`}
                  className="cl-pad cl-pad-cue"
                  onClick={() => onTriggerCue(sec)}
                >
                  <span className="cl-pad-bar" style={{ background: "var(--cl-accent)" }} />
                  <div className="cl-pad-top">
                    <kbd className="cl-pad-key">{i + 1}</kbd>
                  </div>
                  <div className="cl-pad-name">Cue {i + 1}</div>
                  <div className="cl-pad-dur">{sec.toFixed(2)}s</div>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
