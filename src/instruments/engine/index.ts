import { instrumentContent } from "../content";
import { InstrumentError, formatInstrumentError } from "../errors";
import { clamp } from "../music";
import { resetRoundRobinState } from "../mapping";
import { contentKeysForState, resolveInstrument } from "../resolve";
import type {
  FmContent,
  GranularContent,
  InstrumentNote,
  InstrumentVoiceControl,
  ResolvedInstrument,
  SampledInstrumentContent,
  TrackInstrumentState,
  WavetableContent,
} from "../types";
import { triggerFmVoice } from "./fm";
import { triggerGranularVoice } from "./granular";
import { preloadSampledInstrument, triggerSampledVoice } from "./sampled";
import { triggerWavetableVoice } from "./wavetable";

export type InstrumentVoiceResult =
  | {
      engine: "sampled";
      endTime: number;
      zoneAssetId: string;
      roundRobin: number;
      control: InstrumentVoiceControl;
    }
  | {
      engine: "wavetable";
      endTime: number;
      frames: [number, number];
      unison: number;
      control: InstrumentVoiceControl;
    }
  | {
      engine: "fm";
      endTime: number;
      algorithmId: number;
      carriers: number[];
      control: InstrumentVoiceControl;
    }
  | {
      engine: "granular";
      endTime: number;
      grains: number;
      sourceAssetId: string;
      capped: boolean;
      control: InstrumentVoiceControl;
    };

/** Applies the track transpose and forwards to the right engine. */
export function triggerInstrumentNote(
  ctx: BaseAudioContext,
  dest: AudioNode,
  state: TrackInstrumentState,
  note: InstrumentNote,
  overrides?: { params?: Record<string, number | string | boolean> }
): InstrumentVoiceResult {
  if (state.enabled === false) {
    throw new InstrumentError("unknown-instrument", "Instrument is disabled on this track", {
      instrumentId: state.instrumentId,
    });
  }
  const base = resolveInstrument(state);
  // Automation (e.g. the mixer filter-cutoff lane) is applied after macros so
  // it always wins, exactly like the NovaSynth path.
  const resolved = overrides?.params
    ? { ...base, params: { ...base.params, ...overrides.params } }
    : base;
  const transposed: InstrumentNote = {
    ...note,
    midi: clamp(note.midi + (state.transpose || 0), 0, 127),
    startTime: Math.max(0, note.startTime),
  };
  const content = resolved.definition.content;
  switch (resolved.definition.engine) {
    case "sampled": {
      const voice = triggerSampledVoice(
        ctx,
        dest,
        resolved,
        content as SampledInstrumentContent,
        transposed
      );
      return {
        engine: "sampled",
        endTime: voice.endTime,
        zoneAssetId: voice.zoneAssetId,
        roundRobin: voice.roundRobin,
        control: voice.control,
      };
    }
    case "wavetable": {
      const voice = triggerWavetableVoice(
        ctx,
        dest,
        resolved,
        content as WavetableContent,
        transposed
      );
      return {
        engine: "wavetable",
        endTime: voice.endTime,
        frames: voice.frames,
        unison: voice.unison,
        control: voice.control,
      };
    }
    case "fm": {
      const voice = triggerFmVoice(ctx, dest, resolved, content as FmContent, transposed);
      return {
        engine: "fm",
        endTime: voice.endTime,
        algorithmId: voice.algorithmId,
        carriers: voice.carriers,
        control: voice.control,
      };
    }
    case "granular": {
      const voice = triggerGranularVoice(
        ctx,
        dest,
        resolved,
        content as GranularContent,
        transposed
      );
      return {
        engine: "granular",
        endTime: voice.endTime,
        grains: voice.grains,
        sourceAssetId: voice.sourceAssetId,
        capped: voice.capped,
        control: voice.control,
      };
    }
    default:
      throw new InstrumentError("unsupported-engine", "Unknown instrument engine", {
        instrumentId: state.instrumentId,
      });
  }
}

export interface PrepareInstrumentResult {
  instrumentId: string;
  loadedKeys: number;
  error?: string;
}

/**
 * Decodes every sample a track's instrument needs. Sampled instruments are
 * pinned while active; granular sources are loaded on demand but kept in the
 * bounded LRU. Errors are returned per instrument (and thrown by offline
 * bounce, which must not silently render a missing instrument).
 */
export async function prepareInstrumentState(
  ctx: BaseAudioContext,
  state: TrackInstrumentState,
  options: { pin?: boolean } = {}
): Promise<PrepareInstrumentResult> {
  const resolved = resolveInstrument(state);
  const keys = contentKeysForState(state);
  if (keys.length === 0) {
    return { instrumentId: state.instrumentId, loadedKeys: 0 };
  }
  try {
    if (resolved.definition.content.kind === "sampled") {
      await preloadSampledInstrument(
        ctx,
        resolved.definition.content,
        options.pin !== false
      );
    } else {
      if (options.pin !== false) instrumentContent.setPinnedKeys(keys);
      await instrumentContent.ensureLoaded(ctx, keys);
    }
    return { instrumentId: state.instrumentId, loadedKeys: keys.length };
  } catch (error) {
    return {
      instrumentId: state.instrumentId,
      loadedKeys: 0,
      error: formatInstrumentError(error),
    };
  }
}

export interface TrackLike {
  id?: string;
  instrument?: TrackInstrumentState;
}

/**
 * Preloads all instrument tracks. Returns the first failure so callers can
 * surface a real "content missing" error instead of a silent track.
 */
export async function prepareInstrumentTracks(
  ctx: BaseAudioContext,
  tracks: TrackLike[],
  options: { pin?: boolean; throwOnError?: boolean } = {}
): Promise<PrepareInstrumentResult[]> {
  const states = tracks
    .map((track) => track.instrument)
    .filter((state): state is TrackInstrumentState => Boolean(state && state.enabled !== false));
  const byInstrument = new Map<string, TrackInstrumentState[]>();
  for (const state of states) {
    const list = byInstrument.get(state.instrumentId) || [];
    list.push(state);
    byInstrument.set(state.instrumentId, list);
  }
  const allKeys = new Set<string>();
  for (const state of states) for (const key of contentKeysForState(state)) allKeys.add(key);
  const results: PrepareInstrumentResult[] = [];
  for (const list of byInstrument.values()) {
    for (const state of list) {
      results.push(await prepareInstrumentState(ctx, state, { ...options, pin: false }));
    }
  }
  if (options.pin !== false && allKeys.size > 0) {
    instrumentContent.setPinnedKeys(allKeys);
  }
  const failure = results.find((result) => result.error);
  if (failure && options.throwOnError) {
    throw new InstrumentError("content-not-loaded", failure.error || "Instrument content failed to load", {
      instrumentId: failure.instrumentId,
    });
  }
  return results;
}

/** Offline bounces must reset round-robin counters for deterministic output. */
export function resetInstrumentPlaybackState(): void {
  resetRoundRobinState();
}

export function isInstrumentReady(state: TrackInstrumentState): boolean {
  const keys = contentKeysForState(state);
  if (keys.length === 0) return true;
  return keys.every((key) => instrumentContent.has(key));
}

export function instrumentReadyCount(state: TrackInstrumentState): { ready: number; total: number } {
  const keys = contentKeysForState(state);
  return {
    ready: keys.filter((key) => instrumentContent.has(key)).length,
    total: keys.length,
  };
}

export type { ResolvedInstrument };
