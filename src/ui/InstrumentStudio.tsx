import React, { useEffect, useMemo, useRef, useState } from "react";
import { EditableNumber } from "./EditableNumber";
import { PianoRoll } from "./PianoRoll";
import {
  chordNotesFor,
  isTypingTarget,
  PLAY_CHORD_OPTIONS,
  playableOffsetFor,
  type PlayChordMode,
} from "./playableKeyboard";
import { audioEngine } from "../audio/AudioEngine";
import { midiName } from "../arrangement/scales";
import { instrumentContent, INSTRUMENT_CONTENT_FILES } from "../instruments/content";
import {
  FM_ALGORITHMS,
  FM_OPERATOR_SETS,
  WAVETABLE_TABLES,
  getInstrument,
} from "../instruments/definitions";
import { formatInstrumentError, InstrumentError } from "../instruments/errors";
import { buildGrainSchedule } from "../instruments/engine/granular";
import {
  instrumentReadyCount,
  prepareInstrumentState,
  triggerInstrumentNote,
} from "../instruments/engine";
import { resolveInstrument, stateToPreset } from "../instruments/resolve";
import { getPreset, presetsForInstrument } from "../instruments/presets";
import { presetsForInstrumentAll } from "../instruments/library";
import { saveUserPreset, deleteUserPreset } from "../instruments/userPresets";
import type {
  DawTrack,
  SynthStep,
} from "../types";
import type {
  FmContent,
  GranularContent,
  InstrumentMacro,
  InstrumentParams,
  InstrumentPreset,
  SampledInstrumentContent,
  TrackInstrumentState,
  WavetableContent,
} from "../instruments/types";

const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);

interface InstrumentStudioProps {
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
  onOpenBrowser: () => void;
}

const ParamSlider: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  hint?: string;
  onChange: (value: number) => void;
}> = ({ label, value, min, max, step, unit = "", hint, onChange }) => (
  <div className="cl-param-row" title={hint}>
    <label>{label}</label>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(event) => onChange(Number(event.target.value))}
    />
    <EditableNumber
      className="cl-param-val"
      value={value}
      min={min}
      max={max}
      step={step}
      format={(v) => `${step >= 1 ? Math.round(v) : v.toFixed(step >= 0.1 ? 1 : 2)}${unit}`}
      ariaLabel={`${label} value`}
      onChange={onChange}
    />
  </div>
);

function useContentTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => instrumentContent.subscribe(() => setTick((value) => value + 1)), []);
  return tick;
}

function macroTargets(engine: string): string[] {
  const common = [
    "filterCutoff",
    "filterRes",
    "filterEnvAmount",
    "filterAttack",
    "filterDecay",
    "filterSustain",
    "filterRelease",
    "ampAttack",
    "ampDecay",
    "ampSustain",
    "ampRelease",
    "level",
    "pan",
    "lfoRate",
    "lfoDepth",
    "velocitySensitivity",
    "keyTrack",
  ];
  if (engine === "sampled") return [...common, "startOffsetSec", "sampleGainDb"];
  if (engine === "wavetable")
    return [...common, "wtPosition", "wtUnison", "wtDetune", "wtSpread", "subLevel", "noiseLevel"];
  if (engine === "granular")
    return [
      ...common,
      "grainPosition",
      "grainScan",
      "grainSizeMs",
      "grainDensity",
      "grainSprayMs",
      "grainPitchSemis",
      "grainPitchJitter",
      "grainReverse",
      "grainSpread",
    ];
  if (engine === "fm")
    return [
      ...common,
      "fmIndexScale",
      "fmOp1Level",
      "fmOp2Level",
      "fmOp3Level",
      "fmOp4Level",
      "fmOp5Level",
      "fmOp6Level",
    ];
  return common;
}

const modTargets = macroTargets;

function macroValue(state: TrackInstrumentState, macro: InstrumentMacro): number {
  const value = state.macros[macro.id];
  return typeof value === "number" ? value : macro.defaultValue;
}

const InstrumentStudio: React.FC<InstrumentStudioProps> = (props) => {
  const {
    track,
    bars,
    stepsPerBar = 16,
    currentBeat = 0,
    currentStep16,
    currentBar,
    isPlaying,
    onUpdateTrack,
    onBeginEdit,
    ghostSteps,
    onSeekBeat,
    onOpenBrowser,
  } = props;
  const state = track.instrument;
  const [subTab, setSubTab] = useState<"roll" | "sound" | "macros" | "mod" | "info">("roll");
  const [status, setStatus] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [baseOctave, setBaseOctave] = useState(3);
  const [chordMode, setChordMode] = useState<PlayChordMode>("single");
  const playRootRef = useRef<HTMLDivElement | null>(null);
  const heldKeyboardKeysRef = useRef(new Set<string>());
  const contentTick = useContentTick();

  const resolved = useMemo(() => {
    if (!state) return null;
    try {
      return resolveInstrument(state);
    } catch (error) {
      return { error: formatInstrumentError(error) };
    }
  }, [state]);

  const contentError = resolved && "error" in resolved ? resolved.error : null;
  const instrument = resolved && "definition" in resolved ? resolved.definition : null;
  const preset = resolved && "preset" in resolved ? resolved.preset : null;
  const params: InstrumentParams = resolved && "params" in resolved ? resolved.params : {};

  useEffect(() => {
    if (!state) return;
    let cancelled = false;
    const ctx = audioEngine.ensureContext();
    prepareInstrumentState(ctx, state)
      .then((result) => {
        if (cancelled) return;
        setLoadError(result.error || null);
      })
      .catch((error) => {
        if (!cancelled) setLoadError(formatInstrumentError(error));
      });
    return () => {
      cancelled = true;
    };
  }, [state?.instrumentId, state?.presetId, state?.params?.grainSource]);

  if (!state || !instrument || !preset) {
    return (
      <div className="cl-instrument-studio">
        <div className="cl-instrument-error">
          {contentError || "This track has no instrument assigned."}
        </div>
        <button className="cl-btn cl-btn-xs" onClick={onOpenBrowser}>
          Browse instruments
        </button>
      </div>
    );
  }

  const patchState = (partial: Partial<TrackInstrumentState>) => {
    onUpdateTrack({ instrument: { ...state, ...partial } });
  };
  const setParam = (key: string, value: number | string | boolean) => {
    patchState({ params: { ...(state.params || {}), [key]: value } });
  };
  const setMacro = (id: string, value: number) => {
    patchState({ macros: { ...state.macros, [id]: value } });
  };
  const selectPreset = (next: InstrumentPreset) => {
    onBeginEdit?.();
    patchState({
      presetId: next.id,
      macros: { ...next.macros },
      params: {},
      modMatrix: next.modMatrix.map((route) => ({ ...route })),
    });
    setStatus(`Loaded ${next.name}`);
  };
  const audition = (midi: number, velocity = 0.82) => {
    try {
      const ctx = audioEngine.ensureContext();
      const dest = track.sendToFx
        ? audioEngine.getFxInput() || audioEngine.getMasterOutput()
        : audioEngine.getMasterOutput();
      if (!dest) return;
      triggerInstrumentNote(ctx, dest, state, {
        midi,
        velocity,
        durationSec: 0.6,
        startTime: ctx.currentTime,
        trackKey: `preview:${track.id}`,
      });
    } catch (error) {
      setLoadError(formatInstrumentError(error));
      if (error instanceof InstrumentError && error.code === "content-not-loaded") {
        void prepareInstrumentState(audioEngine.ensureContext(), state);
      }
    }
  };

  const playChord = (midi: number, velocity = 0.82, mode: PlayChordMode = chordMode) => {
    for (const note of chordNotesFor(midi, mode)) audition(note, velocity);
  };

  const onPlayableKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
    if (isTypingTarget(event.target)) return;
    const offset = playableOffsetFor(event.key);
    if (offset === null) return;
    event.preventDefault();
    event.stopPropagation();
    const key = event.key.toLowerCase();
    if (heldKeyboardKeysRef.current.has(key)) return;
    heldKeyboardKeysRef.current.add(key);
    playChord((baseOctave + 1) * 12 + offset);
  };

  const onPlayableKeyUp = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (isTypingTarget(event.target)) return;
    const key = event.key.toLowerCase();
    if (!heldKeyboardKeysRef.current.has(key)) return;
    heldKeyboardKeysRef.current.delete(key);
  };

  const savePreset = () => {
    const name = typeof window !== "undefined" ? window.prompt("Preset name", `${preset.name} Custom`) : null;
    if (!name || !name.trim()) return;
    try {
      const saved = saveUserPreset(stateToPreset(state, name.trim(), "Saved from the instrument editor"));
      onBeginEdit?.();
      patchState({ presetId: saved.id, params: {}, macros: { ...saved.macros }, modMatrix: saved.modMatrix });
      setStatus(`Saved preset "${saved.name}"`);
    } catch (error) {
      setStatus(formatInstrumentError(error));
    }
  };
  const removePreset = () => {
    if (!preset.user) return;
    if (typeof window !== "undefined" && !window.confirm(`Delete preset "${preset.name}"?`)) return;
    if (deleteUserPreset(preset.id)) {
      const fallback = presetsForInstrument(instrument.id)[0];
      if (fallback) selectPreset(fallback);
      setStatus("Preset deleted");
    }
  };

  const ready = instrumentReadyCount(state);
  const isSampled = instrument.engine === "sampled";
  const isWavetable = instrument.engine === "wavetable";
  const isGranular = instrument.engine === "granular";
  const isFm = instrument.engine === "fm";

  return (
    <div
      className="cl-instrument-studio cl-playable-surface"
      ref={playRootRef}
      tabIndex={0}
      onKeyDown={onPlayableKeyDown}
      onKeyUp={onPlayableKeyUp}
      aria-label={`${instrument.name} playable instrument studio`}
    >
      <div className="cl-synth-header cl-instrument-header">
        <div className="cl-synth-title-group">
          <span className="cl-synth-brand">INSTRUMENT</span>
          <button className="cl-instrument-name-btn" onClick={onOpenBrowser} title="Open instrument browser">
            {instrument.name}
          </button>
          <span className={`cl-engine-pill engine-${instrument.engine}`}>{instrument.engine}</span>
          {ready.total > 0 && (
            <span className={`cl-content-pill ${ready.ready === ready.total ? "ready" : "idle"}`}>
              {ready.ready === ready.total ? "Content ready" : `Loading ${ready.ready}/${ready.total}`}
            </span>
          )}
        </div>
        <div className="cl-synth-tabs">
          {(
            [
              ["roll", "Piano Roll"],
              ["sound", isSampled ? "Sample Map" : isFm ? "Operators" : isGranular ? "Grains" : "Wavetable"],
              ["macros", "Macros"],
              ["mod", "Modulation"],
              ["info", "Info"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              className={`cl-tab-pill ${subTab === id ? "active" : ""}`}
              onClick={() => setSubTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="cl-instrument-toolbar">
        <div className="cl-preset-select-wrap">
          <label>Preset</label>
          <select
            className="cl-select"
            value={preset.id}
            onChange={(event) => {
              const next = getPreset(event.target.value);
              if (next) selectPreset(next);
            }}
          >
            {presetsForInstrumentAll(instrument.id).map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {item.user ? " (user)" : ""}
              </option>
            ))}
          </select>
        </div>
        <button className="cl-btn cl-btn-xs" onClick={savePreset}>
          Save preset
        </button>
        {preset.user && (
          <button className="cl-btn cl-btn-xs" onClick={removePreset}>
            Delete preset
          </button>
        )}
        <button className="cl-btn cl-btn-xs" onClick={onOpenBrowser}>
          Browse…
        </button>
        <span className="cl-instrument-sub">
          {preset.category} · {preset.description}
        </span>
      </div>

      {loadError && (
        <div className="cl-instrument-error" role="alert">
          {loadError}
        </div>
      )}
      {status && <div className="cl-instrument-status">{status}</div>}

      {subTab === "roll" && (
        <div className="cl-pianoroll-wrap">
          <PianoRoll
            track={track}
            bars={bars}
            stepsPerBar={stepsPerBar}
            currentBeat={currentBeat}
            isPlaying={isPlaying}
            onUpdateTrack={onUpdateTrack}
            onAudition={audition}
            onBeginEdit={onBeginEdit}
            ghostSteps={ghostSteps}
            onSeekBeat={onSeekBeat}
          />
        </div>
      )}

      {subTab === "sound" && isSampled && (
        <SampledEditor
          content={instrument.content as SampledInstrumentContent}
          params={params}
          setParam={setParam}
        />
      )}
      {subTab === "sound" && isWavetable && (
        <WavetableEditor
          content={instrument.content as WavetableContent}
          params={params}
          setParam={setParam}
          state={state}
        />
      )}
      {subTab === "sound" && isFm && (
        <FmEditor
          content={instrument.content as FmContent}
          params={params}
          setParam={setParam}
        />
      )}
      {subTab === "sound" && isGranular && (
        <GranularEditor
          content={instrument.content as GranularContent}
          params={params}
          setParam={setParam}
          state={state}
        />
      )}

      {subTab === "macros" && (
        <div className="cl-synth-grid-2">
          <div className="cl-synth-card">
            <div className="cl-synth-card-title">Macro Knobs</div>
            {instrument.macros.map((macro) => (
              <ParamSlider
                key={macro.id}
                label={macro.name}
                value={macroValue(state, macro)}
                min={0}
                max={1}
                step={0.001}
                unit=""
                hint={`Maps to ${resolved && "macroMap" in resolved ? resolved.macroMap[macro.id].parameter : macro.parameter}`}
                onChange={(value) => setMacro(macro.id, value)}
              />
            ))}
          </div>
          <div className="cl-synth-card">
            <div className="cl-synth-card-title">Macro Mapping</div>
            {instrument.macros.map((macro) => {
              const override = state.macroMap?.[macro.id];
              const mapped = resolved && "macroMap" in resolved ? resolved.macroMap[macro.id] : macro;
              return (
                <div className="cl-macro-map-row" key={macro.id}>
                  <span className="cl-macro-name">{macro.name}</span>
                  <select
                    className="cl-select cl-select-xs"
                    value={mapped.parameter}
                    onChange={(event) =>
                      patchState({
                        macroMap: {
                          ...(state.macroMap || {}),
                          [macro.id]: {
                            ...(override || {}),
                            parameter: event.target.value,
                          },
                        },
                      })
                    }
                  >
                    {macroTargets(instrument.engine).map((target) => (
                      <option key={target} value={target}>
                        {target}
                      </option>
                    ))}
                  </select>
                  <EditableNumber
                    className="cl-param-val"
                    value={mapped.min}
                    min={-100000}
                    max={100000}
                    step={1}
                    format={(value) => String(Math.round(value))}
                    ariaLabel={`${macro.name} minimum`}
                    onChange={(value) =>
                      patchState({
                        macroMap: {
                          ...(state.macroMap || {}),
                          [macro.id]: { ...(override || {}), parameter: mapped.parameter, min: value },
                        },
                      })
                    }
                  />
                  <EditableNumber
                    className="cl-param-val"
                    value={mapped.max}
                    min={-100000}
                    max={100000}
                    step={1}
                    format={(value) => String(Math.round(value))}
                    ariaLabel={`${macro.name} maximum`}
                    onChange={(value) =>
                      patchState({
                        macroMap: {
                          ...(state.macroMap || {}),
                          [macro.id]: { ...(override || {}), parameter: mapped.parameter, max: value },
                        },
                      })
                    }
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}

      {subTab === "mod" && (
        <ModMatrixEditor
          state={state}
          engine={instrument.engine}
          macroIds={instrument.macros.map((macro) => macro.id)}
          onChange={(routes) => patchState({ modMatrix: routes })}
        />
      )}

      {subTab === "info" && (
        <div className="cl-synth-grid-2">
          <div className="cl-synth-card">
            <div className="cl-synth-card-title">Instrument</div>
            <div className="cl-info-row"><span>Engine</span><b>{instrument.engine}</b></div>
            <div className="cl-info-row"><span>Family</span><b>{instrument.family}</b></div>
            <div className="cl-info-row"><span>Preset</span><b>{preset.name}</b></div>
            <div className="cl-info-row"><span>Author</span><b>{preset.author}</b></div>
            <div className="cl-info-row"><span>License</span><b>{instrument.license.license}</b></div>
            <div className="cl-info-row"><span>Recorded by</span><b>{instrument.license.author}</b></div>
            {instrument.license.sourceUrl && (
              <div className="cl-info-row">
                <span>Source</span>
                <a href={instrument.license.sourceUrl} target="_blank" rel="noreferrer">
                  Open
                </a>
              </div>
            )}
            <div className="cl-info-row"><span>Engine version</span><b>{instrument.engineVersion}</b></div>
            {instrument.content.kind === "sampled" && (
              <>
                <div className="cl-info-row"><span>Zones</span><b>{instrument.content.zones.length}</b></div>
                <div className="cl-info-row"><span>Velocity layers</span><b>{instrument.content.velocityLayers}</b></div>
                <div className="cl-info-row"><span>Round robins</span><b>{instrument.content.roundRobins}</b></div>
                <div className="cl-info-row"><span>Range</span><b>{midiName(instrument.content.keyLow)}–{midiName(instrument.content.keyHigh)}</b></div>
                <div className="cl-info-row"><span>Decoded size</span><b>{((instrument.content.contentBytes || 0) / 1048576).toFixed(1)} MiB</b></div>
              </>
            )}
          </div>
          <div className="cl-synth-card">
            <div className="cl-synth-card-title">Memory / Streaming</div>
            <div className="cl-info-row"><span>Decoded now</span><b>{(instrumentContent.residentBytes() / 1048576).toFixed(1)} MiB</b></div>
            <div className="cl-info-row"><span>Budget</span><b>{(instrumentContent.budgetBytes / 1048576).toFixed(0)} MiB</b></div>
            <div className="cl-info-row"><span>Ready files</span><b>{instrumentContent.readyCount()} / {INSTRUMENT_CONTENT_FILES.length}</b></div>
            <div className="cl-info-row"><span>Round robin</span><b>deterministic per track</b></div>
            <div className="cl-info-row"><span>Bounce</span><b>same engine + resolver as live</b></div>
            <p className="cl-instrument-note">
              Samples are decoded once and shared through a bounded LRU. Offline bounces
              re-use the same decoded buffers; the Rust bridge can stream larger libraries
              through the same `InstrumentContentCache` interface.
            </p>
          </div>
        </div>
      )}

      <div className="cl-play-kbd-bar">
        <label>
          <span>Chord</span>
          <select
            className="cl-select cl-select-xs"
            value={chordMode}
            onChange={(e) => setChordMode(e.target.value as PlayChordMode)}
            aria-label="Play chord mode"
          >
            {PLAY_CHORD_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <span className="cl-play-kbd-hint">Play with Z–M / Q–P · octave {baseOctave}</span>
      </div>
      <div className="cl-mini-kbd">
        {Array.from({ length: 13 }, (_, i) => {
          const midi = (baseOctave + 1) * 12 + i;
          const isBlack = BLACK_KEYS.has(i % 12);
          return (
            <button
              key={midi}
              className={`cl-kbd-key ${isBlack ? "black" : "white"}`}
              onMouseDown={() => playChord(midi, 0.86)}
              title={`Play ${midiName(midi)}${chordMode === "single" ? "" : ` (${chordMode})`}`}
            >
              <span>{midiName(midi)}</span>
            </button>
          );
        })}
      </div>
      <div className="cl-instrument-octave">
        <button className="cl-btn cl-btn-xs" onClick={() => setBaseOctave((o) => Math.max(0, o - 1))}>
          Octave −
        </button>
        <span>Octave {baseOctave}</span>
        <button className="cl-btn cl-btn-xs" onClick={() => setBaseOctave((o) => Math.min(7, o + 1))}>
          Octave +
        </button>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Sampled editor                                                              */
/* -------------------------------------------------------------------------- */

const SampledEditor: React.FC<{
  content: SampledInstrumentContent;
  params: InstrumentParams;
  setParam: (key: string, value: number | string | boolean) => void;
}> = ({ content, params, setParam }) => {
  const roots = Array.from(new Set(content.zones.map((zone) => zone.rootNote))).sort((a, b) => a - b);
  const layers = Array.from(new Set(content.zones.map((zone) => zone.velocityLow))).sort((a, b) => a - b);
  const num = (key: string, fallback: number) =>
    typeof params[key] === "number" ? (params[key] as number) : fallback;
  return (
    <div className="cl-instrument-editor">
      <div className="cl-synth-grid-2">
        <div className="cl-synth-card">
          <div className="cl-synth-card-title">Key / Velocity Map</div>
          <div className="cl-zone-map" aria-label="Sample zone map">
            {roots.map((root) => {
              const zones = content.zones.filter((zone) => zone.rootNote === root);
              const low = zones[0]?.keyLow ?? root;
              const high = zones[0]?.keyHigh ?? root;
              const left = ((low - 21) / (108 - 21)) * 100;
              const width = Math.max(2, ((high - low + 1) / (108 - 21)) * 100);
              return (
                <div
                  className="cl-zone-block"
                  key={root}
                  style={{ left: `${left}%`, width: `${width}%` }}
                  title={`${midiName(root)} root · ${midiName(low)}–${midiName(high)} · ${zones.length} zone(s)`}
                >
                  {zones.map((zone) => (
                    <span
                      className="cl-zone-layer"
                      key={zone.assetId}
                      style={{ opacity: 0.45 + (zone.velocityLow / 127) * 0.55 }}
                      title={`${zone.assetId} · vel ${zone.velocityLow}–${zone.velocityHigh} · RR ${zone.roundRobin + 1}`}
                    />
                  ))}
                  <em>{midiName(root)}</em>
                </div>
              );
            })}
          </div>
          <div className="cl-zone-legend">
            <span>{layers.length} velocity layer(s)</span>
            <span>{content.roundRobins} round robin(s)</span>
            <span>{content.zones.length} zones</span>
          </div>
          <div className="cl-zone-list">
            {content.zones.map((zone) => (
              <div className="cl-zone-row" key={zone.assetId}>
                <span>{zone.assetId.split(".").slice(-2).join(" ")}</span>
                <span>{midiName(zone.keyLow)}–{midiName(zone.keyHigh)}</span>
                <span>vel {zone.velocityLow}–{zone.velocityHigh}</span>
                <span>RR {zone.roundRobin + 1}</span>
                <span>{zone.loopEndSec ? `loop ${zone.loopStartSec?.toFixed(2)}–${zone.loopEndSec.toFixed(2)}s` : "one-shot"}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="cl-synth-card">
          <div className="cl-synth-card-title">Sample Voice</div>
          <ParamSlider label="Tone" value={num("filterCutoff", 18000)} min={200} max={20000} step={10} unit=" Hz" onChange={(v) => setParam("filterCutoff", v)} />
          <ParamSlider label="Resonance" value={num("filterRes", 0.7)} min={0.1} max={18} step={0.1} onChange={(v) => setParam("filterRes", v)} />
          <ParamSlider label="Attack" value={num("ampAttack", 0.004)} min={0.001} max={2} step={0.001} unit="s" onChange={(v) => setParam("ampAttack", v)} />
          <ParamSlider label="Decay" value={num("ampDecay", 0.3)} min={0.01} max={4} step={0.01} unit="s" onChange={(v) => setParam("ampDecay", v)} />
          <ParamSlider label="Sustain" value={num("ampSustain", 1)} min={0} max={1} step={0.01} onChange={(v) => setParam("ampSustain", v)} />
          <ParamSlider label="Release" value={num("ampRelease", 0.36)} min={0.02} max={5} step={0.01} unit="s" onChange={(v) => setParam("ampRelease", v)} />
          <ParamSlider label="Level" value={num("level", 1)} min={0} max={1.5} step={0.01} onChange={(v) => setParam("level", v)} />
          <ParamSlider label="Pan" value={num("pan", 0)} min={-1} max={1} step={0.01} onChange={(v) => setParam("pan", v)} />
          <ParamSlider label="Start offset" value={num("startOffsetSec", 0)} min={0} max={1.2} step={0.01} unit="s" onChange={(v) => setParam("startOffsetSec", v)} />
          <ParamSlider label="Velocity sens" value={num("velocitySensitivity", 0.82)} min={0} max={1} step={0.01} onChange={(v) => setParam("velocitySensitivity", v)} />
          <ParamSlider label="Key tracking" value={num("keyTrack", 0)} min={0} max={1} step={0.01} onChange={(v) => setParam("keyTrack", v)} />
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Wavetable editor                                                            */
/* -------------------------------------------------------------------------- */

function harmonicPath(harmonics: number[], width = 300, height = 76): string {
  const points: string[] = [];
  const samples = 120;
  for (let i = 0; i <= samples; i++) {
    const x = (i / samples) * Math.PI * 2;
    let y = 0;
    for (let k = 1; k < harmonics.length; k++) y += harmonics[k] * Math.sin(k * x);
    const px = (i / samples) * width;
    const py = height / 2 - y * (height / 2 - 4);
    points.push(`${i === 0 ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`);
  }
  return points.join(" ");
}

const WavetableEditor: React.FC<{
  content: WavetableContent;
  params: InstrumentParams;
  setParam: (key: string, value: number | string | boolean) => void;
  state: TrackInstrumentState;
}> = ({ content, params, setParam }) => {
  const tableId = typeof params.wtTable === "string" ? params.wtTable : content.tableId;
  const table = WAVETABLE_TABLES[tableId] || content;
  const position = typeof params.wtPosition === "number" ? params.wtPosition : 0.25;
  const [frameIndex, setFrameIndex] = useState(Math.min(table.frames.length - 1, Math.round(position * (table.frames.length - 1))));
  const num = (key: string, fallback: number) =>
    typeof params[key] === "number" ? (params[key] as number) : fallback;
  useEffect(() => {
    setFrameIndex(Math.min(table.frames.length - 1, Math.round(position * (table.frames.length - 1))));
  }, [position, table.frames.length]);
  return (
    <div className="cl-instrument-editor">
      <div className="cl-synth-card">
        <div className="cl-synth-card-title">Wavetable Frames</div>
        <div className="cl-wave-display">
          <svg viewBox="0 0 300 76" width="100%" height="76" role="img" aria-label="Wavetable frame waveforms">
            {table.frames.map((frame, index) => (
              <path
                key={index}
                d={harmonicPath(frame.harmonics)}
                fill="none"
                stroke={index === frameIndex ? "#38bdf8" : "#334155"}
                strokeWidth={index === frameIndex ? 1.8 : 0.8}
                opacity={index === frameIndex ? 1 : 0.55}
              />
            ))}
          </svg>
          <div className="cl-wave-caption">
            Frame {frameIndex + 1} / {table.frames.length} · {table.name}
          </div>
        </div>
        <div className="cl-frame-strip">
          {table.frames.map((frame, index) => (
            <button
              key={index}
              className={`cl-frame-dot ${index === frameIndex ? "active" : ""}`}
              title={frame.name || `Frame ${index + 1}`}
              onClick={() => {
                setFrameIndex(index);
                setParam("wtPosition", table.frames.length > 1 ? index / (table.frames.length - 1) : 0);
              }}
            />
          ))}
        </div>
        <div className="cl-param-row">
          <label>Table</label>
          <select className="cl-select cl-select-xs" value={tableId} onChange={(e) => setParam("wtTable", e.target.value)}>
            {Object.values(WAVETABLE_TABLES).map((item) => (
              <option key={item.tableId} value={item.tableId}>{item.name}</option>
            ))}
          </select>
        </div>
        <ParamSlider label="Position" value={num("wtPosition", 0.25)} min={0} max={1} step={0.001} onChange={(v) => setParam("wtPosition", v)} />
        <ParamSlider label="Unison" value={num("wtUnison", 3)} min={1} max={8} step={1} onChange={(v) => setParam("wtUnison", v)} />
        <ParamSlider label="Detune" value={num("wtDetune", 12)} min={0} max={80} step={0.5} unit="¢" onChange={(v) => setParam("wtDetune", v)} />
        <ParamSlider label="Spread" value={num("wtSpread", 0.7)} min={0} max={1} step={0.01} onChange={(v) => setParam("wtSpread", v)} />
        <ParamSlider label="Sub" value={num("subLevel", 0.12)} min={0} max={1} step={0.01} onChange={(v) => setParam("subLevel", v)} />
        <ParamSlider label="Noise" value={num("noiseLevel", 0.005)} min={0} max={0.3} step={0.001} onChange={(v) => setParam("noiseLevel", v)} />
      </div>
      <div className="cl-synth-grid-2">
        <div className="cl-synth-card">
          <div className="cl-synth-card-title">Filter</div>
          <ParamSlider label="Cutoff" value={num("filterCutoff", 4800)} min={40} max={20000} step={10} unit=" Hz" onChange={(v) => setParam("filterCutoff", v)} />
          <ParamSlider label="Resonance" value={num("filterRes", 1.2)} min={0.1} max={20} step={0.1} onChange={(v) => setParam("filterRes", v)} />
          <ParamSlider label="Env amount" value={num("filterEnvAmount", 2200)} min={-6000} max={9000} step={50} unit=" Hz" onChange={(v) => setParam("filterEnvAmount", v)} />
          <ParamSlider label="Attack" value={num("filterAttack", 0.02)} min={0.001} max={2} step={0.001} unit="s" onChange={(v) => setParam("filterAttack", v)} />
          <ParamSlider label="Decay" value={num("filterDecay", 0.5)} min={0.01} max={4} step={0.01} unit="s" onChange={(v) => setParam("filterDecay", v)} />
          <ParamSlider label="Sustain" value={num("filterSustain", 0.35)} min={0} max={1} step={0.01} onChange={(v) => setParam("filterSustain", v)} />
          <ParamSlider label="Release" value={num("filterRelease", 0.4)} min={0.01} max={4} step={0.01} unit="s" onChange={(v) => setParam("filterRelease", v)} />
        </div>
        <div className="cl-synth-card">
          <div className="cl-synth-card-title">Amp / LFO</div>
          <ParamSlider label="Attack" value={num("ampAttack", 0.02)} min={0.001} max={3} step={0.001} unit="s" onChange={(v) => setParam("ampAttack", v)} />
          <ParamSlider label="Decay" value={num("ampDecay", 0.4)} min={0.01} max={4} step={0.01} unit="s" onChange={(v) => setParam("ampDecay", v)} />
          <ParamSlider label="Sustain" value={num("ampSustain", 0.8)} min={0} max={1} step={0.01} onChange={(v) => setParam("ampSustain", v)} />
          <ParamSlider label="Release" value={num("ampRelease", 0.5)} min={0.02} max={6} step={0.01} unit="s" onChange={(v) => setParam("ampRelease", v)} />
          <ParamSlider label="LFO rate" value={num("lfoRate", 4.5)} min={0.02} max={24} step={0.01} unit=" Hz" onChange={(v) => setParam("lfoRate", v)} />
          <ParamSlider label="LFO depth" value={num("lfoDepth", 0)} min={0} max={1} step={0.01} onChange={(v) => setParam("lfoDepth", v)} />
          <div className="cl-param-row">
            <label>LFO target</label>
            <select className="cl-select cl-select-xs" value={String(params.lfoTarget || "filter")} onChange={(e) => setParam("lfoTarget", e.target.value)}>
              <option value="filter">Filter</option>
              <option value="pitch">Pitch</option>
              <option value="amp">Amp</option>
              <option value="pan">Pan</option>
            </select>
          </div>
          <ParamSlider label="Level" value={num("level", 1)} min={0} max={1.5} step={0.01} onChange={(v) => setParam("level", v)} />
          <ParamSlider label="Pan" value={num("pan", 0)} min={-1} max={1} step={0.01} onChange={(v) => setParam("pan", v)} />
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* FM editor                                                                   */
/* -------------------------------------------------------------------------- */

const FM_POSITIONS = [
  { x: 150, y: 82 },
  { x: 95, y: 55 },
  { x: 150, y: 26 },
  { x: 205, y: 55 },
  { x: 250, y: 26 },
  { x: 250, y: 82 },
];

const FmEditor: React.FC<{
  content: FmContent;
  params: InstrumentParams;
  setParam: (key: string, value: number | string | boolean) => void;
}> = ({ content, params, setParam }) => {
  const algorithmId = Math.round(typeof params.fmAlgorithm === "number" ? params.fmAlgorithm : content.algorithmId);
  const algorithm = FM_ALGORITHMS.find((item) => item.id === algorithmId) || FM_ALGORITHMS[0];
  const operatorSet = typeof params.fmOperatorSet === "string" ? params.fmOperatorSet : "";
  const baseOperators = operatorSet && FM_OPERATOR_SETS[operatorSet] ? FM_OPERATOR_SETS[operatorSet] : content.operators;
  const num = (key: string, fallback: number) =>
    typeof params[key] === "number" ? (params[key] as number) : fallback;
  const opValue = (n: number, field: keyof (typeof baseOperators)[number]) => {
    const key = `fmOp${n}${field === "ratio" ? "Ratio" : field === "level" ? "Level" : field === "attack" ? "Attack" : field === "decay" ? "Decay" : field === "sustain" ? "Sustain" : field === "release" ? "Release" : field === "velocitySensitivity" ? "VelocitySens" : field === "keyScale" ? "KeyScale" : field === "detuneCents" ? "Detune" : "Pan"}`;
    return num(key, baseOperators[n - 1][field] as number);
  };
  const opParamKey = (n: number, field: "ratio" | "level" | "attack" | "decay" | "sustain" | "release" | "detuneCents" | "velocitySensitivity") => {
    const suffix =
      field === "detuneCents"
        ? "Detune"
        : field === "velocitySensitivity"
          ? "VelocitySens"
          : `${field.charAt(0).toUpperCase()}${field.slice(1)}`;
    return `fmOp${n}${suffix}`;
  };
  const [selectedOp, setSelectedOp] = useState(1);
  return (
    <div className="cl-instrument-editor">
      <div className="cl-synth-grid-2">
        <div className="cl-synth-card">
          <div className="cl-synth-card-title">Algorithm</div>
          <div className="cl-param-row">
            <label>Routing</label>
            <select
              className="cl-select cl-select-xs"
              value={algorithmId}
              onChange={(event) => setParam("fmAlgorithm", Number(event.target.value))}
            >
              {FM_ALGORITHMS.map((item) => (
                <option key={item.id} value={item.id}>{item.id}. {item.name}</option>
              ))}
            </select>
          </div>
          <svg viewBox="0 0 320 110" className="cl-fm-diagram" role="img" aria-label="FM algorithm routing">
            <defs>
              <marker id="fm-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                <path d="M0,0 L6,3 L0,6 Z" fill="#64748b" />
              </marker>
            </defs>
            {algorithm.edges.map(([from, to], index) => {
              const a = FM_POSITIONS[from - 1];
              const b = FM_POSITIONS[to - 1];
              return (
                <line
                  key={index}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke="#64748b"
                  strokeWidth={1.3}
                  markerEnd="url(#fm-arrow)"
                />
              );
            })}
            {FM_POSITIONS.map((position, index) => {
              const n = index + 1;
              const carrier = (algorithm.carriers as readonly number[]).includes(n);
              return (
                <g key={n} onClick={() => setSelectedOp(n)} className="cl-fm-node">
                  <circle
                    cx={position.x}
                    cy={position.y}
                    r={13}
                    fill={selectedOp === n ? "#38bdf8" : carrier ? "#1d4ed8" : "#1e293b"}
                    stroke={carrier ? "#93c5fd" : "#475569"}
                    strokeWidth={carrier ? 2 : 1}
                  />
                  <text x={position.x} y={position.y + 4} textAnchor="middle" fontSize="10" fill="#e2e8f0">
                    {n}
                  </text>
                </g>
              );
            })}
          </svg>
          <div className="cl-zone-legend">
            <span>Carriers: {algorithm.carriers.join(", ")}</span>
            <span>{algorithm.edges.length} modulation edges</span>
          </div>
          <ParamSlider label="FM index" value={num("fmIndexScale", 1)} min={0} max={3} step={0.01} onChange={(v) => setParam("fmIndexScale", v)} />
          <div className="cl-param-row">
            <label>Operator set</label>
            <select className="cl-select cl-select-xs" value={operatorSet} onChange={(e) => setParam("fmOperatorSet", e.target.value)}>
              <option value="">Preset operators</option>
              {Object.keys(FM_OPERATOR_SETS).map((key) => (
                <option key={key} value={key}>{key}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="cl-synth-card">
          <div className="cl-synth-card-title">Operator {selectedOp}</div>
          <ParamSlider label="Ratio" value={opValue(selectedOp, "ratio")} min={0.25} max={32} step={0.01} onChange={(v) => setParam(opParamKey(selectedOp, "ratio"), v)} />
          <ParamSlider label="Level" value={opValue(selectedOp, "level")} min={0} max={1.5} step={0.01} onChange={(v) => setParam(opParamKey(selectedOp, "level"), v)} />
          <ParamSlider label="Attack" value={opValue(selectedOp, "attack")} min={0.001} max={4} step={0.001} unit="s" onChange={(v) => setParam(opParamKey(selectedOp, "attack"), v)} />
          <ParamSlider label="Decay" value={opValue(selectedOp, "decay")} min={0.01} max={6} step={0.01} unit="s" onChange={(v) => setParam(opParamKey(selectedOp, "decay"), v)} />
          <ParamSlider label="Sustain" value={opValue(selectedOp, "sustain")} min={0} max={1} step={0.01} onChange={(v) => setParam(opParamKey(selectedOp, "sustain"), v)} />
          <ParamSlider label="Release" value={opValue(selectedOp, "release")} min={0.01} max={6} step={0.01} unit="s" onChange={(v) => setParam(opParamKey(selectedOp, "release"), v)} />
          <ParamSlider label="Detune" value={opValue(selectedOp, "detuneCents")} min={-100} max={100} step={1} unit="¢" onChange={(v) => setParam(opParamKey(selectedOp, "detuneCents"), v)} />
          <ParamSlider label="Velocity" value={opValue(selectedOp, "velocitySensitivity")} min={0} max={1} step={0.01} onChange={(v) => setParam(opParamKey(selectedOp, "velocitySensitivity"), v)} />
          <div className="cl-op-strip">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <button key={n} className={`cl-chip ${selectedOp === n ? "active" : ""}`} onClick={() => setSelectedOp(n)}>
                OP {n}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="cl-synth-grid-2">
        <div className="cl-synth-card">
          <div className="cl-synth-card-title">Global Filter</div>
          <ParamSlider label="Cutoff" value={num("filterCutoff", content.filterCutoff)} min={40} max={20000} step={10} unit=" Hz" onChange={(v) => setParam("filterCutoff", v)} />
          <ParamSlider label="Resonance" value={num("filterRes", content.filterRes)} min={0.1} max={20} step={0.1} onChange={(v) => setParam("filterRes", v)} />
          <ParamSlider label="Env amount" value={num("filterEnvAmount", content.filterEnvAmount)} min={-6000} max={9000} step={50} unit=" Hz" onChange={(v) => setParam("filterEnvAmount", v)} />
        </div>
        <div className="cl-synth-card">
          <div className="cl-synth-card-title">Global Amp / LFO</div>
          <ParamSlider label="Attack" value={num("ampAttack", content.ampAttack)} min={0.001} max={3} step={0.001} unit="s" onChange={(v) => setParam("ampAttack", v)} />
          <ParamSlider label="Decay" value={num("ampDecay", content.ampDecay)} min={0.01} max={6} step={0.01} unit="s" onChange={(v) => setParam("ampDecay", v)} />
          <ParamSlider label="Sustain" value={num("ampSustain", content.ampSustain)} min={0} max={1} step={0.01} onChange={(v) => setParam("ampSustain", v)} />
          <ParamSlider label="Release" value={num("ampRelease", content.ampRelease)} min={0.02} max={8} step={0.01} unit="s" onChange={(v) => setParam("ampRelease", v)} />
          <ParamSlider label="LFO rate" value={num("lfoRate", content.lfoRate)} min={0.02} max={24} step={0.01} unit=" Hz" onChange={(v) => setParam("lfoRate", v)} />
          <ParamSlider label="LFO depth" value={num("lfoDepth", content.lfoDepth)} min={0} max={1} step={0.01} onChange={(v) => setParam("lfoDepth", v)} />
          <div className="cl-param-row">
            <label>LFO target</label>
            <select className="cl-select cl-select-xs" value={String(params.lfoTarget || content.lfoTarget)} onChange={(e) => setParam("lfoTarget", e.target.value)}>
              <option value="pitch">Pitch</option>
              <option value="filter">Filter</option>
              <option value="amp">Amp</option>
              <option value="pan">Pan</option>
            </select>
          </div>
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Granular editor                                                             */
/* -------------------------------------------------------------------------- */

const GranularEditor: React.FC<{
  content: GranularContent;
  params: InstrumentParams;
  setParam: (key: string, value: number | string | boolean) => void;
  state: TrackInstrumentState;
}> = ({ content, params, setParam }) => {
  const source = typeof params.grainSource === "string" ? params.grainSource : content.sourceAssetId;
  const sourceFile = INSTRUMENT_CONTENT_FILES.find((file) => file.key === source);
  const num = (key: string, fallback: number) =>
    typeof params[key] === "number" ? (params[key] as number) : fallback;
  const schedule = useMemo(
    () =>
      buildGrainSchedule({
        sourceDurationSec: sourceFile?.durationSec || 3.5,
        noteDurationSec: 1.5,
        position: num("grainPosition", 0.35),
        scan: num("grainScan", 0.15),
        sizeMs: num("grainSizeMs", 90),
        density: num("grainDensity", 24),
        sprayMs: num("grainSprayMs", 30),
        pitchSemis: num("grainPitchSemis", 0),
        pitchJitter: num("grainPitchJitter", 0.08),
        reverseProbability: num("grainReverse", 0.1),
        spread: num("grainSpread", 0.45),
        maxGrains: num("grainMax", 480),
        seed: 7,
      }),
    [
      sourceFile?.durationSec,
      params.grainPosition,
      params.grainScan,
      params.grainSizeMs,
      params.grainDensity,
      params.grainSprayMs,
      params.grainPitchSemis,
      params.grainPitchJitter,
      params.grainReverse,
      params.grainSpread,
      params.grainMax,
    ]
  );
  const sources = useMemo(() => {
    const grouped = new Map<string, typeof INSTRUMENT_CONTENT_FILES>();
    for (const file of INSTRUMENT_CONTENT_FILES) {
      const list = grouped.get(file.instrument) || [];
      list.push(file);
      grouped.set(file.instrument, list);
    }
    return Array.from(grouped.entries());
  }, []);
  return (
    <div className="cl-instrument-editor">
      <div className="cl-synth-card">
        <div className="cl-synth-card-title">Grain Source</div>
        <div className="cl-param-row">
          <label>Recorded source</label>
          <select className="cl-select" value={source} onChange={(event) => setParam("grainSource", event.target.value)}>
            {sources.map(([instrument, files]) => (
              <optgroup key={instrument} label={instrument}>
                {files.map((file) => (
                  <option key={file.key} value={file.key}>
                    {instrument} · {file.sourceName} · {midiName(file.rootNote)} {file.velocityLow > 1 ? "hard" : "soft"}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
        <div className="cl-grain-scatter" aria-label="Grain schedule">
          <svg viewBox="0 0 300 80" width="100%" height="80">
            {schedule.grains.map((grain, index) => (
              <circle
                key={index}
                cx={Math.min(299, (grain.timeSec / 1.5) * 300)}
                cy={4 + (1 - Math.min(1, grain.offsetSec / Math.max(0.1, sourceFile?.durationSec || 3.5))) * 70}
                r={2.4}
                fill={grain.reverse ? "#f472b6" : grain.rate > 1.05 ? "#38bdf8" : "#94a3b8"}
                opacity={0.35 + Math.abs(grain.pan) * 0.6}
              />
            ))}
          </svg>
          <div className="cl-wave-caption">
            {schedule.grains.length} grains / 1.5 s · overlap {schedule.overlap.toFixed(1)}× ·{" "}
            {schedule.capped ? "capped by max grains" : "full schedule"}
          </div>
        </div>
        <ParamSlider label="Position" value={num("grainPosition", 0.35)} min={0} max={1} step={0.001} onChange={(v) => setParam("grainPosition", v)} />
        <ParamSlider label="Scan" value={num("grainScan", 0.15)} min={-1} max={1} step={0.01} onChange={(v) => setParam("grainScan", v)} />
        <ParamSlider label="Density" value={num("grainDensity", 24)} min={1} max={120} step={1} unit="/s" onChange={(v) => setParam("grainDensity", v)} />
        <ParamSlider label="Grain size" value={num("grainSizeMs", 90)} min={5} max={500} step={1} unit="ms" onChange={(v) => setParam("grainSizeMs", v)} />
        <ParamSlider label="Spray" value={num("grainSprayMs", 30)} min={0} max={800} step={1} unit="ms" onChange={(v) => setParam("grainSprayMs", v)} />
        <ParamSlider label="Pitch" value={num("grainPitchSemis", 0)} min={-24} max={24} step={1} unit="st" onChange={(v) => setParam("grainPitchSemis", v)} />
        <ParamSlider label="Pitch jitter" value={num("grainPitchJitter", 0.08)} min={0} max={1} step={0.01} onChange={(v) => setParam("grainPitchJitter", v)} />
        <ParamSlider label="Reverse chance" value={num("grainReverse", 0.1)} min={0} max={1} step={0.01} onChange={(v) => setParam("grainReverse", v)} />
        <ParamSlider label="Spread" value={num("grainSpread", 0.45)} min={0} max={1} step={0.01} onChange={(v) => setParam("grainSpread", v)} />
        <ParamSlider label="Max grains" value={num("grainMax", 480)} min={8} max={2000} step={8} onChange={(v) => setParam("grainMax", v)} />
      </div>
      <div className="cl-synth-grid-2">
        <div className="cl-synth-card">
          <div className="cl-synth-card-title">Filter</div>
          <ParamSlider label="Tone" value={num("filterCutoff", 9000)} min={40} max={20000} step={10} unit=" Hz" onChange={(v) => setParam("filterCutoff", v)} />
          <ParamSlider label="Resonance" value={num("filterRes", 1)} min={0.1} max={20} step={0.1} onChange={(v) => setParam("filterRes", v)} />
        </div>
        <div className="cl-synth-card">
          <div className="cl-synth-card-title">Amp / LFO</div>
          <ParamSlider label="Attack" value={num("ampAttack", 0.02)} min={0.001} max={4} step={0.001} unit="s" onChange={(v) => setParam("ampAttack", v)} />
          <ParamSlider label="Release" value={num("ampRelease", 0.6)} min={0.02} max={8} step={0.01} unit="s" onChange={(v) => setParam("ampRelease", v)} />
          <ParamSlider label="LFO rate" value={num("lfoRate", 3)} min={0.02} max={24} step={0.01} unit=" Hz" onChange={(v) => setParam("lfoRate", v)} />
          <ParamSlider label="LFO depth" value={num("lfoDepth", 0)} min={0} max={1} step={0.01} onChange={(v) => setParam("lfoDepth", v)} />
          <div className="cl-param-row">
            <label>LFO target</label>
            <select className="cl-select cl-select-xs" value={String(params.lfoTarget || "pan")} onChange={(e) => setParam("lfoTarget", e.target.value)}>
              <option value="pan">Pan</option>
              <option value="filter">Filter</option>
              <option value="pitch">Pitch</option>
              <option value="amp">Amp</option>
            </select>
          </div>
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* Mod matrix                                                                  */
/* -------------------------------------------------------------------------- */

const ModMatrixEditor: React.FC<{
  state: TrackInstrumentState;
  engine: string;
  macroIds: string[];
  onChange: (routes: TrackInstrumentState["modMatrix"]) => void;
}> = ({ state, engine, macroIds, onChange }) => {
  const routes = state.modMatrix || [];
  const sources = ["lfo1", "lfo2", "velocity", "keytrack", "envelope", ...macroIds.map((id) => `macro:${id}`)];
  const targets = modTargets(engine);
  const update = (index: number, patch: Partial<(typeof routes)[number]>) => {
    onChange(routes.map((route, i) => (i === index ? { ...route, ...patch } : route)));
  };
  return (
    <div className="cl-synth-card">
      <div className="cl-synth-card-title">Modulation Matrix</div>
      <p className="cl-instrument-note">
        Static sources (velocity, keytrack, macros) are resolved per note; LFO routes run in the
        audio graph. LFO→wavetable position and LFO→grain position are scheduled per voice.
      </p>
      {routes.length === 0 && <div className="cl-empty-state">No routes yet.</div>}
      {routes.map((route, index) => (
        <div className="cl-mod-route" key={route.id || index}>
          <select
            className="cl-select cl-select-xs"
            value={route.source}
            onChange={(event) => update(index, { source: event.target.value as typeof route.source })}
          >
            {sources.map((source) => (
              <option key={source} value={source}>{source}</option>
            ))}
          </select>
          <span className="cl-mod-arrow">→</span>
          <select
            className="cl-select cl-select-xs"
            value={route.target}
            onChange={(event) => update(index, { target: event.target.value })}
          >
            {targets.map((target) => (
              <option key={target} value={target}>{target}</option>
            ))}
          </select>
          <input
            type="range"
            min={-1}
            max={1}
            step={0.01}
            value={route.amount}
            onChange={(event) => update(index, { amount: Number(event.target.value) })}
            aria-label={`Modulation amount ${index + 1}`}
          />
          <EditableNumber
            className="cl-param-val"
            value={route.amount}
            min={-1}
            max={1}
            step={0.01}
            format={(value) => value.toFixed(2)}
            ariaLabel={`Modulation amount ${index + 1}`}
            onChange={(value) => update(index, { amount: value })}
          />
          <button
            className="cl-btn cl-btn-xs"
            onClick={() => onChange(routes.filter((_, i) => i !== index))}
            aria-label="Remove modulation route"
          >
            ✕
          </button>
        </div>
      ))}
      <button
        className="cl-btn cl-btn-xs"
        onClick={() =>
          onChange([
            ...routes,
            { id: `route-${Date.now().toString(36)}`, source: "lfo1", target: targets[0], amount: 0.2 },
          ])
        }
      >
        + Add route
      </button>
    </div>
  );
};

export default InstrumentStudio;
export { InstrumentStudio };
