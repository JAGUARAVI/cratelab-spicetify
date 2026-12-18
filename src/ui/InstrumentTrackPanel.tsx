import React, { useEffect, useMemo, useState } from "react";
import { audioEngine } from "../audio/AudioEngine";
import type { ChordTrackState, DawTrack, GrooveTemplate, SynthStep } from "../types";
import { defaultTrackInstrument } from "../instruments/resolve";
import { prepareInstrumentState } from "../instruments/engine";
import { formatInstrumentError } from "../instruments/errors";
import InstrumentBrowser from "./InstrumentBrowser";
import InstrumentStudio from "./InstrumentStudio";
import { SynthStudio } from "./SynthStudio";

interface InstrumentTrackPanelProps {
  track: DawTrack;
  bars: number;
  stepsPerBar?: number;
  currentBeat?: number;
  currentStep16: number;
  currentBar: number;
  isPlaying: boolean;
  onUpdateTrack: (patch: Partial<DawTrack>) => void;
  onBeginEdit?: () => void;
  ghostSteps?: SynthStep[];
  onSeekBeat?: (beat: number) => void;
  chordTrack?: ChordTrackState;
  grooves?: GrooveTemplate[];
  onSaveGroove?: (template: GrooveTemplate) => void;
}

/**
 * Synth-track detail surface. A track can host either NovaSynth or a library
 * instrument; both states survive switching so the user never loses a patch.
 */
const InstrumentTrackPanel: React.FC<InstrumentTrackPanelProps> = ({
  track,
  bars,
  stepsPerBar,
  currentBeat,
  currentStep16,
  currentBar,
  isPlaying,
  onUpdateTrack,
  onBeginEdit,
  ghostSteps,
  onSeekBeat,
  chordTrack,
  grooves,
  onSaveGroove,
}) => {
  const hasInstrument = Boolean(track.instrument && track.instrument.enabled !== false);
  const [mode, setMode] = useState<"synth" | "instrument">(hasInstrument ? "instrument" : "synth");
  const [showBrowser, setShowBrowser] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (track.instrument?.enabled !== false && track.instrument) {
      let cancelled = false;
      const ctx = audioEngine.ensureContext();
      prepareInstrumentState(ctx, track.instrument)
        .then((result) => {
          if (!cancelled) setError(result.error || null);
        })
        .catch((err) => {
          if (!cancelled) setError(formatInstrumentError(err));
        });
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [track.instrument?.instrumentId, track.instrument?.presetId, track.instrument?.enabled]);

  const state = track.instrument;
  const activePreset = useMemo(
    () => (state && state.enabled !== false ? state.presetId : null),
    [state]
  );

  const selectInstrument = (instrumentId: string, presetId: string) => {
    const next = defaultTrackInstrument(instrumentId, presetId);
    onBeginEdit?.();
    onUpdateTrack({ instrument: next });
    setMode("instrument");
    setShowBrowser(false);
    const ctx = audioEngine.ensureContext();
    void prepareInstrumentState(ctx, next).then((result) => setError(result.error || null));
  };

  const disableInstrument = () => {
    onBeginEdit?.();
    if (track.instrument) {
      onUpdateTrack({ instrument: { ...track.instrument, enabled: false } });
    }
    setMode("synth");
    setShowBrowser(false);
  };

  const enableInstrument = () => {
    if (!track.instrument) {
      setMode("instrument");
      setShowBrowser(true);
      return;
    }
    onBeginEdit?.();
    onUpdateTrack({ instrument: { ...track.instrument, enabled: true } });
    setMode("instrument");
  };

  const showingInstrument = mode === "instrument" && hasInstrument;

  return (
    <div className="cl-instrument-panel">
      <div className="cl-instrument-mode-bar">
        <div className="cl-synth-tabs">
          <button
            className={`cl-tab-pill ${mode === "synth" ? "active" : ""}`}
            onClick={() => {
              setMode("synth");
              setShowBrowser(false);
            }}
          >
            NovaSynth
          </button>
          <button
            className={`cl-tab-pill ${mode === "instrument" ? "active" : ""}`}
            onClick={enableInstrument}
          >
            Instrument
          </button>
        </div>
        {mode === "instrument" && hasInstrument && (
          <>
            <span className="cl-instrument-sub">
              {track.instrument?.instrumentId} · {track.instrument?.presetId}
            </span>
            <button className="cl-btn cl-btn-xs" onClick={() => setShowBrowser(true)}>
              Browse…
            </button>
          </>
        )}
        {mode === "synth" && track.instrument && (
          <button className="cl-btn cl-btn-xs" onClick={enableInstrument}>
            Re-enable {track.instrument.instrumentId.split(".").slice(-1)[0]}
          </button>
        )}
        {mode === "synth" && !track.instrument && (
          <button className="cl-btn cl-btn-xs cl-btn-accent" onClick={() => setShowBrowser(true)}>
            Browse instruments
          </button>
        )}
        {activePreset && <span className="cl-content-pill ready">Instrument active</span>}
      </div>
      {error && (
        <div className="cl-instrument-error" role="alert">
          {error}
        </div>
      )}

      {showBrowser ? (
        <InstrumentBrowser
          current={track.instrument}
          onSelect={selectInstrument}
          onClose={() => {
            setShowBrowser(false);
            if (!track.instrument) setMode("synth");
          }}
          onDisableInstrument={disableInstrument}
        />
      ) : showingInstrument ? (
        <InstrumentStudio
          track={track}
          bars={bars}
          stepsPerBar={stepsPerBar}
          currentBeat={currentBeat}
          currentStep16={currentStep16}
          currentBar={currentBar}
          isPlaying={isPlaying}
          onUpdateTrack={onUpdateTrack}
          onBeginEdit={onBeginEdit}
          ghostSteps={ghostSteps}
          onSeekBeat={onSeekBeat}
          onOpenBrowser={() => setShowBrowser(true)}
        />
      ) : (
        <SynthStudio
          track={track}
          bars={bars}
          stepsPerBar={stepsPerBar}
          currentBeat={currentBeat}
          currentStep16={currentStep16}
          currentBar={currentBar}
          isPlaying={isPlaying}
          onUpdateTrack={onUpdateTrack}
          onBeginEdit={onBeginEdit}
          ghostSteps={ghostSteps}
          onSeekBeat={onSeekBeat}
          chordTrack={chordTrack}
          grooves={grooves}
          onSaveGroove={onSaveGroove}
        />
      )}
    </div>
  );
};

export default InstrumentTrackPanel;
