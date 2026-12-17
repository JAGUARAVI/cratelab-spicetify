/**
 * Studio Auto-Tune panel for the sampler/slice workflow.
 *
 * The panel never fakes pitch data: every readout, graph point and preview is
 * produced by the real YIN + TD-PSOLA pipeline in `autotune/psola.ts`. Analysis
 * is debounced so moving a target slider updates the graph; rendering is
 * explicit (Preview / Apply) because it creates a full corrected buffer.
 */

import React from "react";
import { Slice } from "../types";
import { SCALES, SCALE_LABELS, ScaleId, midiName } from "../arrangement/scales";
import {
  AUTOTUNE_KEYS,
  AUTOTUNE_RANGES,
  AutotuneParams,
  autotuneNoteLabel,
} from "../autotune/types";
import type { PsolaRegion } from "../autotune/psola";
import {
  StudioAutotuneAnalysis,
  StudioAutotuneBufferResult,
  analyzeStudioBuffer,
} from "../autotune/studio";

export type AutotuneApplyScope = "slice" | "sample";

export interface AutotuneStudioPanelProps {
  buffer: AudioBuffer | null;
  slice: Slice | null;
  params: AutotuneParams;
  onParamsChange: (patch: Partial<AutotuneParams>) => void;
  onRender: (
    params: AutotuneParams,
    region: PsolaRegion | undefined,
    onProgress?: (fraction: number) => void
  ) => Promise<StudioAutotuneBufferResult>;
  onPreview: (buffer: AudioBuffer, startSec: number) => void;
  onStopPreview: () => void;
  onApply: (result: StudioAutotuneBufferResult, scope: AutotuneApplyScope) => void;
}

const SCALE_IDS = Object.keys(SCALES) as ScaleId[];

function nextFrame(): Promise<void> {
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function formatCents(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const rounded = Math.round(value);
  return `${rounded > 0 ? "+" : ""}${rounded} ct`;
}

function formatSigned(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Number(value.toFixed(digits));
  return `${rounded > 0 ? "+" : ""}${rounded}`;
}

interface ParamSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  hint?: string;
  onChange: (value: number) => void;
}

const ParamSlider: React.FC<ParamSliderProps> = ({
  label,
  value,
  min,
  max,
  step,
  display,
  hint,
  onChange,
}) => {
  const id = React.useId();
  return (
    <div className="cl-at-param">
      <div className="cl-at-param-head">
        <label htmlFor={id}>{label}</label>
        <output htmlFor={id} aria-live="off">
          {display}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      {hint ? <div className="cl-at-hint">{hint}</div> : null}
    </div>
  );
};

interface PitchGraphProps {
  analysis: StudioAutotuneAnalysis;
  region: PsolaRegion | undefined;
}

const PitchGraph: React.FC<PitchGraphProps> = ({ analysis, region }) => {
  const width = 1000;
  const height = 150;
  const padY = 14;

  const lines = React.useMemo(() => {
    const frames = analysis.frames;
    if (!frames.length) return { detected: [] as string[], target: [] as string[], min: 48, max: 72 };
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (const frame of frames) {
      if (!frame.voiced) continue;
      if (Number.isFinite(frame.midi)) {
        min = Math.min(min, frame.midi);
        max = Math.max(max, frame.midi);
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      min = 48;
      max = 72;
    }
    const span = Math.max(12, max - min + 3);
    const center = (min + max) * 0.5;
    min = Math.floor(center - span / 2);
    max = Math.ceil(center + span / 2);
    const duration = Math.max(0.001, analysis.durationSec);
    const x = (time: number) => (time / duration) * width;
    const y = (midi: number) =>
      height - padY - ((midi - min) / Math.max(1e-6, max - min)) * (height - padY * 2);

    const build = (key: "midi" | "targetMidi"): string[] => {
      const paths: string[] = [];
      let points: string[] = [];
      const flush = () => {
        if (points.length >= 2) paths.push(points.join(" "));
        points = [];
      };
      for (const frame of frames) {
        const value = frame[key];
        if (!frame.voiced || !Number.isFinite(value)) {
          flush();
          continue;
        }
        points.push(`${x(frame.timeSec).toFixed(1)},${y(value).toFixed(1)}`);
      }
      flush();
      return paths;
    };
    return { detected: build("midi"), target: build("targetMidi"), min, max };
  }, [analysis]);

  const grid: React.ReactNode[] = [];
  for (let midi = Math.ceil(lines.min); midi <= Math.floor(lines.max); midi++) {
    const y =
      height - padY - ((midi - lines.min) / Math.max(1e-6, lines.max - lines.min)) * (height - padY * 2);
    const isC = ((midi % 12) + 12) % 12 === 0;
    grid.push(
      <line
        key={`g${midi}`}
        x1={0}
        x2={width}
        y1={y}
        y2={y}
        className={isC ? "cl-at-grid-major" : "cl-at-grid"}
      />
    );
    if (isC) {
      grid.push(
        <text key={`t${midi}`} x={4} y={y - 3} className="cl-at-grid-label">
          {midiName(midi)}
        </text>
      );
    }
  }

  const regionX = region
    ? {
        start: (Math.max(0, region.startSec) / Math.max(0.001, analysis.durationSec)) * width,
        end: (Math.min(analysis.durationSec, region.endSec) / Math.max(0.001, analysis.durationSec)) * width,
      }
    : null;

  return (
    <div className="cl-at-graph-wrap">
      <svg
        className="cl-at-graph"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="Detected pitch and target pitch over time"
      >
        <rect x={0} y={0} width={width} height={height} className="cl-at-graph-bg" />
        {grid}
        {regionX ? (
          <rect
            x={regionX.start}
            y={0}
            width={Math.max(1, regionX.end - regionX.start)}
            height={height}
            className="cl-at-graph-region"
          />
        ) : null}
        {lines.target.map((points, index) => (
          <polyline key={`target-${index}`} points={points} className="cl-at-line-target" />
        ))}
        {lines.detected.map((points, index) => (
          <polyline key={`detected-${index}`} points={points} className="cl-at-line-detected" />
        ))}
      </svg>
      <div className="cl-at-legend">
        <span className="cl-at-legend-item detected">Detected</span>
        <span className="cl-at-legend-item target">Target</span>
        {regionX ? <span className="cl-at-legend-region">Slice region</span> : null}
      </div>
    </div>
  );
};

export const AutotuneStudioPanel: React.FC<AutotuneStudioPanelProps> = ({
  buffer,
  slice,
  params,
  onParamsChange,
  onRender,
  onPreview,
  onStopPreview,
  onApply,
}) => {
  const [scope, setScope] = React.useState<AutotuneApplyScope>(slice ? "slice" : "sample");
  const [analysis, setAnalysis] = React.useState<StudioAutotuneAnalysis | null>(null);
  const [analyzing, setAnalyzing] = React.useState(false);
  const [busy, setBusy] = React.useState<"preview" | "apply" | null>(null);
  const [progress, setProgress] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [previewing, setPreviewing] = React.useState(false);
  const analysisToken = React.useRef(0);
  const previewTimer = React.useRef<number | null>(null);
  const stopPreviewRef = React.useRef(onStopPreview);
  stopPreviewRef.current = onStopPreview;

  React.useEffect(() => {
    if (!slice && scope === "slice") setScope("sample");
  }, [slice, scope]);

  React.useEffect(() => {
    return () => {
      if (previewTimer.current !== null) window.clearTimeout(previewTimer.current);
      stopPreviewRef.current();
    };
  }, []);

  const region = React.useMemo<PsolaRegion | undefined>(
    () => (scope === "slice" && slice ? { startSec: slice.start, endSec: slice.end } : undefined),
    [scope, slice]
  );

  const paramSignature = JSON.stringify(params);
  const sliceSignature = slice ? `${slice.id}:${slice.start}:${slice.end}` : "none";

  React.useEffect(() => {
    if (!buffer) {
      setAnalysis(null);
      setAnalyzing(false);
      return;
    }
    const token = ++analysisToken.current;
    setAnalyzing(true);
    setError(null);
    const timer = window.setTimeout(() => {
      try {
        const next = analyzeStudioBuffer(buffer, params, { region });
        if (token !== analysisToken.current) return;
        setAnalysis(next);
        if (!next.monophonic) {
          setNotice(null);
        }
      } catch (err) {
        if (token !== analysisToken.current) return;
        setAnalysis(null);
        setError(`Analysis failed: ${String((err as Error)?.message || err)}`);
      } finally {
        if (token === analysisToken.current) setAnalyzing(false);
      }
    }, 180);
    return () => window.clearTimeout(timer);
    // `paramSignature` intentionally captures the full serializable parameter
    // object: target pitch, range, retune, vibrato and humanize all change the
    // corrected curve that this panel displays.
  }, [buffer, region, paramSignature, sliceSignature]);

  const stopPreview = React.useCallback(() => {
    if (previewTimer.current !== null) {
      window.clearTimeout(previewTimer.current);
      previewTimer.current = null;
    }
    setPreviewing(false);
    onStopPreview();
  }, [onStopPreview]);

  const renderCorrection = React.useCallback(async (): Promise<StudioAutotuneBufferResult | null> => {
    if (!buffer) return null;
    setError(null);
    setNotice(null);
    setProgress(0.03);
    await nextFrame();
    const result = await onRender(params, region, (fraction) => {
      setProgress(Math.max(0, Math.min(1, fraction)));
    });
    setProgress(1);
    return result;
  }, [buffer, onRender, params, region]);

  const handlePreview = React.useCallback(async () => {
    if (!buffer) return;
    if (previewing) {
      stopPreview();
      setNotice(null);
      return;
    }
    setBusy("preview");
    try {
      const result = await renderCorrection();
      if (!result) return;
      if (!result.analysis.correctable) {
        setError("No pitched note to preview in this selection.");
        return;
      }
      onPreview(result.buffer, scope === "slice" && slice ? slice.start : 0);
      setPreviewing(true);
      setNotice(
        scope === "slice"
          ? `Previewing corrected slice “${slice?.name || "slice"}”.`
          : "Previewing corrected full sample."
      );
      const ms = Math.max(400, result.buffer.duration * 1000 + 250);
      previewTimer.current = window.setTimeout(() => {
        previewTimer.current = null;
        setPreviewing(false);
      }, ms);
    } catch (err) {
      setError(`Preview failed: ${String((err as Error)?.message || err)}`);
    } finally {
      setBusy(null);
    }
  }, [buffer, onPreview, previewing, renderCorrection, scope, slice, stopPreview]);

  const handleApply = React.useCallback(async () => {
    if (!buffer) return;
    setBusy("apply");
    try {
      const result = await renderCorrection();
      if (!result) return;
      if (!result.analysis.correctable) {
        setError("No pitched note to correct in this selection.");
        return;
      }
      onApply(result, scope);
      setNotice(
        scope === "slice"
          ? `Corrected slice “${slice?.name || "slice"}” was added as a new project asset. Ctrl/Cmd+Z restores the previous sample.`
          : "Corrected sample was added as a new project asset. Ctrl/Cmd+Z restores the previous sample."
      );
    } catch (err) {
      setError(`Apply failed: ${String((err as Error)?.message || err)}`);
    } finally {
      setBusy(null);
    }
  }, [buffer, onApply, renderCorrection, scope, slice]);

  const controlsDisabled = !buffer || analyzing;
  const applyDisabled = !buffer || !analysis?.correctable || busy !== null || analyzing;
  const retuneRange = AUTOTUNE_RANGES.retuneMs;
  const transitionRange = AUTOTUNE_RANGES.transitionMs;
  const humanizeRange = AUTOTUNE_RANGES.humanize;
  const vibratoRange = AUTOTUNE_RANGES.vibrato;
  const formantRange = AUTOTUNE_RANGES.formantSemitones;
  const transposeRange = AUTOTUNE_RANGES.transposeSemitones;
  const mixRange = AUTOTUNE_RANGES.mix;
  const rangeRange = AUTOTUNE_RANGES.rangeSemitones;
  const trackingRange = AUTOTUNE_RANGES.tracking;

  const cents = analysis?.cents ?? Number.NaN;
  const voicedPct = analysis ? Math.round(analysis.voicedRatio * 100) : 0;

  return (
    <section className="cl-at-panel" data-testid="autotune-studio-panel" aria-label="Auto-Tune Studio">
      <header className="cl-at-head">
        <div>
          <strong>Auto-Tune Studio</strong>
          <span className="cl-at-badge">TD-PSOLA · offline</span>
        </div>
        <div className="cl-at-head-note">
          Monophonic vocals and instruments only — chords, drums and noise pass through.
        </div>
      </header>

      <div className="cl-at-target-row">
        <label className="cl-at-select">
          <span>Key</span>
          <select
            aria-label="Auto-Tune key"
            value={params.key}
            disabled={controlsDisabled}
            onChange={(event) => onParamsChange({ key: Number(event.target.value) })}
          >
            {AUTOTUNE_KEYS.map((name, index) => (
              <option key={name} value={index}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="cl-at-select">
          <span>Scale</span>
          <select
            aria-label="Auto-Tune scale"
            value={params.scale}
            disabled={controlsDisabled || params.mode === "chromatic"}
            onChange={(event) => onParamsChange({ scale: event.target.value as ScaleId })}
          >
            {SCALE_IDS.map((id) => (
              <option key={id} value={id}>
                {SCALE_LABELS[id]}
              </option>
            ))}
          </select>
        </label>
        <div className="cl-at-mode" role="group" aria-label="Auto-Tune targeting mode">
          <button
            type="button"
            className={`cl-chip ${params.mode === "scale" ? "active" : ""}`}
            aria-pressed={params.mode === "scale"}
            disabled={controlsDisabled}
            onClick={() => onParamsChange({ mode: "scale" })}
          >
            Key / Scale
          </button>
          <button
            type="button"
            className={`cl-chip ${params.mode === "chromatic" ? "active" : ""}`}
            aria-pressed={params.mode === "chromatic"}
            disabled={controlsDisabled}
            onClick={() => onParamsChange({ mode: "chromatic" })}
          >
            Chromatic
          </button>
        </div>
        <div className="cl-at-target-label">{autotuneNoteLabel(params)}</div>
      </div>

      <div className="cl-at-readouts" data-testid="autotune-readouts">
        <div className="cl-at-readout">
          <span>Detected</span>
          <strong>{analysis ? analysis.detectedNote : "—"}</strong>
          <small>{analysis && Number.isFinite(cents) ? formatCents(cents) : "no pitch yet"}</small>
        </div>
        <div className="cl-at-readout target">
          <span>Target</span>
          <strong>{analysis ? analysis.targetNote : "—"}</strong>
          <small>{autotuneNoteLabel(params)}</small>
        </div>
        <div className="cl-at-readout corrected">
          <span>Corrected</span>
          <strong>{analysis ? analysis.correctedNote : "—"}</strong>
          <small>{analysis ? `${voicedPct}% voiced` : "waiting for audio"}</small>
        </div>
      </div>

      {analysis ? <PitchGraph analysis={analysis} region={region} /> : (
        <div className="cl-at-graph-empty">
          {buffer ? "Analyzing pitch…" : "Load a sample or select a slice to analyse its pitch."}
        </div>
      )}

      {analysis?.monophonic === false ? (
        <div className="cl-at-warn" role="status">
          <strong>Monophonic source required.</strong> This selection has no stable single pitch, so
          correction is disabled rather than applying guesswork.
        </div>
      ) : null}

      {analysis && analysis.warnings.length > 0 ? (
        <ul className="cl-at-warnings">
          {analysis.warnings.slice(0, 3).map((warning, index) => (
            <li key={`${index}-${warning.slice(0, 24)}`}>{warning}</li>
          ))}
        </ul>
      ) : null}

      <div className="cl-at-controls">
        <fieldset className="cl-at-fieldset">
          <legend>Target &amp; range</legend>
          <ParamSlider
            label="Transpose"
            value={params.transposeSemitones}
            min={transposeRange.min}
            max={transposeRange.max}
            step={transposeRange.step}
            display={`${formatSigned(params.transposeSemitones)} st`}
            onChange={(value) => onParamsChange({ transposeSemitones: value })}
          />
          <ParamSlider
            label="Correction range"
            value={params.rangeSemitones}
            min={rangeRange.min}
            max={rangeRange.max}
            step={rangeRange.step}
            display={`±${Number(params.rangeSemitones.toFixed(1))} st`}
            hint="Notes farther from the target than this stay untouched."
            onChange={(value) => onParamsChange({ rangeSemitones: value })}
          />
          <ParamSlider
            label="Formant"
            value={params.formantSemitones}
            min={formantRange.min}
            max={formantRange.max}
            step={formantRange.step}
            display={`${formatSigned(params.formantSemitones)} st`}
            hint="0 preserves the source formants; non-zero resamples grains."
            onChange={(value) => onParamsChange({ formantSemitones: value })}
          />
          <ParamSlider
            label="Mix"
            value={params.mix}
            min={mixRange.min}
            max={mixRange.max}
            step={mixRange.step}
            display={`${Math.round(params.mix * 100)}%`}
            onChange={(value) => onParamsChange({ mix: value })}
          />
        </fieldset>

        <fieldset className="cl-at-fieldset">
          <legend>Timing &amp; feel</legend>
          <ParamSlider
            label="Retune speed"
            value={params.retuneMs}
            min={retuneRange.min}
            max={retuneRange.max}
            step={retuneRange.step}
            display={`${Math.round(params.retuneMs)} ms`}
            hint="Time to reach 50% of the target note. 0 ms is hard tune."
            onChange={(value) => onParamsChange({ retuneMs: value })}
          />
          <ParamSlider
            label="Transition"
            value={params.transitionMs}
            min={transitionRange.min}
            max={transitionRange.max}
            step={transitionRange.step}
            display={`${Math.round(params.transitionMs)} ms`}
            onChange={(value) => onParamsChange({ transitionMs: value })}
          />
          <ParamSlider
            label="Humanize"
            value={params.humanize}
            min={humanizeRange.min}
            max={humanizeRange.max}
            step={humanizeRange.step}
            display={`${Math.round(params.humanize * 100)}%`}
            hint="Relaxes correction on long sustained notes."
            onChange={(value) => onParamsChange({ humanize: value })}
          />
          <ParamSlider
            label="Vibrato"
            value={params.vibrato}
            min={vibratoRange.min}
            max={vibratoRange.max}
            step={vibratoRange.step}
            display={`${Math.round(params.vibrato * 100)}%`}
            hint="0% removes vibrato; 100% follows the source."
            onChange={(value) => onParamsChange({ vibrato: value })}
          />
          <ParamSlider
            label="Tracking"
            value={params.tracking}
            min={trackingRange.min}
            max={trackingRange.max}
            step={trackingRange.step}
            display={`${Math.round(params.tracking * 100)}%`}
            onChange={(value) => onParamsChange({ tracking: value })}
          />
        </fieldset>
      </div>

      <div className="cl-at-actions">
        <div className="cl-at-scope" role="group" aria-label="Auto-Tune apply scope">
          <button
            type="button"
            className={`cl-chip ${scope === "slice" ? "active" : ""}`}
            aria-pressed={scope === "slice"}
            disabled={!slice}
            onClick={() => setScope("slice")}
          >
            Selected slice
          </button>
          <button
            type="button"
            className={`cl-chip ${scope === "sample" ? "active" : ""}`}
            aria-pressed={scope === "sample"}
            onClick={() => setScope("sample")}
          >
            Full sample
          </button>
        </div>
        <div className="cl-at-buttons">
          <button
            type="button"
            className="cl-btn cl-btn-sm"
            disabled={!buffer || analyzing}
            onClick={() => {
              if (!buffer) return;
              try {
                const next = analyzeStudioBuffer(buffer, params, { region });
                setAnalysis(next);
                setError(null);
              } catch (err) {
                setError(`Analysis failed: ${String((err as Error)?.message || err)}`);
              }
            }}
          >
            Analyze
          </button>
          <button
            type="button"
            className="cl-btn cl-btn-sm"
            disabled={!buffer || busy !== null || analyzing}
            onClick={() => void handlePreview()}
          >
            {previewing ? "Stop preview" : "Preview"}
          </button>
          <button
            type="button"
            className="cl-btn cl-btn-sm cl-btn-primary"
            disabled={applyDisabled}
            onClick={() => void handleApply()}
          >
            {busy === "apply" ? "Applying…" : "Apply correction"}
          </button>
        </div>
      </div>

      <div className="cl-at-progress-row">
        <div
          className={`cl-at-progress ${busy || analyzing ? "active" : ""}`}
          role="progressbar"
          aria-label="Auto-Tune render progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <span style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
        <div className="cl-at-status" role="status" aria-live="polite">
          {error ? (
            <span className="cl-at-error">{error}</span>
          ) : notice ? (
            notice
          ) : analyzing ? (
            "Analyzing pitch…"
          ) : busy === "preview" ? (
            "Rendering preview…"
          ) : busy === "apply" ? (
            "Rendering corrected asset…"
          ) : analysis ? (
            `Analysed ${analysis.durationSec.toFixed(2)}s · ${analysis.frames.length} frames · ${voicedPct}% voiced`
          ) : (
            "Ready"
          )}
        </div>
      </div>
    </section>
  );
};
