import React, { useId, useMemo, useRef } from "react";
import {
  BLACK_KEY_PITCH_CLASSES,
  NOTE_NAMES,
  SCALE_LABELS,
  ScaleId,
  isInScale,
} from "../arrangement/scales";
import { EditableNumber } from "./EditableNumber";
import { AutotuneTuner } from "./AutotuneTuner";
import { AUTOTUNE_PRESETS, applyAutotunePreset, matchAutotunePreset } from "../autotune/presets";
import {
  AUTOTUNE_KEYS,
  AUTOTUNE_RANGES,
  AutotuneParams,
  autotuneNoteLabel,
  sanitizeAutotuneParams,
} from "../autotune/types";
import {
  AUTOTUNE_DETECTION_WINDOW,
  PitchFrameSource,
  resolveSampleRate,
} from "../autotune/tuner";

export interface AutotunePanelProps {
  params: AutotuneParams;
  onChange: (next: AutotuneParams) => void;
  analyser?: PitchFrameSource | null;
  stream?: MediaStream | null;
  sampleRate?: number;
  active?: boolean;
  className?: string;
}

interface ParamRowProps {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  ariaText: (value: number) => string;
  onChange: (value: number) => void;
  hint?: string;
}

const ParamRow: React.FC<ParamRowProps> = ({
  id,
  label,
  value,
  min,
  max,
  step,
  format,
  ariaText,
  onChange,
  hint,
}) => (
  <div className="cl-autotune-param">
    <div className="cl-autotune-param-head">
      <label htmlFor={id} title={hint}>
        {label}
      </label>
      <EditableNumber
        value={value}
        min={min}
        max={max}
        step={step}
        format={format}
        ariaLabel={`${label} value`}
        onChange={onChange}
      />
    </div>
    <input
      id={id}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      aria-label={label}
      aria-valuetext={ariaText(value)}
      onChange={(event) => onChange(Number(event.target.value))}
    />
    {hint ? <span className="cl-autotune-hint">{hint}</span> : null}
  </div>
);

function retuneCharacter(ms: number): string {
  if (ms <= 5) return "Hard / robotic";
  if (ms <= 25) return "Modern pop snap";
  if (ms <= 70) return "Natural";
  return "Loose / transparent";
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function semitones(value: number, digits: number): string {
  const rounded = Number(value.toFixed(digits));
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(digits)} st`;
}

export const AutotunePanel: React.FC<AutotunePanelProps> = ({
  params,
  onChange,
  analyser,
  stream,
  sampleRate,
  active = true,
  className,
}) => {
  const baseId = useId();
  const keyButtons = useRef<Array<HTMLButtonElement | null>>([]);
  const preset = matchAutotunePreset(params);
  const rate = resolveSampleRate(analyser, sampleRate);
  const detectionMs = (AUTOTUNE_DETECTION_WINDOW / rate) * 1000;
  const periodMs = 1000 / 110;
  const chromatic = params.mode === "chromatic";
  const hasSource = Boolean(analyser || stream);
  const stateLabel = !active ? "IDLE" : hasSource ? "LIVE" : "WAITING";

  const emit = (patch: Partial<AutotuneParams>) => {
    onChange(sanitizeAutotuneParams({ ...params, ...patch }));
  };

  const keys = useMemo(
    () =>
      AUTOTUNE_KEYS.map((name, pitchClass) => ({
        name,
        pitchClass,
        black: BLACK_KEY_PITCH_CLASSES.has(pitchClass),
        inScale: chromatic || isInScale(pitchClass, params.key, params.scale),
        root: pitchClass === params.key,
      })),
    [chromatic, params.key, params.scale]
  );

  const moveKeyFocus = (index: number, direction: number) => {
    const count = keys.length;
    const next = (index + direction + count) % count;
    keyButtons.current[next]?.focus();
  };

  return (
    <section
      className={`cl-autotune-panel ${className || ""}`}
      aria-label="Auto-Tune controls"
      data-testid="autotune-panel"
    >
      <header className="cl-autotune-header">
        <div>
          <div className="cl-autotune-eyebrow">AUTO-TUNE</div>
          <h3 className="cl-autotune-title">{autotuneNoteLabel(params)}</h3>
        </div>
        <span
          className={`cl-autotune-state ${active && hasSource ? "is-live" : "is-idle"}`}
          data-testid="autotune-state"
        >
          {stateLabel}
        </span>
      </header>

      <AutotuneTuner
        analyser={analyser}
        stream={stream}
        sampleRate={rate}
        params={params}
        active={active}
      />

      <div className="cl-autotune-section">
        <div className="cl-autotune-section-head">
          <span>Presets</span>
          <span className="cl-autotune-section-meta">
            {preset ? preset.name : "Custom"}
          </span>
        </div>
        <div className="cl-autotune-presets" role="group" aria-label="Auto-Tune presets">
          {AUTOTUNE_PRESETS.map((item) => {
            const selected = preset?.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`cl-autotune-preset ${selected ? "is-active" : ""}`}
                aria-pressed={selected}
                title={`${item.tagline}. ${item.description}`}
                onClick={() => onChange(applyAutotunePreset(params, item))}
              >
                <strong>{item.name}</strong>
                <span>{item.tagline}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="cl-autotune-section">
        <div className="cl-autotune-section-head">
          <span>Target</span>
          <span className="cl-autotune-section-meta">{autotuneNoteLabel(params)}</span>
        </div>

        <div className="cl-autotune-target-grid">
          <div className="cl-autotune-field">
            <label htmlFor={`${baseId}-mode`}>Mode</label>
            <select
              id={`${baseId}-mode`}
              className="cl-select"
              aria-label="Auto-Tune mode"
              aria-describedby={`${baseId}-mode-help`}
              value={params.mode}
              onChange={(event) =>
                emit({ mode: event.target.value === "chromatic" ? "chromatic" : "scale" })
              }
            >
              <option value="scale">Scale snap</option>
              <option value="chromatic">Chromatic</option>
            </select>
          </div>
          <div className="cl-autotune-field">
            <label htmlFor={`${baseId}-key`}>Key</label>
            <select
              id={`${baseId}-key`}
              className="cl-select"
              aria-label="Auto-Tune key"
              value={params.key}
              onChange={(event) => emit({ key: Number(event.target.value) })}
            >
              {NOTE_NAMES.map((name, index) => (
                <option key={name} value={index}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <div className="cl-autotune-field cl-autotune-field-wide">
            <label htmlFor={`${baseId}-scale`}>Scale</label>
            <select
              id={`${baseId}-scale`}
              className="cl-select"
              aria-label="Auto-Tune scale"
              value={params.scale}
              onChange={(event) => emit({ scale: event.target.value as ScaleId })}
            >
              {(Object.keys(SCALE_LABELS) as ScaleId[]).map((scale) => (
                <option key={scale} value={scale}>
                  {SCALE_LABELS[scale]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div
          className={`cl-autotune-keys ${chromatic ? "is-chromatic" : ""}`}
          role="group"
          aria-label="Scale keyboard. Choose the root note; highlighted keys are in the active scale."
        >
          {keys.map((key, index) => (
            <button
              key={key.name}
              ref={(element) => {
                keyButtons.current[index] = element;
              }}
              type="button"
              className="cl-autotune-key"
              data-black={key.black ? "true" : "false"}
              data-active={key.inScale ? "true" : "false"}
              data-root={key.root ? "true" : "false"}
              aria-pressed={key.root}
              aria-label={`${key.name}${key.root ? ", current key" : ""}${
                key.inScale ? ", in scale" : ", out of scale"
              }`}
              onKeyDown={(event) => {
                if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                  event.preventDefault();
                  moveKeyFocus(index, 1);
                } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                  event.preventDefault();
                  moveKeyFocus(index, -1);
                } else if (event.key === "Home") {
                  event.preventDefault();
                  keyButtons.current[0]?.focus();
                } else if (event.key === "End") {
                  event.preventDefault();
                  keyButtons.current[keys.length - 1]?.focus();
                }
              }}
              onClick={() => emit({ key: key.pitchClass })}
            >
              {key.name}
            </button>
          ))}
        </div>

        <p id={`${baseId}-mode-help`} className="cl-autotune-explainer">
          {chromatic
            ? "Chromatic mode snaps to the nearest of all 12 semitones and ignores the key and scale. Use it for deliberate chromatic runs."
            : "Scale snap moves each voiced note to the nearest note in the selected key and scale. Key and scale are shared with the song."}
        </p>
      </div>

      <div className="cl-autotune-section">
        <div className="cl-autotune-section-head">
          <span>Correction</span>
          <span className="cl-autotune-section-meta">{retuneCharacter(params.retuneMs)}</span>
        </div>
        <div className="cl-autotune-param-grid">
          <ParamRow
            id={`${baseId}-retune`}
            label="Retune speed"
            value={params.retuneMs}
            min={AUTOTUNE_RANGES.retuneMs.min}
            max={AUTOTUNE_RANGES.retuneMs.max}
            step={AUTOTUNE_RANGES.retuneMs.step}
            format={(value) => `${value.toFixed(0)} ms`}
            ariaText={(value) => `${value.toFixed(0)} milliseconds to halfway`}
            onChange={(value) => emit({ retuneMs: value })}
            hint="Time to reach 50% of the target. Lower is harder."
          />
          <ParamRow
            id={`${baseId}-humanize`}
            label="Humanize"
            value={params.humanize}
            min={AUTOTUNE_RANGES.humanize.min}
            max={AUTOTUNE_RANGES.humanize.max}
            step={AUTOTUNE_RANGES.humanize.step}
            format={percent}
            ariaText={percent}
            onChange={(value) => emit({ humanize: value })}
            hint="Relaxes sustained notes toward the natural pitch."
          />
          <ParamRow
            id={`${baseId}-transition`}
            label="Transition"
            value={params.transitionMs}
            min={AUTOTUNE_RANGES.transitionMs.min}
            max={AUTOTUNE_RANGES.transitionMs.max}
            step={AUTOTUNE_RANGES.transitionMs.step}
            format={(value) => `${value.toFixed(0)} ms`}
            ariaText={(value) => `${value.toFixed(0)} millisecond note glide`}
            onChange={(value) => emit({ transitionMs: value })}
            hint="Glide time between consecutive target notes."
          />
          <ParamRow
            id={`${baseId}-vibrato`}
            label="Vibrato"
            value={params.vibrato}
            min={AUTOTUNE_RANGES.vibrato.min}
            max={AUTOTUNE_RANGES.vibrato.max}
            step={AUTOTUNE_RANGES.vibrato.step}
            format={percent}
            ariaText={(value) => `${percent(value)} vibrato preserved`}
            onChange={(value) => emit({ vibrato: value })}
            hint="How much detected vibrato survives correction."
          />
        </div>
      </div>

      <div className="cl-autotune-section">
        <div className="cl-autotune-section-head">
          <span>Tone</span>
          <span className="cl-autotune-section-meta">{percent(params.mix)} wet</span>
        </div>
        <div className="cl-autotune-param-grid">
          <ParamRow
            id={`${baseId}-formant`}
            label="Formant"
            value={params.formantSemitones}
            min={AUTOTUNE_RANGES.formantSemitones.min}
            max={AUTOTUNE_RANGES.formantSemitones.max}
            step={AUTOTUNE_RANGES.formantSemitones.step}
            format={(value) => semitones(value, 1)}
            ariaText={(value) => `${semitones(value, 1)} formant shift`}
            onChange={(value) => emit({ formantSemitones: value })}
            hint="Formant-preserving shift. Large moves are deliberately audible."
          />
          <ParamRow
            id={`${baseId}-transpose`}
            label="Transpose"
            value={params.transposeSemitones}
            min={AUTOTUNE_RANGES.transposeSemitones.min}
            max={AUTOTUNE_RANGES.transposeSemitones.max}
            step={AUTOTUNE_RANGES.transposeSemitones.step}
            format={(value) => semitones(value, 1)}
            ariaText={(value) => `${semitones(value, 1)} transpose`}
            onChange={(value) => emit({ transposeSemitones: value })}
            hint="Offset added after the scale target is chosen."
          />
          <ParamRow
            id={`${baseId}-mix`}
            label="Mix"
            value={params.mix}
            min={AUTOTUNE_RANGES.mix.min}
            max={AUTOTUNE_RANGES.mix.max}
            step={AUTOTUNE_RANGES.mix.step}
            format={percent}
            ariaText={(value) => `${percent(value)} wet`}
            onChange={(value) => emit({ mix: value })}
            hint="Dry/corrected balance. 50% is parallel polish."
          />
        </div>
      </div>

      <div className="cl-autotune-section">
        <div className="cl-autotune-section-head">
          <span>Detection</span>
          <span className="cl-autotune-section-meta">{percent(params.tracking)} sensitive</span>
        </div>
        <div className="cl-autotune-param-grid">
          <ParamRow
            id={`${baseId}-tracking`}
            label="Tracking"
            value={params.tracking}
            min={AUTOTUNE_RANGES.tracking.min}
            max={AUTOTUNE_RANGES.tracking.max}
            step={AUTOTUNE_RANGES.tracking.step}
            format={percent}
            ariaText={(value) => `${percent(value)} detector sensitivity`}
            onChange={(value) => emit({ tracking: value })}
            hint="Raises the YIN threshold and lowers the confidence gate."
          />
          <ParamRow
            id={`${baseId}-range`}
            label="Correction range"
            value={params.rangeSemitones}
            min={AUTOTUNE_RANGES.rangeSemitones.min}
            max={AUTOTUNE_RANGES.rangeSemitones.max}
            step={AUTOTUNE_RANGES.rangeSemitones.step}
            format={(value) => `${value.toFixed(1)} st`}
            ariaText={(value) => `${value.toFixed(1)} semitone correction range`}
            onChange={(value) => emit({ rangeSemitones: value })}
            hint="Notes farther than this from a scale tone pass through."
          />
        </div>
      </div>

      <div className="cl-autotune-notes">
        <p>
          <strong>Latency:</strong> {AUTOTUNE_DETECTION_WINDOW}-sample YIN window ≈{" "}
          {detectionMs.toFixed(1)} ms at {(rate / 1000).toFixed(1)} kHz, plus less than one
          period of splice delay (≈ {periodMs.toFixed(1)} ms at A2 / 110 Hz). Lower sample
          rates shorten the window; the detector never adds a block beyond its window.
        </p>
        <p>
          <strong>Quality:</strong> 0–5 ms retune is hard and robotic, 20–40 ms is modern pop,
          80 ms and above stays natural. Formant moves beyond ±3 st intentionally colour the
          voice. Mix below 100% runs correction in parallel.
        </p>
        <p className="cl-autotune-limit">
          <strong>Monophonic only:</strong> chords, stacked harmonies and polyphonic samples are
          not pitch-corrected; unpitched consonants and noise pass through. The readout shows
          “Outside range” when a note falls outside the correction range.
        </p>
      </div>
    </section>
  );
};
