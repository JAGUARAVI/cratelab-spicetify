import { DrumLaneId } from "../types";

/**
 * Local MIDI-controller integration: presets for common hardware, a small
 * learn/mapping layer and a Web MIDI service. No network, no account.
 *
 * Targets use stable semantic names (transport, track parameter, master,
 * slice, drum lane) so the UI resolver — not the preset file — decides which
 * track is selected.
 */

export type MidiMessageType = "cc" | "note";

export type ControllerTarget =
  | { kind: "transport"; action: "play" | "stop" | "record" | "rewind" }
  | { kind: "track"; param: "volume" | "pan" | "send" | "filterCutoff" }
  | { kind: "trackIndex"; index: number; param: "volume" | "pan" | "send" }
  | { kind: "master"; param: "volume" | "dim" }
  | { kind: "slice"; index: number }
  | { kind: "drum"; lane: DrumLaneId }
  | { kind: "none" };

export interface MidiMessageSpec {
  type: MidiMessageType;
  number: number;
  /** Optional 0-based channel filter; undefined = any channel. */
  channel?: number;
}

export interface MidiBinding {
  id: string;
  label: string;
  message: MidiMessageSpec;
  mode: "absolute" | "trigger" | "toggle";
  target: ControllerTarget;
  min?: number;
  max?: number;
}

export interface ControllerPreset {
  id: string;
  name: string;
  vendor: string;
  description: string;
  /** Substrings matched against the Web MIDI device name for auto-selection. */
  match: string[];
  bindings: MidiBinding[];
}

export interface ParsedMidiEvent {
  type: MidiMessageType;
  number: number;
  channel: number;
  value: number;
  /** Raw status byte (for diagnostics). */
  status: number;
}

export interface ControllerAction {
  bindingId: string;
  label: string;
  target: ControllerTarget;
  /** 0..1 normalized control position. */
  normalized: number;
  /** Scaled parameter value for absolute bindings. */
  value: number;
}

function bind(
  id: string,
  label: string,
  type: MidiMessageType,
  number: number,
  target: ControllerTarget,
  mode: MidiBinding["mode"] = "absolute",
  min?: number,
  max?: number,
  channel?: number
): MidiBinding {
  return {
    id,
    label,
    message: { type, number, ...(channel !== undefined ? { channel } : {}) },
    mode,
    target,
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
  };
}

const trackParam = (param: "volume" | "pan" | "send" | "filterCutoff"): ControllerTarget => ({
  kind: "track",
  param,
});

/** Presets are editable starting points, not claims of vendor certification. */
export const CONTROLLER_PRESETS: ControllerPreset[] = [
  {
    id: "generic-8",
    name: "Generic 8-knob / 8-pad",
    vendor: "Generic",
    description:
      "CC 70–77 for volume, pan, send and filter on the selected track, CC 74/75 for master, notes 36–43 for slices 1–8 and notes 90–92 for transport.",
    match: [],
    bindings: [
      bind("gen-vol", "Track volume", "cc", 70, trackParam("volume"), "absolute", 0, 1.4),
      bind("gen-pan", "Track pan", "cc", 71, trackParam("pan"), "absolute", -1, 1),
      bind("gen-send", "FX send", "cc", 72, trackParam("send"), "absolute", 0, 1),
      bind("gen-cutoff", "Filter cutoff", "cc", 73, trackParam("filterCutoff"), "absolute", 40, 18000),
      bind("gen-master", "Master volume", "cc", 74, { kind: "master", param: "volume" }, "absolute", 0, 1.4),
      bind("gen-pan2", "Track pan fine", "cc", 75, trackParam("pan"), "absolute", -1, 1),
      ...Array.from({ length: 8 }, (_, i) =>
        bind(`gen-pad-${i + 1}`, `Slice ${i + 1}`, "note", 36 + i, { kind: "slice", index: i }, "trigger", 0, 1)
      ),
      bind("gen-play", "Play / pause", "note", 90, { kind: "transport", action: "play" }, "trigger", 0, 1),
      bind("gen-stop", "Stop", "note", 91, { kind: "transport", action: "stop" }, "trigger", 0, 1),
      bind("gen-record", "Record keys", "note", 92, { kind: "transport", action: "record" }, "trigger", 0, 1),
    ],
  },
  {
    id: "novation-launchkey",
    name: "Novation Launchkey",
    vendor: "Novation",
    description:
      "Launchkey mk3 knobs CC 21–28 (track volume/pan/send/filter), pads 36–43 for slices and transport CC 112–115.",
    match: ["launchkey", "novation"],
    bindings: [
      bind("lk-vol", "Track volume", "cc", 21, trackParam("volume"), "absolute", 0, 1.4),
      bind("lk-pan", "Track pan", "cc", 22, trackParam("pan"), "absolute", -1, 1),
      bind("lk-send", "FX send", "cc", 23, trackParam("send"), "absolute", 0, 1),
      bind("lk-cutoff", "Filter cutoff", "cc", 24, trackParam("filterCutoff"), "absolute", 40, 18000),
      bind("lk-master", "Master volume", "cc", 25, { kind: "master", param: "volume" }, "absolute", 0, 1.4),
      ...Array.from({ length: 8 }, (_, i) =>
        bind(`lk-pad-${i + 1}`, `Slice ${i + 1}`, "note", 36 + i, { kind: "slice", index: i }, "trigger", 0, 1)
      ),
      bind("lk-play", "Play / pause", "cc", 112, { kind: "transport", action: "play" }, "trigger", 0, 1),
      bind("lk-stop", "Stop", "cc", 113, { kind: "transport", action: "stop" }, "trigger", 0, 1),
      bind("lk-record", "Record keys", "cc", 114, { kind: "transport", action: "record" }, "trigger", 0, 1),
      bind("lk-rewind", "Rewind", "cc", 115, { kind: "transport", action: "rewind" }, "trigger", 0, 1),
    ],
  },
  {
    id: "akai-mpk-mini",
    name: "Akai MPK mini",
    vendor: "Akai",
    description:
      "MPK mini knobs CC 70–77, pads 36–43 for slices and notes 44–47 for kick/snare/hats.",
    match: ["mpk", "akai"],
    bindings: [
      bind("mpk-vol", "Track volume", "cc", 70, trackParam("volume"), "absolute", 0, 1.4),
      bind("mpk-pan", "Track pan", "cc", 71, trackParam("pan"), "absolute", -1, 1),
      bind("mpk-send", "FX send", "cc", 72, trackParam("send"), "absolute", 0, 1),
      bind("mpk-cutoff", "Filter cutoff", "cc", 73, trackParam("filterCutoff"), "absolute", 40, 18000),
      ...Array.from({ length: 8 }, (_, i) =>
        bind(`mpk-pad-${i + 1}`, `Slice ${i + 1}`, "note", 36 + i, { kind: "slice", index: i }, "trigger", 0, 1)
      ),
      bind("mpk-kick", "Kick", "note", 44, { kind: "drum", lane: "kick" }, "trigger", 0, 1),
      bind("mpk-snare", "Snare", "note", 45, { kind: "drum", lane: "snare" }, "trigger", 0, 1),
      bind("mpk-hat", "Closed hat", "note", 46, { kind: "drum", lane: "hatClosed" }, "trigger", 0, 1),
    ],
  },
  {
    id: "arturia-minilab",
    name: "Arturia MiniLab",
    vendor: "Arturia",
    description:
      "MiniLab encoders CC 74/71/76/77/73/72 (cutoff/resonance/attack/decay/sustain/release style), pads 36–43 for slices.",
    match: ["minilab", "arturia"],
    bindings: [
      bind("ml-cutoff", "Filter cutoff", "cc", 74, trackParam("filterCutoff"), "absolute", 40, 18000),
      bind("ml-vol", "Track volume", "cc", 71, trackParam("volume"), "absolute", 0, 1.4),
      bind("ml-pan", "Track pan", "cc", 76, trackParam("pan"), "absolute", -1, 1),
      bind("ml-send", "FX send", "cc", 77, trackParam("send"), "absolute", 0, 1),
      bind("ml-master", "Master volume", "cc", 73, { kind: "master", param: "volume" }, "absolute", 0, 1.4),
      ...Array.from({ length: 8 }, (_, i) =>
        bind(`ml-pad-${i + 1}`, `Slice ${i + 1}`, "note", 36 + i, { kind: "slice", index: i }, "trigger", 0, 1)
      ),
    ],
  },
  {
    id: "korg-nanokontrol2",
    name: "Korg nanoKONTROL2",
    vendor: "Korg",
    description:
      "Faders CC 0–7 control tracks 1–8 volume, knobs CC 16–23 control pan, transport CC 41–45.",
    match: ["nanokontrol", "korg"],
    bindings: [
      ...Array.from({ length: 8 }, (_, i) =>
        bind(
          `nk-fader-${i + 1}`,
          `Track ${i + 1} volume`,
          "cc",
          i,
          { kind: "trackIndex", index: i, param: "volume" },
          "absolute",
          0,
          1.4
        )
      ),
      ...Array.from({ length: 8 }, (_, i) =>
        bind(
          `nk-knob-${i + 1}`,
          `Track ${i + 1} pan`,
          "cc",
          16 + i,
          { kind: "trackIndex", index: i, param: "pan" },
          "absolute",
          -1,
          1
        )
      ),
      bind("nk-play", "Play / pause", "cc", 41, { kind: "transport", action: "play" }, "trigger", 0, 1),
      bind("nk-stop", "Stop", "cc", 42, { kind: "transport", action: "stop" }, "trigger", 0, 1),
      bind("nk-rewind", "Rewind", "cc", 43, { kind: "transport", action: "rewind" }, "trigger", 0, 1),
      bind("nk-record", "Record keys", "cc", 44, { kind: "transport", action: "record" }, "trigger", 0, 1),
    ],
  },
];

export function getControllerPreset(id: string): ControllerPreset {
  return CONTROLLER_PRESETS.find((preset) => preset.id === id) || CONTROLLER_PRESETS[0];
}

export function matchControllerPreset(deviceName: string): ControllerPreset | null {
  const name = (deviceName || "").toLowerCase();
  if (!name) return null;
  for (const preset of CONTROLLER_PRESETS) {
    if (preset.match.some((token) => token && name.includes(token))) return preset;
  }
  return null;
}

/** Parses a Web MIDI `data` byte sequence into a CC/note event. */
export function parseMidiMessage(data: Uint8Array | number[]): ParsedMidiEvent | null {
  const bytes = data instanceof Uint8Array ? data : Uint8Array.from(data);
  if (bytes.length < 2) return null;
  const status = bytes[0];
  if (status >= 0xf0) return null;
  const command = status & 0xf0;
  const channel = status & 0x0f;
  const number = bytes[1] & 0x7f;
  const value = bytes.length >= 3 ? bytes[2] & 0x7f : 0;
  if (command === 0xb0) return { type: "cc", number, channel, value, status };
  if (command === 0x90) return { type: "note", number, channel, value, status };
  if (command === 0x80) return { type: "note", number, channel, value: 0, status };
  return null;
}

export function findBinding(bindings: MidiBinding[], event: ParsedMidiEvent): MidiBinding | null {
  // Note-offs only release trigger-style bindings; an absolute note binding
  // should not snap to velocity 0 on release.
  return (
    bindings.find((binding) => {
      if (binding.message.type !== event.type) return false;
      if (binding.message.number !== event.number) return false;
      if (binding.message.channel !== undefined && binding.message.channel !== event.channel) return false;
      if (binding.mode !== "absolute" && event.type === "note" && event.value === 0) return false;
      return true;
    }) || null
  );
}

export function scaleBindingValue(binding: MidiBinding, rawValue: number): number {
  const normalized = Math.max(0, Math.min(1, rawValue / 127));
  const min = binding.min ?? 0;
  const max = binding.max ?? 1;
  const target = binding.target;
  if (target.kind === "track" && target.param === "filterCutoff") {
    // Exponential cutoff mapping feels musical across the whole travel.
    const lo = Math.max(20, min);
    const hi = Math.max(lo + 1, max);
    return lo * Math.pow(hi / lo, normalized);
  }
  if (target.kind === "master" && target.param === "dim") {
    return normalized >= 0.5 ? 1 : 0;
  }
  return min + (max - min) * normalized;
}

/** Resolves a raw MIDI message into a semantic action, if it is mapped. */
export function resolveMidiEvent(
  bindings: MidiBinding[],
  event: ParsedMidiEvent
): ControllerAction | null {
  const binding = findBinding(bindings, event);
  if (!binding) return null;
  if (binding.mode !== "absolute" && event.value === 0) return null;
  const normalized = Math.max(0, Math.min(1, event.value / 127));
  return {
    bindingId: binding.id,
    label: binding.label,
    target: binding.target,
    normalized,
    value: scaleBindingValue(binding, event.value),
  };
}

export interface ControllerMappingOverride {
  bindingId: string;
  message: MidiMessageSpec;
}

export interface ControllerSettings {
  presetId: string;
  deviceId: string | null;
  deviceName: string | null;
  /** Learn-mode replacements on top of the selected preset. */
  overrides: ControllerMappingOverride[];
}

export const DEFAULT_CONTROLLER_SETTINGS: ControllerSettings = {
  presetId: CONTROLLER_PRESETS[0].id,
  deviceId: null,
  deviceName: null,
  overrides: [],
};

const SETTINGS_KEY = "cratelab.controller.settings.v1";

function validMessage(message: unknown): message is MidiMessageSpec {
  if (!message || typeof message !== "object") return false;
  const raw = message as Record<string, unknown>;
  return (
    (raw.type === "cc" || raw.type === "note") &&
    Number.isInteger(Number(raw.number)) &&
    Number(raw.number) >= 0 &&
    Number(raw.number) <= 127
  );
}

export function sanitizeControllerSettings(input: unknown): ControllerSettings {
  if (!input || typeof input !== "object") return { ...DEFAULT_CONTROLLER_SETTINGS, overrides: [] };
  const raw = input as Record<string, unknown>;
  const presetId =
    typeof raw.presetId === "string" && CONTROLLER_PRESETS.some((preset) => preset.id === raw.presetId)
      ? raw.presetId
      : DEFAULT_CONTROLLER_SETTINGS.presetId;
  const overrides = Array.isArray(raw.overrides)
    ? raw.overrides
        .filter(
          (entry): entry is ControllerMappingOverride =>
            Boolean(entry) &&
            typeof (entry as ControllerMappingOverride).bindingId === "string" &&
            validMessage((entry as ControllerMappingOverride).message)
        )
        .map((entry) => ({
          bindingId: entry.bindingId,
          message: {
            type: entry.message.type,
            number: Math.max(0, Math.min(127, Math.round(entry.message.number))),
            ...(entry.message.channel !== undefined
              ? { channel: Math.max(0, Math.min(15, Math.round(entry.message.channel))) }
              : {}),
          },
        }))
    : [];
  return {
    presetId,
    deviceId: typeof raw.deviceId === "string" ? raw.deviceId : null,
    deviceName: typeof raw.deviceName === "string" ? raw.deviceName : null,
    overrides,
  };
}

export function loadControllerSettings(): ControllerSettings {
  try {
    if (typeof localStorage === "undefined") return { ...DEFAULT_CONTROLLER_SETTINGS, overrides: [] };
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_CONTROLLER_SETTINGS, overrides: [] };
    return sanitizeControllerSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_CONTROLLER_SETTINGS, overrides: [] };
  }
}

export function saveControllerSettings(settings: ControllerSettings): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(sanitizeControllerSettings(settings)));
  } catch {}
}

/** Applies learned overrides to a preset, preserving labels/modes/targets. */
export function bindingsForPreset(
  preset: ControllerPreset,
  overrides: ControllerMappingOverride[]
): MidiBinding[] {
  const byId = new Map(overrides.map((override) => [override.bindingId, override.message]));
  return preset.bindings.map((binding) => {
    const message = byId.get(binding.id);
    return message ? { ...binding, message } : binding;
  });
}

export function learnBinding(
  settings: ControllerSettings,
  bindingId: string,
  message: MidiMessageSpec
): ControllerSettings {
  const clean = sanitizeControllerSettings(settings);
  const overrides = clean.overrides.filter((override) => override.bindingId !== bindingId);
  overrides.push({ bindingId, message });
  return { ...clean, overrides };
}

// ---------------------------------------------------------------------------
// Web MIDI service
// ---------------------------------------------------------------------------

export interface WebMidiLike {
  inputs: Map<string, { id: string; name?: string | null; onmidimessage: ((event: { data: Uint8Array }) => void) | null }>;
  onstatechange: ((event: unknown) => void) | null;
}

export function isWebMidiSupported(): boolean {
  return typeof navigator !== "undefined" && typeof (navigator as Navigator & { requestMIDIAccess?: unknown }).requestMIDIAccess === "function";
}

/**
 * Thin, real Web MIDI host. Access requires a user gesture; failures are
 * surfaced to the UI instead of pretending a controller is connected.
 */
export class MidiControllerService {
  private access: WebMidiLike | null = null;
  private listener: ((event: ParsedMidiEvent, deviceName: string) => void) | null = null;
  private deviceNames = new Map<string, string>();
  private stateListener: ((devices: Array<{ id: string; name: string }>) => void) | null = null;
  lastError: string | null = null;

  isSupported(): boolean {
    return isWebMidiSupported();
  }

  isConnected(): boolean {
    return this.access !== null;
  }

  devices(): Array<{ id: string; name: string }> {
    return Array.from(this.deviceNames.entries()).map(([id, name]) => ({ id, name }));
  }

  onDevices(callback: (devices: Array<{ id: string; name: string }>) => void): void {
    this.stateListener = callback;
  }

  async requestAccess(): Promise<Array<{ id: string; name: string }>> {
    if (!this.isSupported()) {
      this.lastError = "Web MIDI is not available in this browser (needs Chromium/Spotify).";
      throw new Error(this.lastError);
    }
    try {
      const access = (await (navigator as Navigator & {
        requestMIDIAccess: (options?: { sysex?: boolean }) => Promise<WebMidiLike>;
      }).requestMIDIAccess({ sysex: false })) as unknown as WebMidiLike;
      this.access = access;
      access.onstatechange = () => this.refreshInputs();
      this.refreshInputs();
      this.lastError = null;
      return this.devices();
    } catch (err) {
      this.lastError = `MIDI access denied: ${String((err as Error)?.message || err)}`;
      throw new Error(this.lastError);
    }
  }

  private refreshInputs(): void {
    if (!this.access) return;
    this.deviceNames.clear();
    for (const [id, input] of this.access.inputs) {
      const name = input.name || `MIDI input ${id}`;
      this.deviceNames.set(id, name);
      input.onmidimessage = (event: { data: Uint8Array }) => {
        const parsed = parseMidiMessage(event.data);
        if (parsed) this.listener?.(parsed, name);
      };
    }
    this.stateListener?.(this.devices());
  }

  onMessage(callback: (event: ParsedMidiEvent, deviceName: string) => void): void {
    this.listener = callback;
  }

  close(): void {
    if (this.access) {
      for (const input of this.access.inputs.values()) input.onmidimessage = null;
      this.access.onstatechange = null;
    }
    this.access = null;
    this.deviceNames.clear();
    this.stateListener?.([]);
  }
}

export const midiControllerService = new MidiControllerService();
