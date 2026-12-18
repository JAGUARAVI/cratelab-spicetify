import React, { useMemo, useRef, useState } from "react";
import { EditableNumber } from "./EditableNumber";
import { ChordTrackState, DawTrack, GrooveTemplate, SynthLfoTarget, SynthOscWave, SynthPatch, SynthStep, SynthVoiceType } from "../types";
import {
  getDefaultSynthPatch,
  SYNTH_PRESET_LIST,
  triggerProSynthVoice,
} from "../audio/ProSynthEngine";
import { audioEngine } from "../audio/AudioEngine";
import { BLACK_KEY_PITCH_CLASSES, midiName } from "../arrangement/scales";
import { PianoRoll } from "./PianoRoll";
import {
  chordNotesFor,
  isTypingTarget,
  PLAY_CHORD_OPTIONS,
  playableOffsetFor,
  type PlayChordMode,
} from "./playableKeyboard";

const BLACK_KEYS = BLACK_KEY_PITCH_CLASSES;

interface SynthStudioProps {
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
  chordTrack?: ChordTrackState;
  grooves?: GrooveTemplate[];
  onSaveGroove?: (template: GrooveTemplate) => void;
}

const SynthStudioInner: React.FC<SynthStudioProps> = ({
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
  chordTrack,
  grooves,
  onSaveGroove,
}) => {
  const [subTab, setSubTab] = useState<"roll" | "osc" | "filter" | "mod">("roll");
  const [baseOctave, setBaseOctave] = useState<number>(() => {
    const v = track.synthVoice || "junoPad";
    return v === "moog808" || v === "donSub" || v === "acidBass" ? 1 : 3;
  });
  const [chordMode, setChordMode] = useState<PlayChordMode>("single");
  const playRootRef = useRef<HTMLDivElement | null>(null);
  const heldKeyboardKeysRef = useRef(new Set<string>());

  const xyRef = useRef<HTMLDivElement | null>(null);
  const xyDragging = useRef(false);

  const voice: SynthVoiceType = track.synthVoice || "junoPad";
  const patch: SynthPatch = useMemo(
    () => ({ ...getDefaultSynthPatch(voice), ...(track.synthPatch || {}) }),
    [voice, track.synthPatch]
  );

  const updatePatch = (partial: Partial<SynthPatch>) => {
    onUpdateTrack({ synthPatch: { ...patch, ...partial } });
  };

  const auditionNote = (midi: number, velocity = 0.8) => {
    const ctx = audioEngine.ensureContext();
    const dest = track.sendToFx ? audioEngine.getFxInput() || audioEngine.getMasterOutput() : audioEngine.getMasterOutput();
    if (!dest) return;
    triggerProSynthVoice(ctx, dest, midi, voice, 0.45, ctx.currentTime, velocity, patch, `preview:${track.id}`);
  };

  const playChord = (midi: number, velocity = 0.8, mode: PlayChordMode = chordMode) => {
    for (const note of chordNotesFor(midi, mode)) auditionNote(note, velocity);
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

  const handlePresetChange = (nextVoice: SynthVoiceType) => {
    onBeginEdit?.();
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

  return (
    <div
      className="cl-synth-studio cl-playable-surface"
      ref={playRootRef}
      tabIndex={0}
      onKeyDown={onPlayableKeyDown}
      onKeyUp={onPlayableKeyUp}
      aria-label={`${voice} playable synth studio`}
    >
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
            onClick={() => {
              onBeginEdit?.();
              onUpdateTrack({ synthPatch: getDefaultSynthPatch(voice) });
            }}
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
          {/* Pro Split Studio: Piano Roll + Velocity Lane (Left) | Filter XY Pad + Quick ADSR (Right) */}
          <div className="cl-pr-split">
            <div className="cl-pr-roll-host">
              <PianoRoll
                track={track}
                bars={bars}
                stepsPerBar={stepsPerBar}
                currentBeat={currentBeat}
                isPlaying={isPlaying}
                onUpdateTrack={onUpdateTrack}
                onAudition={auditionNote}
                onBeginEdit={onBeginEdit}
                ghostSteps={ghostSteps}
                onSeekBeat={onSeekBeat}
                chordTrack={chordTrack}
                grooves={grooves}
                onSaveGroove={onSaveGroove}
              />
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
              onMouseDown={() => playChord(midi, 0.82)}
              title={`Play ${midiName(midi)}${chordMode === "single" ? "" : ` (${chordMode})`}`}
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
    <EditableNumber
      className="cl-param-val"
      value={value}
      min={min}
      max={max}
      step={step}
      format={(v) => `${step >= 1 ? Math.round(v) : v.toFixed(2)}${suffix}`}
      ariaLabel={`${label} value`}
      onChange={onChange}
    />
  </div>
);
