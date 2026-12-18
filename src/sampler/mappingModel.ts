/**
 * Multisample mapping, drum layering and pad-performance model.
 *
 * Pure data + selection logic shared by:
 *   - the live arrangement scheduler (`DawTransport`),
 *   - the offline bounce (`bounceArrangementToWav`),
 *   - stem rendering (`MixerEngine`),
 *   - live pad performance in the UI.
 *
 * Keeping selection deterministic here means live playback, bounces and stems
 * pick the same velocity layer and round-robin variant for every hit.
 */

import type {
  GranularMode,
  GranularWindow,
  SamplerAmpEnvelope,
  SamplerFilterSettings,
  SamplerGranularSettings,
  SamplerLfoSettings,
  SamplerLoopSettings,
  SamplerMapping,
  SamplerPad,
  SamplerStartModulation,
  SamplerZone,
  Slice,
  TriggerMode,
} from "../types";

let idCounter = 0;

function makeId(prefix: string): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

export const DEFAULT_ZONE_KEY_MIN = 0;
export const DEFAULT_ZONE_KEY_MAX = 127;
export const MAX_PAD_COUNT = 128;

function num(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function midi(value: unknown, fallback: number): number {
  return Math.round(clamp(num(value, fallback), 0, 127));
}

export const DEFAULT_LOOP_SETTINGS: SamplerLoopSettings = {
  enabled: false,
  crossfadeSec: 0,
  crossfadeCurve: "equal-power",
};

export const DEFAULT_FILTER_SETTINGS: SamplerFilterSettings = {
  enabled: false,
  type: "lowpass",
  cutoffHz: 16000,
  resonance: 0.7,
  keyTrack: 0,
  velocityAmount: 0,
  envAmount: 0,
  attackSec: 0.002,
  decaySec: 0.15,
  sustain: 1,
  releaseSec: 0.08,
};

export const DEFAULT_LFO_SETTINGS: SamplerLfoSettings = {
  enabled: false,
  wave: "sine",
  rateHz: 4,
  depth: 0.25,
  target: "filterCutoff",
  retrigger: true,
};

export const DEFAULT_START_MODULATION: SamplerStartModulation = {
  startVelSec: 0,
  startKeySecPerSemi: 0,
  endVelSec: 0,
  endKeySecPerSemi: 0,
};

export const DEFAULT_AMP_ENVELOPE: SamplerAmpEnvelope = {
  attackSec: 0.002,
  decaySec: 0.08,
  sustain: 1,
  releaseSec: 0.06,
};

export const DEFAULT_GRANULAR_SETTINGS: SamplerGranularSettings = {
  enabled: false,
  mode: "fixed",
  grainMs: 70,
  overlap: 2,
  position: 0.2,
  spraySec: 0.02,
  pitchSemitones: 0,
  pitchSpraySemitones: 0,
  reverse: false,
  window: "hann",
  panSpread: 0.3,
  scanSpeed: 1,
};

const FILTER_TYPES = new Set<BiquadFilterType>([
  "lowpass",
  "highpass",
  "bandpass",
  "notch",
  "peaking",
  "lowshelf",
  "highshelf",
]);

const LFO_WAVES = new Set(["sine", "triangle", "sawtooth", "square"] as const);
const LFO_TARGETS = new Set(["filterCutoff", "pitch", "amp", "pan"] as const);
const TRIGGER_MODES = new Set<TriggerMode>(["oneshot", "gate", "loop"]);
const GRANULAR_MODES = new Set<GranularMode>(["fixed", "scan", "cloud"]);
const GRANULAR_WINDOWS = new Set<GranularWindow>(["hann", "hamming", "triangle", "rect", "tukey"]);

/** Default zone used by "build mapping from slices" and pad fallbacks. */
export function createSamplerZone(overrides: Partial<SamplerZone> = {}): SamplerZone {
  return {
    id: overrides.id || makeId("zone"),
    name: overrides.name || "Zone",
    sliceIndex: overrides.sliceIndex,
    assetId: overrides.assetId,
    sourceStartSec: overrides.sourceStartSec,
    sourceEndSec: overrides.sourceEndSec,
    keyMin: midi(overrides.keyMin, DEFAULT_ZONE_KEY_MIN),
    keyMax: midi(overrides.keyMax, DEFAULT_ZONE_KEY_MAX),
    velMin: clamp(num(overrides.velMin, 0), 0, 1),
    velMax: clamp(num(overrides.velMax, 1), 0, 1),
    rootKey: midi(overrides.rootKey, 60),
    tuningSemitones: clamp(num(overrides.tuningSemitones, 0), -48, 48),
    tuningCents: clamp(num(overrides.tuningCents, 0), -100, 100),
    gain: clamp(num(overrides.gain, 1), 0, 4),
    pan: clamp(num(overrides.pan, 0), -1, 1),
    layerGroup: text(overrides.layerGroup, "main") || "main",
    roundRobinGroup: overrides.roundRobinGroup,
    roundRobinMode: overrides.roundRobinMode === "random" || overrides.roundRobinMode === "off"
      ? overrides.roundRobinMode
      : "cycle",
    roundRobinIndex: Math.round(clamp(num(overrides.roundRobinIndex, 0), 0, 999)),
    chokeGroup: Math.round(clamp(num(overrides.chokeGroup, 0), 0, 16)),
    triggerMode: overrides.triggerMode && TRIGGER_MODES.has(overrides.triggerMode)
      ? overrides.triggerMode
      : "oneshot",
    loop: sanitizeLoop(overrides.loop),
    filter: sanitizeFilter(overrides.filter),
    lfo: sanitizeLfo(overrides.lfo),
    startMod: sanitizeStartMod(overrides.startMod),
    amp: sanitizeAmp(overrides.amp),
    granular: sanitizeGranular(overrides.granular),
  };
}

export function sanitizeGranular(raw: unknown): SamplerGranularSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    enabled: bool(r.enabled, DEFAULT_GRANULAR_SETTINGS.enabled),
    mode:
      typeof r.mode === "string" && GRANULAR_MODES.has(r.mode as GranularMode)
        ? (r.mode as GranularMode)
        : DEFAULT_GRANULAR_SETTINGS.mode,
    grainMs: clamp(num(r.grainMs, DEFAULT_GRANULAR_SETTINGS.grainMs), 1, 500),
    overlap: clamp(num(r.overlap, DEFAULT_GRANULAR_SETTINGS.overlap), 1, 8),
    position: clamp(num(r.position, DEFAULT_GRANULAR_SETTINGS.position), 0, 1),
    spraySec: clamp(num(r.spraySec, DEFAULT_GRANULAR_SETTINGS.spraySec), 0, 2),
    pitchSemitones: clamp(
      num(r.pitchSemitones, DEFAULT_GRANULAR_SETTINGS.pitchSemitones),
      -24,
      24
    ),
    pitchSpraySemitones: clamp(
      num(r.pitchSpraySemitones, DEFAULT_GRANULAR_SETTINGS.pitchSpraySemitones),
      0,
      12
    ),
    reverse: bool(r.reverse, DEFAULT_GRANULAR_SETTINGS.reverse),
    window:
      typeof r.window === "string" && GRANULAR_WINDOWS.has(r.window as GranularWindow)
        ? (r.window as GranularWindow)
        : DEFAULT_GRANULAR_SETTINGS.window,
    panSpread: clamp(num(r.panSpread, DEFAULT_GRANULAR_SETTINGS.panSpread), 0, 1),
    scanSpeed: clamp(num(r.scanSpeed, DEFAULT_GRANULAR_SETTINGS.scanSpeed), 0.1, 8),
  };
}

export function sanitizeLoop(raw: unknown): SamplerLoopSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    enabled: bool(r.enabled, false),
    startSec: Number.isFinite(num(r.startSec, NaN)) && r.startSec !== undefined
      ? Math.max(0, num(r.startSec, 0))
      : undefined,
    endSec: Number.isFinite(num(r.endSec, NaN)) && r.endSec !== undefined
      ? Math.max(0, num(r.endSec, 0))
      : undefined,
    crossfadeSec: clamp(num(r.crossfadeSec, 0), 0, 1),
    crossfadeCurve: r.crossfadeCurve === "linear" ? "linear" : "equal-power",
  };
}

export function sanitizeFilter(raw: unknown): SamplerFilterSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const type = typeof r.type === "string" && FILTER_TYPES.has(r.type as BiquadFilterType)
    ? (r.type as BiquadFilterType)
    : DEFAULT_FILTER_SETTINGS.type;
  return {
    enabled: bool(r.enabled, false),
    type,
    cutoffHz: clamp(num(r.cutoffHz, DEFAULT_FILTER_SETTINGS.cutoffHz), 20, 20000),
    resonance: clamp(num(r.resonance, DEFAULT_FILTER_SETTINGS.resonance), 0.0001, 30),
    keyTrack: clamp(num(r.keyTrack, 0), 0, 1),
    velocityAmount: clamp(num(r.velocityAmount, 0), 0, 1),
    envAmount: clamp(num(r.envAmount, 0), -16000, 16000),
    attackSec: clamp(num(r.attackSec, 0.002), 0.0005, 10),
    decaySec: clamp(num(r.decaySec, 0.15), 0.001, 20),
    sustain: clamp(num(r.sustain, 1), 0, 1),
    releaseSec: clamp(num(r.releaseSec, 0.08), 0.001, 20),
  };
}

export function sanitizeLfo(raw: unknown): SamplerLfoSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    enabled: bool(r.enabled, false),
    wave:
      typeof r.wave === "string" && (LFO_WAVES as Set<string>).has(r.wave)
        ? (r.wave as SamplerLfoSettings["wave"])
        : "sine",
    rateHz: clamp(num(r.rateHz, DEFAULT_LFO_SETTINGS.rateHz), 0.01, 80),
    depth: clamp(num(r.depth, DEFAULT_LFO_SETTINGS.depth), 0, 1),
    target:
      typeof r.target === "string" && (LFO_TARGETS as Set<string>).has(r.target)
        ? (r.target as SamplerLfoSettings["target"])
        : "filterCutoff",
    retrigger: bool(r.retrigger, true),
  };
}

export function sanitizeStartMod(raw: unknown): SamplerStartModulation {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    startVelSec: clamp(num(r.startVelSec, 0), -10, 10),
    startKeySecPerSemi: clamp(num(r.startKeySecPerSemi, 0), -2, 2),
    endVelSec: clamp(num(r.endVelSec, 0), -10, 10),
    endKeySecPerSemi: clamp(num(r.endKeySecPerSemi, 0), -2, 2),
  };
}

export function sanitizeAmp(raw: unknown): SamplerAmpEnvelope {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    attackSec: clamp(num(r.attackSec, DEFAULT_AMP_ENVELOPE.attackSec), 0.0005, 10),
    decaySec: clamp(num(r.decaySec, DEFAULT_AMP_ENVELOPE.decaySec), 0.001, 20),
    sustain: clamp(num(r.sustain, DEFAULT_AMP_ENVELOPE.sustain), 0, 1),
    releaseSec: clamp(num(r.releaseSec, DEFAULT_AMP_ENVELOPE.releaseSec), 0.001, 20),
  };
}

export function createSamplerPad(overrides: Partial<SamplerPad> = {}): SamplerPad {
  return {
    index: Math.round(clamp(num(overrides.index, 0), 0, MAX_PAD_COUNT - 1)),
    name: text(overrides.name, `Pad ${Math.round(num(overrides.index, 0)) + 1}`),
    color: overrides.color,
    key: midi(overrides.key, 36),
    zoneIds: Array.isArray(overrides.zoneIds)
      ? overrides.zoneIds.filter((id): id is string => typeof id === "string")
      : [],
    sliceIndex:
      overrides.sliceIndex === undefined || overrides.sliceIndex === null
        ? undefined
        : Math.max(0, Math.round(num(overrides.sliceIndex, 0))),
    chokeGroup: Math.round(clamp(num(overrides.chokeGroup, 0), 0, 16)),
    gain: clamp(num(overrides.gain, 1), 0, 4),
    pan: clamp(num(overrides.pan, 0), -1, 1),
    fixedVelocity: clamp(num(overrides.fixedVelocity, 0.9), 0.01, 1),
    triggerMode: overrides.triggerMode && TRIGGER_MODES.has(overrides.triggerMode)
      ? overrides.triggerMode
      : "oneshot",
  };
}

export function createEmptyMapping(overrides: Partial<SamplerMapping> = {}): SamplerMapping {
  return {
    version: 2,
    enabled: overrides.enabled ?? true,
    defaultKey: midi(overrides.defaultKey, 60),
    zones: Array.isArray(overrides.zones) ? overrides.zones : [],
    pads: Array.isArray(overrides.pads) ? overrides.pads : [],
    chordSets: Array.isArray(overrides.chordSets) ? overrides.chordSets : [],
    activeChordSetId:
      typeof overrides.activeChordSetId === "string" ? overrides.activeChordSetId : null,
  };
}

/** Auto-maps a chop bank: one zone + one pad per slice. */
export function createMappingFromSlices(
  slices: readonly Slice[],
  options: { padStartKey?: number; includePads?: boolean } = {}
): SamplerMapping {
  const padStartKey = midi(options.padStartKey, 36);
  const zones: SamplerZone[] = [];
  const pads: SamplerPad[] = [];
  slices.forEach((slice, i) => {
    const zone = createSamplerZone({
      name: slice.name || `Slice ${i + 1}`,
      sliceIndex: i,
      keyMin: DEFAULT_ZONE_KEY_MIN,
      keyMax: DEFAULT_ZONE_KEY_MAX,
      rootKey: 60,
      gain: slice.gain,
      pan: slice.pan,
      chokeGroup: slice.chokeGroup,
      triggerMode: slice.triggerMode,
      amp: {
        attackSec: slice.attack,
        decaySec: slice.decay,
        sustain: slice.sustain,
        releaseSec: slice.release,
      },
    });
    zones.push(zone);
    if (options.includePads !== false) {
      pads.push(
        createSamplerPad({
          index: i,
          name: slice.name || `Pad ${i + 1}`,
          color: slice.color,
          key: padStartKey + i,
          zoneIds: [zone.id],
          sliceIndex: i,
          chokeGroup: slice.chokeGroup,
        })
      );
    }
  });
  return createEmptyMapping({ zones, pads });
}

/** Builds a pad rack for an existing chop bank without authoring zones. */
export function createPadRackFromSlices(
  slices: readonly Slice[],
  padStartKey = 36
): SamplerPad[] {
  return slices.map((slice, i) =>
    createSamplerPad({
      index: i,
      name: slice.name || `Pad ${i + 1}`,
      color: slice.color,
      key: midi(padStartKey, 36) + i,
      sliceIndex: i,
      chokeGroup: slice.chokeGroup,
      triggerMode: slice.triggerMode,
    })
  );
}

/** Validates a mapping coming from disk, MCP or an imported file. */
export function sanitizeSamplerMapping(raw: unknown): SamplerMapping | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const zonesRaw = Array.isArray(r.zones) ? r.zones : [];
  const padsRaw = Array.isArray(r.pads) ? r.pads : [];
  const chordsRaw = Array.isArray(r.chordSets) ? r.chordSets : [];

  const zones: SamplerZone[] = [];
  for (const item of zonesRaw) {
    if (!item || typeof item !== "object") continue;
    const z = createSamplerZone(item as Partial<SamplerZone>);
    if (z.velMax < z.velMin) [z.velMin, z.velMax] = [z.velMax, z.velMin];
    if (z.keyMax < z.keyMin) [z.keyMin, z.keyMax] = [z.keyMax, z.keyMin];
    if (z.sliceIndex !== undefined && !(z.sliceIndex >= 0)) continue;
    if (z.sliceIndex === undefined && !z.assetId) continue;
    if (!zones.some((other) => other.id === z.id)) zones.push(z);
  }

  const pads: SamplerPad[] = [];
  for (const item of padsRaw) {
    if (!item || typeof item !== "object") continue;
    const pad = createSamplerPad(item as Partial<SamplerPad>);
    if (pads.some((other) => other.index === pad.index)) continue;
    pads.push(pad);
  }
  pads.sort((a, b) => a.index - b.index);

  const zoneIds = new Set(zones.map((z) => z.id));
  for (const pad of pads) {
    pad.zoneIds = pad.zoneIds.filter((id) => zoneIds.has(id));
  }

  const chordSets: SamplerMapping["chordSets"] = [];
  for (const item of chordsRaw) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    const indices = Array.isArray(c.padIndices)
      ? c.padIndices
          .map((v) => Math.round(num(v, -1)))
          .filter((v) => v >= 0 && v < MAX_PAD_COUNT)
      : [];
    if (indices.length === 0) continue;
    const offsets = Array.isArray(c.offsets)
      ? c.offsets.map((v) => Math.round(clamp(num(v, 0), -48, 48)))
      : [];
    chordSets.push({
      id: text(c.id, makeId("chord")),
      name: text(c.name, "Chord Set"),
      padIndices: Array.from(new Set(indices)),
      offsets,
    });
  }

  if (zones.length === 0 && pads.length === 0 && chordSets.length === 0) return null;
  const activeChordSetId =
    typeof r.activeChordSetId === "string" && chordSets.some((c) => c.id === r.activeChordSetId)
      ? r.activeChordSetId
      : null;
  return createEmptyMapping({
    enabled: bool(r.enabled, true),
    defaultKey: midi(r.defaultKey, 60),
    zones,
    pads,
    chordSets,
    activeChordSetId,
  });
}

/** Deep clone that never shares zone/filter/pad objects with the caller. */
export function cloneSamplerMapping(mapping: SamplerMapping): SamplerMapping {
  return sanitizeSamplerMapping(JSON.parse(JSON.stringify(mapping))) ?? createEmptyMapping();
}

// ---------------------------------------------------------------------------
// Deterministic selection
// ---------------------------------------------------------------------------

export interface RoundRobinState {
  counters: Map<string, number>;
  /** Deterministic 32-bit RNG state, so bounces repeat exactly. */
  randomState: number;
}

export function createRoundRobinState(seed = 0x9e3779b9): RoundRobinState {
  return { counters: new Map(), randomState: seed >>> 0 };
}

export function resetRoundRobinState(state: RoundRobinState): void {
  state.counters.clear();
  state.randomState = 0x9e3779b9;
}

function nextRandom(state: RoundRobinState): number {
  // xorshift32: deterministic across live playback and offline bounces.
  let x = state.randomState || 0x9e3779b9;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  state.randomState = x >>> 0;
  return state.randomState / 0x100000000;
}

export interface ZoneTrigger {
  key?: number;
  velocity: number;
  /** Restrict selection to zones for one chop-bank slice. */
  sliceIndex?: number;
  /** Restrict selection to explicit zone ids (pads). */
  zoneIds?: readonly string[];
}

/**
 * Selects the zones that sound for one trigger.
 *
 * - key/velocity ranges filter candidates,
 * - non-round-robin zones all sound (drum layering / velocity layers),
 * - each round-robin group contributes exactly one variant,
 * - selection is stable for identical trigger order.
 */
export function selectZones(
  mapping: SamplerMapping,
  trigger: ZoneTrigger,
  state: RoundRobinState = createRoundRobinState()
): SamplerZone[] {
  const key = trigger.key === undefined ? mapping.defaultKey : Math.round(clamp(trigger.key, 0, 127));
  const velocity = clamp(num(trigger.velocity, 1), 0, 1);
  const idFilter = trigger.zoneIds ? new Set(trigger.zoneIds) : null;

  let candidates = mapping.zones.filter((zone) => {
    if (idFilter) return idFilter.has(zone.id);
    if (trigger.sliceIndex !== undefined) return zone.sliceIndex === trigger.sliceIndex;
    // Key-zone triggers only match zones that advertise a key range; all zones
    // do, so the key test below decides.
    return true;
  });

  candidates = candidates.filter(
    (zone) => key >= zone.keyMin && key <= zone.keyMax && velocity >= zone.velMin && velocity <= zone.velMax
  );
  if (candidates.length === 0) return [];

  const groups = new Map<string, SamplerZone[]>();
  for (const zone of candidates) {
    const groupKey = zone.roundRobinGroup ? `rr:${zone.roundRobinGroup}` : `zone:${zone.id}`;
    const list = groups.get(groupKey);
    if (list) list.push(zone);
    else groups.set(groupKey, [zone]);
  }

  const selected: SamplerZone[] = [];
  for (const [groupKey, list] of groups) {
    if (!groupKey.startsWith("rr:")) {
      selected.push(...list);
      continue;
    }
    list.sort((a, b) => a.roundRobinIndex - b.roundRobinIndex || a.id.localeCompare(b.id));
    const mode = list[0].roundRobinMode;
    if (mode === "off") {
      selected.push(...list);
      continue;
    }
    if (mode === "random") {
      const index = Math.min(list.length - 1, Math.floor(nextRandom(state) * list.length));
      selected.push(list[index]);
      continue;
    }
    const count = state.counters.get(groupKey) || 0;
    selected.push(list[count % list.length]);
    state.counters.set(groupKey, (count + 1) % 1_000_000);
  }

  selected.sort((a, b) => (a.layerGroup || "").localeCompare(b.layerGroup || "") || a.id.localeCompare(b.id));
  return selected;
}

// ---------------------------------------------------------------------------
// Pad performance / chord sets
// ---------------------------------------------------------------------------

export interface PadPerformanceHit {
  padIndex: number;
  key: number;
  velocity: number;
  /** Semitone offset from a chord set. */
  transpose: number;
  gain: number;
  pan: number;
  chokeGroup: number;
  triggerMode: TriggerMode;
}

/**
 * Expands one pad press into every pad that must sound. Chord sets trigger all
 * member pads with their offsets; a pad outside the active set plays alone.
 */
export function resolvePadPerformance(
  mapping: SamplerMapping,
  padIndex: number,
  options: { velocity?: number; chordSetId?: string | null } = {}
): PadPerformanceHit[] {
  const index = Math.round(clamp(padIndex, 0, MAX_PAD_COUNT - 1));
  const rawVelocity = options.velocity;
  const velocity =
    rawVelocity === undefined || rawVelocity === null
      ? NaN
      : clamp(num(rawVelocity, NaN), 0.01, 1);
  const chordSetId =
    options.chordSetId === undefined ? mapping.activeChordSetId : options.chordSetId;
  const chordSet = chordSetId ? mapping.chordSets.find((c) => c.id === chordSetId) : undefined;

  const padFor = (i: number): SamplerPad => {
    const authored = mapping.pads.find((p) => p.index === i);
    return (
      authored ||
      createSamplerPad({
        index: i,
        name: `Pad ${i + 1}`,
        key: mapping.defaultKey + i,
        sliceIndex: i,
      })
    );
  };

  const makeHit = (i: number, transpose: number): PadPerformanceHit => {
    const pad = padFor(i);
    const vel = Number.isFinite(velocity) ? velocity : pad.fixedVelocity;
    return {
      padIndex: pad.index,
      key: pad.key + transpose,
      velocity: vel,
      transpose,
      gain: pad.gain,
      pan: pad.pan,
      chokeGroup: pad.chokeGroup,
      triggerMode: pad.triggerMode,
    };
  };

  if (chordSet && chordSet.padIndices.includes(index)) {
    return chordSet.padIndices.map((padIndexInSet, i) =>
      makeHit(padIndexInSet, chordSet.offsets[i] ?? 0)
    );
  }
  return [makeHit(index, 0)];
}

/** Zones for one pad hit; falls back to the pad's slice when unauthored. */
export function selectPadZones(
  mapping: SamplerMapping,
  padIndex: number,
  trigger: { velocity: number; key?: number },
  state: RoundRobinState = createRoundRobinState()
): SamplerZone[] {
  const pad = mapping.pads.find((p) => p.index === padIndex);
  if (pad && pad.zoneIds.length > 0) {
    return selectZones(
      mapping,
      { key: trigger.key ?? pad.key, velocity: trigger.velocity, zoneIds: pad.zoneIds },
      state
    );
  }
  if (pad && pad.sliceIndex !== undefined) {
    // Slice-based pads for tracks without authored zones: synthesize a zone
    // from the pad so live performance still works before mapping.
    const sliceZones = mapping.zones.filter((z) => z.sliceIndex === pad.sliceIndex);
    if (sliceZones.length > 0) {
      return selectZones(
        mapping,
        { key: trigger.key ?? pad.key, velocity: trigger.velocity, sliceIndex: pad.sliceIndex },
        state
      );
    }
    return [
      createSamplerZone({
        id: `pad-slice-${pad.sliceIndex}`,
        name: pad.name,
        sliceIndex: pad.sliceIndex,
        gain: pad.gain,
        pan: pad.pan,
        chokeGroup: pad.chokeGroup,
        triggerMode: pad.triggerMode,
      }),
    ];
  }
  if (!pad) {
    // No authored rack yet: a pad map is the chop bank in order.
    const sliceZones = mapping.zones.filter((z) => z.sliceIndex === padIndex);
    if (sliceZones.length > 0) {
      return selectZones(
        mapping,
        { key: trigger.key ?? mapping.defaultKey + padIndex, velocity: trigger.velocity, sliceIndex: padIndex },
        state
      );
    }
    return [
      createSamplerZone({
        id: `pad-slice-${padIndex}`,
        name: `Pad ${padIndex + 1}`,
        sliceIndex: padIndex,
      }),
    ];
  }
  return [];
}

/** True when a mapping can influence playback at all. */
export function mappingIsActive(mapping: SamplerMapping | undefined | null): mapping is SamplerMapping {
  return Boolean(mapping && mapping.enabled && mapping.zones.length > 0);
}

/** Zones that reference a chop-bank slice (used for editor grouping/validation). */
export function zonesForSlice(mapping: SamplerMapping, sliceIndex: number): SamplerZone[] {
  return mapping.zones.filter((z) => z.sliceIndex === sliceIndex);
}
