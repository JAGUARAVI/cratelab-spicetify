import React from "react";
import { EditableNumber } from "./EditableNumber";
import { Slice, TriggerMode } from "../types";
import { IconDownload, IconPlay, IconReverse, IconTrash } from "./Icons";

interface SliceInspectorProps {
  slice: Slice | null;
  maxTime?: number;
  slices?: Slice[];
  onSelectSlice?: (id: string) => void;
  onUpdate: (patch: Partial<Slice>) => void;
  onDelete: (id: string) => void;
  onExportSlice: (slice: Slice) => void;
  onTrigger: (slice: Slice) => void;
}

const clampNum = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const TimeField: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (v: number) => void;
}> = ({ label, value, min, max, onCommit }) => {
  const [text, setText] = React.useState(value.toFixed(2));
  React.useEffect(() => setText(value.toFixed(2)), [value]);
  return (
    <label>
      <span>{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        step={0.01}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const n = parseFloat(e.target.value);
          if (Number.isFinite(n)) onCommit(clampNum(n, min, max));
        }}
        onBlur={() => setText(value.toFixed(2))}
      />
    </label>
  );
};

const OrdinalField: React.FC<{
  value: number;
  onCommit: (v: number) => void;
}> = ({ value, onCommit }) => {
  const [text, setText] = React.useState(String(value));
  React.useEffect(() => setText(String(value)), [value]);
  return (
    <input
      type="number"
      min={1}
      max={999}
      step={1}
      value={text}
      aria-label="Slice number"
      onChange={(e) => {
        setText(e.target.value);
        const n = parseInt(e.target.value, 10);
        if (Number.isFinite(n) && n >= 1) onCommit(n);
      }}
      onBlur={() => setText(String(value))}
    />
  );
};

export const SliceInspector: React.FC<SliceInspectorProps> = ({
  slice,
  maxTime,
  slices,
  onSelectSlice,
  onUpdate,
  onDelete,
  onExportSlice,
  onTrigger,
}) => {
  const sliceList =
    slices && slices.length > 0 ? (
      <div className="cl-slice-list">
        <div className="cl-slice-list-hdr">
          <span>Slices ({slices.length})</span>
          <span>stable numbers</span>
        </div>
        <div className="cl-slice-list-body">
          {slices.map((s) => (
            <div
              key={s.id}
              className={`cl-slice-list-row ${slice?.id === s.id ? "active" : ""}`}
              onClick={() => onSelectSlice?.(s.id)}
            >
              <span className="cl-slice-list-num">#{s.ordinal ?? s.index + 1}</span>
              <span className="cl-slice-list-key" title="Trigger key">
                {s.keyBinding ? s.keyBinding.toUpperCase() : "—"}
              </span>
              <span className="cl-slice-list-name">{s.name}</span>
              <span className="cl-slice-list-time">
                {s.start.toFixed(2)}–{s.end.toFixed(2)}s
              </span>
              <button
                className="cl-icon-mini danger"
                title={`Delete ${s.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(s.id);
                }}
              >
                <IconTrash size={10} />
              </button>
            </div>
          ))}
        </div>
      </div>
    ) : null;

  if (!slice) {
    return (
      <div className="cl-inspector cl-inspector-empty">
        {sliceList}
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
            #{slice.ordinal ?? slice.index + 1} · {slice.start.toFixed(2)}s – {slice.end.toFixed(2)}s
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
        {/* Stable slice number + keyboard trigger key */}
        <div className="cl-param-group cl-slice-identity">
          <div className="cl-bounds-title">Number &amp; Trigger</div>
          <div className="cl-identity-grid">
            <label>
              <span>Slice #</span>
              <OrdinalField
                value={slice.ordinal ?? slice.index + 1}
                onCommit={(v) => onUpdate({ ordinal: v })}
              />
            </label>
            <label>
              <span>Trigger key</span>
              <input
                type="text"
                className="cl-key-input"
                maxLength={1}
                value={slice.keyBinding || ""}
                placeholder="—"
                aria-label="Slice trigger key"
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => {
                  const clean = e.target.value.trim().toLowerCase();
                  onUpdate({ keyBinding: clean ? clean.slice(-1) : "" });
                }}
              />
            </label>
            <button
              type="button"
              className="cl-chip"
              disabled={!slice.keyBinding}
              onClick={() => onUpdate({ keyBinding: "" })}
              title="Remove the keyboard trigger for this slice"
            >
              Clear key
            </button>
          </div>
          <div className="cl-daw-sec-hint">
            Numbers and keys are stable labels — assigning one already in use swaps owners.
          </div>
        </div>

        {/* Slice Bounds — human-editable start / end / duration */}
        <div className="cl-param-group cl-slice-bounds">
          <div className="cl-bounds-title">Slice Bounds</div>
          <div className="cl-time-edit-grid">
            <TimeField
              label="Start (s)"
              value={slice.start}
              min={0}
              max={Math.max(0, slice.end - 0.01)}
              onCommit={(v) => onUpdate({ start: v })}
            />
            <TimeField
              label="End (s)"
              value={slice.end}
              min={slice.start + 0.01}
              max={maxTime || Math.max(slice.end, 60)}
              onCommit={(v) => onUpdate({ end: v })}
            />
            <TimeField
              label="Length (s)"
              value={Math.max(0, slice.end - slice.start)}
              min={0.01}
              max={Math.max(0.01, (maxTime || slice.end) - slice.start)}
              onCommit={(v) => onUpdate({ end: slice.start + v })}
            />
          </div>
          <div className="cl-bounds-nudge">
            <button className="cl-chip" onClick={() => onUpdate({ start: Math.max(0, slice.start - 0.05) })}>
              Start −.05
            </button>
            <button className="cl-chip" onClick={() => onUpdate({ start: Math.min(slice.end - 0.01, slice.start + 0.05) })}>
              Start +.05
            </button>
            <button className="cl-chip" onClick={() => onUpdate({ end: Math.max(slice.start + 0.01, slice.end - 0.05) })}>
              End −.05
            </button>
            <button className="cl-chip" onClick={() => onUpdate({ end: Math.min(maxTime || slice.end + 0.05, slice.end + 0.05) })}>
              End +.05
            </button>
          </div>
        </div>

        {/* Pitch & Tone */}
        <div className="cl-param-group">
          <div className="cl-param-row">
            <label>
              <span>Pitch</span>
              <EditableNumber
                className="cl-val"
                value={slice.pitchSemitones}
                min={-24}
                max={24}
                step={1}
                format={(v) => `${v > 0 ? "+" : ""}${Math.round(v)} st`}
                ariaLabel="Slice pitch in semitones"
                onChange={(v) => onUpdate({ pitchSemitones: Math.round(v) })}
              />
            </label>
            <input
              type="range"
              min={-24}
              max={24}
              step={1}
              value={slice.pitchSemitones}
              aria-label="Slice pitch in semitones"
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
              <EditableNumber
                className="cl-val"
                value={slice.detuneCents}
                min={-100}
                max={100}
                step={1}
                format={(v) => `${Math.round(v)} ct`}
                ariaLabel="Slice detune in cents"
                onChange={(v) => onUpdate({ detuneCents: Math.round(v) })}
              />
            </label>
            <input
              type="range"
              min={-100}
              max={100}
              step={1}
              value={slice.detuneCents}
              aria-label="Slice detune in cents"
                onChange={(e) => onUpdate({ detuneCents: Number(e.target.value) })}
            />
          </div>
        </div>

        {/* Gain / Pan / Reverse / Mode */}
        <div className="cl-param-group">
          <div className="cl-param-row">
            <label>
              <span>Gain</span>
              <EditableNumber
                className="cl-val"
                value={slice.gain}
                min={0}
                max={2}
                step={0.02}
                format={(v) => `${Math.round(v * 100)}%`}
                ariaLabel="Slice gain percentage"
                onChange={(v) => onUpdate({ gain: v })}
              />
            </label>
            <input
              type="range"
              min={0}
              max={2}
              step={0.02}
              value={slice.gain}
              aria-label="Slice gain"
                onChange={(e) => onUpdate({ gain: Number(e.target.value) })}
            />
          </div>
          <div className="cl-param-row">
            <label>
              <span>Pan</span>
              <EditableNumber
                className="cl-val"
                value={slice.pan}
                min={-1}
                max={1}
                step={0.05}
                scale={100}
                suffix=""
                format={() => ""}
                ariaLabel="Slice pan (-100 left, 100 right)"
                onChange={(v) => onUpdate({ pan: v })}
              />
            </label>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.05}
              value={slice.pan}
              aria-label="Slice pan"
                onChange={(e) => onUpdate({ pan: Number(e.target.value) })}
            />
          </div>
          <div className="cl-toggle-row">
            <button
              className={`cl-btn cl-btn-sm ${slice.reverse ? "cl-btn-active" : ""}`}
              aria-pressed={slice.reverse}
              onClick={() => onUpdate({ reverse: !slice.reverse })}
            >
              <IconReverse size={12} /> Reverse
            </button>
            <select
              className="cl-select"
              value={slice.triggerMode}
              aria-label="Trigger mode"
              onChange={(e) => onUpdate({ triggerMode: e.target.value as TriggerMode })}
            >
              <option value="oneshot">One-Shot</option>
              <option value="gate">Gate</option>
              <option value="loop">Loop</option>
            </select>
            <select
              className="cl-select"
              value={slice.chokeGroup}
              aria-label="Choke group"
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
                <EditableNumber
                  className="cl-val"
                  value={slice.attack}
                  min={0.002}
                  max={0.5}
                  step={0.002}
                  format={(v) => `${Math.round(v * 1000)} ms`}
                  ariaLabel="Envelope attack in milliseconds"
                  onChange={(v) => onUpdate({ attack: v })}
                />
              </label>
              <input
                type="range"
                min={0.002}
                max={0.5}
                step={0.002}
                value={slice.attack}
                aria-label="Envelope attack"
                onChange={(e) => onUpdate({ attack: Number(e.target.value) })}
              />
            </div>
            <div className="cl-param-row">
              <label>
                <span>Decay</span>
                <EditableNumber
                  className="cl-val"
                  value={slice.decay}
                  min={0.01}
                  max={1.5}
                  step={0.01}
                  format={(v) => `${Math.round(v * 1000)} ms`}
                  ariaLabel="Envelope decay in milliseconds"
                  onChange={(v) => onUpdate({ decay: v })}
                />
              </label>
              <input
                type="range"
                min={0.01}
                max={1.5}
                step={0.01}
                value={slice.decay}
                aria-label="Envelope decay"
                onChange={(e) => onUpdate({ decay: Number(e.target.value) })}
              />
            </div>
            <div className="cl-param-row">
              <label>
                <span>Sustain</span>
                <EditableNumber
                  className="cl-val"
                  value={slice.sustain}
                  min={0.05}
                  max={1}
                  step={0.02}
                  format={(v) => `${Math.round(v * 100)}%`}
                  ariaLabel="Envelope sustain percentage"
                  onChange={(v) => onUpdate({ sustain: v })}
                />
              </label>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.02}
                value={slice.sustain}
                aria-label="Envelope sustain"
                onChange={(e) => onUpdate({ sustain: Number(e.target.value) })}
              />
            </div>
            <div className="cl-param-row">
              <label>
                <span>Release</span>
                <EditableNumber
                  className="cl-val"
                  value={slice.release}
                  min={0.005}
                  max={2}
                  step={0.01}
                  format={(v) => `${Math.round(v * 1000)} ms`}
                  ariaLabel="Envelope release in milliseconds"
                  onChange={(v) => onUpdate({ release: v })}
                />
              </label>
              <input
                type="range"
                min={0.005}
                max={2.0}
                step={0.01}
                value={slice.release}
                aria-label="Envelope release"
                onChange={(e) => onUpdate({ release: Number(e.target.value) })}
              />
            </div>
          </div>
        </div>
      </div>
      {sliceList}
    </div>
  );
};
