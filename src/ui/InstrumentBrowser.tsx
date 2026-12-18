import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  INSTRUMENT_FAMILIES,
  INSTRUMENT_ENGINES,
  getInstrument,
} from "../instruments/definitions";
import {
  instrumentFamilyLabel,
  licenseLabelForInstrument,
  loadFavoriteInstruments,
  presetLicenseLabel,
  presetsForInstrumentAll,
  searchInstruments,
  toggleFavoriteInstrument,
} from "../instruments/library";
import { instrumentContent } from "../instruments/content";
import { getPreset } from "../instruments/presets";
import { presetsForInstrument } from "../instruments/presets";
import type { InstrumentDefinition, InstrumentPreset, TrackInstrumentState } from "../instruments/types";
import {
  instrumentReadyCount,
  prepareInstrumentState,
  triggerInstrumentNote,
} from "../instruments/engine";
import { defaultTrackInstrument } from "../instruments/resolve";
import { formatInstrumentError } from "../instruments/errors";
import { audioEngine } from "../audio/AudioEngine";

interface InstrumentBrowserProps {
  current?: TrackInstrumentState;
  onSelect: (instrumentId: string, presetId: string) => void;
  onSelectPreset?: (presetId: string) => void;
  onDisableInstrument?: () => void;
  onClose: () => void;
}

function useContentTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => instrumentContent.subscribe(() => setTick((n) => n + 1)), []);
  return tick;
}

const InstrumentBrowser: React.FC<InstrumentBrowserProps> = ({
  current,
  onSelect,
  onSelectPreset,
  onDisableInstrument,
  onClose,
}) => {
  const [query, setQuery] = useState("");
  const [family, setFamily] = useState<InstrumentDefinition["family"] | "all">("all");
  const [engine, setEngine] = useState<InstrumentDefinition["engine"] | "all">("all");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(current?.instrumentId || null);
  const [previewStatus, setPreviewStatus] = useState<string | null>(null);
  const previewControlsRef = useRef<Array<{ release: (atTime: number, releaseSec?: number) => void }>>([]);
  const previewTokenRef = useRef(0);
  useContentTick();

  const instruments = useMemo(
    () => searchInstruments({ query, family, engine, favoritesOnly }),
    [query, family, engine, favoritesOnly]
  );
  const selected = selectedId ? getInstrument(selectedId) : null;
  const presets = selected ? presetsForInstrumentAll(selected.id) : [];
  const activePreset = current ? getPreset(current.presetId) : null;

  useEffect(() => {
    if (!selected && instruments.length > 0) setSelectedId(instruments[0].id);
  }, [instruments, selected]);

  const stopPreview = useCallback(() => {
    const controls = previewControlsRef.current;
    previewControlsRef.current = [];
    for (const control of controls) {
      try {
        control.release(audioEngine.getContext()?.currentTime ?? 0, 0.06);
      } catch {}
    }
  }, []);

  useEffect(() => {
    stopPreview();
    setPreviewStatus(null);
  }, [selectedId, stopPreview]);

  useEffect(() => () => stopPreview(), [stopPreview]);

  const previewPreset = useCallback(
    async (presetId: string | undefined) => {
      if (!selected || !presetId) return;
      const token = ++previewTokenRef.current;
      stopPreview();
      const preset = getPreset(presetId);
      setPreviewStatus(`Loading “${preset?.name || presetId}”…`);
      try {
        const ctx = audioEngine.ensureContext();
        const dest = audioEngine.getMasterOutput();
        if (!dest) throw new Error("Audio output is unavailable.");
        const state = defaultTrackInstrument(selected.id, presetId);
        const ready = await prepareInstrumentState(ctx, state, { pin: false });
        if (token !== previewTokenRef.current) return;
        if (ready.error) throw new Error(ready.error);
        const start = ctx.currentTime + 0.04;
        const notes = [60, 64, 67, 72];
        const controls = notes.map((midi, index) =>
          triggerInstrumentNote(ctx, dest, state, {
            midi,
            velocity: 0.72,
            durationSec: 1.35,
            startTime: start + index * 0.045,
            trackKey: "instrument-browser-preview",
          }).control
        );
        if (token !== previewTokenRef.current) {
          for (const control of controls) {
            try { control.release(ctx.currentTime, 0.05); } catch {}
          }
          return;
        }
        previewControlsRef.current = controls;
        const releaseAt = start + 1.25;
        for (const control of controls) control.release(releaseAt, 0.35);
        setPreviewStatus(`Previewing “${preset?.name || presetId}”`);
      } catch (err) {
        if (token === previewTokenRef.current) {
          setPreviewStatus(formatInstrumentError(err));
        }
      }
    },
    [selected, stopPreview]
  );

  const handleFavorite = (id: string, event: React.MouseEvent) => {
    event.stopPropagation();
    toggleFavoriteInstrument(id);
    // Force a render through the query state (favorites are read from storage).
    setQuery((value) => value);
  };
  const favorites = loadFavoriteInstruments();

  return (
    <div className="cl-instrument-browser" role="dialog" aria-label="Instrument browser">
      <div className="cl-instrument-browser-head">
        <div>
          <div className="cl-synth-brand">INSTRUMENT LIBRARY</div>
          <div className="cl-instrument-sub">
            Real CC0 recordings + wavetable, granular and six-operator FM engines
          </div>
        </div>
        <button className="cl-btn cl-btn-xs" onClick={onClose} aria-label="Close instrument browser">
          Close
        </button>
      </div>

      <div className="cl-instrument-filters">
        <input
          className="cl-input cl-instrument-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search instruments, presets, character…"
          aria-label="Search instruments"
        />
        <div className="cl-chip-row">
          <button
            className={`cl-chip ${family === "all" ? "active" : ""}`}
            onClick={() => setFamily("all")}
          >
            All
          </button>
          {INSTRUMENT_FAMILIES.map((item) => (
            <button
              key={item.id}
              className={`cl-chip ${family === item.id ? "active" : ""}`}
              onClick={() => setFamily(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="cl-chip-row">
          <button
            className={`cl-chip ${engine === "all" ? "active" : ""}`}
            onClick={() => setEngine("all")}
          >
            All engines
          </button>
          {INSTRUMENT_ENGINES.map((item) => (
            <button
              key={item.id}
              className={`cl-chip ${engine === item.id ? "active" : ""}`}
              onClick={() => setEngine(item.id)}
            >
              {item.label}
            </button>
          ))}
          <button
            className={`cl-chip ${favoritesOnly ? "active" : ""}`}
            onClick={() => setFavoritesOnly((value) => !value)}
          >
            ★ Favorites
          </button>
        </div>
      </div>

      <div className="cl-instrument-browser-body">
        <div className="cl-instrument-list">
          {instruments.length === 0 && (
            <div className="cl-empty-state">No instruments match this search.</div>
          )}
          {instruments.map((instrument) => {
            const ready = instrumentReadyCount({
              instrumentId: instrument.id,
              presetId: instrument.presetIds[0],
              enabled: true,
              macros: {},
            });
            const isActive = current?.instrumentId === instrument.id;
            return (
              <button
                key={instrument.id}
                className={`cl-instrument-card ${selectedId === instrument.id ? "selected" : ""} ${
                  isActive ? "active" : ""
                }`}
                onClick={() => setSelectedId(instrument.id)}
              >
                <span className="cl-instrument-card-top">
                  <strong>{instrument.name}</strong>
                  <span
                    className="cl-instrument-star"
                    role="button"
                    tabIndex={0}
                    aria-label={`Favorite ${instrument.name}`}
                    onClick={(event) => handleFavorite(instrument.id, event)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") handleFavorite(instrument.id, event as unknown as React.MouseEvent);
                    }}
                  >
                    {favorites.includes(instrument.id) ? "★" : "☆"}
                  </span>
                </span>
                <span className="cl-instrument-card-meta">
                  {instrumentFamilyLabel(instrument.family)} · {instrument.engine}
                  {instrument.content.kind === "sampled"
                    ? ` · ${instrument.content.zones.length} zones`
                    : ""}
                </span>
                <span className="cl-instrument-card-desc">{instrument.description}</span>
                {instrument.contentStatus === "bundled" && ready.total > 0 && (
                  <span className={`cl-content-pill ${ready.ready === ready.total ? "ready" : "idle"}`}>
                    {ready.ready === ready.total ? "Content ready" : `${ready.ready}/${ready.total} decoded`}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="cl-preset-list">
          {selected ? (
            <>
              <div className="cl-preset-head">
                <div>
                  <strong>{selected.name}</strong>
                  <div className="cl-instrument-sub">{licenseLabelForInstrument(selected)}</div>
                </div>
                <div className="cl-instrument-head-actions">
                  <button
                    className="cl-btn cl-btn-xs"
                    onClick={() => void previewPreset(selected.presetIds[0] || presets[0]?.id)}
                    disabled={presets.length === 0}
                    title="Audition a C-major voicing without loading the instrument"
                  >
                    ▶ Preview
                  </button>
                  <button
                    className="cl-btn cl-btn-xs cl-btn-accent"
                    onClick={() => onSelect(selected.id, selected.presetIds[0] || presets[0]?.id)}
                    disabled={presets.length === 0}
                  >
                    Load instrument
                  </button>
                </div>
              </div>
              {previewStatus && (
                <div className="cl-instrument-status" role="status" aria-live="polite">
                  {previewStatus}
                </div>
              )}
              <div className="cl-preset-scroll">
                {presets.map((preset) => (
                  <PresetRow
                    key={preset.id}
                    preset={preset}
                    active={current?.presetId === preset.id}
                    onPreview={() => void previewPreset(preset.id)}
                    onLoad={() => {
                      onSelect(selected.id, preset.id);
                    }}
                    onSelect={onSelectPreset ? () => onSelectPreset(preset.id) : undefined}
                  />
                ))}
              </div>
              <div className="cl-instrument-provenance">
                <div>
                  <strong>Provenance</strong>
                </div>
                <div>{selected.license.author}</div>
                {selected.license.sourceUrl && (
                  <a href={selected.license.sourceUrl} target="_blank" rel="noreferrer">
                    {selected.license.sourceUrl}
                  </a>
                )}
                {selected.content.kind === "sampled" && (
                  <div>
                    {selected.content.keyLow}–{selected.content.keyHigh} MIDI ·{" "}
                    {selected.content.velocityLayers} velocity layer(s) ·{" "}
                    {selected.content.roundRobins} round robin(s)
                  </div>
                )}
                {activePreset && activePreset.instrumentId === selected.id && (
                  <div>Current preset: {activePreset.name}</div>
                )}
              </div>
            </>
          ) : (
            <div className="cl-empty-state">Select an instrument.</div>
          )}
          {current && onDisableInstrument && (
            <button className="cl-btn cl-btn-xs" onClick={onDisableInstrument}>
              Switch this track back to NovaSynth
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

const PresetRow: React.FC<{
  preset: InstrumentPreset;
  active: boolean;
  onPreview: () => void;
  onLoad: () => void;
  onSelect?: () => void;
}> = ({ preset, active, onPreview, onLoad, onSelect }) => (
  <div className={`cl-preset-row ${active ? "active" : ""}`}>
    <div className="cl-preset-row-main">
      <div>
        <strong>{preset.name}</strong>
        {preset.user ? <span className="cl-user-pill">USER</span> : null}
      </div>
      <div className="cl-instrument-card-meta">
        {preset.category} · {presetLicenseLabel(preset)}
      </div>
      {preset.description && <div className="cl-instrument-card-desc">{preset.description}</div>}
      <div className="cl-chip-row">
        {preset.tags.map((tag) => (
          <span key={tag} className="cl-tag-pill">
            {tag}
          </span>
        ))}
      </div>
    </div>
    <div className="cl-preset-row-actions">
      <button className="cl-btn cl-btn-xs" onClick={onPreview} title="Preview this preset">
        ▶ Preview
      </button>
      <button className="cl-btn cl-btn-xs" onClick={onLoad}>
        {active ? "Reload" : "Load"}
      </button>
      {onSelect && !active && (
        <button className="cl-btn cl-btn-xs" onClick={onSelect}>
          Use preset
        </button>
      )}
    </div>
  </div>
);

export default InstrumentBrowser;
