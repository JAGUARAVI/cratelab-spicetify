import { AutomationCurve, AutomationLane, DawTrack, LoopRegion, Marker, ModController, TimeSignature } from "../types";
import { MAX_BARS, MIN_BARS } from "../audio/timing";
import { beatsPerBar, normalizeTimeSignature } from "./meter";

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

export function clampBars(value: unknown, fallback = 4): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(MIN_BARS, Math.min(MAX_BARS, Math.round(n)));
}

export interface SanitizedArrangementFields {
  bpm: number;
  playbackSpeed: number;
  bars: number;
  timeSignature: TimeSignature;
  tracks: DawTrack[];
  automation: AutomationLane[];
  controllers: ModController[];
  markers: Marker[];
  loopRegion: LoopRegion;
}

export interface LoadedArrangementInput {
  bpm?: unknown;
  playbackSpeed?: unknown;
  bars?: unknown;
  timeSignature?: TimeSignature;
  tracks?: DawTrack[];
  fxBuses?: Array<{ id: string }>;
  automation?: AutomationLane[];
  controllers?: ModController[];
  markers?: Marker[];
  loopRegion?: LoopRegion;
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
  const tracks = Array.isArray(input.tracks) ? input.tracks : [];
  const trackIds = new Set(tracks.map((t) => t.id));
  const buses = Array.isArray(input.fxBuses) ? input.fxBuses : [];
  const busIds = new Set(buses.map((b) => b.id));
  const fallbackBus = buses[0]?.id || "fx-1";

  const sanitizedTracks = tracks.map((track) => {
    if (track.fxBusId && track.fxBusId !== "dry" && !busIds.has(track.fxBusId)) {
      return {
        ...track,
        fxBusId: track.sendToFx ? fallbackBus : "dry",
      };
    }
    return track;
  });

  const automation = (Array.isArray(input.automation) ? input.automation : [])
    .filter((lane) => lane && typeof lane.id === "string" && trackIds.has(lane.trackId))
    .map((lane) => ({
      ...lane,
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

  return {
    bpm,
    playbackSpeed,
    bars,
    timeSignature,
    tracks: sanitizedTracks,
    automation,
    controllers,
    markers,
    loopRegion,
  };
}
