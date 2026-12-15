import React from "react";
import { Slice, TriggerMode } from "../types";
import { IconDownload, IconPlay, IconReverse, IconTrash } from "./Icons";

interface SliceInspectorProps {
  slice: Slice | null;
  onUpdate: (patch: Partial<Slice>) => void;
  onDelete: (id: string) => void;
  onExportSlice: (slice: Slice) => void;
  onTrigger: (slice: Slice) => void;
}

export const SliceInspector: React.FC<SliceInspectorProps> = ({
  slice,
  onUpdate,
  onDelete,
  onExportSlice,
  onTrigger,
}) => {
  if (!slice) {
    return (
      <div className="cl-inspector cl-inspector-empty">
        <p>Select a slice to edit pitch, envelope, reverse, and choke settings.</p>
      </div>
    );
  }

  return (
    <div className="cl-inspector">
      <div className="cl-inspector-header">
        <div className="cl-inspector-title">
          <span className="cl-color-dot" style={{ background: slice.color }} />
          <strong>{slice.name}</strong>
          {slice.keyBinding && <kbd className="cl-kbd">{slice.keyBinding.toUpperCase()}</kbd>}
          <span className="cl-time-badge">
            {slice.start.toFixed(2)}s – {slice.end.toFixed(2)}s
          </span>
        </div>
        <div className="cl-inspector-actions">
          <button className="cl-btn cl-btn-sm" onClick={() => onTrigger(slice)}>
            <IconPlay size={11} /> Audition
          </button>
          <button className="cl-btn cl-btn-sm" onClick={() => onExportSlice(slice)}>
            <IconDownload size={12} /> Export WAV
          </button>
          <button
            className="cl-btn cl-btn-sm cl-btn-ghost-danger"
            onClick={() => onDelete(slice.id)}
            title="Delete slice"
          >
            <IconTrash size={12} />
          </button>
        </div>
      </div>

      <div className="cl-inspector-grid">
        {/* Pitch & Tone */}
        <div className="cl-param-group">
          <div className="cl-param-row">
            <label>
              <span>Pitch</span>
              <span className="cl-val">{slice.pitchSemitones > 0 ? `+${slice.pitchSemitones}` : slice.pitchSemitones} st</span>
            </label>
            <input
              type="range"
              min={-24}
              max={24}
              step={1}
              value={slice.pitchSemitones}
              onChange={(e) => onUpdate({ pitchSemitones: Number(e.target.value) })}
            />
          </div>
          <div className="cl-quick-pitch">
            {[-12, -3, -2, 0, 2, 3, 12].map((st) => (
              <button
                key={st}
                className={`cl-chip ${slice.pitchSemitones === st ? "active" : ""}`}
                onClick={() => onUpdate({ pitchSemitones: st })}
              >
                {st > 0 ? `+${st}` : st}
              </button>
            ))}
          </div>
          <div className="cl-param-row">
            <label>
              <span>Detune</span>
              <span className="cl-val">{slice.detuneCents} ct</span>
            </label>
            <input
              type="range"
              min={-100}
              max={100}
              step={1}
              value={slice.detuneCents}
              onChange={(e) => onUpdate({ detuneCents: Number(e.target.value) })}
            />
          </div>
        </div>

        {/* Gain / Pan / Reverse / Mode */}
        <div className="cl-param-group">
          <div className="cl-param-row">
            <label>
              <span>Gain</span>
              <span className="cl-val">{(slice.gain * 100).toFixed(0)}%</span>
            </label>
            <input
              type="range"
              min={0}
              max={2}
              step={0.02}
              value={slice.gain}
              onChange={(e) => onUpdate({ gain: Number(e.target.value) })}
            />
          </div>
          <div className="cl-param-row">
            <label>
              <span>Pan</span>
              <span className="cl-val">
                {slice.pan === 0
                  ? "Center"
                  : slice.pan < 0
                  ? `L${Math.abs(Math.round(slice.pan * 100))}`
                  : `R${Math.round(slice.pan * 100)}`}
              </span>
            </label>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.05}
              value={slice.pan}
              onChange={(e) => onUpdate({ pan: Number(e.target.value) })}
            />
          </div>
          <div className="cl-toggle-row">
            <button
              className={`cl-btn cl-btn-sm ${slice.reverse ? "cl-btn-active" : ""}`}
              onClick={() => onUpdate({ reverse: !slice.reverse })}
            >
              <IconReverse size={12} /> Reverse
            </button>
            <select
              className="cl-select"
              value={slice.triggerMode}
              onChange={(e) => onUpdate({ triggerMode: e.target.value as TriggerMode })}
            >
              <option value="oneshot">One-Shot</option>
              <option value="gate">Gate</option>
              <option value="loop">Loop</option>
            </select>
            <select
              className="cl-select"
              value={slice.chokeGroup}
              onChange={(e) => onUpdate({ chokeGroup: Number(e.target.value) })}
            >
              <option value={0}>Polyphonic</option>
              <option value={1}>Choke 1</option>
              <option value={2}>Choke 2</option>
              <option value={3}>Choke 3</option>
              <option value={4}>Choke 4</option>
            </select>
          </div>
        </div>

        {/* ADSR Envelope */}
        <div className="cl-param-group">
          <div className="cl-adsr-grid">
            <div className="cl-param-row">
              <label>
                <span>Attack</span>
                <span className="cl-val">{(slice.attack * 1000).toFixed(0)}ms</span>
              </label>
              <input
                type="range"
                min={0.002}
                max={0.5}
                step={0.002}
                value={slice.attack}
                onChange={(e) => onUpdate({ attack: Number(e.target.value) })}
              />
            </div>
            <div className="cl-param-row">
              <label>
                <span>Decay</span>
                <span className="cl-val">{(slice.decay * 1000).toFixed(0)}ms</span>
              </label>
              <input
                type="range"
                min={0.01}
                max={1.5}
                step={0.01}
                value={slice.decay}
                onChange={(e) => onUpdate({ decay: Number(e.target.value) })}
              />
            </div>
            <div className="cl-param-row">
              <label>
                <span>Sustain</span>
                <span className="cl-val">{(slice.sustain * 100).toFixed(0)}%</span>
              </label>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.02}
                value={slice.sustain}
                onChange={(e) => onUpdate({ sustain: Number(e.target.value) })}
              />
            </div>
            <div className="cl-param-row">
              <label>
                <span>Release</span>
                <span className="cl-val">{(slice.release * 1000).toFixed(0)}ms</span>
              </label>
              <input
                type="range"
                min={0.005}
                max={2.0}
                step={0.01}
                value={slice.release}
                onChange={(e) => onUpdate({ release: Number(e.target.value) })}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
