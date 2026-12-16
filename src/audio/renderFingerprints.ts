import {
  AutomationLane,
  DawTrack,
  FxBus,
  FxGraphState,
  MixState,
  ModController,
  Slice,
  TimeSignature,
} from "../types";
import { renderFingerprint } from "./RenderCache";

export interface RenderFingerprintState {
  bpm: number;
  bars: number;
  timeSignature: TimeSignature;
  swing: number;
  playbackSpeed: number;
  slices: Slice[];
  tracks: DawTrack[];
  fxBuses: FxBus[];
  fxGraph: FxGraphState;
  mix: MixState;
  controllers: ModController[];
  automation: AutomationLane[];
  drumKit: string;
}

/**
 * Fingerprint for a full/section performance-mix render. Master-strip changes
 * are intentionally omitted because performance caches render pre-master and
 * play through the live master chain.
 */
export function performanceRenderFingerprint(state: RenderFingerprintState): string {
  return renderFingerprint({
    version: 1,
    kind: "performance",
    bpm: state.bpm,
    bars: state.bars,
    timeSignature: state.timeSignature,
    swing: state.swing,
    playbackSpeed: state.playbackSpeed,
    drumKit: state.drumKit,
    projectSlices: state.slices,
    tracks: state.tracks.map((track) => ({ ...track, freeze: undefined })),
    fxBuses: state.fxBuses,
    fxGraph: state.fxGraph,
    controllers: state.controllers,
    automation: state.automation,
    mix: {
      strips: state.mix.strips,
      returns: state.mix.returns,
    },
  });
}

function sourceTrack(track: DawTrack): Record<string, unknown> {
  const {
    volume: _volume,
    pan: _pan,
    stereoWidth: _stereoWidth,
    muted: _muted,
    solo: _solo,
    sendToFx: _sendToFx,
    fxBusId: _fxBusId,
    fxSendLevel: _fxSendLevel,
    freeze: _freeze,
    name: _name,
    color: _color,
    ...source
  } = track;
  return source;
}

/**
 * Fingerprint for a track freeze. Track fader/pan/width/mute/solo/routing and
 * mixer sends stay live and are deliberately excluded; source events, channel
 * strip tone/dynamics and sidechain key source are included.
 */
export function trackFreezeFingerprint(
  track: DawTrack,
  state: RenderFingerprintState
): string {
  const strip = state.mix.strips[track.id];
  const sidechainTrackId = strip?.comp.enabled ? strip.comp.sidechainTrackId : null;
  const sidechainTrack = sidechainTrackId
    ? state.tracks.find((t) => t.id === sidechainTrackId)
    : undefined;
  return renderFingerprint({
    version: 1,
    kind: "track-freeze",
    trackId: track.id,
    bpm: state.bpm,
    timeSignature: state.timeSignature,
    swing: state.swing,
    playbackSpeed: state.playbackSpeed,
    drumKit: state.drumKit,
    track: sourceTrack(track),
    projectSlices: state.slices,
    strip: strip
      ? {
          inputTrimDb: strip.inputTrimDb,
          outputTrimDb: strip.outputTrimDb,
          eq: strip.eq,
          comp: strip.comp,
        }
      : null,
    automation: state.automation.filter((lane) => lane.trackId === track.id),
    controllers: state.controllers.filter((ctrl) => ctrl.targetTrackId === track.id),
    sidechainSource: sidechainTrack
      ? {
          track: sourceTrack(sidechainTrack),
          slices: trackSidechainSlices(sidechainTrack, state),
        }
      : null,
  });
}

function trackSidechainSlices(track: DawTrack, state: RenderFingerprintState): Slice[] {
  return Array.isArray(track.slices) ? track.slices : state.slices;
}

/** Minimal cache surface needed to validate freeze metadata against buffers. */
export interface TrackFreezeCacheLookup {
  get(id: string): { kind: string; trackId?: string; fingerprint: string } | null;
}

/**
 * Returns tracks whose freeze metadata no longer matches both the current
 * source/strip fingerprint and the cached buffer. Live fader/pan/routing edits
 * are intentionally not stale; source, tempo, EQ/comp, automation and sidechain
 * source edits are.
 */
export function staleTrackFreezeIds(
  tracks: DawTrack[],
  state: RenderFingerprintState,
  cache: TrackFreezeCacheLookup
): string[] {
  const stale: string[] = [];
  for (const track of tracks) {
    if (!track.freeze) continue;
    const entry = cache.get(track.freeze.cacheId);
    const fingerprint = trackFreezeFingerprint(track, state);
    if (
      !entry ||
      entry.kind !== "track" ||
      entry.trackId !== track.id ||
      entry.fingerprint !== fingerprint
    ) {
      stale.push(track.id);
    }
  }
  return stale;
}
