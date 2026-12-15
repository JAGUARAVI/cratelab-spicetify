import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChannelCompressor,
  ChannelEq,
  ChannelSends,
  ChannelStrip,
  DawTrack,
  FxBus,
  LoopRegion,
  MasterStrip,
  MixExportOptions,
  MixFormat,
  MixNormalizeMode,
  MixReturn,
  MixState,
} from "../types";
import { audioEngine } from "../audio/AudioEngine";
import {
  defaultChannelStrip,
  LiveMixMeters,
  LoudnessReport,
  mixerEngine,
} from "../audio/MixerEngine";
import { IconDownload, IconMeter, IconPlay, IconStop } from "./Icons";

export interface MixerStripPatch {
  inputTrimDb?: number;
  outputTrimDb?: number;
  eq?: Partial<ChannelEq>;
  comp?: Partial<ChannelCompressor>;
  sends?: Partial<ChannelSends>;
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
  onChangeMaster: (patch: Partial<MasterStrip>) => void;
  onChangeReturn: (id: string, patch: Partial<MixReturn>) => void;
  onCaptureSnapshot: (slot: "A" | "B") => void;
  onRecallSnapshot: (snapshotId: string) => void;
  onExportMaster: (opts: MixerExportOptions) => Promise<unknown> | void;
  onExportStems: (
    opts: MixerExportOptions & { scope: "tracks" | "buses" | "both" }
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
}> = ({ label, value, min, max, step = 1, format, onChange, accent, title, compact }) => (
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
    <span className="cl-mix-slider-value">{format ? format(value) : fmt(value)}</span>
  </label>
);

const Meter: React.FC<{ peakDb: number; rmsDb?: number; wide?: boolean }> = ({
  peakDb,
  rmsDb,
  wide,
}) => {
  const peak = levelPct(peakDb);
  const rms = levelPct(rmsDb ?? peakDb - 6);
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
};

const ChannelStripView: React.FC<{
  track: DawTrack;
  strip: ChannelStrip;
  buses: FxBus[];
  selected: boolean;
  level: { peakDb: number; rmsDb: number } | undefined;
  tracks: DawTrack[];
  onSelect: () => void;
  onUpdateTrack: (patch: Partial<DawTrack>) => void;
  onPatchStrip: (patch: MixerStripPatch) => void;
}> = ({ track, strip, buses, selected, level, tracks, onSelect, onUpdateTrack, onPatchStrip }) => {
  const comp = strip.comp;
  const peakDb = level?.peakDb ?? -120;
  const rmsDb = level?.rmsDb ?? -120;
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
            onChange={(e) => onUpdateTrack({ volume: Number(e.target.value) })}
          />
          <div className="cl-mix-fader-val">{fmt(20 * Math.log10(Math.max(1e-4, track.volume)), 1, " dB")}</div>
        </div>
        <Meter peakDb={peakDb} rmsDb={rmsDb} />
        <div className="cl-mix-strip-mini">
          <Slider
            compact
            label="PAN"
            value={track.pan}
            min={-1}
            max={1}
            step={0.01}
            format={(v) => (Math.abs(v) < 0.02 ? "C" : `${v < 0 ? "L" : "R"}${Math.round(Math.abs(v) * 100)}`)}
            onChange={(v) => onUpdateTrack({ pan: v })}
          />
          <Slider
            compact
            label="WID"
            value={track.stereoWidth ?? 1}
            min={0}
            max={2}
            step={0.01}
            format={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => onUpdateTrack({ stereoWidth: v })}
          />
          <div className="cl-mix-ms">
            <button
              className={`cl-mix-ms-btn ${track.muted ? "on mute" : ""}`}
              onClick={() => onUpdateTrack({ muted: !track.muted })}
              title="Mute"
            >
              M
            </button>
            <button
              className={`cl-mix-ms-btn ${track.solo ? "on solo" : ""}`}
              onClick={() => onUpdateTrack({ solo: !track.solo })}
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
            onClick={() => onPatchStrip({ eq: { enabled: !strip.eq.enabled } })}
            title="Toggle channel EQ"
          >
            {strip.eq.enabled ? "ON" : "OFF"}
          </button>
        </div>
        <Slider compact label="LF" value={strip.eq.low} min={-18} max={18} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onPatchStrip({ eq: { low: v } })} />
        <Slider compact label="MID" value={strip.eq.mid} min={-18} max={18} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onPatchStrip({ eq: { mid: v } })} />
        <Slider compact label="MF" value={strip.eq.midFreq} min={200} max={6000} step={10} format={(v) => `${Math.round(v)} Hz`} onChange={(v) => onPatchStrip({ eq: { midFreq: v } })} />
        <Slider compact label="HF" value={strip.eq.high} min={-18} max={18} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onPatchStrip({ eq: { high: v } })} />
      </div>

      <div className="cl-mix-section">
        <div className="cl-mix-section-head">
          <span title="Threshold / ratio / attack / release / mix (100% = serial, ~40% = parallel)">COMP</span>
          <button
            className={`cl-mix-toggle ${comp.enabled ? "on" : ""}`}
            onClick={() => onPatchStrip({ comp: { enabled: !comp.enabled } })}
            title="Toggle channel compressor"
          >
            {comp.enabled ? "ON" : "OFF"}
          </button>
        </div>
        <Slider compact label="THR" value={comp.threshold} min={-60} max={0} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onPatchStrip({ comp: { threshold: v } })} />
        <Slider compact label="RAT" value={comp.ratio} min={1} max={20} step={0.1} format={(v) => `${fmt(v, 1)}:1`} onChange={(v) => onPatchStrip({ comp: { ratio: v } })} />
        <Slider compact label="ATK" value={comp.attack} min={0.001} max={0.2} step={0.001} format={(v) => `${Math.round(v * 1000)} ms`} onChange={(v) => onPatchStrip({ comp: { attack: v } })} />
        <Slider compact label="REL" value={comp.release} min={0.02} max={1} step={0.01} format={(v) => `${Math.round(v * 1000)} ms`} onChange={(v) => onPatchStrip({ comp: { release: v } })} />
        <Slider compact label="MIX" value={comp.mix} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onPatchStrip({ comp: { mix: v } })} />
        <Slider compact label="MAKE" value={comp.makeupDb} min={0} max={18} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onPatchStrip({ comp: { makeupDb: v } })} />
        <label className="cl-mix-select-row" title="Sidechain key source (e.g. kick -> bass pump)">
          <span>KEY</span>
          <select
            value={comp.sidechainTrackId || ""}
            onChange={(e) => onPatchStrip({ comp: { sidechainTrackId: e.target.value || null } })}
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
        <Slider compact label="DUCK" value={comp.sidechainDepth} min={0} max={0.95} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onPatchStrip({ comp: { sidechainDepth: v } })} />
        <Slider compact label="REL" value={comp.sidechainRelease} min={0.03} max={1.2} step={0.01} format={(v) => `${Math.round(v * 1000)} ms`} onChange={(v) => onPatchStrip({ comp: { sidechainRelease: v } })} />
      </div>

      <div className="cl-mix-section">
        <div className="cl-mix-section-head">
          <span>SENDS</span>
        </div>
        <Slider compact label="VERB" value={strip.sends.reverb} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onPatchStrip({ sends: { reverb: v } })} />
        <Slider compact label="DLY" value={strip.sends.delay} min={0} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => onPatchStrip({ sends: { delay: v } })} />
      </div>

      <div className="cl-mix-section cl-mix-trims">
        <Slider compact label="IN" value={strip.inputTrimDb} min={-24} max={12} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onPatchStrip({ inputTrimDb: v })} />
        <Slider compact label="OUT" value={strip.outputTrimDb} min={-24} max={12} step={0.5} format={(v) => fmt(v, 1, " dB")} onChange={(v) => onPatchStrip({ outputTrimDb: v })} />
        <label className="cl-mix-select-row" title="Output destination">
          <span>BUS</span>
          <select
            value={track.fxBusId || (track.sendToFx ? buses[0]?.id || "dry" : "dry")}
            onChange={(e) => {
              const id = e.target.value;
              onUpdateTrack({ fxBusId: id, sendToFx: id !== "dry" });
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
  const [meters, setMeters] = useState<LiveMixMeters>({
    channels: {},
    master: { peakDb: -120, rmsDb: -120, momentaryLufs: -70, integratedLufs: -70 },
  });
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

  // Live meter loop (only while the Mixer view is mounted).
  useEffect(() => {
    let raf = 0;
    let last = 0;
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (t - last < 50) return;
      last = t;
      setMeters(mixerEngine.sampleLive(audioEngine.getMasterAnalyser()));
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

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

  const intLufs = Number.isFinite(lastReport?.integratedLufs ?? NaN)
    ? (lastReport as LoudnessReport).integratedLufs
    : meters.master.integratedLufs;
  const truePeak = lastReport ? lastReport.truePeakDb : meters.master.peakDb;
  const isLiveReadout = !lastReport;
  const showLufs = Number.isFinite(intLufs) && intLufs > -69.9 ? fmt(intLufs, 1) : "—";
  const showPeak = Number.isFinite(truePeak) && truePeak > -119 ? fmt(truePeak, 1, " dB") : "—";
  const showMomentary =
    Number.isFinite(meters.master.momentaryLufs) && meters.master.momentaryLufs > -69.9
      ? fmt(meters.master.momentaryLufs, 1)
      : "—";

  return (
    <div className="cl-mixer">
      <div className="cl-mixer-topbar">
        <div className="cl-mixer-title">
          <IconMeter size={14} /> Mix Console
          <span className="cl-mixer-sub">
            {tracks.length} channels · {buses.length} FX buses · {projectBpm} BPM
          </span>
        </div>
        <div className="cl-mixer-top-actions">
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
          {tracks.map((track) => (
            <ChannelStripView
              key={track.id}
              track={track}
              strip={mix.strips[track.id] ?? defaultChannelStrip(track.id)}
              buses={buses}
              tracks={tracks}
              selected={track.id === selectedTrackId}
              level={meters.channels[track.id]}
              onSelect={() => onSelectTrack(track.id)}
              onUpdateTrack={(patch) => onUpdateTrack(track.id, patch)}
              onPatchStrip={(patch) => patchStrip(track.id, patch)}
            />
          ))}

          <div className="cl-mix-master">
            <div className="cl-mix-master-head">
              <span>MASTER</span>
              <span className={`cl-mix-master-mode ${mix.master.mono ? "mono" : ""}`}>
                {mix.master.mono ? "MONO" : "STEREO"} {mix.master.dim ? `· DIM ${Math.round(mix.master.dimDb)}` : ""}
              </span>
            </div>
            <div className="cl-mix-master-meter">
              <Meter wide peakDb={meters.master.peakDb} rmsDb={meters.master.rmsDb} />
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
                    {lastReport.truePeakDb > mix.master.ceilingDb + 0.2 && (
                      <div className="cl-mix-warn">⚠ true peak above ceiling</div>
                    )}
                  </>
                )}
              </div>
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
              <Slider compact label="DIM" value={mix.master.dimDb} min={0} max={24} step={1} format={(v) => `-${Math.round(v)} dB`} onChange={(v) => onChangeMaster({ dimDb: v })} />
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
                <button className="cl-btn cl-btn-sm" disabled={!!busy} onClick={() => run("stems", () => onExportStems({ ...exportOpts, scope: "both" }))}>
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
        </div>
      </div>
    </div>
  );
};
