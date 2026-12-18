/**
 * Multisample mapping / drum layering / pad-performance editor.
 *
 * Every control writes to the real `SamplerMapping` stored on the track: zones
 * (key/velocity ranges, layers, round robin, loop/crossfade, filter, LFO,
 * sample start/end modulation), pads (layering, choke groups) and chord sets.
 * Mapping import/export uses the shared JSON/SFZ codecs.
 */

import React, { useMemo, useRef, useState } from "react";
import type {
  SamplerMapping,
  SamplerPad,
  SamplerZone,
  Slice,
} from "../types";
import {
  DEFAULT_GRANULAR_SETTINGS,
  cloneSamplerMapping,
  createEmptyMapping,
  createMappingFromSlices,
  createPadRackFromSlices,
  createSamplerPad,
  createSamplerZone,
} from "../sampler/mappingModel";
import {
  exportMappingJson,
  exportMappingSfz,
  importMapping,
  MappingIOError,
} from "../sampler/mappingIO";

export interface SamplerMappingEditorProps {
  mapping: SamplerMapping | null;
  slices: Slice[];
  sampleRate?: number;
  onMappingChange: (mapping: SamplerMapping) => void;
  onTriggerPad: (padIndex: number, velocity?: number) => void;
  onReleasePad: (padIndex: number) => void;
  /** Auditions the selected zone directly (granular zones are not always on a pad). */
  onTriggerZone?: (zoneId: string) => void;
  onReleaseZone?: (zoneId: string) => void;
  onStatus?: (message: string) => void;
}

interface NumberFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  unit?: string;
}

const NumberField: React.FC<NumberFieldProps> = ({
  label,
  value,
  min,
  max,
  step,
  onChange,
  unit,
}) => (
  <label className="cl-map-field">
    <span>{label}</span>
    <span className="cl-map-number">
      <input
        type="number"
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          const n = Number(e.target.value);
          onChange(Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : min);
        }}
      />
      {unit ? <em>{unit}</em> : null}
    </span>
  </label>
);

const Toggle: React.FC<{ label: string; on: boolean; onChange: (v: boolean) => void }> = ({
  label,
  on,
  onChange,
}) => (
  <label className="cl-map-toggle">
    <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
    <span>{label}</span>
  </label>
);

function downloadText(filename: string, text: string, mime: string) {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const SamplerMappingEditor: React.FC<SamplerMappingEditorProps> = ({
  mapping,
  slices,
  sampleRate,
  onMappingChange,
  onTriggerPad,
  onReleasePad,
  onTriggerZone,
  onReleaseZone,
  onStatus,
}) => {
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);
  const [selectedPad, setSelectedPad] = useState(0);
  const [importError, setImportError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const activeMapping = mapping || createEmptyMapping();

  const selectedZone =
    activeMapping.zones.find((z) => z.id === selectedZoneId) || activeMapping.zones[0] || null;
  const granular = selectedZone?.granular ?? DEFAULT_GRANULAR_SETTINGS;
  const padCount = Math.max(16, Math.min(64, Math.max(slices.length, activeMapping.pads.length)));
  const selectedPadDef =
    activeMapping.pads.find((p) => p.index === selectedPad) ||
    createSamplerPad({
      index: selectedPad,
      name: slices[selectedPad]?.name || `Pad ${selectedPad + 1}`,
      key: activeMapping.defaultKey + selectedPad,
      sliceIndex: selectedPad,
      color: slices[selectedPad]?.color,
    });
  const activeChordSet = activeMapping.chordSets.find(
    (c) => c.id === activeMapping.activeChordSetId
  );

  const commit = (next: SamplerMapping) => {
    onMappingChange(cloneSamplerMapping(next));
  };

  const updateZone = (patch: Partial<SamplerZone>) => {
    if (!selectedZone) return;
    commit({
      ...activeMapping,
      zones: activeMapping.zones.map((z) => (z.id === selectedZone.id ? { ...z, ...patch } : z)),
    });
  };

  const updateGranular = (patch: Partial<typeof granular>) => {
    if (!selectedZone) return;
    updateZone({ granular: { ...granular, ...patch } });
  };

  const updatePad = (patch: Partial<SamplerPad>) => {
    const exists = activeMapping.pads.some((p) => p.index === selectedPad);
    const pads = exists
      ? activeMapping.pads.map((p) => (p.index === selectedPad ? { ...p, ...patch } : p))
      : [...activeMapping.pads, { ...selectedPadDef, ...patch }];
    pads.sort((a, b) => a.index - b.index);
    commit({ ...activeMapping, pads });
  };

  const addZone = () => {
    const zone = createSamplerZone({
      name: `Zone ${activeMapping.zones.length + 1}`,
      sliceIndex: slices.length > 0 ? 0 : undefined,
      assetId: slices.length === 0 ? "legacy-main" : undefined,
    });
    commit({ ...activeMapping, zones: [...activeMapping.zones, zone] });
    setSelectedZoneId(zone.id);
  };

  const duplicateZone = () => {
    if (!selectedZone) return;
    const copy = createSamplerZone({
      ...selectedZone,
      id: undefined,
      name: `${selectedZone.name} copy`,
      roundRobinGroup: selectedZone.roundRobinGroup,
      roundRobinIndex: selectedZone.roundRobinIndex + 1,
    });
    commit({ ...activeMapping, zones: [...activeMapping.zones, copy] });
    setSelectedZoneId(copy.id);
  };

  const deleteZone = () => {
    if (!selectedZone) return;
    const zones = activeMapping.zones.filter((z) => z.id !== selectedZone.id);
    const pads = activeMapping.pads.map((p) => ({
      ...p,
      zoneIds: p.zoneIds.filter((id) => id !== selectedZone.id),
    }));
    commit({ ...activeMapping, zones, pads });
    setSelectedZoneId(zones[0]?.id || null);
  };

  const buildFromSlices = () => {
    const built = createMappingFromSlices(slices);
    // Rebuilding zones recreates the pad rack because old pads may reference
    // deleted zone ids. Chord sets stay (they only store pad indices).
    commit({
      ...built,
      chordSets: activeMapping.chordSets,
      activeChordSetId: activeMapping.activeChordSetId,
    });
    setSelectedZoneId(built.zones[0]?.id || null);
    onStatus?.(`Built ${built.zones.length} zones and ${built.pads.length} pads from the chop bank`);
  };

  const buildPads = () => {
    const pads = createPadRackFromSlices(slices);
    commit({ ...activeMapping, pads });
    onStatus?.(`Mapped ${pads.length} slices to pads starting at key ${pads[0]?.key ?? 36}`);
  };

  const importFile = async (file: File) => {
    try {
      const text = await file.text();
      const imported = importMapping(text, {
        sampleRate,
        resolveAssetId: (sample) => sample.split("/").pop()!.replace(/\.[a-z0-9]+$/i, ""),
      });
      commit(imported);
      setImportError(null);
      onStatus?.(
        `Imported ${imported.zones.length} zone(s) and ${imported.pads.length} pad(s) from ${file.name}`
      );
    } catch (err) {
      const message =
        err instanceof MappingIOError ? `${err.code}: ${err.message}` : String(err);
      setImportError(message);
      onStatus?.(`Mapping import failed — ${message}`);
    }
  };

  const totals = useMemo(() => {
    const velocityLayers = activeMapping.zones.filter(
      (z) => z.velMin > 0 || z.velMax < 1
    ).length;
    const rrGroups = new Set(
      activeMapping.zones.map((z) => z.roundRobinGroup).filter(Boolean)
    ).size;
    return { velocityLayers, rrGroups };
  }, [activeMapping.zones]);

  return (
    <section className="cl-map-editor" aria-label="Sampler mapping editor" data-testid="sampler-mapping-editor">
      <header className="cl-map-head">
        <div>
          <strong>Multisample Mapping</strong>
          <span className="cl-map-summary">
            {activeMapping.zones.length} zones · {totals.velocityLayers} velocity layer
            {totals.velocityLayers === 1 ? "" : "s"} · {totals.rrGroups} RR group
            {totals.rrGroups === 1 ? "" : "s"} · {activeMapping.pads.length} pads
          </span>
        </div>
        <div className="cl-map-actions">
          <Toggle
            label="Enabled"
            on={activeMapping.enabled}
            onChange={(enabled) => commit({ ...activeMapping, enabled })}
          />
          <button className="cl-btn cl-btn-xs" onClick={buildFromSlices} disabled={slices.length === 0}>
            Build from chops
          </button>
          <button className="cl-btn cl-btn-xs" onClick={buildPads} disabled={slices.length === 0}>
            Slice → pads
          </button>
          <button
            className="cl-btn cl-btn-xs"
            onClick={() => downloadText("sampler-mapping.json", exportMappingJson(activeMapping), "application/json")}
          >
            Export JSON
          </button>
          <button
            className="cl-btn cl-btn-xs"
            onClick={() =>
              downloadText(
                "sampler-mapping.sfz",
                exportMappingSfz(activeMapping, { sampleRate: sampleRate || 48000 }),
                "text/plain"
              )
            }
          >
            Export SFZ
          </button>
          <button className="cl-btn cl-btn-xs" onClick={() => fileRef.current?.click()}>
            Import…
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,.sfz,application/json,text/plain"
            style={{ display: "none" }}
            aria-label="Import sampler mapping"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void importFile(file);
              e.target.value = "";
            }}
          />
        </div>
      </header>
      {importError ? (
        <p className="cl-map-error" role="alert">
          {importError}
        </p>
      ) : null}

      <div className="cl-map-columns">
        <div className="cl-map-zones">
          <div className="cl-map-subhead">
            <span>Zones</span>
            <div>
              <button className="cl-btn cl-btn-xs" onClick={addZone}>
                + Zone
              </button>
              <button className="cl-btn cl-btn-xs" onClick={duplicateZone} disabled={!selectedZone}>
                Duplicate
              </button>
              <button className="cl-btn cl-btn-xs" onClick={deleteZone} disabled={!selectedZone}>
                Delete
              </button>
            </div>
          </div>
          <ul className="cl-map-zone-list" role="listbox" aria-label="Sampler zones">
            {activeMapping.zones.length === 0 ? (
              <li className="cl-muted">
                No zones yet. Build from the current chops or add a zone.
              </li>
            ) : (
              activeMapping.zones.map((z, i) => (
                <li key={z.id}>
                  <button
                    className={`cl-map-zone ${z.id === selectedZone?.id ? "active" : ""}`}
                    role="option"
                    aria-selected={z.id === selectedZone?.id}
                    onClick={() => setSelectedZoneId(z.id)}
                  >
                    <span className="cl-map-zone-name">{z.name || `Zone ${i + 1}`}</span>
                    <span className="cl-map-zone-meta">
                      {z.sliceIndex !== undefined ? `chop ${z.sliceIndex + 1}` : z.assetId || "asset"} ·{" "}
                      {z.keyMin}–{z.keyMax} · vel {Math.round(z.velMin * 127)}–
                      {Math.round(z.velMax * 127)}
                      {z.roundRobinGroup ? ` · RR ${z.roundRobinIndex + 1}` : ""}
                      {z.chokeGroup > 0 ? ` · choke ${z.chokeGroup}` : ""}
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>

        <div className="cl-map-detail">
          {selectedZone ? (
            <>
              <div className="cl-map-grid">
                <label className="cl-map-field">
                  <span>Name</span>
                  <input
                    className="cl-map-text"
                    value={selectedZone.name}
                    onChange={(e) => updateZone({ name: e.target.value })}
                  />
                </label>
                <label className="cl-map-field">
                  <span>Source</span>
                  <select
                    className="cl-map-text"
                    value={selectedZone.sliceIndex !== undefined ? `slice:${selectedZone.sliceIndex}` : "asset"}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v.startsWith("slice:")) {
                        updateZone({ sliceIndex: Number(v.slice(6)), assetId: undefined });
                      } else {
                        updateZone({ sliceIndex: undefined, assetId: selectedZone.assetId || "legacy-main" });
                      }
                    }}
                  >
                    {slices.map((s, i) => (
                      <option key={s.id} value={`slice:${i}`}>
                        Chop {i + 1}: {s.name}
                      </option>
                    ))}
                    <option value="asset">Project asset…</option>
                  </select>
                </label>
                {selectedZone.sliceIndex === undefined ? (
                  <label className="cl-map-field">
                    <span>Asset id</span>
                    <input
                      className="cl-map-text"
                      value={selectedZone.assetId || ""}
                      onChange={(e) => updateZone({ assetId: e.target.value || undefined })}
                    />
                  </label>
                ) : null}
                <NumberField label="Key min" value={selectedZone.keyMin} min={0} max={127} step={1} onChange={(keyMin) => updateZone({ keyMin })} />
                <NumberField label="Key max" value={selectedZone.keyMax} min={0} max={127} step={1} onChange={(keyMax) => updateZone({ keyMax })} />
                <NumberField label="Vel min" value={selectedZone.velMin} min={0} max={1} step={0.01} onChange={(velMin) => updateZone({ velMin })} />
                <NumberField label="Vel max" value={selectedZone.velMax} min={0} max={1} step={0.01} onChange={(velMax) => updateZone({ velMax })} />
                <NumberField label="Root key" value={selectedZone.rootKey} min={0} max={127} step={1} onChange={(rootKey) => updateZone({ rootKey })} />
                <NumberField label="Tune" value={selectedZone.tuningSemitones} min={-48} max={48} step={1} onChange={(tuningSemitones) => updateZone({ tuningSemitones })} unit="st" />
                <NumberField label="Fine" value={selectedZone.tuningCents} min={-100} max={100} step={1} onChange={(tuningCents) => updateZone({ tuningCents })} unit="¢" />
                <NumberField label="Gain" value={selectedZone.gain} min={0} max={4} step={0.01} onChange={(gain) => updateZone({ gain })} />
                <NumberField label="Pan" value={selectedZone.pan} min={-1} max={1} step={0.01} onChange={(pan) => updateZone({ pan })} />
                <label className="cl-map-field">
                  <span>Layer group</span>
                  <input className="cl-map-text" value={selectedZone.layerGroup} onChange={(e) => updateZone({ layerGroup: e.target.value })} />
                </label>
                <label className="cl-map-field">
                  <span>RR group</span>
                  <input
                    className="cl-map-text"
                    value={selectedZone.roundRobinGroup || ""}
                    placeholder="none"
                    onChange={(e) => updateZone({ roundRobinGroup: e.target.value || undefined })}
                  />
                </label>
                <label className="cl-map-field">
                  <span>RR mode</span>
                  <select className="cl-map-text" value={selectedZone.roundRobinMode} onChange={(e) => updateZone({ roundRobinMode: e.target.value as SamplerZone["roundRobinMode"] })}>
                    <option value="cycle">Cycle</option>
                    <option value="random">Random</option>
                    <option value="off">Off (stack)</option>
                  </select>
                </label>
                <NumberField label="RR index" value={selectedZone.roundRobinIndex} min={0} max={999} step={1} onChange={(roundRobinIndex) => updateZone({ roundRobinIndex })} />
                <NumberField label="Choke group" value={selectedZone.chokeGroup} min={0} max={16} step={1} onChange={(chokeGroup) => updateZone({ chokeGroup })} />
                <label className="cl-map-field">
                  <span>Trigger</span>
                  <select className="cl-map-text" value={selectedZone.triggerMode} onChange={(e) => updateZone({ triggerMode: e.target.value as SamplerZone["triggerMode"] })}>
                    <option value="oneshot">One-shot</option>
                    <option value="gate">Gate</option>
                    <option value="loop">Loop</option>
                  </select>
                </label>
              </div>

              <div className="cl-map-block">
                <div className="cl-map-subhead">
                  <span>Loop / crossfade</span>
                  <Toggle label="Loop" on={selectedZone.loop.enabled} onChange={(enabled) => updateZone({ loop: { ...selectedZone.loop, enabled } })} />
                </div>
                <div className="cl-map-grid">
                  <NumberField label="Loop start" value={selectedZone.loop.startSec ?? 0} min={0} max={3600} step={0.001} onChange={(startSec) => updateZone({ loop: { ...selectedZone.loop, startSec } })} unit="s" />
                  <NumberField label="Loop end" value={selectedZone.loop.endSec ?? 0} min={0} max={3600} step={0.001} onChange={(endSec) => updateZone({ loop: { ...selectedZone.loop, endSec } })} unit="s" />
                  <NumberField label="Crossfade" value={selectedZone.loop.crossfadeSec} min={0} max={1} step={0.001} onChange={(crossfadeSec) => updateZone({ loop: { ...selectedZone.loop, crossfadeSec } })} unit="s" />
                  <label className="cl-map-field">
                    <span>Curve</span>
                    <select className="cl-map-text" value={selectedZone.loop.crossfadeCurve} onChange={(e) => updateZone({ loop: { ...selectedZone.loop, crossfadeCurve: e.target.value as SamplerZone["loop"]["crossfadeCurve"] } })}>
                      <option value="equal-power">Equal power</option>
                      <option value="linear">Linear</option>
                    </select>
                  </label>
                </div>
              </div>

              <div className="cl-map-block">
                <div className="cl-map-subhead">
                  <span>Sample start / end modulation</span>
                </div>
                <div className="cl-map-grid">
                  <NumberField label="Start × velocity" value={selectedZone.startMod.startVelSec} min={-10} max={10} step={0.001} onChange={(startVelSec) => updateZone({ startMod: { ...selectedZone.startMod, startVelSec } })} unit="s" />
                  <NumberField label="Start × key" value={selectedZone.startMod.startKeySecPerSemi} min={-2} max={2} step={0.0001} onChange={(startKeySecPerSemi) => updateZone({ startMod: { ...selectedZone.startMod, startKeySecPerSemi } })} unit="s/st" />
                  <NumberField label="End × velocity" value={selectedZone.startMod.endVelSec} min={-10} max={10} step={0.001} onChange={(endVelSec) => updateZone({ startMod: { ...selectedZone.startMod, endVelSec } })} unit="s" />
                  <NumberField label="End × key" value={selectedZone.startMod.endKeySecPerSemi} min={-2} max={2} step={0.0001} onChange={(endKeySecPerSemi) => updateZone({ startMod: { ...selectedZone.startMod, endKeySecPerSemi } })} unit="s/st" />
                </div>
              </div>

              <div className="cl-map-block">
                <div className="cl-map-subhead">
                  <span>Filter</span>
                  <Toggle label="Filter" on={selectedZone.filter.enabled} onChange={(enabled) => updateZone({ filter: { ...selectedZone.filter, enabled } })} />
                </div>
                <div className="cl-map-grid">
                  <label className="cl-map-field">
                    <span>Type</span>
                    <select className="cl-map-text" value={selectedZone.filter.type} onChange={(e) => updateZone({ filter: { ...selectedZone.filter, type: e.target.value as BiquadFilterType } })}>
                      {["lowpass", "highpass", "bandpass", "notch", "peaking", "lowshelf", "highshelf"].map((t) => (
                        <option key={t} value={t}>{t}</option>
                      ))}
                    </select>
                  </label>
                  <NumberField label="Cutoff" value={selectedZone.filter.cutoffHz} min={20} max={20000} step={1} onChange={(cutoffHz) => updateZone({ filter: { ...selectedZone.filter, cutoffHz } })} unit="Hz" />
                  <NumberField label="Resonance" value={selectedZone.filter.resonance} min={0.0001} max={30} step={0.01} onChange={(resonance) => updateZone({ filter: { ...selectedZone.filter, resonance } })} />
                  <NumberField label="Key track" value={selectedZone.filter.keyTrack} min={0} max={1} step={0.01} onChange={(keyTrack) => updateZone({ filter: { ...selectedZone.filter, keyTrack } })} />
                  <NumberField label="Velocity" value={selectedZone.filter.velocityAmount} min={0} max={1} step={0.01} onChange={(velocityAmount) => updateZone({ filter: { ...selectedZone.filter, velocityAmount } })} />
                  <NumberField label="Env amount" value={selectedZone.filter.envAmount} min={-16000} max={16000} step={10} onChange={(envAmount) => updateZone({ filter: { ...selectedZone.filter, envAmount } })} unit="Hz" />
                  <NumberField label="Attack" value={selectedZone.filter.attackSec} min={0.0005} max={10} step={0.001} onChange={(attackSec) => updateZone({ filter: { ...selectedZone.filter, attackSec } })} unit="s" />
                  <NumberField label="Decay" value={selectedZone.filter.decaySec} min={0.001} max={20} step={0.001} onChange={(decaySec) => updateZone({ filter: { ...selectedZone.filter, decaySec } })} unit="s" />
                  <NumberField label="Sustain" value={selectedZone.filter.sustain} min={0} max={1} step={0.01} onChange={(sustain) => updateZone({ filter: { ...selectedZone.filter, sustain } })} />
                  <NumberField label="Release" value={selectedZone.filter.releaseSec} min={0.001} max={20} step={0.001} onChange={(releaseSec) => updateZone({ filter: { ...selectedZone.filter, releaseSec } })} unit="s" />
                </div>
              </div>

              <div className="cl-map-block">
                <div className="cl-map-subhead">
                  <span>LFO</span>
                  <Toggle label="LFO" on={selectedZone.lfo.enabled} onChange={(enabled) => updateZone({ lfo: { ...selectedZone.lfo, enabled } })} />
                </div>
                <div className="cl-map-grid">
                  <label className="cl-map-field">
                    <span>Wave</span>
                    <select className="cl-map-text" value={selectedZone.lfo.wave} onChange={(e) => updateZone({ lfo: { ...selectedZone.lfo, wave: e.target.value as SamplerZone["lfo"]["wave"] } })}>
                      {["sine", "triangle", "sawtooth", "square"].map((w) => (
                        <option key={w} value={w}>{w}</option>
                      ))}
                    </select>
                  </label>
                  <NumberField label="Rate" value={selectedZone.lfo.rateHz} min={0.01} max={80} step={0.01} onChange={(rateHz) => updateZone({ lfo: { ...selectedZone.lfo, rateHz } })} unit="Hz" />
                  <NumberField label="Depth" value={selectedZone.lfo.depth} min={0} max={1} step={0.01} onChange={(depth) => updateZone({ lfo: { ...selectedZone.lfo, depth } })} />
                  <label className="cl-map-field">
                    <span>Target</span>
                    <select className="cl-map-text" value={selectedZone.lfo.target} onChange={(e) => updateZone({ lfo: { ...selectedZone.lfo, target: e.target.value as SamplerZone["lfo"]["target"] } })}>
                      <option value="filterCutoff">Filter cutoff</option>
                      <option value="pitch">Pitch</option>
                      <option value="amp">Amplitude</option>
                      <option value="pan">Pan</option>
                    </select>
                  </label>
                  <Toggle label="Retrigger" on={selectedZone.lfo.retrigger} onChange={(retrigger) => updateZone({ lfo: { ...selectedZone.lfo, retrigger } })} />
                </div>
              </div>

              <div className="cl-map-block">
                <div className="cl-map-subhead">
                  <span>Amp envelope</span>
                </div>
                <div className="cl-map-grid">
                  <NumberField label="Attack" value={selectedZone.amp.attackSec} min={0.0005} max={10} step={0.001} onChange={(attackSec) => updateZone({ amp: { ...selectedZone.amp, attackSec } })} unit="s" />
                  <NumberField label="Decay" value={selectedZone.amp.decaySec} min={0.001} max={20} step={0.001} onChange={(decaySec) => updateZone({ amp: { ...selectedZone.amp, decaySec } })} unit="s" />
                  <NumberField label="Sustain" value={selectedZone.amp.sustain} min={0} max={1} step={0.01} onChange={(sustain) => updateZone({ amp: { ...selectedZone.amp, sustain } })} />
                  <NumberField label="Release" value={selectedZone.amp.releaseSec} min={0.001} max={20} step={0.001} onChange={(releaseSec) => updateZone({ amp: { ...selectedZone.amp, releaseSec } })} unit="s" />
                </div>
              </div>

              <div className="cl-map-block cl-map-granular">
                <div className="cl-map-subhead">
                  <span>Granular</span>
                  <div className="cl-map-inline-actions">
                    <Toggle
                      label="Enabled"
                      on={granular.enabled}
                      onChange={(enabled) => updateGranular({ enabled })}
                    />
                    {onTriggerZone ? (
                      <button
                        className="cl-btn cl-btn-xs"
                        disabled={!granular.enabled}
                        onMouseDown={() => onTriggerZone(selectedZone.id)}
                        onMouseUp={() => onReleaseZone?.(selectedZone.id)}
                        onMouseLeave={() => onReleaseZone?.(selectedZone.id)}
                        title="Audition this zone through the real granular engine"
                      >
                        Audition
                      </button>
                    ) : null}
                    <button
                      className="cl-btn cl-btn-xs"
                      onClick={() => updateGranular({ ...DEFAULT_GRANULAR_SETTINGS })}
                    >
                      Reset
                    </button>
                  </div>
                </div>
                <div className="cl-map-grid">
                  <label className="cl-map-field">
                    <span>Mode</span>
                    <select
                      className="cl-map-text"
                      value={granular.mode}
                      onChange={(e) =>
                        updateGranular({ mode: e.target.value as typeof granular.mode })
                      }
                    >
                      <option value="fixed">Fixed / freeze</option>
                      <option value="scan">Scan</option>
                      <option value="cloud">Cloud</option>
                    </select>
                  </label>
                  <label className="cl-map-field">
                    <span>Window</span>
                    <select
                      className="cl-map-text"
                      value={granular.window}
                      onChange={(e) =>
                        updateGranular({ window: e.target.value as typeof granular.window })
                      }
                    >
                      <option value="hann">Hann</option>
                      <option value="hamming">Hamming</option>
                      <option value="triangle">Triangle</option>
                      <option value="tukey">Tukey</option>
                      <option value="rect">Rectangular</option>
                    </select>
                  </label>
                  <NumberField label="Grain" value={granular.grainMs} min={1} max={500} step={1} onChange={(grainMs) => updateGranular({ grainMs })} unit="ms" />
                  <NumberField label="Overlap" value={granular.overlap} min={1} max={8} step={0.1} onChange={(overlap) => updateGranular({ overlap })} unit="×" />
                  <NumberField label="Position" value={granular.position} min={0} max={1} step={0.01} onChange={(position) => updateGranular({ position })} />
                  <NumberField label="Spray" value={granular.spraySec} min={0} max={2} step={0.005} onChange={(spraySec) => updateGranular({ spraySec })} unit="s" />
                  <NumberField label="Pitch" value={granular.pitchSemitones} min={-24} max={24} step={0.5} onChange={(pitchSemitones) => updateGranular({ pitchSemitones })} unit="st" />
                  <NumberField label="Pitch spray" value={granular.pitchSpraySemitones} min={0} max={12} step={0.1} onChange={(pitchSpraySemitones) => updateGranular({ pitchSpraySemitones })} unit="st" />
                  <NumberField label="Pan spread" value={granular.panSpread} min={0} max={1} step={0.01} onChange={(panSpread) => updateGranular({ panSpread })} />
                  <NumberField label="Scan speed" value={granular.scanSpeed} min={0.1} max={8} step={0.05} onChange={(scanSpeed) => updateGranular({ scanSpeed })} unit="×" />
                  <Toggle label="Reverse grains" on={granular.reverse} onChange={(reverse) => updateGranular({ reverse })} />
                </div>
                <p className="cl-map-hint">
                  Granular voices replace the one-shot read with a real grain stream: grain
                  size, spray, scan/cloud position, per-grain pitch, reverse, window shape and
                  stereo spread. Live playback and bounce use the same grain schedule.
                </p>
              </div>
            </>
          ) : (
            <p className="cl-muted">
              Build a mapping from the chop bank, or add a zone and point it at a slice or
              project asset.
            </p>
          )}
        </div>
      </div>

      <div className="cl-map-block">
        <div className="cl-map-subhead">
          <span>Pad rack · drum layers · choke groups</span>
          <button className="cl-btn cl-btn-xs" onClick={buildPads} disabled={slices.length === 0}>
            Rebuild from slices
          </button>
        </div>
        <div className="cl-map-pad-grid">
          {Array.from({ length: padCount }, (_, i) => {
            const pad = activeMapping.pads.find((p) => p.index === i);
            const slice = slices[pad?.sliceIndex ?? i];
            return (
              <button
                key={i}
                className={`cl-map-pad ${selectedPad === i ? "active" : ""}`}
                style={{ ["--pad-accent" as any]: pad?.color || slice?.color || "#38bdf8" }}
                onMouseDown={() => {
                  setSelectedPad(i);
                  onTriggerPad(i, pad?.fixedVelocity ?? 0.9);
                }}
                onMouseUp={() => onReleasePad(i)}
                onMouseLeave={() => onReleasePad(i)}
                aria-label={`Mapping pad ${i + 1}: ${pad?.name || slice?.name || "empty"}, key ${pad?.key ?? activeMapping.defaultKey + i}`}
                aria-pressed={selectedPad === i}
              >
                <span className="cl-map-pad-key">{pad?.key ?? activeMapping.defaultKey + i}</span>
                <span className="cl-map-pad-name">{pad?.name || slice?.name || `Pad ${i + 1}`}</span>
                <span className="cl-map-pad-meta">
                  {pad?.zoneIds.length ? `${pad.zoneIds.length} layer${pad.zoneIds.length === 1 ? "" : "s"}` : pad?.sliceIndex !== undefined ? `chop ${pad.sliceIndex + 1}` : "empty"}
                  {pad && pad.chokeGroup > 0 ? ` · choke ${pad.chokeGroup}` : ""}
                </span>
              </button>
            );
          })}
        </div>
        <div className="cl-map-grid">
          <label className="cl-map-field">
            <span>Pad name</span>
            <input className="cl-map-text" value={selectedPadDef.name} onChange={(e) => updatePad({ name: e.target.value })} />
          </label>
          <NumberField label="Pad key" value={selectedPadDef.key} min={0} max={127} step={1} onChange={(key) => updatePad({ key })} />
          <NumberField label="Pad gain" value={selectedPadDef.gain} min={0} max={4} step={0.01} onChange={(gain) => updatePad({ gain })} />
          <NumberField label="Pad pan" value={selectedPadDef.pan} min={-1} max={1} step={0.01} onChange={(pan) => updatePad({ pan })} />
          <NumberField label="Pad velocity" value={selectedPadDef.fixedVelocity} min={0.01} max={1} step={0.01} onChange={(fixedVelocity) => updatePad({ fixedVelocity })} />
          <NumberField label="Choke" value={selectedPadDef.chokeGroup} min={0} max={16} step={1} onChange={(chokeGroup) => updatePad({ chokeGroup })} />
          <label className="cl-map-field">
            <span>Trigger</span>
            <select className="cl-map-text" value={selectedPadDef.triggerMode} onChange={(e) => updatePad({ triggerMode: e.target.value as SamplerPad["triggerMode"] })}>
              <option value="oneshot">One-shot</option>
              <option value="gate">Gate</option>
              <option value="loop">Loop</option>
            </select>
          </label>
          <label className="cl-map-field cl-map-wide">
            <span>Layer zones (comma-separated ids; empty = slice)</span>
            <input
              className="cl-map-text"
              value={selectedPadDef.zoneIds.join(", ")}
              placeholder={`slice ${selectedPadDef.sliceIndex ?? selectedPad}`}
              onChange={(e) =>
                updatePad({
                  zoneIds: e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean),
                })
              }
            />
          </label>
        </div>

        <div className="cl-map-subhead">
          <span>Chord sets</span>
          <button
            className="cl-btn cl-btn-xs"
            onClick={() => {
              const id = `chord-${Date.now().toString(36)}`;
              commit({
                ...activeMapping,
                chordSets: [
                  ...activeMapping.chordSets,
                  { id, name: `Chord Set ${activeMapping.chordSets.length + 1}`, padIndices: [], offsets: [] },
                ],
                activeChordSetId: id,
              });
            }}
          >
            + Chord set
          </button>
        </div>
        <div className="cl-map-chords">
          <label className="cl-map-field">
            <span>Active set</span>
            <select
              className="cl-map-text"
              value={activeMapping.activeChordSetId || ""}
              onChange={(e) => commit({ ...activeMapping, activeChordSetId: e.target.value || null })}
            >
              <option value="">None (single pads)</option>
              {activeMapping.chordSets.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          {activeChordSet ? (
            <>
              <label className="cl-map-field">
                <span>Name</span>
                <input
                  className="cl-map-text"
                  value={activeChordSet.name}
                  onChange={(e) =>
                    commit({
                      ...activeMapping,
                      chordSets: activeMapping.chordSets.map((c) =>
                        c.id === activeChordSet.id ? { ...c, name: e.target.value } : c
                      ),
                    })
                  }
                />
              </label>
              <label className="cl-map-field">
                <span>Pads</span>
                <input
                  className="cl-map-text"
                  value={activeChordSet.padIndices.join(", ")}
                  onChange={(e) =>
                    commit({
                      ...activeMapping,
                      chordSets: activeMapping.chordSets.map((c) =>
                        c.id === activeChordSet.id
                          ? {
                              ...c,
                              padIndices: e.target.value
                                .split(",")
                                .map((v) => Number(v.trim()))
                                .filter((v) => Number.isInteger(v) && v >= 0),
                            }
                          : c
                      ),
                    })
                  }
                />
              </label>
              <label className="cl-map-field">
                <span>Semitone offsets</span>
                <input
                  className="cl-map-text"
                  value={activeChordSet.offsets.join(", ")}
                  onChange={(e) =>
                    commit({
                      ...activeMapping,
                      chordSets: activeMapping.chordSets.map((c) =>
                        c.id === activeChordSet.id
                          ? {
                              ...c,
                              offsets: e.target.value
                                .split(",")
                                .map((v) => Number(v.trim()))
                                .filter((v) => Number.isFinite(v)),
                            }
                          : c
                      ),
                    })
                  }
                />
              </label>
            </>
          ) : (
            <p className="cl-muted">Add a chord set to trigger several pads with one press.</p>
          )}
        </div>
      </div>
    </section>
  );
};
