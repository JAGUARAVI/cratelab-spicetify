/**
 * MIDI CC mapping model, controller presets and value curves.
 *
 * Mappings are plain data so they can be persisted, exported with a project or
 * shared by the agent bridge. A mapping says which CC (optionally on which
 * channel) drives which CrateLab parameter; "learn" simply creates one from the
 * next incoming CC.
 */

import { controllerName } from "./messages";

export type MidiCurve = "linear" | "exp" | "log";

export type MidiTargetKind =
  | "macro"
  | "instrumentParam"
  | "trackParam"
  | "transport";

export type MidiTrackParam =
  | "volume"
  | "pan"
  | "filterCutoff"
  | "send"
  | "fxSendLevel";

export type MidiTransportAction =
  | "play"
  | "stop"
  | "record"
  | "tapTempo"
  | "loop";

export type MidiControlTarget =
  | { kind: "macro"; macroId: string }
  | {
      kind: "instrumentParam";
      param: string;
      /** Raw parameter range used for the mapped value. */
      min: number;
      max: number;
    }
  | { kind: "trackParam"; param: MidiTrackParam; min?: number; max?: number }
  | { kind: "transport"; action: MidiTransportAction };

export interface MidiCcMapping {
  id: string;
  /** Controller number 0..127. */
  cc: number;
  /** 0-based channel, or null to respond on any channel. */
  channel: number | null;
  target: MidiControlTarget;
  /** Raw output range (apps with their own normalised range use min/max 0..1). */
  min: number;
  max: number;
  curve: MidiCurve;
  /** Human label, shown in the mapping table and on the learned row. */
  label: string;
}

export interface ControllerPreset {
  id: string;
  name: string;
  vendor: string;
  description: string;
  /** Source for the CC numbers, for provenance/debugging. */
  source: string;
  mappings: MidiCcMapping[];
  mpe?: {
    enabled: boolean;
    zone: "lower" | "upper";
    memberCount: number;
    bendRangeSemitones: number;
    timbreController: number;
  };
}

export function applyMidiCurve(value: number, curve: MidiCurve): number {
  const v = Math.max(0, Math.min(1, value));
  if (curve === "exp") return v * v;
  if (curve === "log") return Math.sqrt(v);
  return v;
}

/** Maps a normalised 0..1 CC value into the target's raw range. */
export function scaleMidiValue(mapping: MidiCcMapping, normalized: number): number {
  const shaped = applyMidiCurve(normalized, mapping.curve);
  return mapping.min + (mapping.max - mapping.min) * shaped;
}

export function mappingMatches(
  mapping: MidiCcMapping,
  channel: number,
  cc: number
): boolean {
  if (mapping.cc !== cc) return false;
  return mapping.channel === null || mapping.channel === channel;
}

export function findMidiMapping(
  mappings: MidiCcMapping[],
  channel: number,
  cc: number
): MidiCcMapping | null {
  return mappings.find((mapping) => mappingMatches(mapping, channel, cc)) || null;
}

export function describeMidiTarget(target: MidiControlTarget): string {
  if (target.kind === "macro") return `Macro · ${target.macroId}`;
  if (target.kind === "instrumentParam") return `Instrument · ${target.param}`;
  if (target.kind === "trackParam") return `Track · ${target.param}`;
  return `Transport · ${target.action}`;
}

export function midiMappingLabel(mapping: MidiCcMapping): string {
  return `${controllerName(mapping.cc)} → ${describeMidiTarget(mapping.target)}`;
}

function mapping(
  id: string,
  cc: number,
  target: MidiControlTarget,
  overrides: Partial<Omit<MidiCcMapping, "id" | "cc" | "target">> = {}
): MidiCcMapping {
  return {
    id,
    cc,
    channel: overrides.channel ?? null,
    target,
    min: overrides.min ?? targetMin(target),
    max: overrides.max ?? targetMax(target),
    curve: overrides.curve ?? "linear",
    label: overrides.label || midiMappingLabel({ id, cc, channel: null, target, min: 0, max: 1, curve: "linear", label: "" }),
  };
}

function targetMin(target: MidiControlTarget): number {
  if (target.kind === "instrumentParam") return target.min;
  if (target.kind === "trackParam") {
    if (target.param === "pan") return -1;
    if (target.param === "filterCutoff") return 120;
    return 0;
  }
  return 0;
}

function targetMax(target: MidiControlTarget): number {
  if (target.kind === "instrumentParam") return target.max;
  if (target.kind === "trackParam") {
    if (target.param === "pan") return 1;
    if (target.param === "filterCutoff") return 12000;
    if (target.param === "volume") return 1.5;
    return 1;
  }
  return 1;
}

const GENERIC_MAPPINGS: MidiCcMapping[] = [
  mapping("generic-mod", 1, { kind: "macro", macroId: "tone" }, {
    label: "Mod Wheel → Macro Tone",
  }),
  mapping("generic-volume", 7, { kind: "trackParam", param: "volume" }, {
    label: "Channel Volume → Track Volume",
  }),
  mapping("generic-pan", 10, { kind: "trackParam", param: "pan" }, {
    label: "Pan → Track Pan",
  }),
  mapping("generic-expression", 11, { kind: "instrumentParam", param: "level", min: 0, max: 1.4 }, {
    label: "Expression → Instrument Level",
  }),
  mapping("generic-cutoff", 74, { kind: "instrumentParam", param: "filterCutoff", min: 200, max: 14000 }, {
    label: "Cutoff → Instrument Filter",
    curve: "exp",
  }),
  mapping("generic-resonance", 71, { kind: "instrumentParam", param: "filterRes", min: 0.2, max: 14 }, {
    label: "Resonance → Instrument Q",
  }),
  mapping("generic-reverb", 91, { kind: "trackParam", param: "send" }, {
    label: "Reverb Send → FX Send",
  }),
];

export const CONTROLLER_PRESETS: ControllerPreset[] = [
  {
    id: "generic",
    name: "Generic MIDI Controller",
    vendor: "CrateLab",
    description:
      "Standard channel CCs: mod wheel controls the Tone macro, fader 7 the track level, expression, cutoff and resonance shape the instrument. Start here, then use Learn for device-specific knobs.",
    source: "MIDI 1.0 recommended practice (CC 1/7/10/11/71/74/91)",
    mappings: GENERIC_MAPPINGS,
  },
  {
    id: "generic-mpe",
    name: "Generic MPE Controller",
    vendor: "CrateLab",
    description:
      "Lower-zone MPE with 48-semitone per-note bend and channel pressure. Notes on member channels 2–16 become independent expressions; use with Seaboard/Linnstrument-style controllers.",
    source: "MPE specification (MIDI-CI / MPE 1.0): lower zone master ch 1, members 2–16",
    mappings: GENERIC_MAPPINGS.filter((item) => item.cc !== 74 && item.cc !== 71),
    mpe: {
      enabled: true,
      zone: "lower",
      memberCount: 15,
      bendRangeSemitones: 48,
      timbreController: 74,
    },
  },
  {
    id: "novation-launchkey",
    name: "Novation Launchkey 25/37 (MK3/MK4)",
    vendor: "Novation",
    description:
      "Eight rotary controls on CC 21–28, mod wheel CC 1 and master fader CC 7 in Basic Mapping mode. Encoders map to tone, cutoff, resonance, attack, release, expression, send and pan.",
    source: "Launchkey 25 User Guide MIDI table (rotary 1–8 = CC 21–28)",
    mappings: [
      mapping("lk-mod", 1, { kind: "macro", macroId: "tone" }, { label: "Mod Wheel → Macro Tone" }),
      mapping("lk-master", 7, { kind: "trackParam", param: "volume" }, {
        label: "Master Slider → Track Volume",
      }),
      mapping("lk-knob1", 21, { kind: "macro", macroId: "tone" }, { label: "Knob 1 → Macro Tone" }),
      mapping("lk-knob2", 22, { kind: "instrumentParam", param: "filterCutoff", min: 200, max: 16000 }, {
        label: "Knob 2 → Cutoff",
        curve: "exp",
      }),
      mapping("lk-knob3", 23, { kind: "instrumentParam", param: "filterRes", min: 0.2, max: 14 }, {
        label: "Knob 3 → Resonance",
      }),
      mapping("lk-knob4", 24, { kind: "instrumentParam", param: "ampAttack", min: 0.002, max: 2 }, {
        label: "Knob 4 → Attack",
        curve: "exp",
      }),
      mapping("lk-knob5", 25, { kind: "instrumentParam", param: "ampRelease", min: 0.05, max: 4 }, {
        label: "Knob 5 → Release",
        curve: "exp",
      }),
      mapping("lk-knob6", 26, { kind: "instrumentParam", param: "level", min: 0, max: 1.4 }, {
        label: "Knob 6 → Instrument Level",
      }),
      mapping("lk-knob7", 27, { kind: "trackParam", param: "send" }, {
        label: "Knob 7 → FX Send",
      }),
      mapping("lk-knob8", 28, { kind: "trackParam", param: "pan" }, {
        label: "Knob 8 → Track Pan",
      }),
    ],
  },
  {
    id: "akai-mpk-mini-mk3",
    name: "Akai MPK mini mk3",
    vendor: "Akai Professional",
    description:
      "Factory program 1: eight knobs on CC 70–77 and the joystick's vertical axis on CC 1. Knobs map to tone, cutoff, resonance, attack, release, level, send and pan.",
    source: "MPK mini mk3 Program 1 (K1–K8 = CC 70–77, mod = CC 1)",
    mappings: [
      mapping("mpk-mod", 1, { kind: "macro", macroId: "tone" }, { label: "Joystick Y → Macro Tone" }),
      mapping("mpk-k1", 70, { kind: "macro", macroId: "tone" }, { label: "K1 → Macro Tone" }),
      mapping("mpk-k2", 71, { kind: "instrumentParam", param: "filterCutoff", min: 200, max: 16000 }, {
        label: "K2 → Cutoff",
        curve: "exp",
      }),
      mapping("mpk-k3", 72, { kind: "instrumentParam", param: "filterRes", min: 0.2, max: 14 }, {
        label: "K3 → Resonance",
      }),
      mapping("mpk-k4", 73, { kind: "instrumentParam", param: "ampAttack", min: 0.002, max: 2 }, {
        label: "K4 → Attack",
        curve: "exp",
      }),
      mapping("mpk-k5", 74, { kind: "instrumentParam", param: "ampRelease", min: 0.05, max: 4 }, {
        label: "K5 → Release",
        curve: "exp",
      }),
      mapping("mpk-k6", 75, { kind: "instrumentParam", param: "level", min: 0, max: 1.4 }, {
        label: "K6 → Instrument Level",
      }),
      mapping("mpk-k7", 76, { kind: "trackParam", param: "send" }, { label: "K7 → FX Send" }),
      mapping("mpk-k8", 77, { kind: "trackParam", param: "pan" }, { label: "K8 → Track Pan" }),
    ],
  },
  {
    id: "korg-nanokontrol2",
    name: "Korg nanoKONTROL2",
    vendor: "Korg",
    description:
      "Factory CC scene: faders CC 0–7, knobs CC 16–23, transport CC 41–46. Fader 1 sets the selected track's level, fader 2 its pan; knobs shape the instrument.",
    source: "nanoKONTROL2 MIDI implementation / factory scene (CC mode)",
    mappings: [
      mapping("nk-fader1", 0, { kind: "trackParam", param: "volume" }, {
        label: "Fader 1 → Track Volume",
      }),
      mapping("nk-fader2", 1, { kind: "trackParam", param: "pan" }, {
        label: "Fader 2 → Track Pan",
      }),
      mapping("nk-knob1", 16, { kind: "macro", macroId: "tone" }, { label: "Knob 1 → Macro Tone" }),
      mapping("nk-knob2", 17, { kind: "instrumentParam", param: "filterCutoff", min: 200, max: 16000 }, {
        label: "Knob 2 → Cutoff",
        curve: "exp",
      }),
      mapping("nk-knob3", 18, { kind: "instrumentParam", param: "filterRes", min: 0.2, max: 14 }, {
        label: "Knob 3 → Resonance",
      }),
      mapping("nk-knob4", 19, { kind: "instrumentParam", param: "ampAttack", min: 0.002, max: 2 }, {
        label: "Knob 4 → Attack",
        curve: "exp",
      }),
      mapping("nk-knob5", 20, { kind: "instrumentParam", param: "ampRelease", min: 0.05, max: 4 }, {
        label: "Knob 5 → Release",
        curve: "exp",
      }),
      mapping("nk-knob6", 21, { kind: "trackParam", param: "send" }, { label: "Knob 6 → FX Send" }),
      mapping("nk-play", 41, { kind: "transport", action: "play" }, { label: "Play" }),
      mapping("nk-stop", 42, { kind: "transport", action: "stop" }, { label: "Stop" }),
      mapping("nk-record", 45, { kind: "transport", action: "record" }, { label: "Record" }),
      mapping("nk-cycle", 46, { kind: "transport", action: "loop" }, { label: "Cycle → Loop" }),
    ],
  },
];

export function getControllerPreset(id: string): ControllerPreset | null {
  return CONTROLLER_PRESETS.find((preset) => preset.id === id) || null;
}

export function defaultControllerPreset(): ControllerPreset {
  return CONTROLLER_PRESETS[0];
}

/**
 * Validates/sanitises a persisted mapping. Returns null for anything that could
 * not have been produced by the mapper (bad CC, target, range).
 */
export function sanitizeMidiMapping(raw: unknown): MidiCcMapping | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as Record<string, unknown>;
  const cc = Number(input.cc);
  if (!Number.isFinite(cc) || cc < 0 || cc > 127) return null;
  const targetRaw = input.target as Record<string, unknown> | undefined;
  if (!targetRaw || typeof targetRaw !== "object") return null;
  const kind = targetRaw.kind;
  let target: MidiControlTarget | null = null;
  if (kind === "macro" && typeof targetRaw.macroId === "string" && targetRaw.macroId) {
    target = { kind: "macro", macroId: targetRaw.macroId };
  } else if (
    kind === "instrumentParam" &&
    typeof targetRaw.param === "string" &&
    targetRaw.param &&
    Number.isFinite(Number(targetRaw.min)) &&
    Number.isFinite(Number(targetRaw.max))
  ) {
    target = {
      kind: "instrumentParam",
      param: targetRaw.param,
      min: Number(targetRaw.min),
      max: Number(targetRaw.max),
    };
  } else if (
    kind === "trackParam" &&
    ["volume", "pan", "filterCutoff", "send", "fxSendLevel"].includes(String(targetRaw.param))
  ) {
    target = {
      kind: "trackParam",
      param: targetRaw.param as MidiTrackParam,
      ...(Number.isFinite(Number(targetRaw.min)) ? { min: Number(targetRaw.min) } : {}),
      ...(Number.isFinite(Number(targetRaw.max)) ? { max: Number(targetRaw.max) } : {}),
    };
  } else if (
    kind === "transport" &&
    ["play", "stop", "record", "tapTempo", "loop"].includes(String(targetRaw.action))
  ) {
    target = { kind: "transport", action: targetRaw.action as MidiTransportAction };
  }
  if (!target) return null;
  const min = Number(input.min);
  const max = Number(input.max);
  const channelRaw = input.channel;
  const channel =
    channelRaw === null || channelRaw === undefined
      ? null
      : Math.max(0, Math.min(15, Math.round(Number(channelRaw))));
  return {
    id: typeof input.id === "string" && input.id ? input.id : `cc-${cc}-${Date.now().toString(36)}`,
    cc: Math.round(cc),
    channel,
    target,
    min: Number.isFinite(min) ? min : targetMin(target),
    max: Number.isFinite(max) ? max : targetMax(target),
    curve: input.curve === "exp" || input.curve === "log" ? input.curve : "linear",
    label:
      typeof input.label === "string" && input.label
        ? input.label.slice(0, 120)
        : describeMidiTarget(target),
  };
}

/** Mapping source helper exposed for tests and the MIDI panel. */
export function controllerPresetMappings(id: string): MidiCcMapping[] {
  const preset = getControllerPreset(id) || defaultControllerPreset();
  return preset.mappings.map((item) => ({
    ...item,
    target: { ...item.target },
  }));
}
