import {
  AutomationClip,
  AutomationLane,
  AutomationPoint,
  DawTrack,
  DrumLaneId,
  FxBus,
  FxGraphState,
  MixRouting,
  MacroKnob,  MixState,
  ModController,
  ModRoute,
  ParameterLink,
  Slice,
  TempoMap,
  TimeSignature,
  TrackFolder,
} from "../types";
import { isConstantTempoMap } from "../arrangement/tempoMap";
import { effectiveClips } from "../arrangement/takes";
import { tempoMapSignatureFull, tempoMapSignatureThrough } from "../arrangement/tempoScheduling";
import { renderFingerprint } from "./RenderCache";
import { instrumentFingerprint } from "../instruments/resolve";

export interface RenderFingerprintState {
  bpm: number;
  tempoMap?: TempoMap;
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
  /** Automation blocks, macros, links and matrix routes also change audio. */
  automationClips?: AutomationClip[];
  macros?: MacroKnob[];
  modRoutes?: ModRoute[];
  parameterLinks?: ParameterLink[];
  drumKit: string;
  /** Per-lane library assets for custom drum kits (invalidates renders). */
  drumKitLanes?: Partial<Record<DrumLaneId, string>>;
  /** Arrangement folders (mute/solo change what a performance render contains). */
  folders?: TrackFolder[];
}

/**
 * Only variable maps participate in fingerprints. A constant map (or none)
 * leaves the payload byte-identical to pre-tempo-map caches, so old projects
 * do not needlessly re-render after upgrading.
 */
function tempoMapPayload(
  map: TempoMap | undefined,
  bpm: number,
  endBeat?: number
): string | Record<string, unknown> | undefined {
  if (!Array.isArray(map) || map.length === 0) return undefined;
  const constant = isConstantTempoMap(map, bpm);
  if (endBeat === undefined) {
    if (constant) return undefined;
    return tempoMapSignatureFull(map, bpm);
  }
  const through = tempoMapSignatureThrough(map, bpm, endBeat);
  if (through === tempoMapSignatureFull([], bpm)) return undefined;
  return { throughBeat: endBeat, signature: through };
}

/**
 * Group/VCA/matrix state is baked into a performance render (it is pre-master
 * but post-routing). Cached playback is one pre-mixed buffer and cannot be
 * re-routed live, so any routing change must invalidate the cache. An empty
 * legacy routing block is omitted to keep pre-group caches valid.
 */
function routingPayload(routing: MixRouting | undefined): unknown {
  if (!routing) return undefined;
  const empty =
    routing.groups.length === 0 &&
    routing.vcas.length === 0 &&
    routing.connections.length === 0 &&
    routing.laneConnections.length === 0;
  if (empty) return undefined;
  return {
    groups: routing.groups,
    vcas: routing.vcas,
    connections: routing.connections,
    laneConnections: routing.laneConnections,
  };
}

/**
 * Adds the resolved instrument fingerprint to a track payload. It includes the
 * library/content version in addition to the raw state, so changing a preset
 * or upgrading bundled samples invalidates the same render cache entries as the
 * synth path.
 */
function withInstrumentVersion<T extends { instrument?: unknown }>(track: T): T {
  const instrument = (track as { instrument?: Parameters<typeof instrumentFingerprint>[0] }).instrument;
  const fingerprint = instrumentFingerprint(instrument);
  return fingerprint ? ({ ...track, instrumentEngine: fingerprint } as T) : track;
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
    ...(tempoMapPayload(state.tempoMap, state.bpm) !== undefined
      ? { tempoMap: tempoMapPayload(state.tempoMap, state.bpm) }
      : {}),
    bars: state.bars,
    timeSignature: state.timeSignature,
    swing: state.swing,
    playbackSpeed: state.playbackSpeed,
    drumKit: state.drumKit,
    ...(state.drumKitLanes && Object.keys(state.drumKitLanes).length > 0
      ? { drumKitLanes: state.drumKitLanes }
      : {}),
    projectSlices: state.slices,
    tracks: state.tracks.map((track) => withInstrumentVersion({ ...track, freeze: undefined })),
    fxBuses: state.fxBuses,
    fxGraph: state.fxGraph,
    controllers: state.controllers,
    automation: state.automation,
    automationClips: state.automationClips || [],
    macros: state.macros || [],
    modRoutes: state.modRoutes || [],
    parameterLinks: state.parameterLinks || [],
    ...(Array.isArray(state.folders) && state.folders.length > 0
      ? { folders: state.folders }
      : {}),
    mix: {
      strips: state.mix.strips,
      returns: state.mix.returns,
      routing: routingPayload(state.mix.routing),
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
  return withInstrumentVersion(source);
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
    ...(tempoMapPayload(state.tempoMap, state.bpm) !== undefined
      ? { tempoMap: tempoMapPayload(state.tempoMap, state.bpm) }
      : {}),
    timeSignature: state.timeSignature,
    swing: state.swing,
    playbackSpeed: state.playbackSpeed,
    drumKit: state.drumKit,
    ...(state.drumKitLanes && Object.keys(state.drumKitLanes).length > 0
      ? { drumKitLanes: state.drumKitLanes }
      : {}),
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
    automationClips: (state.automationClips || []).filter((clip) => clip.trackId === track.id),
    macros: (state.macros || []).filter((macro) =>
      macro.targets.some((target) => target.trackId === track.id)
    ),
    modRoutes: (state.modRoutes || []).filter((route) => route.targetTrackId === track.id),
    parameterLinks: (state.parameterLinks || []).filter(
      (link) => link.sourceTrackId === track.id || link.targetTrackId === track.id
    ),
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

/* -------------------------------------------------------------------------- */
/* Section-scoped performance fingerprints                                     */
/* -------------------------------------------------------------------------- */

export interface PerformanceSectionRange {
  startBeat: number;
  endBeat: number;
}

/**
 * Reverb/delay tails mean a section depends on a little audio *before* its
 * start. 32 beats covers an 8 s reverb tail even at 240 BPM; delay feedback
 * that survives longer is intentionally conservative and still invalidates the
 * downstream sections.
 */
const PERFORMANCE_LOOKBEHIND_BEATS = 32;

function finiteBeat(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function projectedTrackForRange(
  track: DawTrack,
  startBeat: number,
  endBeat: number,
  barLength: number,
  barSteps: number,
  bpm: number,
  playbackSpeed: number
): DawTrack | null {
  const minBar = Math.floor(startBeat / barLength);
  const maxBar = Math.max(minBar, Math.ceil(endBeat / barLength));
  const activePatternBars = new Set<number>();
  const patternBarsFor = (steps: number) => {
    const bars = Math.max(1, Math.ceil(steps / barSteps));
    for (let bar = minBar; bar <= maxBar; bar++) activePatternBars.add(((bar % bars) + bars) % bars);
    return bars;
  };

  // Pattern clips suppress the legacy timeline and are their own source. A
  // pattern-only sampler/synth track has no legacy events, so without this
  // branch its cached sections would never invalidate after pattern edits.
  const patternClips = (track.patternClips || []).filter(
    (clip) => clip.startBeat < endBeat + 0.0001 && clip.endBeat > startBeat - 0.0001
  );
  if (patternClips.length > 0) {
    const patternIds = new Set(patternClips.map((clip) => clip.patternId));
    return {
      ...track,
      freeze: undefined,
      patterns: (track.patterns || []).filter((pattern) => patternIds.has(pattern.id)),
      patternClips,
    };
  }

  if (track.type === "sampler") {
    const events = (track.events || []).filter(
      (event) => event.beatStart >= startBeat - 0.0001 && event.beatStart <= endBeat + 0.0001
    );
    const clips = effectiveClips(track, bpm, playbackSpeed).filter(
      (clip) => clip.startBeat < endBeat + 0.0001 && clip.endBeat > startBeat - 0.0001
    );
    if (events.length === 0 && clips.length === 0) return null;
    return { ...track, freeze: undefined, events, clips, takeLanes: undefined, crossfades: undefined };
  }

  if (track.type === "drums") {
    if (!track.drumGrid) return null;
    const lanes = Object.values(track.drumGrid);
    const longest = lanes.reduce((max, lane) => Math.max(max, lane?.length || 0), 0);
    if (longest === 0) return null;
    const patternBars = patternBarsFor(longest);
    const patternSteps = patternBars * barSteps;
    const grid: NonNullable<DawTrack["drumGrid"]> = { ...track.drumGrid };
    let hasHit = false;
    for (const [laneId, lane] of Object.entries(track.drumGrid)) {
      if (!lane) continue;
      const projected = new Array<boolean>(patternSteps).fill(false);
      for (let step = 0; step < patternSteps; step++) {
        const patternBar = Math.floor(step / barSteps) % patternBars;
        if (!activePatternBars.has(patternBar)) continue;
        if (lane[step % Math.max(1, lane.length)] === true) {
          projected[step] = true;
          hasHit = true;
        }
      }
      grid[laneId as keyof typeof grid] = projected;
    }
    if (!hasHit) return null;
    return { ...track, freeze: undefined, drumGrid: grid };
  }

  if (track.type === "synth") {
    const steps = track.synthSteps || [];
    if (steps.length === 0) return null;
    let maxStep = 0;
    for (const step of steps) maxStep = Math.max(maxStep, step.step);
    const patternBars = patternBarsFor(maxStep + 1);
    const projected = steps.filter((step) => {
      const patternBar = Math.floor(step.step / barSteps) % patternBars;
      return activePatternBars.has(patternBar);
    });
    if (projected.length === 0) return null;
    return { ...track, freeze: undefined, synthSteps: projected };
  }

  return null;
}

function projectedAutomation(
  lanes: AutomationLane[],
  trackIds: Set<string>,
  startBeat: number,
  endBeat: number
): AutomationLane[] {
  const result: AutomationLane[] = [];
  for (const lane of lanes) {
    if (!trackIds.has(lane.trackId) || !lane.enabled || lane.points.length === 0) continue;
    const points = [...lane.points].sort((a, b) => a.beat - b.beat);
    let first = 0;
    while (first < points.length && points[first].beat < startBeat) first++;
    let last = first;
    while (last < points.length && points[last].beat <= endBeat) last++;
    const keep = new Set<AutomationPoint>();
    for (const point of points.slice(Math.max(0, first - 1), Math.min(points.length, last + 1))) {
      keep.add(point);
    }
    result.push({ ...lane, points: points.filter((point) => keep.has(point)) });
  }
  return result;
}

/**
 * Fingerprint for one cached performance range. Unlike the global project
 * fingerprint this ignores tracks/clips that cannot be heard in the range,
 * while keeping a generous look-behind window for reverb and delay tails.
 */
export function performanceSectionFingerprint(
  state: RenderFingerprintState,
  range: PerformanceSectionRange,
  options: { lookBehindBeats?: number } = {}
): string {
  const barLength = Math.max(
    1,
    4 * (state.timeSignature.numerator / Math.max(1, state.timeSignature.denominator))
  );
  const totalBeats = Math.max(1, state.bars * barLength);
  const start = Math.max(0, Math.min(totalBeats, finiteBeat(range.startBeat, 0)));
  const rawEnd = Math.max(start, Math.min(totalBeats, finiteBeat(range.endBeat, totalBeats)));
  const lookBehind = Math.max(0, Math.min(64, options.lookBehindBeats ?? PERFORMANCE_LOOKBEHIND_BEATS));
  const dependencyStart = Math.max(0, start - lookBehind);
  const barSteps = Math.max(1, Math.round(barLength * 4));

  const projectedTracks: DawTrack[] = [];
  const includedTrackIds = new Set<string>();
  for (const track of state.tracks) {
    const projected = projectedTrackForRange(
      track,
      dependencyStart,
      rawEnd,
      barLength,
      barSteps,
      state.bpm,
      state.playbackSpeed
    );
    if (!projected) continue;
    projectedTracks.push(projected);
    includedTrackIds.add(track.id);
  }

  const hasContent = projectedTracks.length > 0;
  const samplerUsed = projectedTracks.some((track) => track.type === "sampler");
  const groupIds = new Set((state.mix?.routing?.groups || []).map((group) => group.id));
  const strips: MixState["strips"] = {};
  for (const [trackId, strip] of Object.entries(state.mix?.strips || {})) {
    if (includedTrackIds.has(trackId) || groupIds.has(trackId)) strips[trackId] = strip;
  }

  return renderFingerprint({
    version: 2,
    kind: "performance-section",
    bpm: state.bpm,
    ...(tempoMapPayload(state.tempoMap, state.bpm, rawEnd) !== undefined
      ? { tempoMap: tempoMapPayload(state.tempoMap, state.bpm, rawEnd) }
      : {}),
    bars: state.bars,
    timeSignature: state.timeSignature,
    swing: state.swing,
    playbackSpeed: state.playbackSpeed,
    drumKit: state.drumKit,
    ...(state.drumKitLanes && Object.keys(state.drumKitLanes).length > 0
      ? { drumKitLanes: state.drumKitLanes }
      : {}),
    startBeat: start,
    endBeat: rawEnd,
    lookBehindBeats: lookBehind,
    projectSlices: samplerUsed ? state.slices : [],
    tracks: projectedTracks.map((track) => withInstrumentVersion(track)),
    fxBuses: hasContent ? state.fxBuses : [],
    fxGraph: hasContent ? state.fxGraph : { nodes: [], connections: [] },
    controllers: (state.controllers || []).filter((ctrl) => includedTrackIds.has(ctrl.targetTrackId)),
    automation: projectedAutomation(state.automation || [], includedTrackIds, dependencyStart, rawEnd),
    ...(Array.isArray(state.folders) && state.folders.length > 0
      ? { folders: state.folders }
      : {}),
    mix: {
      strips,
      returns: hasContent ? state.mix?.returns || [] : [],
      routing: routingPayload(state.mix?.routing),
    },
  });
}
