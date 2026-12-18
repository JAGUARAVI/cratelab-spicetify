import React, { useEffect, useMemo, useState } from "react";
import { NOTE_NAMES, SCALES, SCALE_LABELS, type ScaleId } from "../arrangement/scales";
import {
  CONTROLLER_PRESETS,
  controllerName,
  describeMidiTarget,
  type MidiCcMapping,
  type MidiControlTarget,
  type MidiCurve,
  type MidiTrackParam,
  type MidiTransportAction,
} from "../midi";
import { midiMappingStore } from "../midi/mappingStore";
import { midiMonitor } from "../midi/monitor";
import type { MidiInputDevice } from "../midi/input";
import type { MidiClockState } from "../midi/clock";

interface MidiPanelProps {
  devices: MidiInputDevice[];
  status: string;
  enabled: boolean;
  onToggleEnabled: () => void;
  onClose: () => void;
  selectedTrackName?: string;
  clockState?: MidiClockState | null;
}

const MACRO_TARGETS = [
  "tone",
  "attack",
  "release",
  "velocity",
  "level",
  "position",
  "unison",
  "detune",
  "density",
  "size",
  "spray",
  "pitch",
  "index",
  "lfo",
];

const INSTRUMENT_TARGETS: Array<{
  id: string;
  label: string;
  min: number;
  max: number;
  curve: MidiCurve;
}> = [
  { id: "filterCutoff", label: "Filter cutoff", min: 200, max: 16000, curve: "exp" },
  { id: "filterRes", label: "Resonance", min: 0.2, max: 14, curve: "linear" },
  { id: "ampAttack", label: "Amp attack", min: 0.002, max: 2, curve: "exp" },
  { id: "ampRelease", label: "Amp release", min: 0.05, max: 4, curve: "exp" },
  { id: "level", label: "Instrument level", min: 0, max: 1.4, curve: "linear" },
  { id: "pan", label: "Instrument pan", min: -1, max: 1, curve: "linear" },
  { id: "wtPosition", label: "Wavetable position", min: 0, max: 1, curve: "linear" },
  { id: "grainDensity", label: "Grain density", min: 2, max: 80, curve: "linear" },
  { id: "fmIndexScale", label: "FM index", min: 0, max: 2, curve: "linear" },
];

const TRACK_TARGETS: Array<{ id: MidiTrackParam; label: string; min: number; max: number }> = [
  { id: "volume", label: "Track volume", min: 0, max: 1.5 },
  { id: "pan", label: "Track pan", min: -1, max: 1 },
  { id: "filterCutoff", label: "Track filter", min: 120, max: 12000 },
  { id: "send", label: "FX send", min: 0, max: 1 },
];

const TRANSPORT_TARGETS: Array<{ id: MidiTransportAction; label: string }> = [
  { id: "play", label: "Play" },
  { id: "stop", label: "Stop" },
  { id: "record", label: "Record" },
  { id: "tapTempo", label: "Tap tempo" },
  { id: "loop", label: "Loop" },
];

function useMappingRevision(): number {
  const [revision, setRevision] = useState(() => midiMappingStore.getRevision());
  useEffect(() => midiMappingStore.subscribe(() => setRevision(midiMappingStore.getRevision())), []);
  return revision;
}

function useMonitorRevision(): number {
  const [revision, setRevision] = useState(() => midiMonitor.getRevision());
  useEffect(() => midiMonitor.subscribe(() => setRevision(midiMonitor.getRevision())), []);
  return revision;
}

function targetSummary(target: MidiControlTarget): string {
  return describeMidiTarget(target);
}

function mappingTargetOptions(target: MidiControlTarget): {
  kind: "macro" | "instrumentParam" | "trackParam" | "transport";
  value: string;
} {
  if (target.kind === "macro") return { kind: "macro", value: target.macroId };
  if (target.kind === "instrumentParam") return { kind: "instrumentParam", value: target.param };
  if (target.kind === "trackParam") return { kind: "trackParam", value: target.param };
  return { kind: "transport", value: target.action };
}

const MidiPanel: React.FC<MidiPanelProps> = ({
  devices,
  status,
  enabled,
  onToggleEnabled,
  onClose,
  selectedTrackName,
  clockState,
}) => {
  useMappingRevision();
  const monitorRevision = useMonitorRevision();
  const state = midiMappingStore.snapshot();
  const learn = midiMappingStore.getLearnTarget();
  const [learnKind, setLearnKind] = useState<"macro" | "instrumentParam" | "trackParam" | "transport">(
    "macro"
  );
  const [learnValue, setLearnValue] = useState("tone");
  const [learnChannel, setLearnChannel] = useState<string>("any");
  const [mappingError, setMappingError] = useState<string | null>(null);
  const [monitorFilter, setMonitorFilter] = useState<"all" | "notes" | "cc">("all");

  const recent = useMemo(
    () => ({
      entries: midiMonitor.recent(40).filter((entry) => {
        if (monitorFilter === "all") return true;
        if (monitorFilter === "notes") {
          return entry.event.type === "noteOn" || entry.event.type === "noteOff";
        }
        return entry.event.type === "controlChange";
      }),
      revision: monitorRevision,
    }),
    [monitorRevision, monitorFilter]
  );

  const learnTarget = (): MidiControlTarget => {
    if (learnKind === "macro") return { kind: "macro", macroId: learnValue };
    if (learnKind === "instrumentParam") {
      const target = INSTRUMENT_TARGETS.find((item) => item.id === learnValue) || INSTRUMENT_TARGETS[0];
      return {
        kind: "instrumentParam",
        param: target.id,
        min: target.min,
        max: target.max,
      };
    }
    if (learnKind === "trackParam") {
      const target = TRACK_TARGETS.find((item) => item.id === learnValue) || TRACK_TARGETS[0];
      return {
        kind: "trackParam",
        param: target.id,
        min: target.min,
        max: target.max,
      };
    }
    return {
      kind: "transport",
      action: (TRANSPORT_TARGETS.find((item) => item.id === learnValue) || TRANSPORT_TARGETS[0]).id,
    };
  };

  const targetValueOptions =
    learnKind === "macro"
      ? MACRO_TARGETS.map((id) => ({ id, label: id }))
      : learnKind === "instrumentParam"
        ? INSTRUMENT_TARGETS.map((item) => ({ id: item.id, label: item.label }))
        : learnKind === "trackParam"
          ? TRACK_TARGETS.map((item) => ({ id: item.id, label: item.label }))
          : TRANSPORT_TARGETS.map((item) => ({ id: item.id, label: item.label }));

  const changeLearnKind = (kind: typeof learnKind) => {
    setLearnKind(kind);
    const first =
      kind === "macro"
        ? MACRO_TARGETS[0]
        : kind === "instrumentParam"
          ? INSTRUMENT_TARGETS[0].id
          : kind === "trackParam"
            ? TRACK_TARGETS[0].id
            : TRANSPORT_TARGETS[0].id;
    setLearnValue(first);
  };

  const startLearn = () => {
    setMappingError(null);
    const target = learnTarget();
    midiMappingStore.beginLearn(
      target,
      learnChannel === "any" ? null : Number(learnChannel),
      `${targetSummary(target)}${selectedTrackName ? ` · ${selectedTrackName}` : ""}`
    );
  };

  const updateMapping = (mapping: MidiCcMapping, patch: Partial<MidiCcMapping>) => {
    const next = { ...mapping, ...patch, target: { ...mapping.target } };
    const ok = midiMappingStore.upsertMapping(next);
    if (!ok.mappings.some((item) => item.id === next.id)) {
      setMappingError("That mapping is not valid.");
    }
  };

  return (
    <div className="cl-midi-panel" role="dialog" aria-label="MIDI controllers and sync">
      <div className="cl-midi-head">
        <div>
          <div className="cl-synth-brand">MIDI &amp; CONTROLLERS</div>
          <div className="cl-instrument-sub">
            {selectedTrackName ? `Selected track: ${selectedTrackName}` : "Select a synth or instrument track to play"}
          </div>
        </div>
        <div className="cl-midi-head-actions">
          <button
            className={`cl-btn cl-btn-xs ${enabled ? "cl-btn-accent" : ""}`}
            onClick={onToggleEnabled}
          >
            {enabled ? "MIDI input on" : "Enable MIDI input"}
          </button>
          <button className="cl-btn cl-btn-xs" onClick={onClose} aria-label="Close MIDI panel">
            Close
          </button>
        </div>
      </div>

      <div className="cl-midi-status">
        <span className={`cl-content-pill ${enabled ? "ready" : "idle"}`}>{status}</span>
        {clockState && enabled && (
          <span className="cl-midi-clock" aria-live="polite">
            External clock {clockState.bpm > 0 ? `${clockState.bpm.toFixed(1)} BPM` : "waiting"}
            {clockState.running ? " · running" : ""}
          </span>
        )}
      </div>

      <div className="cl-midi-grid">
        <section className="cl-synth-card" aria-label="MIDI inputs">
          <div className="cl-synth-card-title">Inputs</div>
          {devices.length === 0 ? (
            <div className="cl-empty-state">
              {enabled
                ? "No MIDI inputs detected. Connect a controller; devices appear automatically."
                : "MIDI input is off. Enable it to connect a controller."}
            </div>
          ) : (
            <div className="cl-midi-device-list">
              {devices.map((device) => (
                <div className="cl-midi-device" key={device.id}>
                  <span className={`cl-midi-dot ${device.state === "connected" ? "on" : ""}`} />
                  <div>
                    <strong>{device.name}</strong>
                    <div className="cl-instrument-card-meta">
                      {device.manufacturer || "MIDI"} · {device.state}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="cl-synth-card-title" style={{ marginTop: 12 }}>Controller preset</div>
          <div className="cl-param-row">
            <label htmlFor="cl-midi-preset">Preset</label>
            <select
              id="cl-midi-preset"
              className="cl-select cl-select-xs"
              value={state.presetId}
              onChange={(event) => midiMappingStore.applyPreset(event.target.value)}
            >
              {CONTROLLER_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.name}
                </option>
              ))}
            </select>
          </div>
          <p className="cl-instrument-note">
            {CONTROLLER_PRESETS.find((preset) => preset.id === state.presetId)?.description}
          </p>

          <div className="cl-synth-card-title" style={{ marginTop: 12 }}>MPE / aftertouch</div>
          <label className="cl-midi-check">
            <input
              type="checkbox"
              checked={state.mpe.enabled}
              onChange={(event) => midiMappingStore.setMpe({ enabled: event.target.checked })}
            />
            MPE zone
          </label>
          <div className="cl-midi-inline">
            <label>
              Zone
              <select
                className="cl-select cl-select-xs"
                value={state.mpe.zone}
                disabled={!state.mpe.enabled}
                onChange={(event) =>
                  midiMappingStore.setMpe({ zone: event.target.value === "upper" ? "upper" : "lower" })
                }
              >
                <option value="lower">Lower</option>
                <option value="upper">Upper</option>
              </select>
            </label>
            <label>
              Members
              <input
                type="number"
                className="cl-input cl-input-xs"
                min={0}
                max={15}
                value={state.mpe.memberCount}
                disabled={!state.mpe.enabled}
                onChange={(event) =>
                  midiMappingStore.setMpe({ memberCount: Number(event.target.value) })
                }
              />
            </label>
            <label>
              Bend ±
              <input
                type="number"
                className="cl-input cl-input-xs"
                min={1}
                max={96}
                value={state.mpe.bendRangeSemitones}
                disabled={!state.mpe.enabled}
                onChange={(event) =>
                  midiMappingStore.setMpe({ bendRangeSemitones: Number(event.target.value) })
                }
              />
            </label>
          </div>
          <p className="cl-instrument-note">
            Channel pressure and poly aftertouch drive voice expression even without MPE. MPE
            assigns pitch bend and pressure per note on member channels.
          </p>
        </section>

        <section className="cl-synth-card" aria-label="MIDI clock and note snap">
          <div className="cl-synth-card-title">Clock &amp; sync</div>
          <label className="cl-midi-check">
            <input
              type="checkbox"
              checked={state.clock.followBpm}
              onChange={(event) => midiMappingStore.setClock({ followBpm: event.target.checked })}
            />
            Follow external tempo (24 PPQN)
          </label>
          <label className="cl-midi-check">
            <input
              type="checkbox"
              checked={state.clock.followTransport}
              onChange={(event) =>
                midiMappingStore.setClock({ followTransport: event.target.checked })
              }
            />
            Follow start / stop / continue
          </label>
          <p className="cl-instrument-note">
            Web MIDI delivers clock bytes but no scheduling callback. CrateLab derives the tempo
            from pulse spacing and starts the transport on START; it is not a sample-accurate
            slave clock.
          </p>

          <div className="cl-synth-card-title" style={{ marginTop: 12 }}>Note snap (Auto-Tune)</div>
          <label className="cl-midi-check">
            <input
              type="checkbox"
              checked={state.snapNotes}
              onChange={(event) => midiMappingStore.setSnapNotes(event.target.checked)}
            />
            Snap incoming notes to key / scale
          </label>
          <div className="cl-midi-inline">
            <label>
              Key
              <select
                className="cl-select cl-select-xs"
                value={state.snapSettings.key}
                onChange={(event) =>
                  midiMappingStore.setSnapSettings({ key: Number(event.target.value) })
                }
              >
                {NOTE_NAMES.map((name, index) => (
                  <option key={name} value={index}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Scale
              <select
                className="cl-select cl-select-xs"
                value={state.snapSettings.scale}
                onChange={(event) =>
                  midiMappingStore.setSnapSettings({ scale: event.target.value as ScaleId })
                }
              >
                {(Object.keys(SCALES) as ScaleId[]).map((scale) => (
                  <option key={scale} value={scale}>
                    {SCALE_LABELS[scale]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="cl-midi-inline">
            <label>
              Strength
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={state.snapSettings.strength}
                onChange={(event) =>
                  midiMappingStore.setSnapSettings({ strength: Number(event.target.value) })
                }
              />
            </label>
            <label>
              Range
              <input
                type="range"
                min={0}
                max={12}
                step={1}
                value={state.snapSettings.rangeSemitones}
                onChange={(event) =>
                  midiMappingStore.setSnapSettings({ rangeSemitones: Number(event.target.value) })
                }
              />
            </label>
          </div>
          <p className="cl-instrument-note">
            Snap uses the same scale/chord targeting as the Auto-Tune MIDI tools. Notes outside the
            correction range are left alone, never guessed into a different key.
          </p>
        </section>
      </div>

      <section className="cl-synth-card" aria-label="CC mappings">
        <div className="cl-synth-card-title">CC learn &amp; mappings</div>
        <div className="cl-midi-learn">
          <select
            className="cl-select cl-select-xs"
            value={learnKind}
            onChange={(event) => changeLearnKind(event.target.value as typeof learnKind)}
            aria-label="Learn target type"
          >
            <option value="macro">Macro</option>
            <option value="instrumentParam">Instrument parameter</option>
            <option value="trackParam">Track parameter</option>
            <option value="transport">Transport</option>
          </select>
          <select
            className="cl-select cl-select-xs"
            value={learnValue}
            onChange={(event) => setLearnValue(event.target.value)}
            aria-label="Learn target"
          >
            {targetValueOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          <select
            className="cl-select cl-select-xs"
            value={learnChannel}
            onChange={(event) => setLearnChannel(event.target.value)}
            aria-label="Learn channel"
          >
            <option value="any">Any channel</option>
            {Array.from({ length: 16 }, (_, index) => (
              <option key={index} value={String(index)}>
                Channel {index + 1}
              </option>
            ))}
          </select>
          {learn ? (
            <button className="cl-btn cl-btn-xs cl-btn-accent" onClick={() => midiMappingStore.cancelLearn()}>
              Listening… move a knob (cancel)
            </button>
          ) : (
            <button className="cl-btn cl-btn-xs" onClick={startLearn}>
              Learn CC
            </button>
          )}
        </div>
        {mappingError && (
          <div className="cl-instrument-error" role="alert">
            {mappingError}
          </div>
        )}
        {state.mappings.length === 0 ? (
          <div className="cl-empty-state">No CC mappings. Use Learn to bind a knob.</div>
        ) : (
          <div className="cl-midi-table">
            <div className="cl-midi-row cl-midi-row-head">
              <span>CC</span>
              <span>Target</span>
              <span>Range</span>
              <span>Curve</span>
              <span />
            </div>
            {state.mappings.map((mapping) => {
              const options = mappingTargetOptions(mapping.target);
              return (
                <div className="cl-midi-row" key={mapping.id}>
                  <span className="cl-midi-cc">
                    <strong>{controllerName(mapping.cc)}</strong>
                    <em>
                      {mapping.channel === null ? "any ch" : `ch ${mapping.channel + 1}`}
                    </em>
                  </span>
                  <span className="cl-midi-target">
                    <select
                      className="cl-select cl-select-xs"
                      value={options.kind}
                      onChange={(event) => {
                        const kind = event.target.value;
                        const next: MidiControlTarget =
                          kind === "macro"
                            ? { kind: "macro", macroId: "tone" }
                            : kind === "instrumentParam"
                              ? {
                                  kind: "instrumentParam",
                                  param: "filterCutoff",
                                  min: 200,
                                  max: 16000,
                                }
                              : kind === "trackParam"
                                ? { kind: "trackParam", param: "volume", min: 0, max: 1.5 }
                                : { kind: "transport", action: "play" };
                        updateMapping(mapping, {
                          target: next,
                          min: kind === "instrumentParam" ? 200 : kind === "trackParam" ? 0 : 0,
                          max:
                            kind === "instrumentParam"
                              ? 16000
                              : kind === "trackParam"
                                ? 1.5
                                : 1,
                          curve: kind === "instrumentParam" ? "exp" : "linear",
                        });
                      }}
                      aria-label={`Target type for ${controllerName(mapping.cc)}`}
                    >
                      <option value="macro">Macro</option>
                      <option value="instrumentParam">Instrument</option>
                      <option value="trackParam">Track</option>
                      <option value="transport">Transport</option>
                    </select>
                    <select
                      className="cl-select cl-select-xs"
                      value={options.value}
                      onChange={(event) => {
                        if (options.kind === "macro") {
                          updateMapping(mapping, {
                            target: { kind: "macro", macroId: event.target.value },
                          });
                        } else if (options.kind === "instrumentParam") {
                          const target =
                            INSTRUMENT_TARGETS.find((item) => item.id === event.target.value) ||
                            INSTRUMENT_TARGETS[0];
                          updateMapping(mapping, {
                            target: {
                              kind: "instrumentParam",
                              param: target.id,
                              min: target.min,
                              max: target.max,
                            },
                            min: target.min,
                            max: target.max,
                            curve: target.curve,
                          });
                        } else if (options.kind === "trackParam") {
                          const target =
                            TRACK_TARGETS.find((item) => item.id === event.target.value) ||
                            TRACK_TARGETS[0];
                          updateMapping(mapping, {
                            target: {
                              kind: "trackParam",
                              param: target.id,
                              min: target.min,
                              max: target.max,
                            },
                            min: target.min,
                            max: target.max,
                          });
                        } else {
                          updateMapping(mapping, {
                            target: {
                              kind: "transport",
                              action: event.target.value as MidiTransportAction,
                            },
                          });
                        }
                      }}
                      aria-label={`Target for ${controllerName(mapping.cc)}`}
                    >
                      {options.kind === "macro" &&
                        MACRO_TARGETS.map((id) => (
                          <option key={id} value={id}>
                            {id}
                          </option>
                        ))}
                      {options.kind === "instrumentParam" &&
                        INSTRUMENT_TARGETS.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                      {options.kind === "trackParam" &&
                        TRACK_TARGETS.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                      {options.kind === "transport" &&
                        TRANSPORT_TARGETS.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                    </select>
                  </span>
                  <span className="cl-midi-range">
                    {mapping.target.kind === "transport" ? (
                      <em>momentary</em>
                    ) : (
                      <>
                        <input
                          type="number"
                          className="cl-input cl-input-xs"
                          value={mapping.min}
                          onChange={(event) =>
                            updateMapping(mapping, { min: Number(event.target.value) })
                          }
                          aria-label="Mapping minimum"
                        />
                        <span>–</span>
                        <input
                          type="number"
                          className="cl-input cl-input-xs"
                          value={mapping.max}
                          onChange={(event) =>
                            updateMapping(mapping, { max: Number(event.target.value) })
                          }
                          aria-label="Mapping maximum"
                        />
                      </>
                    )}
                  </span>
                  <span>
                    <select
                      className="cl-select cl-select-xs"
                      value={mapping.curve}
                      disabled={mapping.target.kind === "transport"}
                      onChange={(event) =>
                        updateMapping(mapping, { curve: event.target.value as MidiCurve })
                      }
                      aria-label="Mapping curve"
                    >
                      <option value="linear">Linear</option>
                      <option value="exp">Exp</option>
                      <option value="log">Log</option>
                    </select>
                  </span>
                  <button
                    className="cl-btn cl-btn-xs"
                    onClick={() => midiMappingStore.removeMapping(mapping.id)}
                    aria-label={`Remove ${controllerName(mapping.cc)} mapping`}
                  >
                    ✕
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="cl-synth-card" aria-label="MIDI monitor">
        <div className="cl-synth-card-title">
          MIDI monitor
          <span className="cl-midi-monitor-stats">
            {midiMonitor.stats().total} recent · {midiMonitor.stats().cc} CC
          </span>
        </div>
        <div className="cl-midi-monitor-tools">
          <div className="cl-chip-row">
            {(["all", "notes", "cc"] as const).map((filter) => (
              <button
                key={filter}
                className={`cl-chip ${monitorFilter === filter ? "active" : ""}`}
                onClick={() => setMonitorFilter(filter)}
              >
                {filter === "all" ? "All" : filter === "notes" ? "Notes" : "CC"}
              </button>
            ))}
          </div>
          <button className="cl-btn cl-btn-xs" onClick={() => midiMonitor.clear()}>
            Clear
          </button>
        </div>
        <div className="cl-midi-monitor" aria-live="polite">
          {recent.entries.length === 0 ? (
            <div className="cl-empty-state">Move a control or play a note to see messages.</div>
          ) : (
            recent.entries.map((entry) => (
              <div className="cl-midi-monitor-row" key={entry.id}>
                <span className="cl-midi-monitor-time">
                  {(entry.receivedAt / 1000).toFixed(2)}s
                </span>
                <span className="cl-midi-monitor-text">{entry.text}</span>
                <span className="cl-midi-monitor-source">{entry.source}</span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
};

export default MidiPanel;
