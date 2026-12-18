/**
 * Non-destructive sample manipulation panel.
 *
 * Commands are pure PCM operations applied in order to a copy of the source.
 * The source buffer, project asset and slice bank are never modified until the
 * user explicitly renders and applies the result as a new asset. Undo/redo
 * works on the command list, so every intermediate state is reproducible.
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import type { Slice } from "../types";
import {
  SampleEdit,
  SampleEditStack,
  applySampleEdits,
  describeSampleEdit,
  makeSampleEditId,
  readChannelsFromBuffer,
} from "../sampler/sampleEdits";
import type { TimeStretchMethod } from "../sampler/timeStretch";
import type { DitherMode } from "../sampler/quantize";

export interface SamplerToolsPanelProps {
  buffer: AudioBuffer | null;
  slice: Slice | null;
  onPreview: (channels: Float32Array[], sampleRate: number, startSec: number) => void;
  onStopPreview: () => void;
  onCommit: (
    channels: Float32Array[],
    sampleRate: number,
    label: string,
    summary: string
  ) => void | Promise<void>;
}

const dbLabel = (value: number) => (value <= -90 ? "−∞" : `${value.toFixed(1)} dB`);

const NumberField: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  onChange: (value: number) => void;
}> = ({ label, value, min, max, step, unit, onChange }) => (
  <label className="cl-tools-field">
    <span>{label}</span>
    <span className="cl-tools-number">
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

export const SamplerToolsPanel: React.FC<SamplerToolsPanelProps> = ({
  buffer,
  slice,
  onPreview,
  onStopPreview,
  onCommit,
}) => {
  const stackRef = useRef(new SampleEditStack());
  const [edits, setEdits] = useState<readonly SampleEdit[]>([]);
  const [method, setMethod] = useState<TimeStretchMethod>("wsola");
  const [gainDb, setGainDb] = useState(-3);
  const [fadeInSec, setFadeInSec] = useState(0.01);
  const [fadeOutSec, setFadeOutSec] = useState(0.03);
  const [stretchRatio, setStretchRatio] = useState(1);
  const [pitchSemitones, setPitchSemitones] = useState(0);
  const [formantSemitones, setFormantSemitones] = useState(0);
  const [targetRate, setTargetRate] = useState(48000);
  const [bitDepth, setBitDepth] = useState<8 | 16 | 24 | 32>(16);
  const [ditherMode, setDitherMode] = useState<DitherMode>("tpdf-shaped");
  const [busy, setBusy] = useState(false);

  // Commands belong to the source they were authored against. Switching sample
  // or chop starts a fresh non-destructive stack instead of silently applying
  // edits to different audio.
  useEffect(() => {
    stackRef.current.clear();
    setEdits([]);
  }, [buffer, slice?.id]);

  const source = useMemo(() => {
    if (!buffer) return null;
    // The editing source is always the whole decoded sample so a rendered
    // result keeps the chop bank and slice timing valid. "Trim to selection"
    // is an explicit command when the user wants only the selected chop.
    return {
      channels: readChannelsFromBuffer(buffer),
      sampleRate: buffer.sampleRate,
    };
  }, [buffer]);

  const result = useMemo(() => {
    if (!source) return null;
    try {
      return applySampleEdits(source.channels, source.sampleRate, edits);
    } catch {
      return null;
    }
  }, [source, edits]);

  const peakDb = result && result.peak > 1e-7 ? 20 * Math.log10(result.peak) : -Infinity;
  const rmsDb = result && result.rms > 1e-7 ? 20 * Math.log10(result.rms) : -Infinity;

  const commitEdits = (next: readonly SampleEdit[]) => {
    setEdits(next);
  };

  const push = (edit: SampleEdit) => {
    commitEdits(stackRef.current.push(edit).slice());
  };

  const undo = () => commitEdits(stackRef.current.undo().slice());
  const redo = () => commitEdits(stackRef.current.redo().slice());
  const clear = () => commitEdits(stackRef.current.clear().slice());

  const removeAt = (index: number) => {
    const next = edits.filter((_, i) => i !== index);
    stackRef.current.clear();
    for (const edit of next) stackRef.current.push(edit);
    commitEdits(next);
  };

  if (!buffer || !source) {
    return (
      <section className="cl-tools-panel" data-testid="sampler-tools-panel">
        <h3>Sample tools</h3>
        <p className="cl-muted">Load a sample or select a chop to edit.</p>
      </section>
    );
  }

  return (
    <section className="cl-tools-panel" data-testid="sampler-tools-panel">
      <div className="cl-tools-head">
        <h3>Sample tools</h3>
        <span className="cl-tools-scope">
          {`${buffer.duration.toFixed(2)}s source`}
          {slice ? ` · trim target: ${slice.name}` : ""}
        </span>
      </div>

      <div className="cl-tools-grid">
        <label className="cl-tools-field">
          <span>Algorithm</span>
          <select
            className="cl-tools-text"
            value={method}
            onChange={(e) => setMethod(e.target.value as TimeStretchMethod)}
            aria-label="Time and pitch algorithm"
          >
            <option value="wsola">WSOLA (transient-safe)</option>
            <option value="phase-vocoder">Phase vocoder (tonal)</option>
          </select>
        </label>
        <NumberField label="Stretch" value={stretchRatio} min={0.1} max={10} step={0.01} unit="×" onChange={setStretchRatio} />
        <button
          className="cl-btn cl-btn-xs"
          onClick={() => push({ id: makeSampleEditId("stretch"), type: "timeStretch", ratio: stretchRatio, method })}
        >
          Add stretch
        </button>
        <NumberField label="Pitch" value={pitchSemitones} min={-24} max={24} step={0.5} unit="st" onChange={setPitchSemitones} />
        <button
          className="cl-btn cl-btn-xs"
          onClick={() => push({ id: makeSampleEditId("pitch"), type: "pitchShift", semitones: pitchSemitones, method })}
        >
          Add pitch
        </button>
        <NumberField label="Formant" value={formantSemitones} min={-24} max={24} step={0.5} unit="st" onChange={setFormantSemitones} />
        <button
          className="cl-btn cl-btn-xs"
          onClick={() => push({ id: makeSampleEditId("formant"), type: "formantShift", semitones: formantSemitones, method })}
        >
          Add formant
        </button>
        <label className="cl-tools-field">
          <span>Resample</span>
          <select
            className="cl-tools-text"
            value={targetRate}
            onChange={(e) => setTargetRate(Number(e.target.value))}
            aria-label="Resample target rate"
          >
            <option value={44100}>44.1 kHz</option>
            <option value={48000}>48 kHz</option>
            <option value={96000}>96 kHz</option>
            <option value={22050}>22.05 kHz</option>
          </select>
        </label>
        <button
          className="cl-btn cl-btn-xs"
          onClick={() => push({ id: makeSampleEditId("resample"), type: "resample", targetRate })}
        >
          Add resample
        </button>
        <label className="cl-tools-field">
          <span>Bit depth</span>
          <select
            className="cl-tools-text"
            value={bitDepth}
            onChange={(e) => setBitDepth(Number(e.target.value) as 8 | 16 | 24 | 32)}
            aria-label="Dither bit depth"
          >
            <option value={8}>8-bit</option>
            <option value={16}>16-bit</option>
            <option value={24}>24-bit</option>
            <option value={32}>32-bit</option>
          </select>
        </label>
        <label className="cl-tools-field">
          <span>Dither</span>
          <select
            className="cl-tools-text"
            value={ditherMode}
            onChange={(e) => setDitherMode(e.target.value as DitherMode)}
            aria-label="Dither mode"
          >
            <option value="none">None</option>
            <option value="tpdf">TPDF</option>
            <option value="tpdf-shaped">TPDF + shaping</option>
          </select>
        </label>
        <button
          className="cl-btn cl-btn-xs"
          onClick={() =>
            push({
              id: makeSampleEditId("quantize"),
              type: "quantize",
              bits: bitDepth,
              dither: ditherMode,
            })
          }
        >
          Add dither
        </button>
        <NumberField label="Gain" value={gainDb} min={-48} max={12} step={0.5} unit="dB" onChange={setGainDb} />
        <button
          className="cl-btn cl-btn-xs"
          onClick={() => push({ id: makeSampleEditId("gain"), type: "gain", db: gainDb })}
        >
          Add gain
        </button>
        <NumberField label="Fade in" value={fadeInSec} min={0} max={10} step={0.001} unit="s" onChange={setFadeInSec} />
        <NumberField label="Fade out" value={fadeOutSec} min={0} max={10} step={0.001} unit="s" onChange={setFadeOutSec} />
        <button
          className="cl-btn cl-btn-xs"
          onClick={() =>
            push({
              id: makeSampleEditId("fade"),
              type: "fade",
              fadeInSec,
              fadeOutSec,
              curve: "equal-power",
            })
          }
        >
          Add fade
        </button>
        <button
          className="cl-btn cl-btn-xs"
          onClick={() => push({ id: makeSampleEditId("normalize"), type: "normalize", peakDb: -1 })}
        >
          Normalize −1 dBFS
        </button>
        <button
          className="cl-btn cl-btn-xs"
          onClick={() => push({ id: makeSampleEditId("reverse"), type: "reverse" })}
        >
          Reverse
        </button>
        <button
          className="cl-btn cl-btn-xs"
          onClick={() =>
            push({
              id: makeSampleEditId("trim"),
              type: "trim",
              startSec: slice ? slice.start : 0,
              endSec: slice ? slice.end : (source.channels[0]?.length ?? 0) / source.sampleRate,
            })
          }
          title="Trim to the selected chop, or to the whole sample when no chop is selected"
        >
          Trim to selection
        </button>
      </div>

      <div className="cl-tools-readout" role="status" aria-live="polite">
        <span>{edits.length} command{edits.length === 1 ? "" : "s"}</span>
        <span>{result ? `${result.durationSec.toFixed(3)}s` : "—"}</span>
        <span>peak {dbLabel(peakDb)}</span>
        <span>RMS {dbLabel(rmsDb)}</span>
        <span>{result ? `${(result.sampleRate / 1000).toFixed(1)} kHz` : "—"}</span>
      </div>

      <ol className="cl-tools-commands" aria-label="Non-destructive edit commands">
        {edits.length === 0 ? (
          <li className="cl-muted">No commands yet — add an operation above.</li>
        ) : (
          edits.map((edit, index) => (
            <li key={edit.id}>
              <span>{describeSampleEdit(edit)}</span>
              <button
                className="cl-btn cl-btn-xs"
                aria-label={`Remove command ${index + 1}`}
                onClick={() => removeAt(index)}
              >
                ×
              </button>
            </li>
          ))
        )}
      </ol>

      <div className="cl-tools-actions">
        <button className="cl-btn cl-btn-sm" onClick={undo} disabled={!stackRef.current.canUndo()}>
          Undo command
        </button>
        <button className="cl-btn cl-btn-sm" onClick={redo} disabled={!stackRef.current.canRedo()}>
          Redo
        </button>
        <button className="cl-btn cl-btn-sm" onClick={clear} disabled={edits.length === 0}>
          Clear
        </button>
        <button
          className="cl-btn cl-btn-sm"
          disabled={!result || busy}
          onClick={() => {
            if (!result) return;
            onPreview(result.channels, result.sampleRate, 0);
          }}
        >
          Preview
        </button>
        <button className="cl-btn cl-btn-sm" onClick={onStopPreview}>
          Stop
        </button>
        <button
          className="cl-btn cl-btn-sm cl-btn-primary"
          disabled={!result || busy}
          onClick={async () => {
            if (!result) return;
            setBusy(true);
            try {
              const summary = edits.length
                ? edits.map(describeSampleEdit).join(" → ")
                : "No commands";
              await onCommit(
                result.channels,
                result.sampleRate,
                slice ? `${slice.name} · Processed` : "Processed sample",
                summary
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Rendering…" : "Render as new asset"}
        </button>
      </div>
      <p className="cl-tools-hint">
        Commands are non-destructive and re-applied to the source in order. Rendering creates
        a new project asset and switches the sampler track to it; the original asset and an
        undo snapshot remain. Trim/stretch/resample change the sample length and therefore
        shift chop-bank timing — use Undo if that is not intended.
      </p>
    </section>
  );
};
