import React, { useMemo, useState } from "react";
import type { GrooveTemplate, SynthStep } from "../types";
import { ScaleId } from "../arrangement/scales";
import {
  GROOVE_PRESETS,
  applyGroove,
  applyNoteSwing,
  extractGroove,
  humanizeSteps,
  quantizeSteps,
  setNoteFlam,
  setNoteProbability,
  setNoteRatchet,
} from "../composition/groove";
import {
  ARP_PATTERN_LABELS,
  ArpPattern,
  arpeggiate,
  fitStepsToScale,
  repeatSteps,
  strumSteps,
} from "../composition/transform";

export interface CompositionBarProps {
  steps: SynthStep[];
  /** Inclusive grid range the selection (or whole pattern) covers. */
  fromStep: number;
  toStep: number;
  grooves: GrooveTemplate[];
  scaleRoot: number;
  scaleMode: ScaleId;
  onBeginEdit?: () => void;
  onApply: (next: SynthStep[], label: string) => void;
  onSaveGroove: (template: GrooveTemplate) => void;
}

/**
 * Composition toolbar for the piano roll: arpeggiator, strum, note repeat,
 * probability, ratchet/flam, per-note swing, quantize with strength, seeded
 * humanize, groove extraction/application and scale fitting.
 *
 * All operations run the pure composition core, then hand the resulting note
 * list to the piano roll's normal `commit`, so undo/autosave/MIDI export see
 * them exactly like a hand edit.
 */
export const CompositionBar: React.FC<CompositionBarProps> = ({
  steps,
  fromStep,
  toStep,
  grooves,
  scaleRoot,
  scaleMode,
  onBeginEdit,
  onApply,
  onSaveGroove,
}) => {
  const [open, setOpen] = useState(false);
  const [arpPattern, setArpPattern] = useState<ArpPattern>("up");
  const [arpRate, setArpRate] = useState(1);
  const [arpOctaves, setArpOctaves] = useState(1);
  const [arpGate, setArpGate] = useState(0.9);
  const [strumSpread, setStrumSpread] = useState(0.08);
  const [strumOrder, setStrumOrder] = useState<"up" | "down" | "random">("up");
  const [repeatDivision, setRepeatDivision] = useState(2);
  const [repeatCount, setRepeatCount] = useState(3);
  const [probability, setProbability] = useState(0.75);
  const [ratchet, setRatchet] = useState(3);
  const [flam, setFlam] = useState(0.2);
  const [swing, setSwing] = useState(0.25);
  const [quantGrid, setQuantGrid] = useState(1);
  const [quantStrength, setQuantStrength] = useState(0.75);
  const [quantSwing, setQuantSwing] = useState(0);
  const [humanizeTiming, setHumanizeTiming] = useState(0.06);
  const [humanizeVelocity, setHumanizeVelocity] = useState(0.08);
  const [grooveId, setGrooveId] = useState(GROOVE_PRESETS[0].id);
  const [grooveStrength, setGrooveStrength] = useState(1);
  const [status, setStatus] = useState("");

  const allGrooves = useMemo(
    () => [...GROOVE_PRESETS, ...grooves.filter((g) => g.source !== "preset")],
    [grooves]
  );
  const selectedGroove =
    allGrooves.find((g) => g.id === grooveId) || allGrooves[0] || null;

  const flash = (message: string) => {
    setStatus(message);
    window.setTimeout(() => setStatus((cur) => (cur === message ? "" : cur)), 2200);
  };

  const range = { fromStep, toStep };
  const run = (next: SynthStep[], label: string) => {
    onBeginEdit?.();
    onApply(next, label);
    flash(label);
  };

  return (
    <div className="cl-compose">
      <div className="cl-compose-head">
        <button
          type="button"
          className={`cl-btn cl-btn-xs ${open ? "active" : ""}`}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          title="Arp, strum, repeat, probability, ratchet/flam, quantize, humanize and groove tools"
        >
          Compose {open ? "▾" : "▸"}
        </button>
        <span className="cl-compose-hint">
          range {fromStep + 1}–{Math.max(fromStep + 1, toStep)} · {steps.length} notes
        </span>
        {status && <span className="cl-compose-status" role="status">{status}</span>}
      </div>

      {open && (
        <div className="cl-compose-grid">
          <div className="cl-compose-card">
            <div className="cl-compose-title">Arpeggiator</div>
            <div className="cl-compose-row">
              <select
                className="cl-select cl-select-xs"
                value={arpPattern}
                aria-label="Arpeggiator pattern"
                onChange={(e) => setArpPattern(e.target.value as ArpPattern)}
              >
                {(Object.keys(ARP_PATTERN_LABELS) as ArpPattern[]).map((id) => (
                  <option key={id} value={id}>
                    {ARP_PATTERN_LABELS[id]}
                  </option>
                ))}
              </select>
              <label className="cl-compose-field">
                Rate
                <select
                  className="cl-select cl-select-xs"
                  value={arpRate}
                  aria-label="Arpeggiator rate"
                  onChange={(e) => setArpRate(Number(e.target.value))}
                >
                  <option value={1}>1/16</option>
                  <option value={2}>1/8</option>
                  <option value={3}>1/8T</option>
                  <option value={4}>1/4</option>
                </select>
              </label>
              <label className="cl-compose-field">
                Oct
                <select
                  className="cl-select cl-select-xs"
                  value={arpOctaves}
                  aria-label="Arpeggiator octaves"
                  onChange={(e) => setArpOctaves(Number(e.target.value))}
                >
                  {[1, 2, 3, 4].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <label className="cl-compose-field">
                Gate
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={arpGate}
                  aria-label="Arpeggiator gate"
                  onChange={(e) => setArpGate(Number(e.target.value))}
                />
              </label>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() =>
                  run(
                    arpeggiate(steps, {
                      pattern: arpPattern,
                      rateSteps: arpRate,
                      octaves: arpOctaves,
                      gate: arpGate,
                      startStep: fromStep,
                      endStep: toStep,
                      seed: `arp-${arpPattern}-${arpRate}`,
                    }).steps,
                    `Arpeggiated ${arpPattern}`
                  )
                }
              >
                Arp
              </button>
            </div>
          </div>

          <div className="cl-compose-card">
            <div className="cl-compose-title">Strum / Repeat</div>
            <div className="cl-compose-row">
              <label className="cl-compose-field">
                Spread
                <input
                  type="range"
                  min={0}
                  max={0.5}
                  step={0.01}
                  value={strumSpread}
                  aria-label="Strum spread"
                  onChange={(e) => setStrumSpread(Number(e.target.value))}
                />
              </label>
              <select
                className="cl-select cl-select-xs"
                value={strumOrder}
                aria-label="Strum order"
                onChange={(e) => setStrumOrder(e.target.value as "up" | "down" | "random")}
              >
                <option value="up">Up</option>
                <option value="down">Down</option>
                <option value="random">Random</option>
              </select>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() =>
                  run(
                    strumSteps(steps, {
                      spreadSteps: strumSpread,
                      order: strumOrder,
                      velocitySpread: 0.08,
                      seed: "strum-ui",
                      ...range,
                    }),
                    `Strummed ${strumOrder}`
                  )
                }
              >
                Strum
              </button>
              <label className="cl-compose-field">
                Div
                <select
                  className="cl-select cl-select-xs"
                  value={repeatDivision}
                  aria-label="Repeat division"
                  onChange={(e) => setRepeatDivision(Number(e.target.value))}
                >
                  <option value={1}>1/16</option>
                  <option value={2}>1/8</option>
                  <option value={3}>1/8T</option>
                  <option value={4}>1/4</option>
                </select>
              </label>
              <label className="cl-compose-field">
                ×
                <select
                  className="cl-select cl-select-xs"
                  value={repeatCount}
                  aria-label="Repeat count"
                  onChange={(e) => setRepeatCount(Number(e.target.value))}
                >
                  {[1, 2, 3, 4, 6, 8].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() =>
                  run(
                    repeatSteps(steps, {
                      divisionSteps: repeatDivision,
                      repeats: repeatCount,
                      velocityDecay: 0.12,
                      ...range,
                    }),
                    `Repeated ×${repeatCount}`
                  )
                }
              >
                Repeat
              </button>
            </div>
          </div>

          <div className="cl-compose-card">
            <div className="cl-compose-title">Expression</div>
            <div className="cl-compose-row">
              <label className="cl-compose-field">
                Prob
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={probability}
                  aria-label="Note probability"
                  onChange={(e) => setProbability(Number(e.target.value))}
                />
                <span>{Math.round(probability * 100)}%</span>
              </label>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() =>
                  run(setNoteProbability(steps, probability, range), `Probability ${Math.round(probability * 100)}%`)
                }
              >
                Set
              </button>
              <label className="cl-compose-field">
                Ratchet
                <select
                  className="cl-select cl-select-xs"
                  value={ratchet}
                  aria-label="Ratchet count"
                  onChange={(e) => setRatchet(Number(e.target.value))}
                >
                  {[2, 3, 4, 6, 8].map((n) => (
                    <option key={n} value={n}>
                      {n}×
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() => run(setNoteRatchet(steps, ratchet, range), `Ratchet ${ratchet}×`)}
              >
                Ratchet
              </button>
              <label className="cl-compose-field">
                Flam
                <input
                  type="range"
                  min={0}
                  max={0.75}
                  step={0.05}
                  value={flam}
                  aria-label="Flam amount"
                  onChange={(e) => setFlam(Number(e.target.value))}
                />
              </label>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() => run(setNoteFlam(steps, flam, range), `Flam ${flam.toFixed(2)}`)}
              >
                Flam
              </button>
              <label className="cl-compose-field">
                Swing
                <input
                  type="range"
                  min={0}
                  max={0.65}
                  step={0.05}
                  value={swing}
                  aria-label="Per-note swing"
                  onChange={(e) => setSwing(Number(e.target.value))}
                />
                <span>{Math.round(swing * 100)}%</span>
              </label>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() => run(applyNoteSwing(steps, swing, range), `Swing ${Math.round(swing * 100)}%`)}
              >
                Swing
              </button>
            </div>
          </div>

          <div className="cl-compose-card">
            <div className="cl-compose-title">Quantize / Humanize</div>
            <div className="cl-compose-row">
              <label className="cl-compose-field">
                Grid
                <select
                  className="cl-select cl-select-xs"
                  value={quantGrid}
                  aria-label="Quantize grid"
                  onChange={(e) => setQuantGrid(Number(e.target.value))}
                >
                  <option value={1}>1/16</option>
                  <option value={2}>1/8</option>
                  <option value={4}>1/4</option>
                  <option value={8}>1/2</option>
                </select>
              </label>
              <label className="cl-compose-field">
                Strength
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={quantStrength}
                  aria-label="Quantize strength"
                  onChange={(e) => setQuantStrength(Number(e.target.value))}
                />
                <span>{Math.round(quantStrength * 100)}%</span>
              </label>
              <label className="cl-compose-field">
                Swing
                <input
                  type="range"
                  min={0}
                  max={0.65}
                  step={0.05}
                  value={quantSwing}
                  aria-label="Quantize swing"
                  onChange={(e) => setQuantSwing(Number(e.target.value))}
                />
              </label>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() =>
                  run(
                    quantizeSteps(steps, {
                      gridSteps: quantGrid,
                      strength: quantStrength,
                      swing: quantSwing,
                      ...range,
                    }),
                    `Quantized ${Math.round(quantStrength * 100)}%`
                  )
                }
              >
                Quantize
              </button>
              <label className="cl-compose-field">
                Timing
                <input
                  type="range"
                  min={0}
                  max={0.3}
                  step={0.01}
                  value={humanizeTiming}
                  aria-label="Humanize timing"
                  onChange={(e) => setHumanizeTiming(Number(e.target.value))}
                />
              </label>
              <label className="cl-compose-field">
                Vel
                <input
                  type="range"
                  min={0}
                  max={0.3}
                  step={0.01}
                  value={humanizeVelocity}
                  aria-label="Humanize velocity"
                  onChange={(e) => setHumanizeVelocity(Number(e.target.value))}
                />
              </label>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() =>
                  run(
                    humanizeSteps(steps, {
                      timingSteps: humanizeTiming,
                      velocity: humanizeVelocity,
                      seed: `humanize-${Date.now()}`,
                      ...range,
                    }),
                    "Humanized"
                  )
                }
              >
                Humanize
              </button>
            </div>
          </div>

          <div className="cl-compose-card">
            <div className="cl-compose-title">Groove & Scale</div>
            <div className="cl-compose-row">
              <select
                className="cl-select cl-select-xs"
                value={selectedGroove?.id || ""}
                aria-label="Groove template"
                onChange={(e) => setGrooveId(e.target.value)}
              >
                {allGrooves.map((groove) => (
                  <option key={groove.id} value={groove.id}>
                    {groove.name}
                  </option>
                ))}
              </select>
              <label className="cl-compose-field">
                Strength
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={grooveStrength}
                  aria-label="Groove strength"
                  onChange={(e) => setGrooveStrength(Number(e.target.value))}
                />
                <span>{Math.round(grooveStrength * 100)}%</span>
              </label>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                disabled={!selectedGroove}
                onClick={() => {
                  if (!selectedGroove) return;
                  run(
                    applyGroove(steps, selectedGroove, { strength: grooveStrength, ...range }),
                    `Applied ${selectedGroove.name}`
                  );
                }}
              >
                Apply
              </button>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() => {
                  const template = extractGroove(steps, {
                    sizeCells: 16,
                    name: `Groove ${new Date().toLocaleTimeString()}`,
                    fromStep,
                    toStep,
                  });
                  onSaveGroove(template);
                  flash(`Saved "${template.name}"`);
                }}
              >
                Extract
              </button>
              <button
                type="button"
                className="cl-btn cl-btn-xs"
                onClick={() =>
                  run(
                    fitStepsToScale(steps, {
                      root: scaleRoot,
                      scale: scaleMode,
                      mode: "nearest",
                      ...range,
                    }),
                    "Fitted to scale"
                  )
                }
              >
                Fit Scale
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
