import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { EditableNumber } from "./EditableNumber";
import {
  ChannelCompressor,
  ChannelEq,
  ChannelSends,
  ChannelStrip,
  DawTrack,
  DrumLaneId,
  FxBus,
  LaneRoutingConnection,
  LoopRegion,
  MasterStrip,
  MixExportOptions,
  MixFormat,
  MixGroup,
  MixNormalizeMode,
  MixReturn,
  MixRouting,
  MixState,
  MixVca,
  RoutingConnection,
  RoutingTargetId,
  RoutingTap,
} from "../types";
import { audioEngine } from "../audio/AudioEngine";
import {
  defaultChannelStrip,
  LiveMixMeters,
  LoudnessReport,
  mixerEngine,
} from "../audio/MixerEngine";
import {
  createMixGroup,
  createMixVca,
  defaultMixRouting,
  newLaneRoutingConnectionId,
  newRoutingConnectionId,
} from "../audio/routing";
import { IconDownload, IconMeter, IconPlay, IconStop } from "./Icons";
import { MasterDynamicsMeters, MasterLimiterMeter } from "./DynamicsMeters";

export interface MixerStripPatch {
  inputTrimDb?: number;
  outputTrimDb?: number;
  eq?: Partial<ChannelEq>;
  comp?: Partial<ChannelCompressor>;
  sends?: Partial<ChannelSends>;
  latencySamples?: number;
}

export interface MixerExportOptions extends MixExportOptions {
  startBeat?: number;
  endBeat?: number;
}

export interface MixerProps {
  tracks: DawTrack[];
  mix: MixState;
  buses: FxBus[];
  selectedTrackId: string;
  loopRegion: LoopRegion;
  bars: number;
  projectBpm: number;
  isPlaying: boolean;
  lastReport: LoudnessReport | null;
  statusMessage?: string;
  onSelectTrack: (id: string) => void;
  onUpdateTrack: (id: string, patch: Partial<DawTrack>) => void;
  onChangeStrip: (trackId: string, strip: ChannelStrip) => void;
  onChangeRouting: (routing: MixRouting) => void;
  onChangeMaster: (patch: Partial<MasterStrip>) => void;
  onChangeReturn: (id: string, patch: Partial<MixReturn>) => void;
  onCaptureSnapshot: (slot: "A" | "B") => void;
  onRecallSnapshot: (snapshotId: string) => void;
  onExportMaster: (opts: MixerExportOptions) => Promise<unknown> | void;
  onExportStems: (
    opts: MixerExportOptions & {
      scope: "tracks" | "buses" | "groups" | "both" | "all";
      groupId?: string;
    }
  ) => Promise<unknown> | void;
  onExportBus: (busId: string, opts: MixExportOptions) => Promise<unknown> | void;
  onReport: () => Promise<unknown> | void;
  onTogglePlay: () => void;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}

function fmt(v: number, digits = 1, unit = ""): string {
  if (!Number.isFinite(v)) return "—";
  return `${v.toFixed(digits)}${unit}`;
}

function levelPct(db: number): number {
  if (!Number.isFinite(db)) return 0;
  return clamp(((db + 60) / 60) * 100, 0, 100);
}

/**
 * Live meter store. The 20 Hz sampling loop publishes decoded levels here and
 * only the tiny meter leaves (`ChannelMeter` / `MasterMeterSection`) subscribe.
 * Previously `setMeters` re-rendered the entire mixer (14+ strips with dozens
 * of sliders/selects) 20 times a second while the Mixer tab was open.
 */
const EMPTY_MASTER = { peakDb: -120, rmsDb: -120, momentaryLufs: -70, integratedLufs: -70 };
const EMPTY_METERS: LiveMixMeters = { channels: {}, groups: {}, master: EMPTY_MASTER };
let meterSnapshot: LiveMixMeters = EMPTY_METERS;
const meterListeners = new Set<() => void>();

function publishMeters(next: LiveMixMeters) {
  meterSnapshot = next;
  for (const listener of meterListeners) listener();
}

function subscribeMeters(listener: () => void) {
  meterListeners.add(listener);
  return () => {
    meterListeners.delete(listener);
  };
}

function useChannelLevel(trackId: string) {
  return useSyncExternalStore(
    subscribeMeters,
    () => meterSnapshot.channels[trackId] ?? meterSnapshot.groups[trackId],
    () => undefined
  );
}

function useMasterMeters() {
  return useSyncExternalStore(
    subscribeMeters,
    () => meterSnapshot.master,
    () => EMPTY_MASTER
  );
}

const Slider: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
  accent?: string;
  title?: string;
  compact?: boolean;
  editScale?: number;
  editSuffix?: string;
}> = ({ label, value, min, max, step = 1, format, onChange, accent, title, compact, editScale, editSuffix }) => (
  <label className={`cl-mix-slider ${compact ? "compact" : ""}`} title={title || label}>
    <span className="cl-mix-slider-label">{label}</span>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={Number.isFinite(value) ? value : min}
      onChange={(e) => onChange(Number(e.target.value))}
      style={accent ? ({ "--cl-mix-accent": accent } as React.CSSProperties) : undefined}
    />
    <EditableNumber
      className="cl-mix-slider-value"
      value={value}
      min={min}
      max={max}
      step={step}
      onChange={onChange}
      format={format ? format : (v) => fmt(v)}
      scale={editScale}
      suffix={editSuffix}
      ariaLabel={`${label} value`}
      title={format ? format(value) : title || label}
    />
  </label>
);

const MeterView: React.FC<{ peakDb: number; rmsDb: number; wide?: boolean }> = React.memo(
  ({ peakDb, rmsDb, wide }) => {
    const peak = levelPct(peakDb);
    const rms = levelPct(rmsDb);
    const clipped = peakDb >= -0.1;
    return (
      <div className={`cl-mix-meter ${wide ? "master" : ""}`} title={`Peak ${fmt(peakDb, 1, " dBFS")}`}>
        <div className="cl-mix-meter-scale">
          {[0, -6, -12, -24, -48].map((db) => (
            <span key={db} style={{ bottom: `${levelPct(db)}%` }}>
              {db}
            </span>
          ))}
        </div>
        <div className="cl-mix-meter-track">
          <div className="cl-mix-meter-rms" style={{ height: `${rms}%` }} />
          <div className={`cl-mix-meter-peak ${clipped ? "clip" : ""}`} style={{ height: `${peak}%` }} />
        </div>
      </div>
    );
  }
);

/** Isolated meter leaf: re-renders at meter rate without touching its strip. */
const ChannelMeter: React.FC<{ trackId: string }> = React.memo(({ trackId }) => {
  const level = useChannelLevel(trackId);
  return <MeterView peakDb={level?.peakDb ?? -120} rmsDb={level?.rmsDb ?? -120} />;
});

/** Master meter + loudness readout: isolated from the rest of the mixer tree. */
const MasterMeterSection: React.FC<{
  lastReport: LoudnessReport | null;
  master: MasterStrip;
}> = React.memo(({ lastReport, master }) => {
  const meters = useMasterMeters();
  const intLufs = Number.isFinite(lastReport?.integratedLufs ?? NaN)
    ? (lastReport as LoudnessReport).integratedLufs
    : meters.integratedLufs;
  const truePeak = lastReport ? lastReport.truePeakDb : meters.peakDb;
  const isLiveReadout = !lastReport;
  const showLufs = Number.isFinite(intLufs) && intLufs > -69.9 ? fmt(intLufs, 1) : "—";
  const showPeak = Number.isFinite(truePeak) && truePeak > -119 ? fmt(truePeak, 1, " dB") : "—";
  const showMomentary =
    Number.isFinite(meters.momentaryLufs) && meters.momentaryLufs > -69.9
      ? fmt(meters.momentaryLufs, 1)
      : "—";
  return (
    <div className="cl-mix-master-meter">
      <MeterView wide peakDb={meters.peakDb} rmsDb={meters.rmsDb} />
      <div className="cl-mix-loudness">
        <div className="cl-mix-loudness-big">
          {showLufs}
          <span>LUFS-I {isLiveReadout ? "(live)" : ""}</span>
        </div>
        <div className={`cl-mix-loudness-row ${isLiveReadout ? "live" : ""}`}>
          <span>{isLiveReadout ? "PK" : "TP"}</span>
          <b>{showPeak}</b>
          <span>{isLiveReadout ? "live peak" : "last bounce"}</span>
        </div>
        <div className="cl-mix-loudness-row">
          <span>M</span>
          <b>{showMomentary}</b>
          <span>momentary</span>
        </div>
        {lastReport && (
          <>
            <div className="cl-mix-loudness-row">
              <span>RMS</span>
              <b>{fmt(lastReport.rmsDb, 1, " dB")}</b>
              <span>CREST {fmt(lastReport.crestDb, 1, " dB")}</span>
            </div>
            {lastReport.clippedSamples > 0 && (
              <div className="cl-mix-warn">⚠ {lastReport.clippedSamples} clipped samples</div>
            )}
            {lastReport.truePeakDb > master.ceilingDb + 0.2 && (
              <div className="cl-mix-warn">⚠ true peak above ceiling</div>
            )}
          </>
        )}
      </div>
    </div>
  );
});

const ChannelStripViewInner: React.FC<{
  trackId: string;
  track: DawTrack;
  strip?: ChannelStrip;
  buses: FxBus[];
  selected: boolean;
  tracks: DawTrack[];
  onSelectTrack: (id: string) => void;
  onUpdateTrack: (id: string, patch: Partial<DawTrack>) => void;
  onPatchStrip: (trackId: string, patch: MixerStripPatch) => void;
}> = ({ trackId, track, strip: stripProp, buses, selected, tracks, onSelectTrack, onUpdateTrack, onPatchStrip }) => {
  const strip = useMemo(() => stripProp ?? defaultChannelStrip(trackId), [stripProp, trackId]);
  const comp = strip.comp;
  const onSelect = useCallback(() => onSelectTrack(trackId), [onSelectTrack, trackId]);
  const patchTrack = useCallback(
    (patch: Partial<DawTrack>) => onUpdateTrack(trackId, patch),
    [onUpdateTrack, trackId]
  );
  const patchStrip = useCallback(
    (patch: MixerStripPatch) => onPatchStrip(trackId, patch),
    [onPatchStrip, trackId]
  );
  return (
    <div
      className={`cl-mix-strip ${selected ? "selected" : ""} ${track.muted ? "muted" : ""}`}
      style={{ "--cl-strip-color": track.color } as React.CSSProperties}
      onPointerDown={onSelect}
    >
      <div className="cl-mix-strip-head">
        <span className="cl-mix-strip-dot" />
        <div className="cl-mix-strip-title">
          <div className="cl-mix-strip-name" title={track.name}>{track.name}</div>
          <div className="cl-mix-strip-type">{track.type}</div>
        </div>
      </div>

      <div className="cl-mix-strip-body">
        <div className="cl-mix-strip-fader">
          <input
            type="range"
            className="cl-mix-fader"
            min={0}
            max={1.5}
            step={0.01}
            value={track.volume}
            title={`Fader ${fmt(20 * Math.log10(Math.max(1e-4, track.volume)), 1, " dB")}`}
            onChange={(e) => patchTrack({ volume: Number(e.target.value) })}
          />
          <EditableNumber
            className="cl-mix-fader-val"
            value={20 * Math.log10(Math.max(1e-4, track.volume))}
            min={-80}
            max={3.5}
            step={0.1}
            format={(v) => `${fmt(v, 1)} dB`}
            scale={1}
            suffix="dB"
            ariaLabel="Fader level in decibels"
            title="Fader level"
            onChange={(db) => patchTrack({ volume: Math.min(1.5, Math.max(0, 10 ** (db / 20))) })}
          />
        </div>
        <ChannelMeter trackId={trackId} />
        <div className="cl-mix-strip-mini">
          <Slider
            compact
            label="PAN"
            value={track.pan}
            min={-1}
            max={1}
            step={0.01}
            format={(v) => (Math.abs(v) < 0.02 ? "C" : `${v < 0 ? "L" : "R"}${Math.round(Math.abs(v) * 100)}`)}
            editScale={100}
            editSuffix=""
            onChange={(v) => patchTrack({ pan: v })}
          />
          <Slider
            compact
            label="WID"
            value={track.stereoWidth ?? 1}
            min={0}
            max={2}
            step={0.01}
            format={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => patchTrack({ stereoWidth: v })}
          />
          <div className="cl-mix-ms">
            <button
              className={`cl-mix-ms-btn ${track.muted ? "on mute" : ""}`}
              onClick={() => patchTrack({ muted: !track.muted })}
              title="Mute"
            >
              M
            </button>
            <button
              className={`cl-mix-ms-btn ${track.solo ? "on solo" : ""}`}
              onClick={() => patchTrack({ solo: !track.solo })}
              title="Solo"
            >
              S
            </button>
          </div>
        </div>
      </div>

      <div className="cl-mix-section">
        <div className="cl-mix-section-head">
          <span>EQ3</span>
          <button
            className={`cl-mix-toggle ${strip.eq.enabled ? "on" : ""}`}
            onClick={() => patchStrip({ eq: { enabled: !strip.eq.enabled } })}
            title="Toggle channel EQ"
          >
            {strip.eq.enabled ? "ON" : "OFF"}
          </button>
        </div>
        <Slider compact label="LF" value={strip.eq.low} min={-18} max={18} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => patchStrip({ eq: { low: v } })} />
        <Slider compact label="MID" value={strip.eq.mid} min={-18} max={18} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => patchStrip({ eq: { mid: v } })} />
        <Slider compact label="MF" value={strip.eq.midFreq} min={200} max={6000} step={10} format={(v) => `${Math.round(v)} Hz`} onChange={(v) => patchStrip({ eq: { midFreq: v } })} />
        <Slider compact label="HF" value={strip.eq.high} min={-18} max={18} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => patchStrip({ eq: { high: v } })} />
      </div>

      <div className="cl-mix-section">
        <div className="cl-mix-section-head">
          <span title="Threshold / ratio / attack / release / mix (100% = serial, ~40% = parallel)">COMP</span>
          <button
            className={`cl-mix-toggle ${comp.enabled ? "on" : ""}`}
            onClick={() => patchStrip({ comp: { enabled: !comp.enabled } })}
            title="Toggle channel compressor"
          >
            {comp.enabled ? "ON" : "OFF"}
          </button>
        </div>
        <Slider compact label="THR" value={comp.threshold} min={-60} max={0} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => patchStrip({ comp: { threshold: v } })} />
        <Slider compact label="RAT" value={comp.ratio} min={1} max={20} step={0.1} format={(v) => `${fmt(v, 1)}:1`} onChange={(v) => patchStrip({ comp: { ratio: v } })} />
        <Slider compact label="ATK" value={comp.attack} min={0.001} max={0.2} step={0.001} format={(v) => `${Math.round(v * 1000)} ms`} onChange={(v) => patchStrip({ comp: { attack: v } })} />
        <Slider compact label="REL" value={comp.release} min={0.02} max={1} step={0.01} format={(v) => `${Math.round(v * 1000)} ms`} onChange={(v) => patchStrip({ comp: { release: v } })} />
        <Slider compact label="MIX" value={comp.mix} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => patchStrip({ comp: { mix: v } })} />
        <Slider compact label="MAKE" value={comp.makeupDb} min={0} max={18} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => patchStrip({ comp: { makeupDb: v } })} />
        <label className="cl-mix-select-row" title="Sidechain key source (e.g. kick -> bass pump)">
          <span>KEY</span>
          <select
            value={comp.sidechainTrackId || ""}
            onChange={(e) => patchStrip({ comp: { sidechainTrackId: e.target.value || null } })}
          >
            <option value="">None</option>
            {tracks
              .filter((t) => t.id !== track.id)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
          </select>
        </label>
        <Slider compact label="DUCK" value={comp.sidechainDepth} min={0} max={0.95} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => patchStrip({ comp: { sidechainDepth: v } })} />
        <Slider compact label="REL" value={comp.sidechainRelease} min={0.03} max={1.2} step={0.01} format={(v) => `${Math.round(v * 1000)} ms`} onChange={(v) => patchStrip({ comp: { sidechainRelease: v } })} />
      </div>

      <div className="cl-mix-section">
        <div className="cl-mix-section-head">
          <span>SENDS</span>
        </div>
        <Slider compact label="VERB" value={strip.sends.reverb} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => patchStrip({ sends: { reverb: v } })} />
        <Slider compact label="DLY" value={strip.sends.delay} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => patchStrip({ sends: { delay: v } })} />
      </div>

      <div className="cl-mix-section cl-mix-trims">
        <Slider compact label="IN" value={strip.inputTrimDb} min={-24} max={12} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => patchStrip({ inputTrimDb: v })} />
        <Slider compact label="OUT" value={strip.outputTrimDb} min={-24} max={12} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => patchStrip({ outputTrimDb: v })} />
        <Slider
          compact
          label="LAT"
          value={strip.latencySamples ?? 0}
          min={0}
          max={96000}
          step={1}
          format={(v) => `${Math.round(v)} smp`}
          title="Declared insert/process latency (samples), compensated across every parallel path"
          onChange={(v) => patchStrip({ latencySamples: v })}
        />
        <label className="cl-mix-select-row" title="Output destination">
          <span>BUS</span>
          <select
            value={track.fxBusId || (track.sendToFx ? buses[0]?.id || "dry" : "dry")}
            onChange={(e) => {
              const id = e.target.value;
              patchTrack({ fxBusId: id, sendToFx: id !== "dry" });
            }}
          >
            <option value="dry">Master (dry)</option>
            {buses.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
};

const ChannelStripView = React.memo(ChannelStripViewInner);

const ReturnStrip: React.FC<{
  ret: MixReturn;
  onChange: (patch: Partial<MixReturn>) => void;
}> = ({ ret, onChange }) => (
  <div className="cl-mix-return">
    <div className="cl-mix-return-head">
      <span>{ret.name}</span>
      <button
        className={`cl-mix-ms-btn ${ret.muted ? "on mute" : ""}`}
        onClick={() => onChange({ muted: !ret.muted })}
        title="Mute return"
      >
        M
      </button>
    </div>
    <Slider compact label="LVL" value={ret.level} min={0} max={1.4} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onChange({ level: v })} />
    <Slider
      compact
      label={ret.kind === "reverb" ? "SIZE" : "TIME"}
      value={ret.decay}
      min={ret.kind === "reverb" ? 0.4 : 0.05}
      max={ret.kind === "reverb" ? 8 : 1.2}
      step={0.05}
      format={(v) => `${fmt(v, 2)} s`}
      onChange={(v) => onChange({ decay: v })}
    />
    <Slider
      compact
      label={ret.kind === "reverb" ? "DAMP" : "TONE"}
      value={ret.tone}
      min={ret.kind === "reverb" ? 0 : 600}
      max={ret.kind === "reverb" ? 1 : 14000}
      step={ret.kind === "reverb" ? 0.01 : 50}
      format={(v) => (ret.kind === "reverb" ? `${Math.round(v * 100)}%` : `${Math.round(v)} Hz`)}
      onChange={(v) => onChange({ tone: v })}
    />
    {ret.kind === "delay" && (
      <Slider compact label="FDBK" value={ret.feedback} min={0} max={0.85} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onChange({ feedback: v })} />
    )}
  </div>
);

const GroupStrip: React.FC<{
  group: MixGroup;
  strip: ChannelStrip;
  onPatchGroup: (id: string, patch: Partial<MixGroup>) => void;
  onRemoveGroup: (id: string) => void;
  onPatchStrip: (id: string, patch: MixerStripPatch) => void;
}> = ({ group, strip, onPatchGroup, onRemoveGroup, onPatchStrip }) => {
  return (
    <div
      className={`cl-mix-strip cl-mix-group-strip ${group.muted ? "muted" : ""}`}
      style={{ "--cl-strip-color": group.color } as React.CSSProperties}
    >
      <div className="cl-mix-strip-head">
        <span className="cl-mix-strip-dot" />
        <div className="cl-mix-strip-title">
          <input
            className="cl-mix-group-name"
            value={group.name}
            aria-label="Group name"
            onChange={(e) => onPatchGroup(group.id, { name: e.target.value })}
          />
          <div className="cl-mix-strip-type">GROUP</div>
        </div>
        <button
          className="cl-mix-close"
          title="Delete group (its matrix connections are removed)"
          onClick={() => onRemoveGroup(group.id)}
        >
          ×
        </button>
      </div>
      <div className="cl-mix-strip-body">
        <div className="cl-mix-strip-fader">
          <input
            type="range"
            className="cl-mix-fader"
            min={0}
            max={1.5}
            step={0.01}
            value={group.volume}
            title={`Fader ${fmt(20 * Math.log10(Math.max(1e-4, group.volume)), 1, " dB")}`}
            onChange={(e) => onPatchGroup(group.id, { volume: Number(e.target.value) })}
          />
          <EditableNumber
            className="cl-mix-fader-val"
            value={20 * Math.log10(Math.max(1e-4, group.volume))}
            min={-80}
            max={3.5}
            step={0.1}
            format={(v) => `${fmt(v, 1)} dB`}
            scale={1}
            suffix="dB"
            ariaLabel="Group fader level in decibels"
            onChange={(db) => onPatchGroup(group.id, { volume: Math.min(1.5, Math.max(0, 10 ** (db / 20))) })}
          />
        </div>
        <ChannelMeter trackId={group.id} />
        <div className="cl-mix-strip-mini">
          <Slider
            compact
            label="PAN"
            value={group.pan}
            min={-1}
            max={1}
            step={0.01}
            format={(v) => (Math.abs(v) < 0.02 ? "C" : `${v < 0 ? "L" : "R"}${Math.round(Math.abs(v) * 100)}`)}
            editScale={100}
            onChange={(v) => onPatchGroup(group.id, { pan: v })}
          />
          <Slider
            compact
            label="WID"
            value={group.stereoWidth ?? 1}
            min={0}
            max={2}
            step={0.01}
            format={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => onPatchGroup(group.id, { stereoWidth: v })}
          />
          <div className="cl-mix-ms">
            <button
              className={`cl-mix-ms-btn ${group.muted ? "on mute" : ""}`}
              onClick={() => onPatchGroup(group.id, { muted: !group.muted })}
              title="Mute group"
            >
              M
            </button>
            <button
              className={`cl-mix-ms-btn ${group.solo ? "on solo" : ""}`}
              onClick={() => onPatchGroup(group.id, { solo: !group.solo })}
              title="Solo group"
            >
              S
            </button>
          </div>
        </div>
      </div>
      <div className="cl-mix-section">
        <div className="cl-mix-section-head">
          <span>GROUP EQ</span>
          <button
            className={`cl-mix-toggle ${strip.eq.enabled ? "on" : ""}`}
            onClick={() => onPatchStrip(group.id, { eq: { enabled: !strip.eq.enabled } })}
          >
            {strip.eq.enabled ? "ON" : "OFF"}
          </button>
        </div>
        <Slider compact label="LF" value={strip.eq.low} min={-18} max={18} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onPatchStrip(group.id, { eq: { low: v } })} />
        <Slider compact label="MID" value={strip.eq.mid} min={-18} max={18} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onPatchStrip(group.id, { eq: { mid: v } })} />
        <Slider compact label="HF" value={strip.eq.high} min={-18} max={18} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onPatchStrip(group.id, { eq: { high: v } })} />
      </div>
      <div className="cl-mix-section">
        <div className="cl-mix-section-head">
          <span>GROUP COMP</span>
          <button
            className={`cl-mix-toggle ${strip.comp.enabled ? "on" : ""}`}
            onClick={() => onPatchStrip(group.id, { comp: { enabled: !strip.comp.enabled } })}
          >
            {strip.comp.enabled ? "ON" : "OFF"}
          </button>
        </div>
        <Slider compact label="THR" value={strip.comp.threshold} min={-60} max={0} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onPatchStrip(group.id, { comp: { threshold: v } })} />
        <Slider compact label="RAT" value={strip.comp.ratio} min={1} max={20} step={0.1} format={(v) => `${fmt(v, 1)}:1`} onChange={(v) => onPatchStrip(group.id, { comp: { ratio: v } })} />
        <Slider compact label="MIX" value={strip.comp.mix} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onPatchStrip(group.id, { comp: { mix: v } })} />
      </div>
      <div className="cl-mix-section">
        <div className="cl-mix-section-head"><span>GROUP SENDS</span></div>
        <Slider compact label="VERB" value={strip.sends.reverb} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onPatchStrip(group.id, { sends: { reverb: v } })} />
        <Slider compact label="DLY" value={strip.sends.delay} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onPatchStrip(group.id, { sends: { delay: v } })} />
      </div>
      <div className="cl-mix-section cl-mix-trims">
        <Slider compact label="IN" value={strip.inputTrimDb} min={-24} max={12} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onPatchStrip(group.id, { inputTrimDb: v })} />
        <Slider compact label="OUT" value={strip.outputTrimDb} min={-24} max={12} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onPatchStrip(group.id, { outputTrimDb: v })} />
        <Slider
          compact
          label="LAT"
          value={strip.latencySamples ?? 0}
          min={0}
          max={96000}
          step={1}
          format={(v) => `${Math.round(v)} smp`}
          title="Declared insert/process latency compensated across all parallel buses"
          onChange={(v) => onPatchStrip(group.id, { latencySamples: v })}
        />
      </div>
    </div>
  );
};

const VcaStrip: React.FC<{
  vca: MixVca;
  tracks: DawTrack[];
  groups: MixGroup[];
  onPatchVca: (id: string, patch: Partial<MixVca>) => void;
  onRemoveVca: (id: string) => void;
}> = ({ vca, tracks, groups, onPatchVca, onRemoveVca }) => {
  const members = new Set(vca.memberIds);
  const toggleMember = (id: string) => {
    const next = new Set(members);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onPatchVca(vca.id, { memberIds: Array.from(next) });
  };
  return (
    <div className="cl-mix-vca" style={{ "--cl-strip-color": vca.color } as React.CSSProperties}>
      <div className="cl-mix-vca-head">
        <input
          className="cl-mix-group-name"
          value={vca.name}
          aria-label="VCA name"
          onChange={(e) => onPatchVca(vca.id, { name: e.target.value })}
        />
        <button className="cl-mix-close" onClick={() => onRemoveVca(vca.id)} title="Delete VCA">
          ×
        </button>
      </div>
      <EditableNumber
        className="cl-mix-vca-gain"
        value={vca.gainDb}
        min={-60}
        max={12}
        step={0.5}
        format={(v) => `${fmt(v, 1)} dB`}
        scale={1}
        suffix="dB"
        ariaLabel="VCA gain in decibels"
        onChange={(v) => onPatchVca(vca.id, { gainDb: v })}
      />
      <input
        type="range"
        className="cl-mix-vca-fader"
        min={-60}
        max={12}
        step={0.5}
        value={vca.gainDb}
        onChange={(e) => onPatchVca(vca.id, { gainDb: Number(e.target.value) })}
        aria-label="VCA gain"
      />
      <div className="cl-mix-vca-flags">
        <button
          className={`cl-mix-ms-btn ${vca.muted ? "on mute" : ""}`}
          onClick={() => onPatchVca(vca.id, { muted: !vca.muted })}
          title="Mute VCA members"
        >
          M
        </button>
        <button
          className={`cl-mix-ms-btn ${vca.solo ? "on solo" : ""}`}
          onClick={() => onPatchVca(vca.id, { solo: !vca.solo })}
          title="Solo VCA members"
        >
          S
        </button>
        <span className="cl-mix-vca-count">{vca.memberIds.length}</span>
      </div>
      <details className="cl-mix-vca-members">
        <summary>Members</summary>
        <div className="cl-mix-vca-member-list">
          {tracks.map((t) => (
            <label key={t.id}>
              <input type="checkbox" checked={members.has(t.id)} onChange={() => toggleMember(t.id)} />
              {t.name}
            </label>
          ))}
          {groups.map((g) => (
            <label key={g.id}>
              <input type="checkbox" checked={members.has(g.id)} onChange={() => toggleMember(g.id)} />
              {g.name} (group)
            </label>
          ))}
        </div>
      </details>
    </div>
  );
};

const ROUTING_LANE_IDS: DrumLaneId[] = ["kick", "sub808", "snare", "hatClosed", "hatOpen", "perc"];

const RoutingMatrix: React.FC<{
  tracks: DawTrack[];
  groups: MixGroup[];
  routing: MixRouting;
  onChangeRouting: (routing: MixRouting) => void;
}> = ({ tracks, groups, routing, onChangeRouting }) => {
  const destinations: RoutingTargetId[] = ["master", ...groups.map((g) => g.id)];
  const sources: Array<{ id: string; name: string; kind: "track" | "group" }> = [
    ...tracks.map((t) => ({ id: t.id, name: t.name, kind: "track" as const })),
    ...groups.map((g) => ({ id: g.id, name: g.name, kind: "group" as const })),
  ];

  const explicitFor = (sourceId: string) =>
    routing.connections.filter((c) => c.sourceId === sourceId);

  const cellValue = (sourceId: string, targetId: string): number => {
    const explicit = explicitFor(sourceId);
    const match = explicit.find((c) => c.targetId === targetId);
    if (match) return match.gain;
    // Legacy/default route: sources with no explicit matrix connections feed
    // master at unity.
    return explicit.length === 0 && targetId === "master" ? 1 : 0;
  };

  const setCell = (sourceId: string, targetId: string, value: number) => {
    const explicit = explicitFor(sourceId);
    const existing = explicit.find((c) => c.targetId === targetId);
    const tap: RoutingTap = existing?.tap ?? (explicit[0]?.tap ?? "postFader");
    const connections: RoutingConnection[] = routing.connections.filter(
      (c) => !(c.sourceId === sourceId && c.targetId === targetId)
    );
    // A zero-gain explicit cell intentionally silences the source instead of
    // falling back to the implicit unity master route.
    if (value > 0 || explicit.length > 0 || targetId === "master") {
      connections.push({
        id: existing?.id || newRoutingConnectionId(),
        sourceId,
        targetId,
        gain: clamp(value, 0, 1.5),
        tap,
      });
    }
    onChangeRouting({ ...routing, connections });
  };

  const clearSource = (sourceId: string) => {
    onChangeRouting({
      ...routing,
      connections: routing.connections.filter((c) => c.sourceId !== sourceId),
    });
  };

  const setTap = (sourceId: string, tap: RoutingTap) => {
    const explicit = explicitFor(sourceId);
    if (explicit.length === 0) {
      onChangeRouting({
        ...routing,
        connections: [
          ...routing.connections,
          {
            id: newRoutingConnectionId(),
            sourceId,
            targetId: "master",
            gain: 1,
            tap,
          },
        ],
      });
      return;
    }
    onChangeRouting({
      ...routing,
      connections: routing.connections.map((c) =>
        c.sourceId === sourceId ? { ...c, tap } : c
      ),
    });
  };

  const tapFor = (sourceId: string): RoutingTap => explicitFor(sourceId)[0]?.tap ?? "postFader";

  const laneConnection = (trackId: string, lane: DrumLaneId): LaneRoutingConnection | undefined =>
    routing.laneConnections.find((c) => c.trackId === trackId && c.lane === lane);

  const setLane = (trackId: string, lane: DrumLaneId, target: string, gain: number) => {
    const filtered = routing.laneConnections.filter(
      (c) => !(c.trackId === trackId && c.lane === lane)
    );
    if (target) {
      filtered.push({
        id:
          routing.laneConnections.find((c) => c.trackId === trackId && c.lane === lane)?.id ||
          newLaneRoutingConnectionId(),
        trackId,
        lane,
        targetId: target,
        gain: clamp(gain, 0, 1.5),
      });
    }
    onChangeRouting({ ...routing, laneConnections: filtered });
  };

  const drumTracks = tracks.filter((t) => t.type === "drums");

  return (
    <div className="cl-routing">
      <div className="cl-routing-head">
        <span>ROUTING MATRIX</span>
        <span className="cl-routing-hint">
          Cell gain 0–1.5 · POST/PRE fader tap · nested groups can feed each other (cycles are rejected)
        </span>
      </div>
      <div className="cl-routing-matrix-wrap">
        <table className="cl-routing-matrix">
          <thead>
            <tr>
              <th>Source</th>
              <th>Tap</th>
              {destinations.map((id) => (
                <th key={id}>
                  {id === "master" ? "Master" : groups.find((g) => g.id === id)?.name || id}
                </th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {sources.map((source) => (
              <tr key={source.id} className={source.kind === "group" ? "group-row" : ""}>
                <th title={`${source.kind}: ${source.id}`}>{source.name}</th>
                <td>
                  {source.kind === "track" ? (
                    <select
                      value={tapFor(source.id)}
                      onChange={(e) => setTap(source.id, e.target.value as RoutingTap)}
                      title="Tap point for this track's matrix outputs"
                    >
                      <option value="postFader">POST</option>
                      <option value="preFader">PRE</option>
                    </select>
                  ) : (
                    <span className="cl-routing-na">POST</span>
                  )}
                </td>
                {destinations.map((target) => {
                  const disabled = source.id === target;
                  return (
                    <td key={target} className={disabled ? "disabled" : ""}>
                      {disabled ? (
                        <span className="cl-routing-na">—</span>
                      ) : (
                        <EditableNumber
                          className="cl-routing-cell"
                          value={cellValue(source.id, target)}
                          min={0}
                          max={1.5}
                          step={0.05}
                          format={(v) => (v > 0 ? `${Math.round(v * 100)}%` : "off")}
                          scale={100}
                          ariaLabel={`${source.name} to ${target} gain`}
                          onChange={(v) => setCell(source.id, target, v)}
                        />
                      )}
                    </td>
                  );
                })}
                <td>
                  <button
                    className="cl-chip cl-routing-clear"
                    onClick={() => clearSource(source.id)}
                    title="Remove explicit outputs and return to a unity master route"
                  >
                    Reset
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {drumTracks.length > 0 && (
        <div className="cl-routing-lanes">
          <div className="cl-routing-lanes-head">DRUM MULTI-OUT</div>
          {drumTracks.map((track) => (
            <div className="cl-routing-lane-track" key={track.id}>
              <div className="cl-routing-lane-name">{track.name}</div>
              {ROUTING_LANE_IDS.map((lane) => {
                const connection = laneConnection(track.id, lane);
                return (
                  <div className="cl-routing-lane-row" key={lane}>
                    <span>{lane}</span>
                    <select
                      value={connection?.targetId ?? ""}
                      aria-label={`${track.name} ${lane} output`}
                      onChange={(e) =>
                        setLane(track.id, lane, e.target.value, connection?.gain ?? 1)
                      }
                    >
                      <option value="">Main instrument bus</option>
                      <option value="master">Master</option>
                      {groups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                    <EditableNumber
                      className="cl-routing-lane-gain"
                      value={connection?.gain ?? 1}
                      min={0}
                      max={1.5}
                      step={0.05}
                      format={(v) => `${Math.round(v * 100)}%`}
                      scale={100}
                      ariaLabel={`${track.name} ${lane} gain`}
                      onChange={(v) => setLane(track.id, lane, connection?.targetId ?? "", v)}
                    />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const Mixer: React.FC<MixerProps> = ({
  tracks,
  mix,
  buses,
  selectedTrackId,
  loopRegion,
  bars,
  projectBpm,
  isPlaying,
  lastReport,
  statusMessage,
  onSelectTrack,
  onUpdateTrack,
  onChangeStrip,
  onChangeRouting,
  onChangeMaster,
  onChangeReturn,
  onCaptureSnapshot,
  onRecallSnapshot,
  onExportMaster,
  onExportStems,
  onExportBus,
  onReport,
  onTogglePlay,
}) => {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [format, setFormat] = useState<MixFormat>("wav16");
  const [normalize, setNormalize] = useState<MixNormalizeMode>("off");
  const [targetLufs, setTargetLufs] = useState<number>(mix.master.targetLufs);
  const [fadeInSec, setFadeInSec] = useState(0);
  const [fadeOutSec, setFadeOutSec] = useState(0);
  const [rangeStart, setRangeStart] = useState(loopRegion.startBeat);
  const [rangeEnd, setRangeEnd] = useState(loopRegion.endBeat > loopRegion.startBeat ? loopRegion.endBeat : bars * 4);
  const [exportBusId, setExportBusId] = useState(buses[0]?.id || "dry");
  const rangeTouched = useRef(false);

  useEffect(() => {
    if (rangeTouched.current) return;
    if (loopRegion.enabled && loopRegion.endBeat > loopRegion.startBeat) {
      setRangeStart(loopRegion.startBeat);
      setRangeEnd(loopRegion.endBeat);
    }
  }, [loopRegion]);

  useEffect(() => {
    setTargetLufs(mix.master.targetLufs);
  }, [mix.master.targetLufs]);

  useEffect(() => {
    if (!buses.some((b) => b.id === exportBusId) && buses[0]) {
      setExportBusId(buses[0].id);
    }
  }, [buses, exportBusId]);

  // Live meter loop (only while the Mixer view is mounted). Samples at 20 Hz
  // during playback (8 Hz when idle) and publishes to the external meter store
  // so the mixer tree itself never re-renders at meter rate. Pauses while the
  // tab/window is hidden and resumes immediately on visibility change.
  useEffect(() => {
    let raf = 0;
    let timer = 0;
    let last = 0;
    let disposed = false;
    let scheduled = false;
    const interval = isPlaying ? 50 : 125;
    const tick = (t: number) => {
      scheduled = false;
      if (disposed) return;
      if (document.hidden) {
        schedule();
        return;
      }
      if (t - last >= interval) {
        last = t;
        publishMeters(mixerEngine.sampleLive(audioEngine.getMasterAnalyser()));
      }
      schedule();
    };
    const schedule = () => {
      if (disposed || scheduled) return;
      scheduled = true;
      if (document.hidden) {
        timer = window.setTimeout(() => {
          timer = 0;
          scheduled = false;
          schedule();
        }, 1000);
      } else {
        raf = requestAnimationFrame(tick);
      }
    };
    const onVisibility = () => {
      if (disposed || document.hidden) return;
      window.clearTimeout(timer);
      timer = 0;
      cancelAnimationFrame(raf);
      scheduled = false;
      last = 0;
      schedule();
    };
    document.addEventListener("visibilitychange", onVisibility);
    schedule();
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      if (meterSnapshot !== EMPTY_METERS) publishMeters(EMPTY_METERS);
    };
  }, [isPlaying]);

  const patchStrip = useCallback(
    (trackId: string, patch: MixerStripPatch) => {
      const current = mix.strips[trackId] ?? defaultChannelStrip(trackId);
      onChangeStrip(trackId, {
        ...current,
        ...patch,
        eq: { ...current.eq, ...(patch.eq || {}) },
        comp: { ...current.comp, ...(patch.comp || {}) },
        sends: { ...current.sends, ...(patch.sends || {}) },
      });
    },
    [mix.strips, onChangeStrip]
  );

  const snapshotA = mix.snapshots.find((s) => s.name === "A");
  const snapshotB = mix.snapshots.find((s) => s.name === "B");
  const routing = mix.routing ?? defaultMixRouting();
  const groups = routing.groups;
  const vcas = routing.vcas;

  const patchGroup = useCallback(
    (id: string, patch: Partial<MixGroup>) => {
      onChangeRouting({
        ...routing,
        groups: routing.groups.map((g) => (g.id === id ? { ...g, ...patch } : g)),
      });
    },
    [routing, onChangeRouting]
  );

  const addGroup = useCallback(() => {
    const group = createMixGroup(`Group ${routing.groups.length + 1}`);
    onChangeRouting({ ...routing, groups: [...routing.groups, group] });
  }, [routing, onChangeRouting]);

  const removeGroup = useCallback(
    (id: string) => {
      onChangeRouting({
        ...routing,
        groups: routing.groups.filter((g) => g.id !== id),
        connections: routing.connections.filter(
          (c) => c.sourceId !== id && c.targetId !== id
        ),
        laneConnections: routing.laneConnections.filter((c) => c.targetId !== id),
      });
    },
    [routing, onChangeRouting]
  );

  const patchVca = useCallback(
    (id: string, patch: Partial<MixVca>) => {
      onChangeRouting({
        ...routing,
        vcas: routing.vcas.map((v) => (v.id === id ? { ...v, ...patch } : v)),
      });
    },
    [routing, onChangeRouting]
  );

  const addVca = useCallback(() => {
    const vca = createMixVca(`VCA ${routing.vcas.length + 1}`);
    onChangeRouting({ ...routing, vcas: [...routing.vcas, vca] });
  }, [routing, onChangeRouting]);

  const removeVca = useCallback(
    (id: string) => {
      onChangeRouting({ ...routing, vcas: routing.vcas.filter((v) => v.id !== id) });
    },
    [routing, onChangeRouting]
  );

  const exportOpts = useMemo(
    () => ({ format, normalize, targetLufs, fadeInSec, fadeOutSec }),
    [format, normalize, targetLufs, fadeInSec, fadeOutSec]
  );

  const run = async (label: string, fn: () => Promise<unknown> | void) => {
    if (busy) return;
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="cl-mixer">
      <div className="cl-mixer-topbar">
        <div className="cl-mixer-title">
          <IconMeter size={14} /> Mix Console
          <span className="cl-mixer-sub">
            {tracks.length} channels · {groups.length} groups · {vcas.length} VCAs ·{" "}
            {buses.length} FX buses · {projectBpm} BPM
          </span>
        </div>
        <div className="cl-mixer-top-actions">
          <button className="cl-btn cl-btn-sm" onClick={addGroup} title="Add a nested group bus">
            + Group
          </button>
          <button className="cl-btn cl-btn-sm" onClick={addVca} title="Add a VCA fader">
            + VCA
          </button>
          <button className={`cl-btn cl-btn-sm ${isPlaying ? "cl-btn-active" : ""}`} onClick={onTogglePlay}>
            {isPlaying ? <IconStop size={11} /> : <IconPlay size={11} />}
            {isPlaying ? "Stop" : "Play"}
          </button>
          <button className="cl-btn cl-btn-sm" onClick={() => run("report", onReport)} disabled={!!busy}>
            <IconMeter size={11} /> Mix Report
          </button>
          <div className="cl-mix-ab">
            <span>A/B</span>
            <button
              className={`cl-chip ${mix.activeSnapshotId === snapshotA?.id ? "active" : ""}`}
              onClick={() => (snapshotA ? onRecallSnapshot(snapshotA.id) : onCaptureSnapshot("A"))}
              title={snapshotA ? "Recall mix A" : "Capture current mix as A"}
            >
              {snapshotA ? "Recall A" : "Capture A"}
            </button>
            <button
              className={`cl-chip ${mix.activeSnapshotId === snapshotB?.id ? "active" : ""}`}
              onClick={() => (snapshotB ? onRecallSnapshot(snapshotB.id) : onCaptureSnapshot("B"))}
              title={snapshotB ? "Recall mix B" : "Capture current mix as B"}
            >
              {snapshotB ? "Recall B" : "Capture B"}
            </button>
            <button className="cl-chip" onClick={() => onCaptureSnapshot("A")} title="Overwrite snapshot A with the current mix">
              Set A
            </button>
            <button className="cl-chip" onClick={() => onCaptureSnapshot("B")} title="Overwrite snapshot B with the current mix">
              Set B
            </button>
          </div>
          <span className={`cl-mix-status ${error ? "error" : ""}`} title={error || statusMessage}>
            {busy ? `Rendering ${busy}…` : error ? `⚠ ${error}` : statusMessage || "Ready"}
          </span>
        </div>
      </div>

      <div className="cl-mixer-scroll">
        <div className="cl-mixer-channels">
          {vcas.length > 0 && (
            <div className="cl-mixer-vcas">
              {vcas.map((vca) => (
                <VcaStrip
                  key={vca.id}
                  vca={vca}
                  tracks={tracks}
                  groups={groups}
                  onPatchVca={patchVca}
                  onRemoveVca={removeVca}
                />
              ))}
            </div>
          )}
          {tracks.map((track) => (
            <ChannelStripView
              key={track.id}
              trackId={track.id}
              track={track}
              strip={mix.strips[track.id]}
              buses={buses}
              tracks={tracks}
              selected={track.id === selectedTrackId}
              onSelectTrack={onSelectTrack}
              onUpdateTrack={onUpdateTrack}
              onPatchStrip={patchStrip}
            />
          ))}
          {groups.map((group) => (
            <GroupStrip
              key={group.id}
              group={group}
              strip={mix.strips[group.id] ?? defaultChannelStrip(group.id)}
              onPatchGroup={patchGroup}
              onRemoveGroup={removeGroup}
              onPatchStrip={patchStrip}
            />
          ))}

          <div className="cl-mix-master">
            <div className="cl-mix-master-head">
              <span>MASTER</span>
              <span className={`cl-mix-master-mode ${mix.master.mono ? "mono" : ""}`}>
                {mix.master.mono ? "MONO" : "STEREO"} {mix.master.dim ? `· DIM ${Math.round(mix.master.dimDb)}` : ""}
              </span>
            </div>
            <MasterMeterSection lastReport={lastReport} master={mix.master} />

            <div className="cl-mix-section cl-mix-dynamics">
              <div className="cl-mix-section-head">
                <span>MASTER DYNAMICS</span>
                <MasterLimiterMeter enabled={Boolean(mix.master.truePeakLimiter)} />
              </div>
              <button
                className={`cl-chip ${mix.master.truePeakLimiter ? "active" : ""}`}
                title="Replace the stock limiter with the real lookahead true-peak limiter (AudioWorklet, 4x inter-sample detection)."
                onClick={() => onChangeMaster({ truePeakLimiter: !mix.master.truePeakLimiter })}
              >
                TRUE-PEAK LIMITER {mix.master.truePeakLimiter ? "ON" : "OFF"}
              </button>
              {mix.master.truePeakLimiter && (
                <Slider
                  compact
                  label="LOOK"
                  value={mix.master.limiterLookaheadMs ?? 4}
                  min={0.5}
                  max={10}
                  step={0.5}
                  format={(v) => `${v.toFixed(1)} ms`}
                  onChange={(v) => onChangeMaster({ limiterLookaheadMs: v })}
                />
              )}
              <MasterDynamicsMeters compact />
            </div>

            <div className="cl-mix-section">
              <div className="cl-mix-section-head">
                <span>MASTER STRIP</span>
                <button
                  className={`cl-mix-toggle ${mix.master.limiterEnabled ? "on" : ""}`}
                  onClick={() => onChangeMaster({ limiterEnabled: !mix.master.limiterEnabled })}
                >
                  LIM {mix.master.limiterEnabled ? "ON" : "OFF"}
                </button>
              </div>
              <Slider compact label="TRIM" value={mix.master.inputTrimDb} min={-24} max={12} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onChangeMaster({ inputTrimDb: v })} />
              <Slider compact label="CEIL" value={mix.master.ceilingDb} min={-6} max={0} step={0.1} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onChangeMaster({ ceilingDb: v })} />
              <Slider compact label="REL" value={mix.master.limiterRelease} min={0.02} max={0.5} step={0.01} format={(v) => `${Math.round(v * 1000)} ms`} onChange={(v) => onChangeMaster({ limiterRelease: v })} />
              <div className="cl-mix-master-buttons">
                <button className={`cl-chip ${mix.master.mono ? "active" : ""}`} onClick={() => onChangeMaster({ mono: !mix.master.mono })}>
                  Mono check
                </button>
                <button className={`cl-chip ${mix.master.dim ? "active" : ""}`} onClick={() => onChangeMaster({ dim: !mix.master.dim })}>
                  Dim
                </button>
                <button className="cl-chip" onClick={() => onChangeMaster({ mono: false, dim: false, inputTrimDb: 0, limiterEnabled: true, ceilingDb: -1 })}>
                  Reset
                </button>
              </div>
              <Slider compact label="DIM" value={mix.master.dimDb} min={0} max={24} step={1} format={(v) => `-${Math.round(v)} dB`} editScale={-1} editSuffix="dB" onChange={(v) => onChangeMaster({ dimDb: v })} />
            </div>

            <div className="cl-mix-section">
              <div className="cl-mix-section-head"><span>RETURNS</span></div>
              {mix.returns.map((ret) => (
                <ReturnStrip key={ret.id} ret={ret} onChange={(patch) => onChangeReturn(ret.id, patch)} />
              ))}
            </div>

            <div className="cl-mix-section cl-mix-export">
              <div className="cl-mix-section-head"><span>DELIVERY</span></div>
              <div className="cl-mix-export-grid">
                <label>
                  <span>Format</span>
                  <select value={format} onChange={(e) => setFormat(e.target.value as MixFormat)}>
                    <option value="wav16">WAV 16-bit</option>
                    <option value="wav24">WAV 24-bit</option>
                  </select>
                </label>
                <label>
                  <span>Normalize</span>
                  <select value={normalize} onChange={(e) => setNormalize(e.target.value as MixNormalizeMode)}>
                    <option value="off">Off</option>
                    <option value="peak">Peak -1 dB</option>
                    <option value="lufs">LUFS target</option>
                  </select>
                </label>
                <label>
                  <span>Target LUFS</span>
                  <input
                    type="number"
                    min={-24}
                    max={-6}
                    step={0.5}
                    value={targetLufs}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setTargetLufs(v);
                      onChangeMaster({ targetLufs: Math.max(-24, Math.min(-6, v)) });
                    }}
                  />
                </label>
                <label>
                  <span>Fade in (s)</span>
                  <input type="number" min={0} max={30} step={0.1} value={fadeInSec} onChange={(e) => setFadeInSec(Math.max(0, Number(e.target.value)))} />
                </label>
                <label>
                  <span>Fade out (s)</span>
                  <input type="number" min={0} max={30} step={0.1} value={fadeOutSec} onChange={(e) => setFadeOutSec(Math.max(0, Number(e.target.value)))} />
                </label>
                <label>
                  <span>Range start (beats)</span>
                  <input
                    type="number"
                    min={0}
                    max={bars * 4}
                    step={0.25}
                    value={rangeStart}
                    onChange={(e) => {
                      rangeTouched.current = true;
                      setRangeStart(clamp(Number(e.target.value), 0, bars * 4 - 0.25));
                    }}
                  />
                </label>
                <label>
                  <span>Range end (beats)</span>
                  <input
                    type="number"
                    min={0.25}
                    max={bars * 4}
                    step={0.25}
                    value={rangeEnd}
                    onChange={(e) => {
                      rangeTouched.current = true;
                      setRangeEnd(clamp(Number(e.target.value), 0.25, bars * 4));
                    }}
                  />
                </label>
                <label>
                  <span>Bus</span>
                  <select value={exportBusId} onChange={(e) => setExportBusId(e.target.value)}>
                    {buses.map((b) => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="cl-mix-export-actions">
                <button className="cl-btn cl-btn-primary cl-btn-sm" disabled={!!busy} onClick={() => run("master", () => onExportMaster(exportOpts))}>
                  <IconDownload size={11} /> Bounce Master
                </button>
                <button
                  className="cl-btn cl-btn-sm"
                  disabled={!!busy}
                  onClick={() =>
                    run("range", () =>
                      onExportMaster({
                        ...exportOpts,
                        startBeat: Math.min(rangeStart, rangeEnd - 0.25),
                        endBeat: Math.max(rangeEnd, rangeStart + 0.25),
                      })
                    )
                  }
                >
                  <IconDownload size={11} /> Bounce Range
                </button>
                <button className="cl-btn cl-btn-sm" disabled={!!busy} onClick={() => run("stems", () => onExportStems({ ...exportOpts, scope: "tracks" }))}>
                  <IconDownload size={11} /> Export Track Stems
                </button>
                <button className="cl-btn cl-btn-sm" disabled={!!busy} onClick={() => run("stems", () => onExportStems({ ...exportOpts, scope: "buses" }))}>
                  <IconDownload size={11} /> Export Bus Stems
                </button>
                <button className="cl-btn cl-btn-sm" disabled={!!busy} onClick={() => run("stems", () => onExportStems({ ...exportOpts, scope: "groups" }))}>
                  <IconDownload size={11} /> Export Group Stems
                </button>
                <button className="cl-btn cl-btn-sm" disabled={!!busy} onClick={() => run("stems", () => onExportStems({ ...exportOpts, scope: "all" }))}>
                  <IconDownload size={11} /> Export All Stems
                </button>
                <button className="cl-btn cl-btn-sm" disabled={!!busy || !exportBusId} onClick={() => run("bus", () => onExportBus(exportBusId, exportOpts))}>
                  <IconDownload size={11} /> Bounce Selected Bus
                </button>
              </div>
              <div className="cl-mix-export-note">
                WAV only — no dependency-free MP3 encoder is bundled. Stems are never master-limited;
                with Normalize on, each stem is normalized independently. Hub-online exports save to
                the CrateLab renders folder; offline exports download a ZIP.
              </div>
            </div>
          </div>
          <RoutingMatrix
            tracks={tracks}
            groups={groups}
            routing={routing}
            onChangeRouting={onChangeRouting}
          />
        </div>
      </div>
    </div>
  );
};
