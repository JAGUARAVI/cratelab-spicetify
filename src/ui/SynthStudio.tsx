import React, { useMemo, useRef, useState } from "react";
import { DawTrack, SynthLfoTarget, SynthOscWave, SynthPatch, SynthStep, SynthVoiceType } from "../types";
import {
  getDefaultSynthPatch,
  SYNTH_PRESET_LIST,
  triggerProSynthVoice,
} from "../audio/ProSynthEngine";
import { audioEngine } from "../audio/AudioEngine";

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);

const SCALES: Record<string, number[]> = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  pentatonic: [0, 2, 4, 7, 9],
  minorPent: [0, 3, 5, 7, 10],
};

function midiName(midi: number): string {
  const name = NOTE_NAMES[((midi % 12) + 12) % 12];
  const oct = Math.floor(midi / 12) - 1;
  return `${name}${oct}`;
}

interface SynthStudioProps {
  track: DawTrack;
  bars: number;
  currentStep16: number;
  currentBar: number;
  isPlaying: boolean;
  onUpdateTrack: (patch: Partial<DawTrack>) => void;
}

const SynthStudioInner: React.FC<SynthStudioProps> = ({
  track,
  bars,
  currentStep16,
  currentBar,
  isPlaying,
  onUpdateTrack,
}) => {
  const [subTab, setSubTab] = useState<"roll" | "osc" | "filter" | "mod">("roll");
  const [baseOctave, setBaseOctave] = useState<number>(() => {
    const v = track.synthVoice || "junoPad";
    return v === "moog808" || v === "donSub" || v === "acidBass" ? 1 : 3;
  });
  const [octaveSpan, setOctaveSpan] = useState<1 | 2>(1);
  const [editBar, setEditBar] = useState<number>(0);
  const [noteLen, setNoteLen] = useState<number>(4);
  const [scaleRoot, setScaleRoot] = useState<number>(6); // F# default
  const [scaleMode, setScaleMode] = useState<string>("major");

  const xyRef = useRef<HTMLDivElement | null>(null);
  const xyDragging = useRef(false);

  const voice: SynthVoiceType = track.synthVoice || "junoPad";
  const patch: SynthPatch = useMemo(
    () => ({ ...getDefaultSynthPatch(voice), ...(track.synthPatch || {}) }),
    [voice, track.synthPatch]
  );

  const steps: SynthStep[] = track.synthSteps || [];

  const updatePatch = (partial: Partial<SynthPatch>) => {
    onUpdateTrack({ synthPatch: { ...patch, ...partial } });
  };

  const auditionNote = (midi: number, velocity = 0.8) => {
    const ctx = audioEngine.ensureContext();
    const dest = track.sendToFx ? audioEngine.getFxInput() || audioEngine.getMasterOutput() : audioEngine.getMasterOutput();
    if (!dest) return;
    triggerProSynthVoice(ctx, dest, midi, voice, 0.45, ctx.currentTime, velocity, patch, `preview:${track.id}`);
  };

  const handlePresetChange = (nextVoice: SynthVoiceType) => {
    onUpdateTrack({
      synthVoice: nextVoice,
      synthPatch: getDefaultSynthPatch(nextVoice),
    });
    if (nextVoice === "moog808" || nextVoice === "donSub" || nextVoice === "acidBass") {
      setBaseOctave(1);
    } else if (baseOctave < 2) {
      setBaseOctave(3);
    }
  };

  // Piano Roll MIDI rows (high to low)
  const midiRows = useMemo(() => {
    const startMidi = (baseOctave + 1) * 12; // e.g. oct 3 -> C3 (48)
    const count = octaveSpan * 12 + 1;
    const rows: number[] = [];
    for (let i = count - 1; i >= 0; i--) {
      const m = startMidi + i;
      if (m >= 12 && m <= 108) rows.push(m);
    }
    return rows;
  }, [baseOctave, octaveSpan]);

  const scaleIntervals = SCALES[scaleMode] || SCALES.chromatic;
  const isInScale = (midi: number) => {
    const rel = (((midi - scaleRoot) % 12) + 12) % 12;
    return scaleIntervals.includes(rel);
  };

  const safeEditBar = Math.min(editBar, Math.max(0, bars - 1));
  const barStepOffset = safeEditBar * 16;

  const toggleGridNote = (midi: number, localStep: number) => {
    const absStep = barStepOffset + localStep;
    const exists = steps.some((s) => s.step === absStep && s.midi === midi);
    if (exists) {
      onUpdateTrack({
        synthSteps: steps.filter((s) => !(s.step === absStep && s.midi === midi)),
      });
    } else {
      auditionNote(midi, 0.78);
      onUpdateTrack({
        synthSteps: [...steps, { step: absStep, midi, velocity: 0.8, lengthSteps: noteLen }],
      });
    }
  };

  const transposeAll = (semitones: number) => {
    onUpdateTrack({
      synthSteps: steps.map((s) => ({
        ...s,
        midi: Math.max(12, Math.min(108, s.midi + semitones)),
      })),
    });
  };

  const clearCurrentBar = () => {
    onUpdateTrack({
      synthSteps: steps.filter((s) => s.step < barStepOffset || s.step >= barStepOffset + 16),
    });
  };

  const copyBarToNext = () => {
    if (safeEditBar + 1 >= bars) return;
    const srcNotes = steps.filter((s) => s.step >= barStepOffset && s.step < barStepOffset + 16);
    const nextOffset = (safeEditBar + 1) * 16;
    const cleaned = steps.filter((s) => s.step < nextOffset || s.step >= nextOffset + 16);
    const copied = srcNotes.map((n) => ({ ...n, step: n.step - barStepOffset + nextOffset }));
    onUpdateTrack({ synthSteps: [...cleaned, ...copied] });
    setEditBar(safeEditBar + 1);
  };

  // XY Pad pointer handler: X = Filter Cutoff (log 80..14000Hz), Y = Resonance/Shimmer
  const applyXY = (clientX: number, clientY: number) => {
    const el = xyRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
    const cutoff = Math.round(80 * Math.pow(14000 / 80, nx));
    const res = Number((0.4 + ny * 11.6).toFixed(1));
    updatePatch({ filterCutoff: cutoff, filterRes: res });
  };

  const xyNormX = Math.max(0, Math.min(1, Math.log(Math.max(80, patch.filterCutoff) / 80) / Math.log(14000 / 80)));
  const xyNormY = Math.max(0, Math.min(1, (patch.filterRes - 0.4) / 11.6));

  const activeBarNow = currentBar;
  const activeLocalStep = currentStep16;

  return (
    <div className="cl-synth-studio">
      {/* Header Bar */}
      <div className="cl-synth-header">
        <div className="cl-synth-title-group">
          <span className="cl-synth-brand">NOVASYNTH</span>
          <select
            className="cl-select"
            value={voice}
            onChange={(e) => handlePresetChange(e.target.value as SynthVoiceType)}
          >
            {(["Bass", "Pad", "Keys", "Pluck", "Lead"] as const).map((cat) => (
              <optgroup key={cat} label={cat}>
                {SYNTH_PRESET_LIST.filter((p) => p.category === cat).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <button
            className="cl-btn cl-btn-xs"
            onClick={() => onUpdateTrack({ synthPatch: getDefaultSynthPatch(voice) })}
            title="Reset patch to preset defaults"
          >
            Reset
          </button>
        </div>

        <div className="cl-synth-tabs">
          {(
            [
              ["roll", "Piano Roll"],
              ["osc", "Osc & Unison"],
              ["filter", "Filter & Env"],
              ["mod", "LFO & Space"],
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

      {/* PIANO ROLL TAB */}
      {subTab === "roll" && (
        <div className="cl-pianoroll-wrap">
          <div className="cl-pianoroll-toolbar">
            <div className="cl-pr-group">
              <span className="cl-mini-label">Octave</span>
              <button
                className="cl-btn cl-btn-xs"
                onClick={() => setBaseOctave((o) => Math.max(0, o - 1))}
                title="Move view down 1 octave"
              >
                -
              </button>
              <span className="cl-pr-badge">
                C{baseOctave}–C{baseOctave + octaveSpan}
              </span>
              <button
                className="cl-btn cl-btn-xs"
                onClick={() => setBaseOctave((o) => Math.min(6, o + 1))}
                title="Move view up 1 octave"
              >
                +
              </button>
              <button
                className={`cl-btn cl-btn-xs ${octaveSpan === 2 ? "active" : ""}`}
                onClick={() => setOctaveSpan((s) => (s === 1 ? 2 : 1))}
                title="Toggle 1 or 2 octave view"
              >
                {octaveSpan} Oct
              </button>
            </div>

            <div className="cl-pr-group">
              <span className="cl-mini-label">Bar</span>
              <button
                className="cl-btn cl-btn-xs"
                onClick={() => setEditBar((b) => Math.max(0, b - 1))}
                disabled={safeEditBar <= 0}
              >
                ‹
              </button>
              <span className="cl-pr-badge">
                {safeEditBar + 1}/{bars}
              </span>
              <button
                className="cl-btn cl-btn-xs"
                onClick={() => setEditBar((b) => Math.min(bars - 1, b + 1))}
                disabled={safeEditBar >= bars - 1}
              >
                ›
              </button>
              <button className="cl-btn cl-btn-xs" onClick={copyBarToNext} title="Copy this bar to next bar">
                Dup →
              </button>
            </div>

            <div className="cl-pr-group">
              <span className="cl-mini-label">Len</span>
              <select
                className="cl-select cl-select-xs"
                value={noteLen}
                onChange={(e) => setNoteLen(Number(e.target.value))}
              >
                <option value={1}>1/16</option>
                <option value={2}>1/8</option>
                <option value={4}>1/4</option>
                <option value={6}>3/8</option>
                <option value={8}>1/2</option>
                <option value={16}>1 Bar</option>
              </select>
            </div>

            <div className="cl-pr-group">
              <span className="cl-mini-label">Scale</span>
              <select
                className="cl-select cl-select-xs"
                value={scaleRoot}
                onChange={(e) => setScaleRoot(Number(e.target.value))}
              >
                {NOTE_NAMES.map((n, idx) => (
                  <option key={n} value={idx}>
                    {n}
                  </option>
                ))}
              </select>
              <select
                className="cl-select cl-select-xs"
                value={scaleMode}
                onChange={(e) => setScaleMode(e.target.value)}
              >
                <option value="major">Major</option>
                <option value="minor">Minor</option>
                <option value="pentatonic">Maj Pent</option>
                <option value="minorPent">Min Pent</option>
                <option value="chromatic">All</option>
              </select>
            </div>

            <div className="cl-pr-group">
              <button className="cl-btn cl-btn-xs" onClick={() => transposeAll(-12)} title="Transpose all notes down 1 octave">
                -12st
              </button>
              <button className="cl-btn cl-btn-xs" onClick={() => transposeAll(12)} title="Transpose all notes up 1 octave">
                +12st
              </button>
              <button className="cl-btn cl-btn-xs" onClick={clearCurrentBar} title="Clear notes in this bar">
                Clear Bar
              </button>
            </div>
          </div>

          {/* Pro Split Studio: Piano Roll + Velocity Strip (Left) | Filter XY Pad + Quick ADSR (Right) */}
          <div className="cl-pr-split">
            <div className="cl-pr-main">
              <div
                className="cl-pianoroll-grid"
                onWheel={(e) => {
                  if (e.shiftKey) {
                    e.preventDefault();
                    setBaseOctave((o) => Math.max(0, Math.min(6, o + (e.deltaY > 0 ? -1 : 1))));
                  }
                }}
              >
                {midiRows.map((midi) => {
                  const isBlack = BLACK_KEYS.has(((midi % 12) + 12) % 12);
                  const inScale = isInScale(midi);
                  const isRoot = ((midi % 12) + 12) % 12 === scaleRoot;
                  return (
                    <div
                      key={midi}
                      className={`cl-pr-row ${isBlack ? "black-key" : "white-key"} ${inScale ? "in-scale" : "out-scale"} ${isRoot ? "root-row" : ""}`}
                    >
                      <button
                        className={`cl-pr-key ${isBlack ? "black" : "white"} ${isRoot ? "root" : ""}`}
                        onClick={() => auditionNote(midi, 0.8)}
                        title={`Preview ${midiName(midi)}`}
                      >
                        {midiName(midi)}
                      </button>
                      <div className="cl-pr-steps">
                        {Array.from({ length: 16 }, (_, localStep) => {
                          const absStep = barStepOffset + localStep;
                          const note = steps.find((s) => s.step === absStep && s.midi === midi);
                          const isCovered = steps.some(
                            (s) =>
                              s.midi === midi &&
                              s.step < absStep &&
                              s.step + (s.lengthSteps || 1) > absStep
                          );
                          const isNow = isPlaying && activeBarNow === safeEditBar && activeLocalStep === localStep;
                          return (
                            <button
                              key={localStep}
                              className={`cl-pr-cell ${localStep % 4 === 0 ? "beat-start" : ""} ${note ? "has-note" : isCovered ? "sustain-note" : ""} ${isNow ? "now" : ""}`}
                              onClick={() => toggleGridNote(midi, localStep)}
                              title={`${midiName(midi)} @ Bar ${safeEditBar + 1} Step ${localStep + 1}`}
                            />
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Velocity Lane */}
              <div className="cl-pr-velocity-lane">
                <span className="cl-pr-vel-lbl">VEL</span>
                <div className="cl-pr-vel-bars">
                  {Array.from({ length: 16 }, (_, localStep) => {
                    const absStep = barStepOffset + localStep;
                    const stepNotes = steps.filter((s) => s.step === absStep);
                    const maxVel = stepNotes.length > 0 ? Math.max(...stepNotes.map((s) => s.velocity)) : 0;
                    return (
                      <div key={localStep} className="cl-pr-vel-slot">
                        {maxVel > 0 && (
                          <div className="cl-pr-vel-bar" style={{ height: `${Math.round(maxVel * 100)}%` }} />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Right Sidebar: Live Filter XY Pad + Quick ADSR & Space */}
            <div className="cl-synth-card cl-pr-xy-side">
              <div className="cl-synth-card-title">Filter XY Pad</div>
              <div
                ref={xyRef}
                className="cl-xy-pad"
                onMouseDown={(e) => {
                  xyDragging.current = true;
                  applyXY(e.clientX, e.clientY);
                }}
                onMouseMove={(e) => {
                  if (xyDragging.current) applyXY(e.clientX, e.clientY);
                }}
                onMouseUp={() => (xyDragging.current = false)}
                onMouseLeave={() => (xyDragging.current = false)}
              >
                <div
                  className="cl-xy-dot"
                  style={{ left: `${xyNormX * 100}%`, bottom: `${xyNormY * 100}%` }}
                />
                <span className="cl-xy-readout">
                  {Math.round(patch.filterCutoff)} Hz · Q {patch.filterRes.toFixed(1)}
                </span>
              </div>
              <SliderRow label="Attack" value={patch.ampAttack} min={0.002} max={1.5} step={0.005} suffix="s" onChange={(v) => updatePatch({ ampAttack: v })} />
              <SliderRow label="Release" value={patch.ampRelease} min={0.02} max={2.5} step={0.02} suffix="s" onChange={(v) => updatePatch({ ampRelease: v })} />
              <SliderRow label="Glide" value={patch.glideMs} min={0} max={250} step={5} suffix="ms" onChange={(v) => updatePatch({ glideMs: v })} />
              <SliderRow label="Shimmer" value={patch.shimmerMix} min={0} max={1} step={0.02} onChange={(v) => updatePatch({ shimmerMix: v })} />
            </div>
          </div>
        </div>
      )}

      {/* OSC & UNISON TAB */}
      {subTab === "osc" && (
        <div className="cl-synth-grid-2">
          <div className="cl-synth-card">
            <div className="cl-synth-card-title">Oscillator A + Stereo Unison</div>
            <div className="cl-param-row">
              <label>Wave</label>
              <select
                className="cl-select cl-select-xs"
                value={patch.oscAWave}
                onChange={(e) => updatePatch({ oscAWave: e.target.value as SynthOscWave })}
              >
                <option value="sine">Sine</option>
                <option value="triangle">Triangle</option>
                <option value="sawtooth">Sawtooth</option>
                <option value="square">Square</option>
                <option value="supersaw">SuperSaw</option>
                <option value="fmBell">FM Sine</option>
              </select>
            </div>
            <SliderRow label="Level" value={patch.oscALevel} min={0} max={1} step={0.01} onChange={(v) => updatePatch({ oscALevel: v })} />
            <SliderRow label="Octave" value={patch.oscAOctave} min={-2} max={2} step={1} onChange={(v) => updatePatch({ oscAOctave: v })} />
            <SliderRow label="Unison Voices" value={patch.unisonVoices} min={1} max={7} step={1} onChange={(v) => updatePatch({ unisonVoices: v })} />
            <SliderRow label="Unison Detune" value={patch.unisonDetune} min={0} max={45} step={1} suffix="¢" onChange={(v) => updatePatch({ unisonDetune: v })} />
            <SliderRow label="Stereo Spread" value={patch.stereoSpread} min={0} max={1} step={0.02} onChange={(v) => updatePatch({ stereoSpread: v })} />
          </div>

          <div className="cl-synth-card">
            <div className="cl-synth-card-title">Oscillator B + FM + Sub + Air</div>
            <div className="cl-param-row">
              <label>Wave B</label>
              <select
                className="cl-select cl-select-xs"
                value={patch.oscBWave}
                onChange={(e) => updatePatch({ oscBWave: e.target.value as SynthOscWave })}
              >
                <option value="sine">Sine</option>
                <option value="triangle">Triangle</option>
                <option value="sawtooth">Sawtooth</option>
                <option value="square">Square</option>
                <option value="fmBell">FM Bell</option>
              </select>
            </div>
            <SliderRow label="Osc B Level" value={patch.oscBLevel} min={0} max={1} step={0.01} onChange={(v) => updatePatch({ oscBLevel: v })} />
            <SliderRow label="Osc B Octave" value={patch.oscBOctave} min={-2} max={2} step={1} onChange={(v) => updatePatch({ oscBOctave: v })} />
            <SliderRow label="Osc B Semi" value={patch.oscBSemi} min={-12} max={12} step={1} suffix="st" onChange={(v) => updatePatch({ oscBSemi: v })} />
            <SliderRow label="2-Op FM Index" value={patch.fmAmount} min={0} max={400} step={5} onChange={(v) => updatePatch({ fmAmount: v })} />
            <SliderRow label="Sub (-1 Oct)" value={patch.subLevel} min={0} max={1} step={0.01} onChange={(v) => updatePatch({ subLevel: v })} />
            <SliderRow label="Air Noise" value={patch.noiseLevel} min={0} max={0.35} step={0.005} onChange={(v) => updatePatch({ noiseLevel: v })} />
          </div>
        </div>
      )}

      {/* FILTER & ENVELOPES TAB */}
      {subTab === "filter" && (
        <div className="cl-synth-grid-3">
          {/* Interactive XY Pad */}
          <div className="cl-synth-card">
            <div className="cl-synth-card-title">Filter XY Pad (Cutoff × Res)</div>
            <div
              ref={xyRef}
              className="cl-xy-pad"
              onMouseDown={(e) => {
                xyDragging.current = true;
                applyXY(e.clientX, e.clientY);
              }}
              onMouseMove={(e) => {
                if (xyDragging.current) applyXY(e.clientX, e.clientY);
              }}
              onMouseUp={() => (xyDragging.current = false)}
              onMouseLeave={() => (xyDragging.current = false)}
            >
              <div
                className="cl-xy-dot"
                style={{ left: `${xyNormX * 100}%`, bottom: `${xyNormY * 100}%` }}
              />
              <span className="cl-xy-readout">
                {Math.round(patch.filterCutoff)} Hz · Q {patch.filterRes.toFixed(1)}
              </span>
            </div>
            <div className="cl-param-row" style={{ marginTop: 8 }}>
              <label>Mode</label>
              <select
                className="cl-select cl-select-xs"
                value={patch.filterType}
                onChange={(e) => updatePatch({ filterType: e.target.value as BiquadFilterType })}
              >
                <option value="lowpass">Lowpass 24dB</option>
                <option value="bandpass">Bandpass</option>
                <option value="highpass">Highpass</option>
                <option value="notch">Notch</option>
              </select>
            </div>
            <SliderRow label="Analog Drive" value={patch.filterDrive} min={0} max={1} step={0.02} onChange={(v) => updatePatch({ filterDrive: v })} />
          </div>

          <div className="cl-synth-card">
            <div className="cl-synth-card-title">Filter Envelope</div>
            <SliderRow label="Env Amount" value={patch.filterEnvAmount} min={-4000} max={6000} step={50} suffix="Hz" onChange={(v) => updatePatch({ filterEnvAmount: v })} />
            <SliderRow label="Attack" value={patch.filterAttack} min={0.002} max={1.5} step={0.005} suffix="s" onChange={(v) => updatePatch({ filterAttack: v })} />
            <SliderRow label="Decay" value={patch.filterDecay} min={0.02} max={2.0} step={0.01} suffix="s" onChange={(v) => updatePatch({ filterDecay: v })} />
            <SliderRow label="Sustain" value={patch.filterSustain} min={0} max={1} step={0.02} onChange={(v) => updatePatch({ filterSustain: v })} />
            <SliderRow label="Release" value={patch.filterRelease} min={0.02} max={2.0} step={0.02} suffix="s" onChange={(v) => updatePatch({ filterRelease: v })} />
          </div>

          <div className="cl-synth-card">
            <div className="cl-synth-card-title">Amp ADSR</div>
            <SliderRow label="Attack" value={patch.ampAttack} min={0.002} max={2.0} step={0.005} suffix="s" onChange={(v) => updatePatch({ ampAttack: v })} />
            <SliderRow label="Decay" value={patch.ampDecay} min={0.02} max={2.5} step={0.01} suffix="s" onChange={(v) => updatePatch({ ampDecay: v })} />
            <SliderRow label="Sustain" value={patch.ampSustain} min={0} max={1} step={0.02} onChange={(v) => updatePatch({ ampSustain: v })} />
            <SliderRow label="Release" value={patch.ampRelease} min={0.02} max={3.0} step={0.02} suffix="s" onChange={(v) => updatePatch({ ampRelease: v })} />
          </div>
        </div>
      )}

      {/* LFO & SPACE TAB */}
      {subTab === "mod" && (
        <div className="cl-synth-grid-2">
          <div className="cl-synth-card">
            <div className="cl-synth-card-title">Modulation LFO</div>
            <div className="cl-param-row">
              <label>Target</label>
              <select
                className="cl-select cl-select-xs"
                value={patch.lfoTarget}
                onChange={(e) => updatePatch({ lfoTarget: e.target.value as SynthLfoTarget })}
              >
                <option value="filter">Filter Cutoff</option>
                <option value="pitch">Pitch Vibrato / Tape</option>
                <option value="pan">Stereo Auto-Pan</option>
                <option value="amp">Amp Tremolo</option>
              </select>
            </div>
            <SliderRow label="Rate" value={patch.lfoRate} min={0.05} max={12} step={0.05} suffix="Hz" onChange={(v) => updatePatch({ lfoRate: v })} />
            <SliderRow label="Depth" value={patch.lfoDepth} min={0} max={1} step={0.02} onChange={(v) => updatePatch({ lfoDepth: v })} />
          </div>

          <div className="cl-synth-card">
            <div className="cl-synth-card-title">Glide & Stereo Space</div>
            <SliderRow label="Portamento Glide" value={patch.glideMs} min={0} max={300} step={5} suffix="ms" onChange={(v) => updatePatch({ glideMs: v })} />
            <SliderRow label="Stereo Chorus" value={patch.chorusMix} min={0} max={1} step={0.02} onChange={(v) => updatePatch({ chorusMix: v })} />
            <SliderRow label="Octave Shimmer" value={patch.shimmerMix} min={0} max={1} step={0.02} onChange={(v) => updatePatch({ shimmerMix: v })} />
          </div>
        </div>
      )}

      {/* Playable Mini Audition Keyboard */}
      <div className="cl-mini-kbd">
        {Array.from({ length: 13 }, (_, i) => {
          const midi = (baseOctave + 1) * 12 + i;
          const isBlack = BLACK_KEYS.has(i % 12);
          return (
            <button
              key={midi}
              className={`cl-kbd-key ${isBlack ? "black" : "white"}`}
              onMouseDown={() => auditionNote(midi, 0.82)}
              title={`Play ${midiName(midi)}`}
            >
              <span>{midiName(midi)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

// Memoized so the 384-cell piano roll does not re-render on every 30 fps
// playhead tick of the parent sequencer (only bar/step/track changes matter).
export const SynthStudio = React.memo(SynthStudioInner);

const SliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  onChange: (val: number) => void;
}> = ({ label, value, min, max, step, suffix = "", onChange }) => (
  <div className="cl-param-row">
    <label>{label}</label>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    />
    <span className="cl-param-val">
      {step >= 1 ? Math.round(value) : value.toFixed(2)}
      {suffix}
    </span>
  </div>
);
