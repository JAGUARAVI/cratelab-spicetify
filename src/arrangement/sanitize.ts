import {
  AutomationClip,
  AutomationCurve,
  AutomationLane,
  AutomationMode,
  ChordTrackState,
  DawTrack,
  GrooveTemplate,
  LoopRegion,
  MacroKnob,
  Marker,
  ModController,
  ModRoute,
  ParameterLink,
  SynthSlideCurve,
  SynthStep,
  TempoMap,
  TimeSignature,
} from "../types";
import { MAX_BARS, MIN_BARS } from "../audio/timing";
import { ensureInstrumentState } from "../instruments/resolve";
import { beatsPerBar, normalizeTimeSignature } from "./meter";
import { normalizeTempoMap } from "./tempoMap";
import { sanitizeSamplerMapping } from "../sampler/mappingModel";
import {
  sanitizeAutomationClips,
  sanitizeAutomationMode,
  sanitizeMacros,
  sanitizeModRoutes,
  sanitizeParameterLinks,
} from "../automation/schema";
import { sanitizeChordTrack } from "../composition/chords";
import { sanitizeGrooveTemplates } from "../composition/groove";
export const MIN_PROJECT_BPM = 40;
export const MAX_PROJECT_BPM = 240;
export const MIN_PLAYBACK_SPEED = 0.5;
export const MAX_PLAYBACK_SPEED = 1.5;

/** Clamps a project tempo into the supported 40..240 range (rounded BPM). */
export function clampProjectBpm(value: unknown, fallback = 94): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.max(MIN_PROJECT_BPM, Math.min(MAX_PROJECT_BPM, n)));
}

/** Clamps varispeed playback into the supported 0.5x..1.5x range. */
export function clampPlaybackSpeed(value: unknown, fallback = 1): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(MIN_PLAYBACK_SPEED, Math.min(MAX_PLAYBACK_SPEED, n));
}

const VALID_SLIDE_CURVES = new Set<SynthSlideCurve>(["linear", "exp", "ease", "late"]);

/**
 * Normalizes a SynthStep (clamping pitch/bend fields while staying 100%
 * backwards-compatible when optional pitch-bend fields are omitted).
 */
export function sanitizeSynthStep(raw: any): SynthStep {
  const step: SynthStep = {
    step: Math.max(0, Math.floor(Number(raw?.step ?? 0))),
    midi: Number(raw?.midi ?? 60),
    velocity: Number(raw?.velocity ?? 0.85),
  };
  if (typeof raw?.lengthSteps === "number" && Number.isFinite(raw.lengthSteps)) {
    step.lengthSteps = raw.lengthSteps;
  }
  if (typeof raw?.slideToMidi === "number" && Number.isFinite(raw.slideToMidi)) {
    step.slideToMidi = Math.max(12, Math.min(108, raw.slideToMidi));
  }
  if (typeof raw?.slideCurve === "string" && VALID_SLIDE_CURVES.has(raw.slideCurve as SynthSlideCurve)) {
    step.slideCurve = raw.slideCurve as SynthSlideCurve;
  }
  if (Array.isArray(raw?.pitchCurve)) {
    const clean = raw.pitchCurve
      .map((n: unknown) => Number(n))
      .filter((n: number) => Number.isFinite(n))
      .slice(0, 32)
      .map((n: number) => Math.max(-48, Math.min(48, n)));
    if (clean.length >= 2) {
      step.pitchCurve = clean;
    }
  }
  if (typeof raw?.probability === "number" && Number.isFinite(raw.probability)) {
    step.probability = Math.max(0, Math.min(1, raw.probability));
  }
  if (typeof raw?.ratchet === "number" && Number.isFinite(raw.ratchet)) {
    const ratchet = Math.max(1, Math.min(8, Math.round(raw.ratchet)));
    if (ratchet > 1) step.ratchet = ratchet;
  }
  if (typeof raw?.flam === "number" && Number.isFinite(raw.flam)) {
    const flam = Math.max(0, Math.min(0.75, raw.flam));
    if (flam > 1e-6) step.flam = flam;
  }
  if (typeof raw?.offsetSteps === "number" && Number.isFinite(raw.offsetSteps)) {
    const offset = Math.max(-4, Math.min(4, raw.offsetSteps));
    if (Math.abs(offset) > 1e-6) step.offsetSteps = offset;
  }
  return step;
}

function sanitizeNumberArray(
  raw: unknown,
  clamp: (v: number) => number
): number[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cleaned = raw
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value))
    .map(clamp);
  return cleaned.length > 0 ? cleaned : undefined;
}

/** Normalizes the optional per-lane drum dynamics overlays. */
export function sanitizeDrumDynamics(
  raw: unknown
): DawTrack["drumDynamics"] | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: NonNullable<DawTrack["drumDynamics"]> = {};
  for (const [lane, value] of Object.entries(raw as Record<string, any>)) {
    if (!value || typeof value !== "object") continue;
    const entry = {
      velocity: sanitizeNumberArray(value.velocity, (v) => Math.max(0.02, Math.min(1.5, v))),
      probability: sanitizeNumberArray(value.probability, (v) => Math.max(0, Math.min(1, v))),
      offsetSteps: sanitizeNumberArray(value.offsetSteps, (v) => Math.max(-4, Math.min(4, v))),
    };
    if (entry.velocity || entry.probability || entry.offsetSteps) {
      out[lane as keyof typeof out] = entry;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function clampBars(value: unknown, fallback = 4): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(MIN_BARS, Math.min(MAX_BARS, Math.round(n)));
}

export interface SanitizedArrangementFields {
  bpm: number;
  tempoMap: TempoMap;
  playbackSpeed: number;
  bars: number;
  timeSignature: TimeSignature;
  tracks: DawTrack[];
  automation: AutomationLane[];
  controllers: ModController[];
  markers: Marker[];
  loopRegion: LoopRegion;
  automationMode: AutomationMode;
  automationClips: AutomationClip[];
  macros: MacroKnob[];
  modRoutes: ModRoute[];
  parameterLinks: ParameterLink[];
  chordTrack: ChordTrackState;
  grooveTemplates: GrooveTemplate[];
}

export interface LoadedArrangementInput {
  bpm?: unknown;
  tempoMap?: unknown;
  playbackSpeed?: unknown;
  bars?: unknown;
  timeSignature?: TimeSignature;
  tracks?: DawTrack[];
  fxBuses?: Array<{ id: string }>;
  automation?: AutomationLane[];
  controllers?: ModController[];
  markers?: Marker[];
  loopRegion?: LoopRegion;
  automationMode?: unknown;
  automationClips?: unknown;
  macros?: unknown;
  modRoutes?: unknown;
  parameterLinks?: unknown;
  chordTrack?: unknown;
  grooveTemplates?: unknown;
}

/**
 * Repairs stale/dirty persisted project fields that older builds could save:
 * clamps tempo/speed, drops automation/controllers targeting deleted tracks,
 * re-routes dangling FX bus ids, clamps the loop brace and drops markers that
 * fall outside the restored song length.
 */
export function sanitizeLoadedArrangement(input: LoadedArrangementInput): SanitizedArrangementFields {
  const bpm = clampProjectBpm(input.bpm, 94);
  const playbackSpeed = clampPlaybackSpeed(input.playbackSpeed, 1);
  const bars = clampBars(input.bars, 4);
  const timeSignature = normalizeTimeSignature(input.timeSignature);
  const totalBeats = bars * beatsPerBar(timeSignature);
  const tempoMap = normalizeTempoMap(
    Array.isArray(input.tempoMap) ? (input.tempoMap as TempoMap) : [],
    bpm,
    totalBeats
  );
  const tracks = Array.isArray(input.tracks) ? input.tracks : [];
  const trackIds = new Set(tracks.map((t) => t.id));
  const buses = Array.isArray(input.fxBuses) ? input.fxBuses : [];
  const busIds = new Set(buses.map((b) => b.id));
  const fallbackBus = buses[0]?.id || "fx-1";

  const sanitizedTracks = tracks.map((track) => {
    let next = track;
    if (track.fxBusId && track.fxBusId !== "dry" && !busIds.has(track.fxBusId)) {
      next = {
        ...next,
        fxBusId: track.sendToFx ? fallbackBus : "dry",
      };
    }
    if (next.type === "synth" && Array.isArray(next.synthSteps)) {
      next = {
        ...next,
        synthSteps: next.synthSteps.map((s) => sanitizeSynthStep(s)),
      };
    }
    if (next.type === "sampler" && next.samplerMapping !== undefined) {
      const mapping = sanitizeSamplerMapping(next.samplerMapping);
      next = mapping ? { ...next, samplerMapping: mapping } : { ...next, samplerMapping: undefined };
    }
    if (next.type === "synth" && next.instrument) {
      const instrument = ensureInstrumentState(next.instrument);
      // A track whose instrument/preset was deleted from the library keeps its
      // NovaSynth data and simply loses the dangling instrument assignment.
      next = instrument
        ? { ...next, instrument }
        : { ...next, instrument: undefined };
    } else if (next.type !== "synth" && next.instrument) {
      next = { ...next, instrument: undefined };
    }
    if (next.type === "drums" && next.drumDynamics) {
      next = {
        ...next,
        drumDynamics: sanitizeDrumDynamics(next.drumDynamics),
      };
    }
    return next;
  });

  const automation = (Array.isArray(input.automation) ? input.automation : [])
    .filter((lane) => lane && typeof lane.id === "string" && trackIds.has(lane.trackId))
    .map((lane) => ({
      ...lane,
      trim:
        typeof lane.trim === "number" && Number.isFinite(lane.trim)
          ? Math.max(-1, Math.min(1, lane.trim))
          : undefined,
      points: (Array.isArray(lane.points) ? lane.points : [])
        .filter((p) => p && Number.isFinite(p.beat) && Number.isFinite(p.value))
        .map((p) => {
          const curve: AutomationCurve =
            p.curve === "ease" || p.curve === "hold" ? p.curve : "linear";
          return {
            ...p,
            beat: Math.max(0, Math.min(totalBeats, p.beat)),
            curve,
          };
        })
        .sort((a, b) => a.beat - b.beat),
    }))
    .filter((lane) => lane.points.length > 0);

  const controllers = (Array.isArray(input.controllers) ? input.controllers : [])
    .filter((ctrl) => ctrl && trackIds.has(ctrl.targetTrackId))
    .map((ctrl) => ({
      ...ctrl,
      rateBeats: Number.isFinite(ctrl.rateBeats) ? Math.max(0.25, ctrl.rateBeats) : 4,
      depth: Number.isFinite(ctrl.depth) ? Math.max(0, Math.min(1, ctrl.depth)) : 0.3,
    }));

  const markers = (Array.isArray(input.markers) ? input.markers : [])
    .filter((m) => m && Number.isFinite(m.beat) && m.beat >= 0 && m.beat <= totalBeats)
    .map((m) => {
      if (m.kind === "section" && typeof m.endBeat === "number" && Number.isFinite(m.endBeat)) {
        const endBeat = Math.max(m.beat, Math.min(totalBeats, m.endBeat));
        return { ...m, endBeat: endBeat > m.beat ? endBeat : undefined };
      }
      return { ...m };
    });

  const maxLoopEnd = Math.max(0.5, Math.min(totalBeats, 16));
  let loopRegion: LoopRegion = { enabled: false, startBeat: 0, endBeat: maxLoopEnd };
  if (input.loopRegion && typeof input.loopRegion === "object") {
    const startBeat = Number.isFinite(input.loopRegion.startBeat)
      ? Math.max(0, Math.min(totalBeats - 0.5, input.loopRegion.startBeat))
      : 0;
    const endBeat = Number.isFinite(input.loopRegion.endBeat)
      ? Math.max(startBeat + 0.5, Math.min(totalBeats, input.loopRegion.endBeat))
      : maxLoopEnd;
    loopRegion = {
      enabled: Boolean(input.loopRegion.enabled) && endBeat > startBeat,
      startBeat,
      endBeat,
    };
  }

  const automationClips = sanitizeAutomationClips(
    input.automationClips,
    trackIds,
    Math.max(0.25, totalBeats)
  );
  const macros = sanitizeMacros(input.macros, trackIds);
  const macroIds = new Set(macros.map((macro) => macro.id));
  const modRoutes = sanitizeModRoutes(input.modRoutes, trackIds, macroIds);
  const parameterLinks = sanitizeParameterLinks(input.parameterLinks, trackIds);
  // Chord events and grooves are project-level, so they are clamped to the
  // restored song length instead of the track list.
  const chordTrack = sanitizeChordTrack(input.chordTrack);
  chordTrack.events = chordTrack.events
    .map((event) => ({
      ...event,
      beat: Math.min(event.beat, totalBeats),
      durationBeats: Math.max(0.25, Math.min(event.durationBeats, totalBeats - Math.min(event.beat, totalBeats))),
    }))
    .filter((event) => event.beat < totalBeats);
  const grooveTemplates = sanitizeGrooveTemplates(input.grooveTemplates);

  return {
    bpm,
    tempoMap,
    playbackSpeed,
    bars,
    timeSignature,
    tracks: sanitizedTracks,
    automation,
    controllers,
    markers,
    loopRegion,
    automationMode: sanitizeAutomationMode(input.automationMode),
    automationClips,
    macros,
    modRoutes,
    parameterLinks,
    chordTrack,
    grooveTemplates,
  };
}
