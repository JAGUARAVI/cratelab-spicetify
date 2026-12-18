/**
 * Persistent MIDI mapping state (CC assignments, MPE zone, clock sync and note
 * snap). Stored in localStorage by default; tests and the agent bridge inject a
 * plain storage object. Mutations are validated and emitted to subscribers.
 */

import {
  CONTROLLER_PRESETS,
  controllerPresetMappings,
  defaultControllerPreset,
  getControllerPreset,
  sanitizeMidiMapping,
  type MidiCcMapping,
  type MidiControlTarget,
} from "./controllers";
import { DEFAULT_CLOCK_CONFIG, type MidiClockConfig } from "./clock";
import { DEFAULT_MPE_CONFIG, type MpeConfig } from "./mpe";
import {
  DEFAULT_AUTOTUNE_MIDI_SETTINGS,
  sanitizeAutotuneMidiSettings,
  type AutotuneMidiSnapSettings,
} from "../autotune/midi";

export const MIDI_MAPPING_STORAGE_KEY = "cratelab_midi_mappings_v1";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

export interface MidiLearnTarget {
  target: MidiControlTarget;
  /** Restrict learning to one channel, or null for the next CC on any channel. */
  channel: number | null;
  label: string;
}

export interface MidiMappingState {
  version: 1;
  presetId: string;
  mappings: MidiCcMapping[];
  mpe: MpeConfig;
  clock: MidiClockConfig;
  /** Snap incoming notes to the active Auto-Tune key/scale (MIDI A3 contract). */
  snapNotes: boolean;
  /** Key/scale/strength used when snapNotes is enabled. */
  snapSettings: AutotuneMidiSnapSettings;
}

function defaultState(): MidiMappingState {
  const preset = defaultControllerPreset();
  return {
    version: 1,
    presetId: preset.id,
    mappings: controllerPresetMappings(preset.id),
    mpe: { ...DEFAULT_MPE_CONFIG, ...(preset.mpe || {}) },
    clock: { ...DEFAULT_CLOCK_CONFIG },
    snapNotes: false,
    snapSettings: { ...DEFAULT_AUTOTUNE_MIDI_SETTINGS },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeState(raw: unknown): MidiMappingState {
  const fallback = defaultState();
  if (!isRecord(raw)) return fallback;
  const presetId =
    typeof raw.presetId === "string" && getControllerPreset(raw.presetId)
      ? raw.presetId
      : fallback.presetId;
  const mappings = Array.isArray(raw.mappings)
    ? raw.mappings
        .map(sanitizeMidiMapping)
        .filter((mapping): mapping is MidiCcMapping => Boolean(mapping))
    : controllerPresetMappings(presetId);
  const mpeRaw = isRecord(raw.mpe) ? raw.mpe : {};
  const mpe: MpeConfig = {
    enabled: mpeRaw.enabled === true,
    zone: mpeRaw.zone === "upper" ? "upper" : "lower",
    memberCount: Number.isFinite(Number(mpeRaw.memberCount))
      ? Math.max(0, Math.min(15, Math.round(Number(mpeRaw.memberCount))))
      : DEFAULT_MPE_CONFIG.memberCount,
    bendRangeSemitones: Number.isFinite(Number(mpeRaw.bendRangeSemitones))
      ? Math.max(1, Math.min(96, Number(mpeRaw.bendRangeSemitones)))
      : DEFAULT_MPE_CONFIG.bendRangeSemitones,
    timbreController: Number.isFinite(Number(mpeRaw.timbreController))
      ? Math.max(0, Math.min(127, Math.round(Number(mpeRaw.timbreController))))
      : DEFAULT_MPE_CONFIG.timbreController,
  };
  const clockRaw = isRecord(raw.clock) ? raw.clock : {};
  const clock: MidiClockConfig = {
    followBpm: clockRaw.followBpm !== false,
    followTransport: clockRaw.followTransport !== false,
    minBpm: Number.isFinite(Number(clockRaw.minBpm))
      ? Math.max(20, Math.min(300, Number(clockRaw.minBpm)))
      : DEFAULT_CLOCK_CONFIG.minBpm,
    maxBpm: Number.isFinite(Number(clockRaw.maxBpm))
      ? Math.max(20, Math.min(400, Number(clockRaw.maxBpm)))
      : DEFAULT_CLOCK_CONFIG.maxBpm,
    window: Number.isFinite(Number(clockRaw.window))
      ? Math.max(6, Math.min(192, Math.round(Number(clockRaw.window))))
      : DEFAULT_CLOCK_CONFIG.window,
  };
  return {
    version: 1,
    presetId,
    mappings,
    mpe,
    clock,
    snapNotes: raw.snapNotes === true,
    snapSettings: sanitizeAutotuneMidiSettings(
      isRecord(raw.snapSettings) ? (raw.snapSettings as never) : null
    ),
  };
}

export class MidiMappingStore {
  private state: MidiMappingState;
  private listeners = new Set<() => void>();
  private storage: StorageLike | null;
  private revision = 0;
  private learn: MidiLearnTarget | null = null;

  constructor(storage?: StorageLike | null, key = MIDI_MAPPING_STORAGE_KEY) {
    this.key = key;
    this.storage =
      storage === undefined
        ? typeof localStorage !== "undefined"
          ? localStorage
          : null
        : storage;
    this.state = this.read();
  }

  readonly key: string;

  private read(): MidiMappingState {
    if (!this.storage) return defaultState();
    try {
      const text = this.storage.getItem(this.key);
      if (!text) return defaultState();
      return sanitizeState(JSON.parse(text));
    } catch {
      return defaultState();
    }
  }

  private persist(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(this.key, JSON.stringify(this.state));
    } catch {
      // Quota/denied storage must not break the MIDI callback.
    }
  }

  private commit(next: MidiMappingState): void {
    this.state = next;
    this.revision++;
    this.persist();
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // UI listeners are isolated from the audio/MIDI path.
      }
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getRevision(): number {
    return this.revision;
  }

  snapshot(): MidiMappingState {
    return {
      version: 1,
      presetId: this.state.presetId,
      mappings: this.state.mappings.map((mapping) => ({
        ...mapping,
        target: { ...mapping.target },
      })),
      mpe: { ...this.state.mpe },
      clock: { ...this.state.clock },
      snapNotes: this.state.snapNotes,
      snapSettings: { ...this.state.snapSettings },
    };
  }

  getLearnTarget(): MidiLearnTarget | null {
    return this.learn ? { ...this.learn, target: { ...this.learn.target } } : null;
  }

  applyPreset(presetId: string): MidiMappingState {
    const preset = getControllerPreset(presetId) || defaultControllerPreset();
    const next: MidiMappingState = {
      ...this.state,
      presetId: preset.id,
      mappings: controllerPresetMappings(preset.id),
      mpe: preset.mpe
        ? { ...DEFAULT_MPE_CONFIG, ...preset.mpe }
        : { ...DEFAULT_MPE_CONFIG, enabled: false },
    };
    this.learn = null;
    this.commit(next);
    return this.snapshot();
  }

  setMappings(mappings: MidiCcMapping[]): MidiMappingState {
    const clean = mappings
      .map(sanitizeMidiMapping)
      .filter((mapping): mapping is MidiCcMapping => Boolean(mapping));
    this.commit({ ...this.state, mappings: clean });
    return this.snapshot();
  }

  upsertMapping(mapping: MidiCcMapping): MidiMappingState {
    const clean = sanitizeMidiMapping(mapping);
    if (!clean) return this.snapshot();
    const existing = this.state.mappings.findIndex(
      (candidate) =>
        candidate.cc === clean.cc &&
        candidate.channel === clean.channel
    );
    const next = [...this.state.mappings];
    if (existing >= 0) next[existing] = clean;
    else next.push(clean);
    this.commit({ ...this.state, mappings: next });
    return this.snapshot();
  }

  removeMapping(id: string): MidiMappingState {
    this.commit({
      ...this.state,
      mappings: this.state.mappings.filter((mapping) => mapping.id !== id),
    });
    return this.snapshot();
  }

  getMapping(channel: number, cc: number): MidiCcMapping | null {
    const candidates = this.state.mappings.filter(
      (mapping) =>
        mapping.cc === cc &&
        (mapping.channel === null || mapping.channel === channel)
    );
    // Channel-specific assignments win over "any channel" assignments.
    return (
      candidates.find((mapping) => mapping.channel === channel) ||
      candidates.find((mapping) => mapping.channel === null) ||
      null
    );
  }

  beginLearn(target: MidiControlTarget, channel: number | null = null, label = ""): void {
    this.learn = { target, channel, label };
    this.revision++;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {}
    }
  }

  cancelLearn(): void {
    if (!this.learn) return;
    this.learn = null;
    this.revision++;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {}
    }
  }

  /**
   * Creates a mapping from a received CC. Returns null when learning is not
   * active (so the caller can fall through to an existing assignment).
   */
  completeLearn(channel: number, cc: number): MidiCcMapping | null {
    const learn = this.learn;
    if (!learn) return null;
    const preset = CONTROLLER_PRESETS.find((item) => item.id === this.state.presetId);
    const mapping: MidiCcMapping = {
      id: `learn-${cc}-${channel}-${Date.now().toString(36)}`,
      cc,
      channel: learn.channel ?? channel,
      target: { ...learn.target },
      min: mappingRange(learn.target).min,
      max: mappingRange(learn.target).max,
      curve: "linear",
      label: learn.label || `Learned · CC ${cc} · ch ${channel + 1}`,
    };
    this.learn = null;
    this.commit({
      ...this.state,
      presetId: preset ? preset.id : this.state.presetId,
      mappings: [
        ...this.state.mappings.filter(
          (existing) =>
            !(existing.cc === mapping.cc && existing.channel === mapping.channel)
        ),
        mapping,
      ],
    });
    return mapping;
  }

  setMpe(mpe: Partial<MpeConfig>): MidiMappingState {
    this.commit({ ...this.state, mpe: { ...this.state.mpe, ...mpe } });
    return this.snapshot();
  }

  setClock(clock: Partial<MidiClockConfig>): MidiMappingState {
    this.commit({ ...this.state, clock: { ...this.state.clock, ...clock } });
    return this.snapshot();
  }

  setSnapNotes(snapNotes: boolean): MidiMappingState {
    this.commit({ ...this.state, snapNotes: Boolean(snapNotes) });
    return this.snapshot();
  }

  setSnapSettings(settings: Partial<AutotuneMidiSnapSettings>): MidiMappingState {
    this.commit({
      ...this.state,
      snapSettings: sanitizeAutotuneMidiSettings({
        ...this.state.snapSettings,
        ...settings,
      } as never),
    });
    return this.snapshot();
  }
}

function mappingRange(target: MidiControlTarget): { min: number; max: number } {
  if (target.kind === "instrumentParam") return { min: target.min, max: target.max };
  if (target.kind === "trackParam") {
    const min = target.min ?? (target.param === "pan" ? -1 : target.param === "filterCutoff" ? 120 : 0);
    const max =
      target.max ??
      (target.param === "pan" ? 1 : target.param === "filterCutoff" ? 12000 : target.param === "volume" ? 1.5 : 1);
    return { min, max };
  }
  return { min: 0, max: 1 };
}

/** Process-wide mapping store used by the app; tests construct their own. */
export const midiMappingStore = new MidiMappingStore();
