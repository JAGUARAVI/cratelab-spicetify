import React from "react";
import {
  CONTROLLER_PRESETS,
  ControllerSettings,
  ControllerTarget,
  bindingsForPreset,
  getControllerPreset,
} from "../midi/controllerPresets";

/**
 * Controller integration UI: preset picker, real Web MIDI connect, mapping
 * table with per-control MIDI learn and a live message monitor. Access must be
 * requested from a user gesture; failures are shown instead of faked.
 */

export interface ControllerPanelProps {
  settings: ControllerSettings;
  devices: Array<{ id: string; name: string }>;
  supported: boolean;
  connected: boolean;
  lastMessage?: {
    type: "cc" | "note";
    number: number;
    channel: number;
    value: number;
    deviceName: string;
  } | null;
  learningBindingId: string | null;
  error?: string | null;
  onPresetChange: (presetId: string) => void;
  onRequestAccess: () => Promise<void> | void;
  onLearn: (bindingId: string | null) => void;
  onResetOverrides: () => void;
  onStatus?: (message: string) => void;
}

function targetLabel(target: ControllerTarget): string {
  switch (target.kind) {
    case "transport":
      return `Transport · ${target.action}`;
    case "track":
      return `Selected track · ${target.param}`;
    case "trackIndex":
      return `Track ${target.index + 1} · ${target.param}`;
    case "master":
      return `Master · ${target.param}`;
    case "slice":
      return `Slice ${target.index + 1}`;
    case "drum":
      return `Drum · ${target.lane}`;
    default:
      return "Unassigned";
  }
}

function messageLabel(message: { type: "cc" | "note"; number: number; channel?: number }): string {
  return `${message.type.toUpperCase()} ${message.number}${message.channel !== undefined ? ` ch${message.channel + 1}` : ""}`;
}

export const ControllerPanel: React.FC<ControllerPanelProps> = ({
  settings,
  devices,
  supported,
  connected,
  lastMessage,
  learningBindingId,
  error,
  onPresetChange,
  onRequestAccess,
  onLearn,
  onResetOverrides,
  onStatus,
}) => {
  const preset = getControllerPreset(settings.presetId);
  const bindings = bindingsForPreset(preset, settings.overrides);
  const overrides = new Set(settings.overrides.map((override) => override.bindingId));

  return (
    <div className="cl-controller-panel">
      <div className="cl-controller-head">
        <div>
          <h3>MIDI controller integration</h3>
          <p>
            Connect hardware through Web MIDI. Presets are editable starting maps; use Learn to capture any knob,
            fader or pad. No cloud or vendor account is involved.
          </p>
        </div>
        <div className="cl-controller-status">
          <span className={connected ? "on" : ""}>{connected ? "MIDI connected" : "MIDI not connected"}</span>
          <button
            className="cl-btn cl-btn-primary"
            onClick={() => void onRequestAccess()}
            disabled={!supported}
            title={supported ? "Request Web MIDI access (browser permission prompt)" : "Web MIDI is unavailable in this browser"}
          >
            {connected ? "Rescan / reconnect" : "Connect MIDI"}
          </button>
        </div>
      </div>

      {!supported && (
        <div className="cl-controller-warning" role="alert">
          Web MIDI is unavailable in this browser/runtime. Controller presets remain visible but cannot receive
          hardware messages.
        </div>
      )}
      {error && (
        <div className="cl-controller-warning" role="alert">
          {error}
        </div>
      )}

      <div className="cl-controller-controls">
        <label>
          Preset
          <select
            className="cl-select"
            value={settings.presetId}
            onChange={(event) => onPresetChange(event.target.value)}
            aria-label="Controller preset"
          >
            {CONTROLLER_PRESETS.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.vendor} · {entry.name}
              </option>
            ))}
          </select>
        </label>
        <span className="cl-controller-devices">
          {devices.length > 0
            ? devices.map((device) => device.name).join(", ")
            : connected
              ? "No MIDI inputs detected"
              : "No device connected"}
        </span>
        <button className="cl-btn cl-btn-xs" onClick={onResetOverrides} disabled={settings.overrides.length === 0}>
          Reset learned mappings
        </button>
      </div>

      <p className="cl-controller-description">{preset.description}</p>

      <div className="cl-controller-monitor" role="status" aria-live="polite">
        {learningBindingId ? (
          <span className="learning">Learning — move a control or pad now…</span>
        ) : lastMessage ? (
          <span>
            Last: {messageLabel(lastMessage)} value {lastMessage.value} · {lastMessage.deviceName}
          </span>
        ) : (
          <span>Waiting for a MIDI message…</span>
        )}
      </div>

      <div className="cl-controller-table" role="table" aria-label="Controller mappings">
        <div className="cl-controller-row head" role="row">
          <span role="columnheader">Control</span>
          <span role="columnheader">Message</span>
          <span role="columnheader">Target</span>
          <span role="columnheader">Mode</span>
          <span role="columnheader">Learn</span>
        </div>
        {bindings.map((binding) => (
          <div
            className={`cl-controller-row ${learningBindingId === binding.id ? "learning" : ""}`}
            role="row"
            key={binding.id}
          >
            <span role="cell">{binding.label}</span>
            <span role="cell" className="cl-controller-message">
              {messageLabel(binding.message)}
              {overrides.has(binding.id) && <em title="Learned override"> learned</em>}
            </span>
            <span role="cell">{targetLabel(binding.target)}</span>
            <span role="cell">{binding.mode}</span>
            <span role="cell">
              <button
                className={`cl-btn cl-btn-xs ${learningBindingId === binding.id ? "cl-btn-primary" : ""}`}
                onClick={() => {
                  const next = learningBindingId === binding.id ? null : binding.id;
                  onLearn(next);
                  onStatus?.(
                    next
                      ? `Learning "${binding.label}" — move a control`
                      : "Learn cancelled"
                  );
                }}
                disabled={!connected}
              >
                {learningBindingId === binding.id ? "Cancel" : "Learn"}
              </button>
            </span>
          </div>
        ))}
      </div>

      <p className="cl-controller-note">
        Tip: leave MIDI learn armed while moving a single knob; the next CC/note replaces that binding and is saved
        locally. Presets are not vendor-certified mappings — verify against your device's editor if needed.
      </p>
    </div>
  );
};
