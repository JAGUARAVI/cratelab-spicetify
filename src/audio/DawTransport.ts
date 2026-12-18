import {
  AutomationClip,
  AutomationLane,
  AutomationMode,
  ChannelStrip,
  DawTrack,
  DawTrackType,
  DrumLaneId,
  FxBus,
  FxGraphState,
  LauncherPerformance,
  LauncherState,
  LoopRegion,
  MacroKnob,
  MixState,
  ModController,
  ModRoute,
  ParameterLink,
  Slice,
  TempoMap,
  TimeSignature,
  TrackFolder,
} from "../types";
import { audioEngine } from "./AudioEngine";
import { getReversedBuffer, getSliceBuffer } from "./bufferUtils";
import { triggerClipVoice } from "./ClipVoice";
import { DRUM_LANES, getDrumPresetGrid, triggerDrumVoice, triggerSynthVoice } from "./DrumSynth";
import {
  ChannelChain,
  TrackRoutingGraph,
  buildLaneRoutingGraph,
  buildTrackRoutingGraph,
  defaultChannelStrip,
  ensureMixState,
  mixerEngine,
  renderArrangementAudio,
  scheduleDuck,
  scheduleOfflineMetronome,
  updateRoutingConnectionTaps,
  updateTrackRoutingGraph,
} from "./MixerEngine";
import {
  ResolvedRoutingConnection,
  RoutingPlan,
  computeRoutingPlan,
  routingTopologySignature,
} from "./routing";
import { extractSidechainHits } from "./mixUtils";
import { pitchModFromStep, resetSynthGlideState } from "./ProSynthEngine";
import {
  prepareInstrumentTracks,
  resetInstrumentPlaybackState,
  triggerInstrumentNote,
  type InstrumentVoiceResult,
} from "../instruments/engine";
import { InstrumentError } from "../instruments/errors";
import { midiNoteToDrumLane } from "../midi/arrangementMidi";
import { NodeGraphEngine } from "./NodeGraphEngine";
import { ensureCreativeWorklets, graphNeedsCreativeWorklets } from "./creative/worklets";
import { encodeWav } from "./WavExporter";
import { buildMasterChain } from "./masterSpec";
import { ensureDynamicsWorklet, graphUsesDynamicsNodes } from "./dynamics/worklet";
import { projectAssets } from "../samples/assetRegistry";
import { clipsInFlightAt, clipsStartingInWindow, eventDeltaBeats, resolveClipPlay } from "../samples/clipScheduler";
import { effectiveClips, referencedTrackAssetIds } from "../arrangement/takes";
import { getAudibleTracks } from "../arrangement/folders";
import { renderCache, type RenderCacheEntry } from "./RenderCache";
import { LEGACY_ASSET_ID, SampleClip } from "../samples/clipModel";
import {
  evalModController,
  resolveTrackParams,
  TrackParamValues,
  type ModulationContext,
} from "../automation/automation";
import { drumHitAt, expandSynthNote } from "../composition/performance";
import {
  buildEffectiveAutomation,
  hitGain,
  hitTranspose,
  hitVelocity,
  liveSourcesForTrack,
  PatternPlaySource,
  patternHitsInWindow,
  patternSourcesForTrack,
  simulateLauncherSources,
  trackHasPatternArrangement,
} from "../patterns/schedule";
import { schedulePatternSourcesOffline } from "./patternRender";
import {
  launcherConfig,
  LaunchPlan,
  LauncherRuntimeSlot,
  LauncherRuntimeSnapshot,
  planLaunchBoundary,
  SceneLauncherRuntime,
} from "../patterns/launcher";
import { beatsPerBar as meterBeatsPerBar } from "../arrangement/meter";
import {
  createRoundRobinState,
  mappingIsActive,
  type RoundRobinState,
} from "../sampler/mappingModel";
import { mappingCoversSlice, resolveMappedEvent } from "../sampler/mappedEvent";
import { scheduleMappedVoice } from "../sampler/voiceGraph";
import {
  beatsPerBar,
  isSwungStep,
  stepInBar,
  stepsPerBar,
  totalBeats as meterTotalBeats,
} from "../arrangement/meter";
import {
  TempoLoopPath,
  TempoSchedule,
  createTempoSchedule,
  elapsedSecondsForBeatDistance,
  scheduleDurationSeconds,
  scheduleSecondsBetween,
  scheduleSecondsPerBeatAt,
  scheduleSecondsAt,
  scheduleBeatAt,
  swingOffsetSeconds,
  tempoMapSignatureFull,
} from "../arrangement/tempoScheduling";

export { evalModController };


export { quantizeBeat } from "./timing";

const TRACK_COLORS = ["#e2e8f0", "#38bdf8", "#a78bfa", "#34d399", "#fb923c", "#f472b6", "#facc15"];

/**
 * Per-track round-robin counters. Live playback keeps one state per track for
 * the whole transport run, so consecutive hits cycle layers exactly like the
 * offline planner does (which uses its own state per bounce).
 */
const liveRoundRobinStates = new Map<string, RoundRobinState>();

function liveRoundRobinState(trackId: string): RoundRobinState {
  let state = liveRoundRobinStates.get(trackId);
  if (!state) {
    state = createRoundRobinState();
    liveRoundRobinStates.set(trackId, state);
  }
  return state;
}

export function resetLiveRoundRobinStates(trackId?: string): void {
  if (trackId) liveRoundRobinStates.delete(trackId);
  else liveRoundRobinStates.clear();
}

/** Neutralized strip for frozen-source playback: strip DSP is already in the buffer. */
const frozenPlaybackStrips = new WeakMap<ChannelStrip, ChannelStrip>();
function frozenPlaybackStrip(strip: ChannelStrip): ChannelStrip {
  const cached = frozenPlaybackStrips.get(strip);
  if (cached) return cached;
  const neutral: ChannelStrip = {
    ...strip,
    inputTrimDb: 0,
    outputTrimDb: 0,
    eq: { ...strip.eq, enabled: false },
    comp: {
      ...strip.comp,
      enabled: false,
      sidechainTrackId: null,
      sidechainDepth: 0,
    },
    sends: { ...strip.sends },
    // The freeze render already contains the insert delay; keep the PDC plan's
    // declared latency but do not delay the playback chain a second time.
    latencySamples: 0,
  };
  frozenPlaybackStrips.set(strip, neutral);
  return neutral;
}

export function createDefaultDawTracks(): DawTrack[] {
  return [
    {
      id: "trk-sampler-1",
      name: "Main Chops",
      type: "sampler",
      color: "#e2e8f0",
      volume: 1.0,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: true,
      mutedBars: [],
      events: [],
    },
    {
      id: "trk-drums-1",
      name: "Main Drums",
      type: "drums",
      color: "#38bdf8",
      volume: 0.72,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: false,
      mutedBars: [],
      drumGrid: getDrumPresetGrid("graduation"),
      mutedDrums: [],
    },
    {
      id: "trk-synth-1",
      name: "Moog 808 Bass",
      type: "synth",
      color: "#a78bfa",
      volume: 0.65,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: false,
      mutedBars: [],
      synthVoice: "moog808",
      synthSteps: [
        { step: 0, midi: 41, velocity: 0.85, lengthSteps: 4 },
        { step: 6, midi: 44, velocity: 0.78, lengthSteps: 3 },
        { step: 10, midi: 48, velocity: 0.82, lengthSteps: 5 },
      ],
    },
    {
      id: "trk-synth-2",
      name: "Juno Pad",
      type: "synth",
      color: "#34d399",
      volume: 0.45,
      pan: 0,
      muted: true,
      solo: false,
      sendToFx: true,
      mutedBars: [],
      synthVoice: "junoPad",
      synthSteps: [
        { step: 0, midi: 53, velocity: 0.7, lengthSteps: 8 },
        { step: 8, midi: 51, velocity: 0.7, lengthSteps: 8 },
      ],
    },
  ];
}

export function createNewDawTrack(type: DawTrackType, index: number, customName?: string): DawTrack {
  const id = `trk-${type}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
  const color = TRACK_COLORS[index % TRACK_COLORS.length];
  if (type === "sampler") {
    return {
      id,
      name: customName || `Sampler ${index + 1}`,
      type: "sampler",
      color,
      volume: 0.95,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: true,
      mutedBars: [],
      events: [],
      slices: [],
      noSample: true,
    };
  }
  if (type === "drums") {
    return {
      id,
      name: customName || `Drums ${index + 1}`,
      type: "drums",
      color,
      volume: 0.7,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: false,
      mutedBars: [],
      drumGrid: getDrumPresetGrid("empty"),
      mutedDrums: [],
    };
  }
  return {
    id,
    name: customName || `Synth ${index + 1}`,
    type: "synth",
    color,
    volume: 0.55,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    mutedBars: [],
    synthVoice: "junoPad",
    synthSteps: [],
  };
}

export interface ArrangementState {
  bpm: number;
  /**
   * Variable-BPM map on the beat timeline. Missing/empty/one-point maps are a
   * constant tempo at `bpm`; the BPM stays the fallback/base tempo for legacy
   * projects and for tempo-map normalization.
   */
  tempoMap?: TempoMap;
  bars: number;
  slices: Slice[];
  tracks: DawTrack[];
  playbackSpeed?: number;
  loopRegion?: LoopRegion;
  swing?: number; // 0 .. 0.65
  metronome?: boolean;
  fxBuses?: FxBus[];
  controllers?: ModController[];
  activeFxBusId?: string;
  /** Drawn breakpoint automation for this project. */
  automation?: AutomationLane[];
  /** Automation write/latch/touch/trim mode (informational for playback). */
  automationMode?: AutomationMode;
  /** Self-contained repeating automation blocks. */
  automationClips?: AutomationClip[];
  /** Macro knobs and their parameter targets. */
  macros?: MacroKnob[];
  /** Modulation-matrix routes. */
  modRoutes?: ModRoute[];
  /** One-way parameter links. */
  parameterLinks?: ParameterLink[];
  /** Project meter (default 4/4, matching legacy projects). */
  timeSignature?: TimeSignature;
  /** Bars of metronome clicked before playback starts (0..2). */
  countInBars?: number;
  /** Channel strips, master strip, send returns and A/B mix snapshots. */
  mix?: MixState;
  /** Scene launcher configuration (scenes, quantum, performance mode). */
  launcher?: LauncherState;
  /**
   * Recorded launcher pass. Offline renders replay this timeline when
   * performance mode is active.
   */
  launcherPerformance?: LauncherPerformance;
  /** Arrangement folders (mute/solo propagate to their child tracks). */
  folders?: TrackFolder[];
}

function getActiveTracks(tracks: DawTrack[], folders: TrackFolder[] = []): DawTrack[] {
  return getAudibleTracks(tracks, folders);
}

/** Whole-bar snap for a NovaSynth pattern length in 16th steps. */
function getSynthPatternSteps(steps: { step: number }[], perBarSteps = 16): number {
  let maxStep = perBarSteps - 1;
  for (const s of steps) if (s.step > maxStep) maxStep = s.step;
  const bars = Math.max(1, Math.ceil((maxStep + 1) / perBarSteps));
  return bars * perBarSteps;
}

type SequencerEventList = NonNullable<DawTrack["events"]>;
type SynthStepList = NonNullable<DawTrack["synthSteps"]>;
type SynthStep = SynthStepList[number];

const EMPTY_DRUM_HITS: DrumLaneId[] = [];
const EMPTY_SYNTH_HITS: SynthStep[] = [];
const EMPTY_LANES: AutomationLane[] = [];
const EMPTY_CONTROLLERS: ModController[] = [];

interface TrackDerived {
  mutedBarsRef?: number[];
  mutedBars: Set<number>;
  eventsRef?: SequencerEventList;
  sortedEvents: SequencerEventList;
  drumGridRef?: DawTrack["drumGrid"];
  drumMutedRef?: DrumLaneId[];
  drumPerBarSteps: number;
  drumPatternBars: number;
  drumHits: DrumLaneId[][];
  synthRef?: SynthStepList;
  synthPerBarSteps: number;
  synthPatLen: number;
  synthHits: SynthStep[][];
}

const trackDerivedCache = new WeakMap<DawTrack, TrackDerived>();

function getTrackDerived(track: DawTrack): TrackDerived {
  let d = trackDerivedCache.get(track);
  if (!d) {
    d = {
      mutedBars: new Set(),
      sortedEvents: [],
      drumPerBarSteps: 0,
      drumPatternBars: 1,
      drumHits: [],
      synthPerBarSteps: 0,
      synthPatLen: 16,
      synthHits: [],
    };
    trackDerivedCache.set(track, d);
  }
  if (d.mutedBarsRef !== track.mutedBars) {
    d.mutedBarsRef = track.mutedBars;
    d.mutedBars = new Set(track.mutedBars || []);
  }
  if (d.eventsRef !== track.events) {
    d.eventsRef = track.events;
    d.sortedEvents = track.events
      ? [...track.events].sort((a, b) => a.beatStart - b.beatStart)
      : [];
  }
  return d;
}

function getDrumPattern(
  track: DawTrack,
  d: TrackDerived,
  perBarSteps: number
): { patternBars: number; hits: DrumLaneId[][] } {
  if (
    d.drumGridRef === track.drumGrid &&
    d.drumMutedRef === track.mutedDrums &&
    d.drumPerBarSteps === perBarSteps &&
    d.drumHits.length > 0
  ) {
    return { patternBars: d.drumPatternBars, hits: d.drumHits };
  }
  const grid = track.drumGrid;
  const muted = new Set(track.mutedDrums || []);
  let longest = 1;
  for (const lane of DRUM_LANES) {
    const len = grid?.[lane.id]?.length ?? 0;
    if (len > longest) longest = len;
  }
  const patternBars = Math.max(1, Math.ceil(longest / perBarSteps));
  const total = patternBars * perBarSteps;
  const hits: DrumLaneId[][] = new Array(total);
  for (let ps = 0; ps < total; ps++) {
    let list: DrumLaneId[] | null = null;
    for (const lane of DRUM_LANES) {
      const arr = grid?.[lane.id];
      if (!arr || arr.length === 0 || muted.has(lane.id)) continue;
      if (arr[ps % arr.length]) {
        if (!list) list = [];
        list.push(lane.id);
      }
    }
    hits[ps] = list || EMPTY_DRUM_HITS;
  }
  d.drumGridRef = track.drumGrid;
  d.drumMutedRef = track.mutedDrums;
  d.drumPerBarSteps = perBarSteps;
  d.drumPatternBars = patternBars;
  d.drumHits = hits;
  return { patternBars, hits };
}

function getSynthPattern(
  track: DawTrack,
  d: TrackDerived,
  perBarSteps: number
): { patLen: number; hits: SynthStep[][] } {
  const steps = track.synthSteps;
  if (
    steps &&
    d.synthRef === steps &&
    d.synthPerBarSteps === perBarSteps &&
    d.synthHits.length > 0
  ) {
    return { patLen: d.synthPatLen, hits: d.synthHits };
  }
  if (!steps || steps.length === 0) {
    d.synthRef = steps;
    d.synthPerBarSteps = perBarSteps;
    d.synthPatLen = perBarSteps;
    d.synthHits = [];
    return { patLen: perBarSteps, hits: [] };
  }
  const patLen = getSynthPatternSteps(steps, perBarSteps);
  const hits: SynthStep[][] = new Array(patLen);
  for (let i = 0; i < patLen; i++) hits[i] = EMPTY_SYNTH_HITS;
  for (const note of steps) {
    const idx = note.step % patLen;
    if (hits[idx] === EMPTY_SYNTH_HITS) hits[idx] = [note];
    else hits[idx].push(note);
  }
  d.synthRef = steps;
  d.synthPerBarSteps = perBarSteps;
  d.synthPatLen = patLen;
  d.synthHits = hits;
  return { patLen, hits };
}

const staticParamsCache = new WeakMap<
  DawTrack,
  { volume: number; pan: number; send: number; params: TrackParamValues }
>();

function modulationActive(modulation?: ModulationContext): boolean {
  return Boolean(
    (modulation?.clips && modulation.clips.length > 0) ||
      (modulation?.macros && modulation.macros.length > 0) ||
      (modulation?.routes && modulation.routes.length > 0) ||
      (modulation?.links && modulation.links.length > 0)
  );
}

function resolveParamsCached(
  track: DawTrack,
  beat: number,
  controllers: ModController[],
  lanes: AutomationLane[],
  modulation?: ModulationContext
): TrackParamValues {
  if (controllers.length === 0 && lanes.length === 0 && !modulationActive(modulation)) {
    const sendBase = track.fxSendLevel ?? 1;
    const cached = staticParamsCache.get(track);
    if (
      cached &&
      cached.volume === track.volume &&
      cached.pan === track.pan &&
      cached.send === sendBase
    ) {
      return cached.params;
    }
    const params = resolveTrackParams(track, beat, controllers, lanes);
    staticParamsCache.set(track, {
      volume: track.volume,
      pan: track.pan,
      send: sendBase,
      params,
    });
    return params;
  }
  return resolveTrackParams(track, beat, controllers, lanes, modulation);
}

/** Shared modulation snapshot for a project state (clips/macros/routes/links). */
function modulationFor(st: ArrangementState): ModulationContext {
  return {
    clips: st.automationClips,
    macros: st.macros,
    routes: st.modRoutes,
    links: st.parameterLinks,
    tracks: st.tracks,
  };
}

function mapElapsedWithBounds(
  anchorSongBeat: number,
  elapsedBeats: number,
  loopStart: number,
  loopEnd: number,
  loopLen: number,
  totalBeats: number
): number {
  const raw = anchorSongBeat + elapsedBeats;
  if (raw >= loopStart && raw < loopEnd) return raw;
  if (raw >= loopEnd) {
    return loopStart + (((raw - loopStart) % loopLen) + loopLen) % loopLen;
  }
  return ((raw % totalBeats) + totalBeats) % totalBeats;
}

function stepInBarFast(beat: number, perBar: number, perBarSteps: number): number {
  const inBar = ((beat % perBar) + perBar) % perBar;
  const step = Math.floor(inBar * 4);
  return step < 0 ? 0 : step > perBarSteps - 1 ? perBarSteps - 1 : step;
}

/**
 * Legacy bounce graph used by `bounceArrangementToWav`/the self-test. Project
 * mixes and agent bounces use the routing-aware MixerEngine path; this helper is
 * kept because it only needs the classic gain/pan/width/FX-split node set.
 */
function routeTrackOutputLegacy(
  ctx: BaseAudioContext,
  master: AudioNode,
  bus: AudioNode | null,
  volume: number,
  pan: number,
  stereoWidth = 1.0,
  send = 1
): {
  node: GainNode;
  panner: StereoPannerNode;
  dryGain: GainNode | null;
  wetGain: GainNode | null;
  extras: AudioNode[];
} {
  const g = ctx.createGain();
  g.gain.value = Math.max(0, Math.min(1.5, volume));
  const p = ctx.createStereoPanner();
  p.pan.value = Math.max(-1, Math.min(1, pan));
  let terminal: AudioNode = p;
  const extras: AudioNode[] = [];
  const w = Math.max(0, Math.min(2, stereoWidth));
  if (Math.abs(w - 1) >= 0.03) {
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    const sameGain = (1 + w) * 0.5;
    const crossGain = (1 - w) * 0.5;
    const lToL = ctx.createGain();
    lToL.gain.value = sameGain;
    const rToL = ctx.createGain();
    rToL.gain.value = crossGain;
    const lToR = ctx.createGain();
    lToR.gain.value = crossGain;
    const rToR = ctx.createGain();
    rToR.gain.value = sameGain;
    p.connect(splitter);
    splitter.connect(lToL, 0).connect(merger, 0, 0);
    splitter.connect(rToL, 1).connect(merger, 0, 0);
    splitter.connect(lToR, 0).connect(merger, 0, 1);
    splitter.connect(rToR, 1).connect(merger, 0, 1);
    terminal = merger;
    extras.push(splitter, merger, lToL, rToL, lToR, rToR);
  }
  g.connect(p);
  if (!bus) {
    terminal.connect(master);
    return { node: g, panner: p, dryGain: null, wetGain: null, extras };
  }
  const dryGain = ctx.createGain();
  dryGain.gain.value = Math.max(0, Math.min(1, 1 - send));
  const wetGain = ctx.createGain();
  wetGain.gain.value = Math.max(0, Math.min(1, send));
  terminal.connect(dryGain).connect(master);
  terminal.connect(wetGain).connect(bus);
  extras.push(dryGain, wetGain);
  return { node: g, panner: p, dryGain, wetGain, extras };
}

export interface LiveTrackBus {
  /** Destination node new voices should connect to. */
  input: GainNode;
  /** Channel fader (post-strip). */
  node: GainNode;
  panner: StereoPannerNode;
  dryGain: GainNode | null;
  wetGain: GainNode | null;
  width: number;
  master: AudioNode;
  bus: AudioNode | null;
  extras: AudioNode[];
  routingGraph: TrackRoutingGraph;
  /** Mixer channel chain wrapping this track. */
  channel: ChannelChain;
  channelKey: string;
  stripRef: ChannelStrip;
  routingConnections: ResolvedRoutingConnection[];
  routingDelays: Map<string, number>;
  trackId: string;
  appliedVcaGain: number;
  /** Last scheduled fader/pan/send values, used to skip identical automation. */
  lastParams?: { volume: number; pan: number; send: number };
  lastParamWhen?: number;
}

/**
 * Persistent per-track live bus: channel strip (trim/EQ3/comp/parallel/sends)
 * -> fader -> pan -> true mid-side width -> one gain/PDC-delay tap per routing
 * matrix connection, plus the FX send split. The same routing graph builder is
 * used by the offline mixer, so a live play and a bounce cannot drift.
 */
export function createLiveTrackBus(
  ctx: AudioContext,
  master: AudioNode,
  bus: AudioNode | null,
  volume: number,
  pan: number,
  width: number,
  send: number,
  strip: ChannelStrip,
  trackId: string,
  channelKey: string,
  connections: ResolvedRoutingConnection[],
  delays: Map<string, number>,
  resolveTarget: (targetId: string) => AudioNode,
  vcaGain = 1
): LiveTrackBus {
  const channel = mixerEngine.getLiveChannel(ctx, trackId, strip, volume, channelKey);
  const routingGraph = buildTrackRoutingGraph(ctx, channel, {
    volume,
    pan,
    stereoWidth: width,
    send,
    fxBus: bus,
    connections,
    delays,
    resolveTarget,
  });
  return {
    input: channel.input,
    node: routingGraph.fader,
    panner: routingGraph.panner,
    dryGain: routingGraph.dryGain,
    wetGain: routingGraph.wetGain,
    width: Math.max(0, Math.min(2, width)),
    master,
    bus,
    extras: routingGraph.nodes,
    routingGraph,
    channel,
    channelKey,
    stripRef: strip,
    routingConnections: connections,
    routingDelays: delays,
    trackId,
    appliedVcaGain: vcaGain,
  };
}

/** Push volume/pan/send and matrix gains onto a live bus at `when`. */
function applyLiveBusParams(
  bus: LiveTrackBus,
  params: TrackParamValues,
  when: number,
  timeConstant = 0.012
) {
  const at = Math.max(0, when);
  const volume = Math.max(0, Math.min(1.5, params.volume));
  const pan = Math.max(-1, Math.min(1, params.pan));
  const send = Math.max(0, Math.min(1, params.send));
  const last = bus.lastParams;
  const ordered = last !== undefined && (bus.lastParamWhen ?? Infinity) <= at + 1e-9;
  if (ordered && last!.volume === volume && last!.pan === pan && last!.send === send) {
    updateRoutingConnectionTaps(
      bus.routingGraph,
      bus.routingConnections,
      bus.routingDelays,
      at,
      timeConstant
    );
    return;
  }
  const fader = bus.node.gain;
  if (!ordered || last!.volume !== volume) {
    fader.setTargetAtTime(volume, at, timeConstant);
  }
  if (!ordered || last!.pan !== pan) {
    bus.panner.pan.setTargetAtTime(pan, at, timeConstant);
  }
  if (bus.dryGain && (!ordered || last!.send !== send)) {
    bus.dryGain.gain.setTargetAtTime(1 - send, at, timeConstant);
  }
  if (bus.wetGain && (!ordered || last!.send !== send)) {
    bus.wetGain.gain.setTargetAtTime(send, at, timeConstant);
  }
  if (bus.channel && bus.stripRef && (!ordered || last!.volume !== volume)) {
    const sends = bus.stripRef.sends;
    const rev = Math.max(0, Math.min(1, sends.reverb || 0)) * volume;
    const dly = Math.max(0, Math.min(1, sends.delay || 0)) * volume;
    bus.channel.sendReverb.gain.setTargetAtTime(rev, at, timeConstant);
    bus.channel.sendDelay.gain.setTargetAtTime(dly, at, timeConstant);
  }
  if (last) {
    last.volume = volume;
    last.pan = pan;
    last.send = send;
  } else {
    bus.lastParams = { volume, pan, send };
  }
  bus.lastParamWhen = at;
  updateTrackRoutingGraph(
    bus.routingGraph,
    {
      volume,
      pan,
      send,
      connections: bus.routingConnections,
      delays: bus.routingDelays,
    },
    at,
    timeConstant
  );
}

export function disposeLiveTrackBus(bus: LiveTrackBus) {
  try {
    mixerEngine.releaseChannel(bus.channelKey);
  } catch {}
  try {
    bus.input.disconnect();
    bus.node.disconnect();
    bus.panner.disconnect();
    if (bus.dryGain) bus.dryGain.disconnect();
    if (bus.wetGain) bus.wetGain.disconnect();
    for (const n of bus.extras) n.disconnect();
  } catch {}
}

function triggerMetronomeClick(ctx: BaseAudioContext, dest: AudioNode, t: number, isDownbeat: boolean) {
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(isDownbeat ? 1320 : 880, t);
  g.gain.setValueAtTime(isDownbeat ? 0.18 : 0.1, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);
  osc.connect(g).connect(dest);
  osc.onended = () => {
    try {
      osc.disconnect();
      g.disconnect();
    } catch {}
  };
  osc.start(t);
  osc.stop(t + 0.038);
}

/** One pre-rendered performance-mix segment (pre-master, usually a chunk). */
export interface CachedPlaybackSegment {
  id: string;
  buffer: AudioBuffer;
  startBeat: number;
  endBeat: number;
}

/** Pre-rendered full/section performance mix handed to the transport. */
export interface CachedPlaybackDescriptor {
  fingerprint: string;
  bpm: number;
  /** Tempo-map signature the segments were rendered with (optional, legacy). */
  tempoSignature?: string;
  sampleRate: number;
  segments: CachedPlaybackSegment[];
}

/**
 * High-precision Unlimited Multi-Track DAW Master Transport & Lookahead Scheduler.
 * Supports scrubbing/seeking to any beat, draggable Loop Region, MPC Swing, Metronome,
 * Per-Bar Playlist Clips (mutedBars), Multi-Bar Synth/Drum patterns, and NovaSynth.
 */
/** Handle for one held live MIDI note. */
export interface LiveMidiNoteHandle {
  trackId: string;
  midi: number;
  /** AudioContext time the note-on was scheduled at. */
  startedAt: number;
  /** Natural end of the scheduled voice (release still cuts earlier). */
  releaseAt: number;
  /** Per-note pitch bend in cents (MPE / pitch wheel). */
  setBendCents: (cents: number) => void;
  /** Per-note pressure 0..1 (channel/poly aftertouch, MPE pressure). */
  setPressure: (value: number) => void;
  /** Per-note timbre 0..1 (MPE slide / CC 74) as a filter offset. */
  setTimbre: (value: number) => void;
  /** Note-off. Safe to call more than once. */
  release: (atTime?: number) => void;
}

export class DawTransport {
  private running = false;
  private startCtxTime = 0;
  private anchorSongBeat = 0; // Song beat corresponding to startCtxTime
  private playheadBeat = 0;
  private lastTickElapsedBeats = -0.001;
  /** Last tempo-map signature, used to re-anchor on a live tempo edit. */
  private lastTempoSignature = "";
  private tempoScheduleCache: {
    map: TempoMap | undefined;
    bpm: number;
    totalBeats: number;
    schedule: TempoSchedule;
  } | null = null;
  private timerId: number | null = null;
  private getState: () => ArrangementState;
  private onBeatUpdate?: (beat: number, step16: number) => void;
  private liveBuses = new Map<string, LiveTrackBus>();
  private liveLaneBuses = new Map<string, { trackId: string; lane: DrumLaneId; input: GainNode; nodes: AudioNode[] }>();
  private routingCache: {
    tracksRef: DawTrack[];
    mixRef: MixState | undefined;
    foldersRef: TrackFolder[] | undefined;
    effectiveMix: MixState;
    plan: RoutingPlan;
  } | null = null;
  private syncedMixRef: MixState | undefined = undefined;
  private syncedTracksRef: DawTrack[] | undefined = undefined;
  private syncedGroupSignature = "";
  private routeCache = new WeakMap<
    DawTrack,
    {
      bus: AudioNode | null;
      master: AudioNode;
      fxDest: AudioNode | null;
      key: string;
      routing: { bus: AudioNode | null; master: AudioNode; key: string };
    }
  >();
  /** Debounced mid-clip resume after scrubbing while the transport runs. */
  private pendingClipResumeAt: number | null = null;
  private pendingClipResumeBeat = 0;
  private performancePlayback: CachedPlaybackDescriptor | null = null;
  /** Scene launcher runtime (quantized launch/stop + follow actions). */
  private launcher = new SceneLauncherRuntime();
  private launcherStateRef: LauncherState | undefined;
  private launcherRevision = 0;
  private launcherActiveCache: {
    revision: number;
    byTrack: Map<string, LauncherRuntimeSlot>;
  } | null = null;
  private launcherSnapshot: LauncherRuntimeSnapshot | null = null;
  private onLauncherChange?: (snapshot: LauncherRuntimeSnapshot) => void;
  /** Effective lanes = project automation + pattern automation for the active sources. */
  private effectiveAutomationCache: {
    tracksRef: DawTrack[];
    baseRef: AutomationLane[] | undefined;
    revision: number;
    lanes: AutomationLane[];
  } | null = null;
  private patternScheduleCache: {
    tracksRef: DawTrack[];
    baseRef: AutomationLane[] | undefined;
    launcherRev: number;
    totalBeats: number;
    sourcesByTrack: Map<string, PatternPlaySource[]>;
    lanes: AutomationLane[];
  } | null = null;
  /** True when the current playhead is inside a cached performance segment. */
  private lastPlayheadCached = false;

  // Steady-state scheduler caches keyed by immutable state references.
  private lanesCache: {
    ref: AutomationLane[] | undefined;
    any: boolean;
    byTrack: Map<string, AutomationLane[]>;
  } | null = null;
  private ctrlsCache: {
    ref: ModController[] | undefined;
    byTrack: Map<string, ModController[]>;
  } | null = null;
  private activeCache: {
    tracks: DawTrack[];
    folders: TrackFolder[] | undefined;
    folderState: string;
    refs: DawTrack[];
    solo: boolean[];
    muted: boolean[];
    plan: RoutingPlan;
    active: DawTrack[];
    samplers: DawTrack[];
    drums: DawTrack[];
    synths: DawTrack[];
  } | null = null;
  private sidechainCache: {
    mix: MixState | undefined;
    tracks: DawTrack[];
    totalBeats: number;
    entries: Array<{
      targetId: string;
      depth: number;
      release: number;
      hits: number[];
    }>;
  } | null = null;
  private prepCache: {
    active: NonNullable<DawTransport["activeCache"]>;
    perBarSteps: number;
    lanesRef: AutomationLane[] | undefined;
    ctrlsRef: ModController[] | undefined;
    mixRef: MixState | undefined;
    drums: Array<{
      track: DawTrack;
      derived: TrackDerived;
      pattern: { patternBars: number; hits: DrumLaneId[][] };
      lanes: AutomationLane[];
      ctrls: ModController[];
      strip: ChannelStrip | undefined;
    }>;
    synths: Array<{
      track: DawTrack;
      derived: TrackDerived;
      pattern: { patLen: number; hits: SynthStep[][] };
      lanes: AutomationLane[];
      ctrls: ModController[];
      strip: ChannelStrip | undefined;
    }>;
  } | null = null;

  private getSchedulePreps(
    active: NonNullable<DawTransport["activeCache"]>,
    perBarSteps: number,
    lanes: AutomationLane[] | undefined,
    controllers: ModController[] | undefined,
    mix: MixState | undefined
  ) {
    const cached = this.prepCache;
    if (
      cached &&
      cached.active === active &&
      cached.perBarSteps === perBarSteps &&
      cached.lanesRef === lanes &&
      cached.ctrlsRef === controllers &&
      cached.mixRef === mix
    ) {
      return cached;
    }
    const laneIndex = this.getLaneIndex(lanes);
    const drums = active.drums.map((track) => {
      const derived = getTrackDerived(track);
      return {
        track,
        derived,
        pattern: track.drumGrid
          ? getDrumPattern(track, derived, perBarSteps)
          : { patternBars: 1, hits: [] as DrumLaneId[][] },
        lanes: laneIndex.byTrack.get(track.id) || EMPTY_LANES,
        ctrls: this.getTrackControllers(controllers, track.id),
        strip: mix?.strips?.[track.id],
      };
    });
    const synths = active.synths.map((track) => {
      const derived = getTrackDerived(track);
      return {
        track,
        derived,
        pattern:
          track.synthSteps && track.synthSteps.length > 0
            ? getSynthPattern(track, derived, perBarSteps)
            : { patLen: perBarSteps, hits: [] as SynthStep[][] },
        lanes: laneIndex.byTrack.get(track.id) || EMPTY_LANES,
        ctrls: this.getTrackControllers(controllers, track.id),
        strip: mix?.strips?.[track.id],
      };
    });
    this.prepCache = {
      active,
      perBarSteps,
      lanesRef: lanes,
      ctrlsRef: controllers,
      mixRef: mix,
      drums,
      synths,
    };
    return this.prepCache;
  }

  private getLaneIndex(lanes: AutomationLane[] | undefined) {
    if (this.lanesCache && this.lanesCache.ref === lanes) return this.lanesCache;
    const byTrack = new Map<string, AutomationLane[]>();
    let any = false;
    if (lanes) {
      for (const lane of lanes) {
        if (!lane.enabled || lane.points.length === 0) continue;
        any = true;
        const list = byTrack.get(lane.trackId);
        if (list) list.push(lane);
        else byTrack.set(lane.trackId, [lane]);
      }
    }
    this.lanesCache = { ref: lanes, any, byTrack };
    return this.lanesCache;
  }

  private getTrackLanes(lanes: AutomationLane[] | undefined, trackId: string): AutomationLane[] {
    return this.getLaneIndex(lanes).byTrack.get(trackId) || EMPTY_LANES;
  }

  private getControllerIndex(controllers: ModController[] | undefined) {
    if (this.ctrlsCache && this.ctrlsCache.ref === controllers) return this.ctrlsCache;
    const byTrack = new Map<string, ModController[]>();
    if (controllers) {
      for (const ctrl of controllers) {
        if (!ctrl.enabled) continue;
        const list = byTrack.get(ctrl.targetTrackId);
        if (list) list.push(ctrl);
        else byTrack.set(ctrl.targetTrackId, [ctrl]);
      }
    }
    this.ctrlsCache = { ref: controllers, byTrack };
    return this.ctrlsCache;
  }

  private getTrackControllers(
    controllers: ModController[] | undefined,
    trackId: string
  ): ModController[] {
    return this.getControllerIndex(controllers).byTrack.get(trackId) || EMPTY_CONTROLLERS;
  }

  private getActiveTracksCached(
    tracks: DawTrack[],
    plan: RoutingPlan,
    folders?: TrackFolder[]
  ) {
    const folderState = folders
      ? folders
          .map(
            (f) =>
              `${f.id}:${f.muted ? 1 : 0}:${f.solo ? 1 : 0}:${f.collapsed ? 1 : 0}:${f.parentId || ""}`
          )
          .join("|")
      : "";
    const cached = this.activeCache;
    if (
      cached &&
      cached.tracks === tracks &&
      cached.plan === plan &&
      cached.folders === folders &&
      cached.folderState === folderState &&
      cached.refs.length === tracks.length
    ) {
      let same = true;
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        if (t !== cached.refs[i] || t.solo !== cached.solo[i] || t.muted !== cached.muted[i]) {
          same = false;
          break;
        }
      }
      if (same) return cached;
    }
    const active = tracks.filter((t) => plan.audibleTracks.has(t.id));
    const entry = {
      tracks,
      folders,
      folderState,
      refs: tracks.slice(),
      solo: tracks.map((t) => t.solo),
      muted: tracks.map((t) => t.muted),
      plan,
      active,
      samplers: active.filter((t) => t.type === "sampler"),
      drums: active.filter((t) => t.type === "drums"),
      synths: active.filter((t) => t.type === "synth"),
    };
    this.activeCache = entry;
    return entry;
  }

  private getSidechainEntries(mix: MixState | undefined, tracks: DawTrack[], totalBeats: number) {
    const cached = this.sidechainCache;
    if (
      cached &&
      cached.mix === mix &&
      cached.tracks === tracks &&
      cached.totalBeats === totalBeats
    ) {
      return cached.entries;
    }
    const entries: Array<{
      targetId: string;
      depth: number;
      release: number;
      hits: number[];
    }> = [];
    if (mix) {
      const hitCache = new Map<string, number[]>();
      for (const targetTrack of tracks) {
        const strip = mix.strips[targetTrack.id];
        if (
          !strip?.comp.enabled ||
          !strip.comp.sidechainTrackId ||
          strip.comp.sidechainDepth <= 0.005
        ) {
          continue;
        }
        const source = tracks.find((t) => t.id === strip.comp.sidechainTrackId);
        if (!source) continue;
        let hits = hitCache.get(source.id);
        if (!hits) {
          hits = extractSidechainHits(source, totalBeats);
          hitCache.set(source.id, hits);
        }
        entries.push({
          targetId: targetTrack.id,
          depth: strip.comp.sidechainDepth,
          release: strip.comp.sidechainRelease,
          hits,
        });
      }
    }
    this.sidechainCache = { mix, tracks, totalBeats, entries };
    return entries;
  }

  /**
   * Decoded buffer for a sampler track's default asset. Falls back to the
   * legacy global buffer so pre-migration projects keep working.
   */
  private resolveTrackBuffer(track: ArrangementState["tracks"][number]): AudioBuffer | null {
    // An explicit per-track asset must never silently play a different sample:
    // if it is missing/unloaded the track is silent (the UI marks it "missing").
    if (track.noSample) return null;
    if (track.assetId) return projectAssets.getBuffer(track.assetId);
    return projectAssets.getBuffer(LEGACY_ASSET_ID) || audioEngine.getBuffer();
  }

  private resolveClipBuffer(assetId: string): AudioBuffer | null {
    return projectAssets.getBuffer(assetId);
  }

  /** Cached routing/PDC plan for the current state references. */
  private getRoutingPlan(st: ArrangementState): RoutingPlan {
    const cached = this.routingCache;
    if (
      cached &&
      cached.tracksRef === st.tracks &&
      cached.mixRef === st.mix &&
      cached.foldersRef === st.folders
    ) {
      return cached.plan;
    }
    const effectiveMix = ensureMixState(st.mix, st.tracks);
    const plan = computeRoutingPlan(st.tracks, effectiveMix, st.folders || []);
    this.routingCache = {
      tracksRef: st.tracks,
      mixRef: st.mix,
      foldersRef: st.folders,
      effectiveMix,
      plan,
    };
    return plan;
  }

  /** Creates/updates the live group bus graph once per state edit. */
  private syncLiveGroupsFor(st: ArrangementState, plan: RoutingPlan): void {
    const ctx = audioEngine.getContext();
    const master = audioEngine.getMasterOutput();
    if (!ctx || !master) return;
    const signature = routingTopologySignature(plan.routing);
    if (
      this.syncedMixRef === st.mix &&
      this.syncedTracksRef === st.tracks &&
      this.syncedGroupSignature === signature
    ) {
      return;
    }
    const strips = this.routingCache?.effectiveMix.strips ?? st.mix?.strips ?? {};
    const rebuilt = mixerEngine.syncLiveGroups(ctx, master, plan.routing, strips, plan);
    if (rebuilt) this.disposeLiveBuses();
    this.applyVcaGainsToLiveBuses(ctx, plan);
    this.syncedMixRef = st.mix;
    this.syncedTracksRef = st.tracks;
    this.syncedGroupSignature = signature;
  }

  /** VCA moves apply to already-sounding voices, not just the next scheduled hit. */
  private applyVcaGainsToLiveBuses(ctx: AudioContext, plan: RoutingPlan): void {
    const at = ctx.currentTime;
    for (const bus of this.liveBuses.values()) {
      const next = plan.vcaGain.get(bus.trackId) ?? 1;
      if (next === bus.appliedVcaGain) continue;
      const previous = Math.max(1e-9, bus.appliedVcaGain);
      const base = bus.lastParams
        ? bus.lastParams.volume / previous
        : bus.node.gain.value / previous;
      const volume = Math.max(0, Math.min(1.5, base * next));
      bus.node.gain.setTargetAtTime(volume, at, 0.012);
      if (bus.lastParams) bus.lastParams.volume = volume;
      bus.appliedVcaGain = next;
      mixerEngine.getLiveChannel(ctx, bus.trackId, bus.stripRef, volume, bus.channelKey);
    }
  }

  private resolveLiveTarget(targetId: string, master: AudioNode): AudioNode {
    if (targetId === "master") return master;
    return mixerEngine.getLiveGroupInput(targetId) ?? master;
  }

  /**
   * Bus resolution for one track (was a closure inside tick()). Lifted so clip
   * scheduling — including the mid-clip resume path — routes identically.
   */
  private resolveBus(
    track: ArrangementState["tracks"][number],
    st: ArrangementState,
    masterDest: AudioNode,
    fxDest: AudioNode | null
  ): { bus: AudioNode | null; master: AudioNode; key: string } {
    const defaultFxBusId = st.fxBuses?.[0]?.id || "fx-1";
    const busId =
      track.fxBusId && track.fxBusId !== "dry"
        ? track.fxBusId
        : track.sendToFx
          ? defaultFxBusId
          : "dry";
    let bus: AudioNode | null = null;
    let key = "dry";
    if (busId !== "dry") {
      const input = audioEngine.getBusInput(busId);
      if (input) {
        bus = input;
        key = `bus:${busId}`;
      } else if (track.sendToFx && fxDest) {
        bus = fxDest;
        key = "fx:main";
      }
    }
    const cached = this.routeCache.get(track);
    if (
      cached &&
      cached.bus === bus &&
      cached.master === masterDest &&
      cached.fxDest === fxDest &&
      cached.key === key
    ) {
      return cached.routing;
    }
    const routing = { bus, master: masterDest, key };
    this.routeCache.set(track, { bus, master: masterDest, fxDest, key, routing });
    return routing;
  }

  /**
   * Schedules one sample clip. Looks up the clip's asset buffer, resolves the
   * shared clip timing (trim/offset/rate/fades) and hands it to the shared
   * ClipVoice trigger that the offline bounce also uses.
   */
  private triggerClip(
    track: ArrangementState["tracks"][number],
    clip: SampleClip,
    when: number,
    st: ArrangementState,
    masterDest: AudioNode,
    routing?: { bus: AudioNode | null; master: AudioNode; key: string },
    atBeat?: number
  ): void {
    const ctx = audioEngine.getContext();
    if (!ctx) return;
    const buffer = this.resolveClipBuffer(clip.assetId);
    if (!buffer) return;

    const play = resolveClipPlay(clip, {
      bpm: st.bpm,
      tempoMap: st.tempoMap,
      totalBeats: meterTotalBeats(st.bars, st.timeSignature),
      playbackSpeed: st.playbackSpeed,
      assetDurationSec: buffer.duration,
      atBeat: atBeat ?? clip.startBeat,
    });
    if (!play) return;

    const route = routing ?? this.resolveBus(track, st, masterDest, audioEngine.getFxInput() || masterDest);
    const params = resolveParamsCached(
      track,
      clip.startBeat,
      this.getTrackControllers(st.controllers, track.id),
      this.getTrackLanes(st.automation, track.id),
      modulationFor(st)
    );
    const trackBus = this.getLiveTrackBus(
      ctx,
      track,
      route,
      params,
      when,
      st.mix?.strips?.[track.id]
    );
    const sourceBuffer = clip.reverse
      ? audioEngine.getReversedBufferFor(buffer) || buffer
      : buffer;

    audioEngine.triggerSampleClip(play, {
      buffer: sourceBuffer,
      dest: trackBus,
      when,
      voiceKey: `clip:${track.id}:${clip.id}`,
    });
  }

  /**
   * Starts clips that are already sounding at `fromBeat` (seek into the middle
   * of a clip). Without this a scrub into a 4-bar loop sample would stay silent
   * until the next loop pass.
   */
  /**
   * On a transport loop jump, long clips that span the brace must be re-seeked
   * to the loop start (a normal DAW retriggers them); clips shorter than the
   * loop are retriggered by the regular window scheduling at their own start.
   */
  private scheduleClipsAtLoopWrap(
    segStartBeat: number,
    winStart: number,
    loopStart: number,
    loopEnd: number,
    schedule: TempoSchedule,
    anchorSongBeat: number,
    loopPath: TempoLoopPath,
    st: ArrangementState,
    masterDest: AudioNode,
    activeTracks: ArrangementState["tracks"]
  ): void {
    const ctx = audioEngine.getContext();
    if (!ctx) return;
    const wrapDelta = loopEnd - segStartBeat;
    if (!(wrapDelta > 0)) return;
    // Everything from before the jump must stop; otherwise a clip that started
    // before the loop end keeps sounding over the new pass.
    audioEngine.stopVoicesByPrefix("clip:", 0.006);
    const when =
      this.startCtxTime +
      elapsedSecondsForBeatDistance(schedule, anchorSongBeat, winStart + wrapDelta, loopPath);
    audioEngine.stopVoicesByPrefix("freeze:", 0.006);
    this.scheduleFrozenTracks(loopStart, when);
    const atBeat = loopStart + 0.0001;
    const totalBeats = Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
    const patternSchedule = this.getPatternSchedule(st, totalBeats);
    const performanceMode = this.launcher.isPerformanceMode();
    for (const track of activeTracks) {
      if (track.type !== "sampler") continue;
      const trackClips = effectiveClips(track, st.bpm, st.playbackSpeed ?? 1);
      if (trackClips.length === 0) continue;
      if (performanceMode || (patternSchedule.sourcesByTrack.get(track.id)?.length || 0) > 0) continue;
      if (this.getFrozenEntry(track)) continue;
      if (track.volume <= 0.005) continue;
      const mutedBars = getTrackDerived(track).mutedBars;
      const routing = this.resolveBus(track, st, masterDest, audioEngine.getFxInput());
      for (const clip of clipsInFlightAt(trackClips, atBeat)) {
        if (mutedBars.has(Math.floor(clip.startBeat / 4))) continue;
        this.triggerClip(track, clip, when, st, masterDest, routing, atBeat);
      }
    }
  }

  private scheduleClipResumes(fromBeat: number): void {
    const ctx = audioEngine.getContext();
    const masterDest = audioEngine.getMasterOutput();
    if (!ctx || !masterDest) return;
    const st = this.getState();
    const plan = this.getRoutingPlan(st);
    this.syncLiveGroupsFor(st, plan);
    const activeTracks = this.getActiveTracksCached(st.tracks, plan, st.folders).active;
    const when = Math.max(ctx.currentTime + 0.02, this.startCtxTime + 0.01);
    const totalBeats = Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
    const patternSchedule = this.getPatternSchedule(st, totalBeats);
    const performanceMode = this.launcher.isPerformanceMode();
    for (const track of activeTracks) {
      if (track.type !== "sampler") continue;
      const trackClips = effectiveClips(track, st.bpm, st.playbackSpeed ?? 1);
      if (trackClips.length === 0) continue;
      if (performanceMode || (patternSchedule.sourcesByTrack.get(track.id)?.length || 0) > 0) continue;
      if (this.getFrozenEntry(track)) continue;
      if (track.volume <= 0.005) continue;
      const mutedBars = getTrackDerived(track).mutedBars;
      const routing = this.resolveBus(track, st, masterDest, audioEngine.getFxInput());
      for (const clip of clipsInFlightAt(trackClips, fromBeat)) {
        if (mutedBars.has(Math.floor(clip.startBeat / 4))) continue;
        this.triggerClip(track, clip, when, st, masterDest, routing, fromBeat);
      }
    }
  }

  private getLiveTrackBus(
    ctx: AudioContext,
    track: ArrangementState["tracks"][number],
    routing: { bus: AudioNode | null; master: AudioNode; key: string },
    params: TrackParamValues,
    when?: number,
    strip?: ChannelStrip,
    plan?: RoutingPlan
  ): AudioNode {
    const resolvedPlan = plan ?? this.getRoutingPlan(this.getState());
    const width = Math.max(0, Math.min(2, track.stereoWidth ?? 1));
    const connections = resolvedPlan.connectionsBySource.get(track.id) ?? [];
    const delays = resolvedPlan.delaysByConnectionId;
    const connectionKey = connections
      .map((c) => `${c.id}>${c.targetId}>${c.tap}>${delays.get(c.id) ?? 0}`)
      .join("|");
    // One bus per track + output topology. Fader/pan/VCA edits update in place;
    // matrix topology or PDC-delay changes rebuild the graph.
    const key = `${track.id}:${routing.key}:${connectionKey}`;
    const vcaGain = resolvedPlan.vcaGain.get(track.id) ?? 1;
    const effective: TrackParamValues = {
      ...params,
      volume: Math.max(0, Math.min(1.5, params.volume * vcaGain)),
    };
    const resolvedStrip = strip ?? defaultChannelStrip(track.id);
    let bus = this.liveBuses.get(key);
    if (
      !bus ||
      bus.bus !== routing.bus ||
      bus.master !== routing.master ||
      Math.abs(bus.width - width) > 0.03
    ) {
      // Routing changed: drop every other bus for this track so the old output
      // path cannot keep sounding alongside the new matrix.
      for (const [otherKey, other] of Array.from(this.liveBuses.entries())) {
        if (otherKey === key) continue;
        if (!otherKey.startsWith(`${track.id}:`)) continue;
        disposeLiveTrackBus(other);
        this.liveBuses.delete(otherKey);
      }
      if (bus) disposeLiveTrackBus(bus);
      bus = createLiveTrackBus(
        ctx,
        routing.master,
        routing.bus,
        effective.volume,
        effective.pan,
        width,
        effective.send,
        resolvedStrip,
        track.id,
        key,
        connections,
        delays,
        (targetId) => this.resolveLiveTarget(targetId, routing.master),
        vcaGain
      );
      this.liveBuses.set(key, bus);
    } else {
      bus.routingConnections = connections;
      bus.routingDelays = delays;
      bus.stripRef = resolvedStrip;
      bus.appliedVcaGain = vcaGain;
      // Strip edits and VCA changes are pushed through the existing chain.
      mixerEngine.getLiveChannel(ctx, track.id, resolvedStrip, effective.volume, bus.channelKey);
    }
    // Schedule the level/pan at the hit time so lookahead-scheduled steps are
    // modulated where they actually sound (offline bounce automates the same way).
    applyLiveBusParams(bus, effective, when ?? ctx.currentTime);
    return bus.input;
  }

  /** Live multi-out lane tap (null when the lane uses the instrument bus). */
  private getLiveLaneBus(
    ctx: AudioContext,
    track: ArrangementState["tracks"][number],
    lane: DrumLaneId,
    plan: RoutingPlan,
    master: AudioNode
  ): GainNode | null {
    const connections = plan.laneConnectionsByTrack.get(track.id)?.get(lane);
    if (!connections || connections.length === 0) return null;
    const signature = connections
      .map(
        (c) =>
          `${c.id}>${c.targetId}>${c.gain}>${plan.delaysByLaneConnectionId.get(c.id) ?? 0}`
      )
      .join("|");
    const key = `${track.id}:${lane}:${signature}`;
    let bus = this.liveLaneBuses.get(key);
    if (!bus) {
      for (const [otherKey, other] of Array.from(this.liveLaneBuses.entries())) {
        if (otherKey === key) continue;
        if (other.trackId !== track.id || other.lane !== lane) continue;
        for (const node of other.nodes) {
          try {
            node.disconnect();
          } catch {}
        }
        this.liveLaneBuses.delete(otherKey);
      }
      const graph = buildLaneRoutingGraph(
        ctx,
        connections,
        plan.delaysByLaneConnectionId,
        (targetId) => this.resolveLiveTarget(targetId, master)
      );
      bus = { trackId: track.id, lane, input: graph.input, nodes: graph.nodes };
      this.liveLaneBuses.set(key, bus);
    }
    return bus.input;
  }

  private disposeLiveBuses() {
    for (const b of this.liveBuses.values()) disposeLiveTrackBus(b);
    this.liveBuses.clear();
    for (const lane of this.liveLaneBuses.values()) {
      for (const node of lane.nodes) {
        try {
          node.disconnect();
        } catch {}
      }
    }
    this.liveLaneBuses.clear();
  }

  constructor(
    getState: () => ArrangementState,
    onBeatUpdate?: (beat: number, step16: number) => void
  ) {
    this.getState = getState;
    this.onBeatUpdate = onBeatUpdate;
  }

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Plays a GM drum note (36 kick, 38 snare, 42 closed hat …) on a drum track
   * with the same bus/routing as sequenced drums. Returns false when the note
   * is not mapped to a CrateLab lane.
   */
  triggerLiveDrumNote(trackId: string, midi: number, velocity = 0.9): boolean {
    const lane = midiNoteToDrumLane(midi);
    if (!lane) return false;
    const st = this.getState();
    const track = st.tracks.find((candidate) => candidate.id === trackId);
    if (!track || track.type !== "drums") return false;
    if (track.muted) return false;
    if (st.tracks.some((candidate) => candidate.solo) && !track.solo) return false;
    if (track.mutedDrums?.includes(lane)) return false;
    const ctx = audioEngine.ensureContext();
    const masterDest = audioEngine.getMasterOutput();
    if (!masterDest) return false;
    const routing = this.resolveBus(
      track,
      st,
      masterDest,
      audioEngine.getFxInput() || masterDest
    );
    const params = resolveTrackParams(
      track,
      this.playheadBeat,
      this.getTrackControllers(st.controllers, track.id),
      this.getTrackLanes(st.automation, track.id)
    );
    const bus = this.getLiveTrackBus(
      ctx,
      track,
      routing,
      params,
      ctx.currentTime,
      st.mix?.strips?.[track.id]
    );
    triggerDrumVoice(ctx, bus, lane, ctx.currentTime, Math.max(0.01, Math.min(1, velocity)));
    return true;
  }

  /**
   * Plays a held MIDI note on a track using the same routing, channel strip and
   * instrument resolver as sequenced playback. Returns a live handle so MIDI
   * note-off, pitch bend and aftertouch can shape the note while it sounds.
   * Returns null when the track cannot currently be heard (missing/muted/solo).
   */
  triggerLiveMidiNote(
    trackId: string,
    midi: number,
    velocity = 0.8
  ): LiveMidiNoteHandle | null {
    const st = this.getState();
    const track = st.tracks.find((candidate) => candidate.id === trackId);
    if (!track || track.type !== "synth") return null;
    if (track.muted) return null;
    if (st.tracks.some((candidate) => candidate.solo) && !track.solo) return null;
    const ctx = audioEngine.ensureContext();
    const masterDest = audioEngine.getMasterOutput();
    if (!masterDest) return null;
    const routing = this.resolveBus(
      track,
      st,
      masterDest,
      audioEngine.getFxInput() || masterDest
    );
    const beat = this.playheadBeat;
    const params = resolveTrackParams(
      track,
      beat,
      this.getTrackControllers(st.controllers, track.id),
      this.getTrackLanes(st.automation, track.id)
    );
    const bus = this.getLiveTrackBus(
      ctx,
      track,
      routing,
      params,
      ctx.currentTime,
      st.mix?.strips?.[track.id]
    );
    const noteMidi = Math.max(0, Math.min(127, Math.round(midi)));
    const instrument = track.instrument;
    const now = ctx.currentTime;

    if (instrument && instrument.enabled !== false) {
      let voice: InstrumentVoiceResult;
      try {
        voice = triggerInstrumentNote(ctx, bus, instrument, {
          midi: noteMidi,
          velocity: Math.max(0.01, Math.min(1, velocity)),
          // Long gate: MIDI note-off releases the expression stage explicitly.
          durationSec: 120,
          startTime: now,
          trackKey: `midi:${track.id}`,
        });
      } catch (error) {
        if (error instanceof InstrumentError && error.code === "content-not-loaded") {
          void prepareInstrumentTracks(ctx, [track], { throwOnError: false });
        } else {
          throw error;
        }
        return null;
      }
      let pressure = 0.5;
      let bendCents = 0;
      const handle: LiveMidiNoteHandle = {
        trackId: track.id,
        midi: noteMidi,
        startedAt: now,
        releaseAt: voice.endTime,
        setBendCents: (cents: number) => {
          bendCents = Math.max(-2400, Math.min(2400, cents));
          voice.control.detune.setTargetAtTime(bendCents, ctx.currentTime, 0.008);
        },
        setPressure: (value: number) => {
          pressure = Math.max(0, Math.min(1, value));
          voice.control.gain.setTargetAtTime(0.55 + pressure * 0.65, ctx.currentTime, 0.012);
        },
        setTimbre: (value: number) => {
          const timbre = Math.max(0, Math.min(1, value));
          voice.control.timbre.setTargetAtTime((timbre - 0.5) * 9000, ctx.currentTime, 0.02);
        },
        release: (atTime?: number) => {
          voice.control.release(atTime ?? ctx.currentTime, 0.12);
        },
      };
      return handle;
    }

    // NovaSynth fallback: a gate node around the normal synth voice gives MIDI
    // note-off a real envelope without changing the NovaSynth DSP path.
    const gate = ctx.createGain();
    gate.gain.value = 1;
    gate.connect(bus);
    triggerSynthVoice(
      ctx,
      gate,
      noteMidi,
      track.synthVoice || "moog808",
      120,
      now,
      Math.max(0.01, Math.min(1, velocity)),
      track.synthPatch,
      `midi:${track.id}`,
      undefined
    );
    let released = false;
    return {
      trackId: track.id,
      midi: noteMidi,
      startedAt: now,
      releaseAt: now + 120,
      setBendCents: () => {},
      setPressure: () => {},
      setTimbre: () => {},
      release: (atTime?: number) => {
        if (released) return;
        released = true;
        const at = atTime ?? ctx.currentTime;
        gate.gain.cancelScheduledValues(at);
        gate.gain.setValueAtTime(gate.gain.value, at);
        gate.gain.linearRampToValueAtTime(0.0001, at + 0.08);
        const timer = setTimeout(() => {
          try {
            gate.disconnect();
          } catch {}
        }, 140) as unknown as { unref?: () => void };
        if (typeof timer.unref === "function") timer.unref();
      },
    };
  }

  /** True while the metronome count-in is still ticking before bar 1. */
  isCountingIn(): boolean {
    if (!this.running) return false;
    const ctx = audioEngine.getContext();
    return Boolean(ctx && ctx.currentTime < this.startCtxTime);
  }

  getCurrentBeat(): number {
    return this.playheadBeat;
  }

  // -------------------------------------------------------------------------
  // Scene launcher
  // -------------------------------------------------------------------------

  setLauncherChangeHandler(handler?: (snapshot: LauncherRuntimeSnapshot) => void): void {
    this.onLauncherChange = handler;
  }

  getLauncherSnapshot(): LauncherRuntimeSnapshot {
    return this.launcherSnapshot || this.launcher.getSnapshot();
  }

  /** Recorded launch pass for offline renders. */
  getLauncherPerformance(): LauncherPerformance {
    return this.launcher.getPerformance();
  }

  /** Clears active/pending slots and the recorded pass (new project/session). */
  resetLauncher(keepPerformanceMode = true): void {
    this.launcher.reset(keepPerformanceMode);
    this.launcherRevision++;
    this.launcherActiveCache = null;
    this.effectiveAutomationCache = null;
    this.patternScheduleCache = null;
    this.notifyLauncher();
  }

  /** Installs/refreshes scenes from project state without dropping active slots. */
  private syncLauncherState(st: ArrangementState): void {
    const prev = this.launcherStateRef;
    const next = st.launcher;
    const changed =
      !prev ||
      prev.scenes !== next?.scenes ||
      prev.quantizeBeats !== next?.quantizeBeats ||
      prev.performanceMode !== next?.performanceMode;
    if (!changed) return;
    this.launcherStateRef = next;
    this.launcher.setConfig(launcherConfig(next, meterBeatsPerBar(st.timeSignature)));
    this.launcherRevision++;
    this.launcherActiveCache = null;
    this.effectiveAutomationCache = null;
    this.patternScheduleCache = null;
    this.notifyLauncher();
  }

  private notifyLauncher(): void {
    this.launcherSnapshot = this.launcher.getSnapshot();
    this.onLauncherChange?.(this.launcherSnapshot);
  }

  private getLauncherActiveMap(): Map<string, LauncherRuntimeSlot> {
    if (this.launcherActiveCache?.revision === this.launcherRevision) {
      return this.launcherActiveCache.byTrack;
    }
    const byTrack = new Map<string, LauncherRuntimeSlot>();
    for (const slot of this.launcher.getActive()) byTrack.set(slot.trackId, slot);
    this.launcherActiveCache = { revision: this.launcherRevision, byTrack };
    return byTrack;
  }

  private boundaryPlan(st: ArrangementState): LaunchPlan {
    const ctx = audioEngine.getContext();
    const { loopStart, loopEnd } = this.getLoopBounds(st);
    // Convert wall-clock time back to elapsed beats through the tempo map, so
    // quantized launches stay on the musical grid at any tempo (a constant
    // seconds-per-beat conversion drifts as soon as the map has a ramp).
    let elapsed = 0;
    if (ctx) {
      const totalBeats = Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
      const schedule = this.getTempoSchedule(st, totalBeats);
      const anchorSeconds = scheduleSecondsAt(schedule, this.anchorSongBeat);
      const absoluteNowBeat = scheduleBeatAt(
        schedule,
        anchorSeconds + Math.max(0, ctx.currentTime - this.startCtxTime)
      );
      elapsed = Math.max(0, absoluteNowBeat - this.anchorSongBeat);
    }
    return planLaunchBoundary({
      currentElapsed: elapsed,
      currentBeat: this.playheadBeat,
      quantumBeats: this.launcher.getConfig().quantizeBeats,
      loopStart,
      loopEnd,
    });
  }

  private immediateSceneActivation(sceneId: string): void {
    const scene = this.launcher.getConfig().scenes.find((entry) => entry.id === sceneId);
    if (!scene) return;
    for (const [trackId, slot] of Object.entries(scene.slots || {})) {
      if (!slot?.patternId) continue;
      this.launcher.activateNow(trackId, sceneId, this.playheadBeat, 0);
    }
    this.launcherRevision++;
    this.launcherActiveCache = null;
    this.effectiveAutomationCache = null;
    this.patternScheduleCache = null;
    this.notifyLauncher();
  }

  launchScene(sceneId: string): void {
    const st = this.getState();
    this.syncLauncherState(st);
    if (!this.launcher.getConfig().scenes.some((scene) => scene.id === sceneId)) {
      throw new Error(`Unknown scene: ${sceneId}`);
    }
    if (!this.running) {
      this.start();
      this.immediateSceneActivation(sceneId);
      return;
    }
    const bpm = Math.max(40, Math.min(240, st.bpm || 94));
    this.launcher.launchScene(sceneId, this.boundaryPlan(st));
    this.notifyLauncher();
  }

  launchSlot(trackId: string, sceneId: string): void {
    const st = this.getState();
    this.syncLauncherState(st);
    if (!this.running) {
      const scene = this.launcher.getConfig().scenes.find((entry) => entry.id === sceneId);
      if (!scene?.slots?.[trackId]?.patternId) return;
      this.start();
      this.launcher.activateNow(trackId, sceneId, this.playheadBeat, 0);
      this.launcherRevision++;
      this.launcherActiveCache = null;
      this.effectiveAutomationCache = null;
      this.patternScheduleCache = null;
      this.notifyLauncher();
      return;
    }
    const bpm = Math.max(40, Math.min(240, st.bpm || 94));
    this.launcher.launchSlot(trackId, sceneId, this.boundaryPlan(st));
    this.notifyLauncher();
  }

  stopTrack(trackId: string): void {
    const st = this.getState();
    this.syncLauncherState(st);
    if (!this.running) return;
    const bpm = Math.max(40, Math.min(240, st.bpm || 94));
    this.launcher.stopTrack(trackId, this.boundaryPlan(st));
    this.notifyLauncher();
  }

  stopAllClips(): void {
    const st = this.getState();
    this.syncLauncherState(st);
    if (!this.running) {
      this.launcher.reset();
      this.launcherRevision++;
      this.launcherActiveCache = null;
      this.effectiveAutomationCache = null;
      this.patternScheduleCache = null;
      this.notifyLauncher();
      return;
    }
    const bpm = Math.max(40, Math.min(240, st.bpm || 94));
    this.launcher.stopAll(this.boundaryPlan(st));
    this.notifyLauncher();
  }

  setPerformanceMode(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.launcher.isPerformanceMode() === next) return;
    this.launcher.setConfig({ performanceMode: next });
    this.launcherRevision++;
    this.launcherActiveCache = null;
    this.effectiveAutomationCache = null;
    this.patternScheduleCache = null;
    const ctx = audioEngine.getContext();
    if (next) {
      // Leaving arrangement playback: cut its voices immediately so they do
      // not bleed over the launched scene.
      audioEngine.stopVoicesByPrefix("clip:", 0.008);
      audioEngine.stopVoicesByPrefix("cache:", 0.008);
      audioEngine.stopVoicesByPrefix("freeze:", 0.008);
      audioEngine.stopVoicesByPrefix("seq:", 0.008);
      this.disposeLiveBuses();
    } else if (ctx && this.running) {
      // Returning to the arrangement: re-arm clips/frozen sources at the
      // current playhead and let the regular lookahead resume the rest.
      const st = this.getState();
      const totalBeats = Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
      const { loopEnd } = this.getLoopBounds(st);
      const liveEnd = st.loopRegion?.enabled ? loopEnd : totalBeats;
      this.scheduleFrozenTracks(
        this.playheadBeat,
        ctx.currentTime + 0.02,
        this.nextCachedStartAfter(this.playheadBeat, liveEnd)
      );
      this.scheduleClipResumes(this.playheadBeat);
    }
    this.notifyLauncher();
  }

  private getPatternSchedule(st: ArrangementState, totalBeats: number): {
    sourcesByTrack: Map<string, PatternPlaySource[]>;
    lanes: AutomationLane[];
  } {
    const cached = this.patternScheduleCache;
    if (
      cached &&
      cached.tracksRef === st.tracks &&
      cached.baseRef === st.automation &&
      cached.launcherRev === this.launcherRevision &&
      Math.abs(cached.totalBeats - totalBeats) < 1e-9
    ) {
      return cached;
    }
    const activeByTrack = this.getLauncherActiveMap();
    const performanceMode = this.launcher.isPerformanceMode();
    const sourcesByTrack = new Map<string, PatternPlaySource[]>();
    for (const track of st.tracks) {
      const sources = liveSourcesForTrack(track, {
        performanceMode,
        activeSlot: activeByTrack.get(track.id) || null,
        totalBeats,
      });
      if (sources.length > 0) sourcesByTrack.set(track.id, sources);
    }
    const lanes = buildEffectiveAutomation(
      st.automation,
      st.tracks,
      sourcesByTrack,
      totalBeats
    );
    this.patternScheduleCache = {
      tracksRef: st.tracks,
      baseRef: st.automation,
      launcherRev: this.launcherRevision,
      totalBeats,
      sourcesByTrack,
      lanes,
    };
    this.effectiveAutomationCache = {
      tracksRef: st.tracks,
      baseRef: st.automation,
      revision: this.launcherRevision,
      lanes,
    };
    return { sourcesByTrack, lanes };
  }

  private getLoopBounds(st: ArrangementState): { loopStart: number; loopEnd: number; loopLen: number } {
    const totalBeats = Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
    const lr = st.loopRegion;
    if (lr && lr.enabled && lr.endBeat > lr.startBeat + 0.25) {
      const s = Math.max(0, Math.min(totalBeats - 0.5, lr.startBeat));
      const e = Math.max(s + 0.5, Math.min(totalBeats, lr.endBeat));
      return { loopStart: s, loopEnd: e, loopLen: e - s };
    }
    return { loopStart: 0, loopEnd: totalBeats, loopLen: totalBeats };
  }

  /** Cached tempo schedule for the current arrangement references. */
  private getTempoSchedule(st: ArrangementState, totalBeats?: number): TempoSchedule {
    const total = totalBeats ?? Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
    const bpm = Math.max(40, Math.min(240, st.bpm || 94));
    const cached = this.tempoScheduleCache;
    if (cached && cached.map === st.tempoMap && cached.bpm === bpm && cached.totalBeats === total) {
      return cached.schedule;
    }
    const schedule = createTempoSchedule(st.tempoMap, bpm, total);
    this.tempoScheduleCache = { map: st.tempoMap, bpm, totalBeats: total, schedule };
    return schedule;
  }

  private mapElapsedToSongBeat(elapsedBeats: number, st: ArrangementState): number {
    const { loopStart, loopEnd, loopLen } = this.getLoopBounds(st);
    const raw = this.anchorSongBeat + elapsedBeats;
    if (raw >= loopStart && raw < loopEnd) return raw;
    if (raw >= loopEnd) {
      return loopStart + (((raw - loopStart) % loopLen) + loopLen) % loopLen;
    }
    const totalBeats = Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
    return ((raw % totalBeats) + totalBeats) % totalBeats;
  }

  /**
   * Sets the cache segments available for hybrid playback. Cached chunks play
   * from their pre-rendered buffers; every uncached beat keeps running through
   * the live engine. Passing null returns everything to live synthesis.
   */
  setPerformancePlayback(descriptor: CachedPlaybackDescriptor | null) {
    const previous = this.performancePlayback;
    this.performancePlayback = descriptor;
    if (this.launcher.isPerformanceMode()) {
      this.lastPlayheadCached = false;
      return;
    }
    const ctx = audioEngine.getContext();
    if (!ctx) return;

    const playhead = this.playheadBeat;
    const cachedNow = this.cachedAtBeat(playhead);
    const state = this.getState();
    const loopActive = Boolean(
      state.loopRegion?.enabled &&
        state.loopRegion.endBeat > state.loopRegion.startBeat + 0.25
    );
    const { loopEnd } = this.getLoopBounds(state);
    const liveEnd = loopActive ? loopEnd : meterTotalBeats(state.bars, state.timeSignature);

    if (!descriptor) {
      audioEngine.stopVoicesByPrefix("cache:", 0.006);
      if (this.running && this.lastPlayheadCached) {
        this.scheduleFrozenTracks(
          playhead,
          ctx.currentTime + 0.02,
          this.nextCachedStartAfter(playhead, liveEnd)
        );
        this.scheduleClipResumes(playhead);
      }
      this.lastPlayheadCached = false;
      return;
    }

    if (!this.running) {
      this.lastPlayheadCached = cachedNow;
      return;
    }

    if (cachedNow && !this.lastPlayheadCached) {
      audioEngine.stopVoicesByPrefix("clip:", 0.006);
      audioEngine.stopVoicesByPrefix("freeze:", 0.006);
    } else if (!cachedNow && this.lastPlayheadCached) {
      audioEngine.stopVoicesByPrefix("cache:", 0.006);
      this.scheduleFrozenTracks(
        playhead,
        ctx.currentTime + 0.02,
        this.nextCachedStartAfter(playhead, liveEnd)
      );
      this.scheduleClipResumes(playhead);
    }

    const previousIds = new Set((previous?.segments || []).map((segment) => segment.id));
    const currentWasCached = Boolean(previous && this.cachedAtBeatIn(previous, playhead));
    // A tempo/source edit changes the fingerprint. Never keep the old buffer
    // playing under the new map: cut it and re-schedule the new segments.
    const fingerprintChanged = Boolean(previous && previous.fingerprint !== descriptor.fingerprint);
    const added = fingerprintChanged
      ? descriptor.segments
      : currentWasCached
        ? descriptor.segments.filter((segment) => !previousIds.has(segment.id))
        : descriptor.segments;
    if (added.length > 0) {
      if (!currentWasCached || fingerprintChanged) audioEngine.stopVoicesByPrefix("cache:", 0.006);
      this.scheduleCachedSegments(added, playhead, ctx.currentTime + 0.02);
    }
    this.lastPlayheadCached = cachedNow;
  }

  getPerformancePlayback(): CachedPlaybackDescriptor | null {
    return this.performancePlayback;
  }

  private cachedAtBeatIn(descriptor: CachedPlaybackDescriptor, beat: number): boolean {
    for (const segment of descriptor.segments) {
      if (beat >= segment.startBeat - 0.0001 && beat < segment.endBeat - 0.0001) return true;
    }
    return false;
  }

  /** True when the song beat is covered by a ready performance segment. */
  private cachedAtBeat(beat: number): boolean {
    const descriptor = this.performancePlayback;
    if (!descriptor) return false;
    // A tempo edit invalidates the rendered seconds before React can hand the
    // transport a fresh descriptor. Treat old segments as uncached so live
    // synthesis covers the gap instead of silently dropping events.
    if (
      descriptor.tempoSignature &&
      this.lastTempoSignature &&
      descriptor.tempoSignature !== this.lastTempoSignature
    ) {
      return false;
    }
    return this.cachedAtBeatIn(descriptor, beat);
  }

  /** Next cache boundary after `beat`, or `fallback` when no chunk starts sooner. */
  private nextCachedStartAfter(beat: number, fallback: number): number {
    let next = fallback;
    for (const segment of this.performancePlayback?.segments || []) {
      if (segment.startBeat > beat + 0.0001 && segment.startBeat < next) {
        next = segment.startBeat;
      }
    }
    return next;
  }

  private scheduleCachedSegments(
    segments: CachedPlaybackSegment[],
    fromBeat: number,
    when: number,
    untilBeat?: number
  ): void {
    const desc = this.performancePlayback;
    if (!desc || segments.length === 0) return;
    const ctx = audioEngine.getContext();
    const dest = audioEngine.getMasterOutput();
    if (!ctx || !dest) return;
    const st = this.getState();
    const totalBeats = Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
    const schedule = this.getTempoSchedule(st, totalBeats);
    // Segments were rendered with one tempo map. Never play them under a
    // different map: the pre-rendered buffer's seconds would land on the wrong
    // beats. (Fingerprints normally clear the descriptor already.)
    if (desc.tempoSignature && desc.tempoSignature !== tempoMapSignatureFull(st.tempoMap, st.bpm)) {
      return;
    }
    const loop = st.loopRegion;
    const loopActive =
      Boolean(loop?.enabled) &&
      Number(loop?.endBeat) > Number(loop?.startBeat) + 0.25;
    const loopStart = loopActive ? Math.max(0, Math.min(totalBeats - 0.5, loop!.startBeat)) : 0;
    const loopEnd = loopActive ? Math.max(loopStart + 0.5, Math.min(totalBeats, loop!.endBeat)) : totalBeats;
    const endBeat = Math.max(fromBeat, Math.min(untilBeat ?? loopEnd, loopEnd));
    if (endBeat <= fromBeat + 0.001) return;
    const ordered = [...segments].sort((a, b) => a.startBeat - b.startBeat);
    for (const segment of ordered) {
      if (segment.endBeat <= fromBeat + 0.001 || segment.startBeat >= endBeat) continue;
      const start = Math.max(fromBeat, segment.startBeat);
      const offsetSec = scheduleSecondsBetween(schedule, segment.startBeat, start);
      if (offsetSec >= segment.buffer.duration - 0.002) continue;
      const timelineEnd = Math.min(endBeat, segment.endBeat);
      const timelineSec = Math.max(0.002, scheduleSecondsBetween(schedule, start, timelineEnd));
      // Outside a loop, let the segment's rendered FX tail continue naturally
      // into the next chunk. In loop mode the tail is cut at the brace.
      const durationSec = Math.min(
        segment.buffer.duration - offsetSec,
        loopActive ? timelineSec : segment.buffer.duration - offsetSec
      );
      if (durationSec <= 0.002) continue;
      const segmentWhen =
        when + scheduleSecondsBetween(schedule, fromBeat, Math.max(fromBeat, segment.startBeat));
      const play = {
        readOffsetSec: offsetSec,
        sourceSpanSec: durationSec,
        durationSec,
        playbackRate: 1,
        gain: 1,
        fadeInSec: 0,
        fadeOutSec: 0,
        loop: false,
        loopStartSec: offsetSec,
        loopEndSec: offsetSec + durationSec,
        reverse: false,
        skippedSec: offsetSec,
        fadeCurve: "linear" as const,
        envelope: [],
      };
      audioEngine.triggerSampleClip(play, {
        buffer: segment.buffer,
        dest,
        when: Math.max(ctx.currentTime, segmentWhen),
        voiceKey: `cache:${desc.fingerprint}:${segment.id}`,
      });
    }
  }

  private schedulePerformancePlayback(fromBeat: number, when: number, untilBeat?: number): void {
    if (this.launcher.isPerformanceMode()) return;
    // An active launcher slot overrides its track's arrangement clip, and the
    // cached buffer is one pre-mixed file. Until the launcher stops, play live
    // so the override is heard instead of the cached arrangement underneath.
    if (this.launcher.getActive().length > 0) return;
    const desc = this.performancePlayback;
    if (!desc || desc.segments.length === 0) return;
    this.scheduleCachedSegments(desc.segments, fromBeat, when, untilBeat);
  }

  /** Performance mode always plays live launcher sources, never cached arrangement. */
  private shouldUseCachedAt(beat: number): boolean {
    return (
      !this.launcher.isPerformanceMode() &&
      this.launcher.getActive().length === 0 &&
      Boolean(this.performancePlayback) &&
      this.cachedAtBeat(beat)
    );
  }

  private getFrozenEntry(track: ArrangementState["tracks"][number]): RenderCacheEntry | null {
    if (this.launcher.isPerformanceMode()) return null;
    const freeze = track.freeze;
    if (!freeze) return null;
    const entry = renderCache.get(freeze.cacheId);
    if (!entry || entry.kind !== "track" || entry.trackId !== track.id) return null;
    if (entry.fingerprint !== freeze.fingerprint) return null;
    return entry;
  }

  private getTrackPlaybackStrip(
    track: ArrangementState["tracks"][number],
    st: ArrangementState
  ): ChannelStrip | undefined {
    const strip = st.mix?.strips?.[track.id];
    if (!strip) return undefined;
    return this.getFrozenEntry(track) ? frozenPlaybackStrip(strip) : strip;
  }

  private scheduleFrozenTracks(fromBeat: number, when: number, untilBeat?: number): void {
    if (this.launcher.isPerformanceMode()) return;
    const ctx = audioEngine.getContext();
    const masterDest = audioEngine.getMasterOutput();
    const fxDest = audioEngine.getFxInput();
    if (!ctx || !masterDest) return;
    const st = this.getState();
    const totalBeats = Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
    const schedule = this.getTempoSchedule(st, totalBeats);
    const { loopStart, loopEnd } = this.getLoopBounds(st);
    const loopActive = Boolean(st.loopRegion?.enabled && loopEnd > loopStart + 0.25);
    const endBeat = Math.min(loopActive ? loopEnd : totalBeats, untilBeat ?? (loopActive ? loopEnd : totalBeats));
    if (fromBeat >= endBeat - 0.001) return;
    const plan = this.getRoutingPlan(st);
    this.syncLiveGroupsFor(st, plan);
    const active = this.getActiveTracksCached(st.tracks, plan, st.folders).active;
    const patternSchedule = this.getPatternSchedule(st, totalBeats);
    const lanes = patternSchedule.lanes;
    const laneIndex = this.getLaneIndex(lanes);
    for (const track of active) {
      const entry = this.getFrozenEntry(track);
      if (!entry) continue;
      const start = Math.max(fromBeat, entry.startBeat);
      if (start >= endBeat - 0.001) continue;
      const offsetSec = scheduleSecondsBetween(schedule, entry.startBeat, start);
      if (offsetSec >= entry.buffer.duration - 0.002) continue;
      const timelineSec = Math.max(0.002, scheduleSecondsBetween(schedule, start, endBeat));
      const durationSec = Math.min(entry.buffer.duration - offsetSec, timelineSec);
      if (durationSec <= 0.002) continue;
      const routing = this.resolveBus(track, st, masterDest, fxDest);
      const params = resolveParamsCached(
        track,
        start,
        this.getTrackControllers(st.controllers, track.id),
        laneIndex.byTrack.get(track.id) || EMPTY_LANES,
        modulationFor(st)
      );
      const trackBus = this.getLiveTrackBus(
        ctx,
        track,
        routing,
        params,
        when,
        this.getTrackPlaybackStrip(track, st)
      );
      const play = {
        readOffsetSec: offsetSec,
        sourceSpanSec: durationSec,
        durationSec,
        playbackRate: 1,
        gain: 1,
        fadeInSec: 0,
        fadeOutSec: 0,
        loop: false,
        loopStartSec: offsetSec,
        loopEndSec: offsetSec + durationSec,
        reverse: false,
        skippedSec: offsetSec,
        fadeCurve: "linear" as const,
        envelope: [],
      };
      audioEngine.triggerSampleClip(play, {
        buffer: entry.buffer,
        dest: trackBus,
        when: Math.max(
          ctx.currentTime,
          when + scheduleSecondsBetween(schedule, fromBeat, Math.max(fromBeat, entry.startBeat))
        ),
        voiceKey: `freeze:${track.id}:${entry.id}`,
      });
    }
  }

  /** Re-arm frozen track buffers after a freeze/unfreeze while running. */
  refreshFrozenTracks(): void {
    const ctx = audioEngine.getContext();
    if (!ctx || !this.running) return;
    audioEngine.stopVoicesByPrefix("freeze:", 0.006);
    if (this.cachedAtBeat(this.playheadBeat)) return;
    const st = this.getState();
    const { loopEnd } = this.getLoopBounds(st);
    const endBeat = st.loopRegion?.enabled ? loopEnd : Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
    this.scheduleFrozenTracks(
      this.playheadBeat,
      ctx.currentTime + 0.02,
      this.nextCachedStartAfter(this.playheadBeat, endBeat)
    );
  }

  seekToBeat(beat: number) {
    const st = this.getState();
    this.syncLauncherState(st);
    const totalBeats = Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
    // Snap scrubbing to the 16th grid so lane indexing and playback stay aligned.
    const snapped = Math.round(beat * 4) / 4;
    const clamped = Math.max(0, Math.min(totalBeats - 0.01, snapped));
    this.playheadBeat = clamped;
    this.anchorSongBeat = clamped;
    this.lastTickElapsedBeats = -0.001;
    const ctx = audioEngine.getContext();
    if (ctx && this.running) {
      this.startCtxTime = ctx.currentTime + 0.015;
      // Cut the voices that belonged to the old position, then let the scrub
      // settle for ~90 ms before resuming any clip the playhead landed inside.
      audioEngine.stopVoicesByPrefix("clip:", 0.008);
      audioEngine.stopVoicesByPrefix("map:", 0.008);
      audioEngine.stopVoicesByPrefix("cache:", 0.008);
      audioEngine.stopVoicesByPrefix("freeze:", 0.008);
      this.pendingClipResumeAt = ctx.currentTime + 0.09;
      this.pendingClipResumeBeat = clamped;
      const cachedAtSeek = this.cachedAtBeat(clamped);
      if (this.performancePlayback) {
        this.schedulePerformancePlayback(clamped, this.startCtxTime);
      }
      if (!cachedAtSeek) {
        const liveEnd = st.loopRegion?.enabled ? this.getLoopBounds(st).loopEnd : totalBeats;
        this.scheduleFrozenTracks(
          clamped,
          this.startCtxTime,
          this.nextCachedStartAfter(clamped, liveEnd)
        );
      }
      this.lastPlayheadCached = cachedAtSeek;
    }
    this.onBeatUpdate?.(clamped, stepInBar(clamped, st.timeSignature));
  }

  start(fromBeat?: number) {
    const ctx = audioEngine.ensureContext();
    const st = this.getState();
    this.syncLauncherState(st);
    const routingPlan = this.getRoutingPlan(st);
    this.syncLiveGroupsFor(st, routingPlan);
    const sig = st.timeSignature;
    const { loopStart, loopEnd: startLoopEnd } = this.getLoopBounds(st);
    const candidate =
      typeof fromBeat === "number"
        ? fromBeat
        : this.playheadBeat > 0
          ? this.playheadBeat
          : loopStart;
    // A playhead parked outside the loop (seek before/after the brace) must not
    // schedule a tick outside it and then jump on the first frame.
    const startAt =
      candidate >= loopStart && candidate < this.getLoopBounds(st).loopEnd
        ? candidate
        : loopStart;

    const totalBeats = Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
    const schedule = this.getTempoSchedule(st, totalBeats);
    const bpmNow = Math.max(40, Math.min(240, st.bpm || 94));
    // Count-in only fires when starting from the top of the song/loop, not when
    // resuming mid-arrangement. Count-in clicks use the local tempo at the start
    // position (the same convention as Live/Logic: a count-in does not ramp).
    const countInBars =
      Math.abs(startAt - loopStart) < 0.001 ? Math.max(0, Math.min(2, Math.round(st.countInBars || 0))) : 0;
    const normalized = sig || { numerator: 4, denominator: 4 };
    const beatUnitSec = scheduleSecondsPerBeatAt(schedule, startAt) * (4 / Math.max(1, normalized.denominator));
    const clicksPerBar = Math.max(1, normalized.numerator);
    const countInClicks = countInBars * clicksPerBar;
    const countInSec = countInClicks * beatUnitSec;

    this.anchorSongBeat = startAt;
    this.playheadBeat = startAt;
    this.startCtxTime = ctx.currentTime + 0.02 + countInSec;
    this.lastTickElapsedBeats = -0.001;
    this.pendingClipResumeAt = null;
    this.lastTempoSignature = tempoMapSignatureFull(st.tempoMap, bpmNow);

    if (countInClicks > 0) {
      const master = audioEngine.getMasterOutput();
      if (master) {
        for (let i = 0; i < countInClicks; i++) {
          const when = ctx.currentTime + 0.02 + i * beatUnitSec;
          triggerMetronomeClick(ctx, master, when, i % clicksPerBar === 0);
        }
      }
      this.onBeatUpdate?.(startAt, stepInBar(startAt, sig));
    }

    if (!this.running) {
      this.running = true;
      this.timerId = window.setInterval(() => this.tick(), 20);
    }
    // Starting/restarting mid-song must hear clips whose head is behind us.
    audioEngine.stopVoicesByPrefix("clip:", 0.008);
    audioEngine.stopVoicesByPrefix("map:", 0.008);
    resetLiveRoundRobinStates();
    audioEngine.stopVoicesByPrefix("cache:", 0.008);
    audioEngine.stopVoicesByPrefix("freeze:", 0.008);
    const cachedAtStart = this.cachedAtBeat(startAt);
    if (this.performancePlayback) {
      this.schedulePerformancePlayback(startAt, this.startCtxTime);
    }
    if (!cachedAtStart) {
      const liveEnd = st.loopRegion?.enabled ? startLoopEnd : meterTotalBeats(st.bars, st.timeSignature);
      this.scheduleFrozenTracks(
        startAt,
        this.startCtxTime,
        this.nextCachedStartAfter(startAt, liveEnd)
      );
      this.scheduleClipResumes(startAt);
    }
    this.lastPlayheadCached = cachedAtStart;
  }

  pause() {
    this.running = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.pendingClipResumeAt = null;
    this.lastPlayheadCached = false;
    // Clip voices are routed through live track buses that are about to be
    // disposed; stop them explicitly so they don't linger as orphans.
    audioEngine.stopVoicesByPrefix("clip:", 0.008);
    audioEngine.stopVoicesByPrefix("map:", 0.008);
    audioEngine.stopVoicesByPrefix("cache:", 0.008);
    audioEngine.stopVoicesByPrefix("freeze:", 0.008);
    this.disposeLiveBuses();
    mixerEngine.disposeLiveGroups();
    this.syncedMixRef = undefined;
    this.syncedTracksRef = undefined;
    this.syncedGroupSignature = "";
    mixerEngine.resetMeters();
  }

  stop() {
    this.pause();
    const st = this.getState();
    const { loopStart } = this.getLoopBounds(st);
    this.playheadBeat = loopStart;
    this.anchorSongBeat = loopStart;
    this.onBeatUpdate?.(loopStart, stepInBar(loopStart, st.timeSignature));
  }

  private tick() {
    if (!this.running) return;
    const ctx = audioEngine.getContext();
    if (!ctx) return;

    const st = this.getState();
    this.syncLauncherState(st);
    const performanceMode = this.launcher.isPerformanceMode();
    const routingPlan = this.getRoutingPlan(st);
    this.syncLiveGroupsFor(st, routingPlan);
    const sig = st.timeSignature;
    const perBar = beatsPerBar(sig);
    const perBarSteps = stepsPerBar(sig);
    const totalBeats = Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
    const bpmNow = Math.max(40, Math.min(240, st.bpm || 94));
    const schedule = this.getTempoSchedule(st, totalBeats);
    // Live tempo-map or base-BPM change while playing: re-anchor the clock at
    // the current playhead. The already-scheduled lookahead window is left
    // untouched, so there is no audible jump or replayed 16th.
    const tempoSignature = tempoMapSignatureFull(st.tempoMap, bpmNow);
    if (this.lastTempoSignature !== "" && tempoSignature !== this.lastTempoSignature) {
      this.startCtxTime = ctx.currentTime;
      this.anchorSongBeat = this.playheadBeat;
      this.lastTickElapsedBeats = -0.001;
    }
    this.lastTempoSignature = tempoSignature;
    if (ctx.currentTime < this.startCtxTime) return;
    const anchorSeconds = scheduleSecondsAt(schedule, this.anchorSongBeat);
    const absoluteNowBeat = scheduleBeatAt(
      schedule,
      anchorSeconds + (ctx.currentTime - this.startCtxTime)
    );
    const nowElapsedBeats = absoluteNowBeat - this.anchorSongBeat;
    if (nowElapsedBeats < 0) return;

    const lookaheadBeats =
      0.085 / Math.max(1e-6, scheduleSecondsPerBeatAt(schedule, this.playheadBeat));
    const winStart = Math.max(this.lastTickElapsedBeats, nowElapsedBeats - 0.02);
    const winEnd = nowElapsedBeats + lookaheadBeats;
    this.lastTickElapsedBeats = winEnd;

    // Reuse scalar loop bounds in the hot tick (avoids an object per 20 ms tick).
    let loopStart = 0;
    let loopEnd = totalBeats;
    let loopLen = totalBeats;
    const lr = st.loopRegion;
    if (lr && lr.enabled && lr.endBeat > lr.startBeat + 0.25) {
      loopStart = Math.max(0, Math.min(totalBeats - 0.5, lr.startBeat));
      loopEnd = Math.max(loopStart + 0.5, Math.min(totalBeats, lr.endBeat));
      loopLen = loopEnd - loopStart;
    }
    const loopActive = Boolean(lr && lr.enabled && loopEnd > loopStart + 0.25);
    const loopPath: TempoLoopPath = { active: loopActive, loopStart, loopEnd };
    const elapsedTimeAtBeat = (elapsedBeats: number): number =>
      this.startCtxTime +
      elapsedSecondsForBeatDistance(schedule, this.anchorSongBeat, elapsedBeats, loopPath);
    const anchor = this.anchorSongBeat;
    const curSongBeat = mapElapsedWithBounds(
      anchor,
      nowElapsedBeats,
      loopStart,
      loopEnd,
      loopLen,
      totalBeats
    );
    this.playheadBeat = curSongBeat;
    this.onBeatUpdate?.(curSongBeat, stepInBarFast(curSongBeat, perBar, perBarSteps));

    // Promote quantized launcher actions whose boundary has been reached. The
    // clock here is monotonic elapsed beats, so a launch landing on the loop
    // brace fires at the wrap instant rather than a tick later.
    const launcherTick = this.launcher.tick({
      nowElapsed: nowElapsedBeats,
      currentBeat: curSongBeat,
      loopStart,
      loopEnd,
      totalBeats,
    });
    if (launcherTick.changed) {
      this.launcherRevision++;
      this.launcherActiveCache = null;
      this.effectiveAutomationCache = null;
      this.patternScheduleCache = null;
      this.notifyLauncher();
    }

    // Hybrid playback: cache segments and live synthesis coexist. When the
    // playhead enters a cached chunk, cut live clip/freeze voices (the cached
    // mix already contains them). When it leaves into an uncached chunk, resume
    // clips/frozen tracks from the new position.
    const cachedNow = this.shouldUseCachedAt(curSongBeat);
    if (cachedNow !== this.lastPlayheadCached) {
      if (cachedNow) {
        audioEngine.stopVoicesByPrefix("clip:", 0.01);
        audioEngine.stopVoicesByPrefix("freeze:", 0.01);
      } else {
        const liveEnd = lr?.enabled ? loopEnd : totalBeats;
        this.scheduleFrozenTracks(
          curSongBeat,
          ctx.currentTime + 0.02,
          this.nextCachedStartAfter(curSongBeat, liveEnd)
        );
        this.scheduleClipResumes(curSongBeat);
      }
      this.lastPlayheadCached = cachedNow;
    }

    const masterDest = audioEngine.getMasterOutput();
    const fxDest = audioEngine.getFxInput();
    if (!masterDest) return;

    const active = this.getActiveTracksCached(st.tracks, routingPlan, st.folders);
    const activeTracks = active.active;
    const swing = Math.max(0, Math.min(0.65, st.swing || 0));

    // Debounced mid-clip resume after scrubbing while playing: seekToBeat()
    // stops clip voices and re-anchors the clock; restarting immediately would
    // machine-gun the clip at scrub frame-rate, so wait for the scrub to settle.
    if (this.pendingClipResumeAt !== null && ctx.currentTime >= this.pendingClipResumeAt) {
      const resumeBeat = this.pendingClipResumeBeat;
      this.pendingClipResumeAt = null;
      if (!this.cachedAtBeat(resumeBeat)) this.scheduleClipResumes(resumeBeat);
    }
    // Effective automation = project lanes + pattern lanes for whatever is
    // currently playing (arrangement clips or launcher slots). The rendered
    // bounce uses the same merge, so pattern automation matches offline.
    const patternSchedule = this.getPatternSchedule(st, totalBeats);
    const patternSourcesByTrack = patternSchedule.sourcesByTrack;
    const lanes = patternSchedule.lanes;
    const laneIndex = this.getLaneIndex(lanes);
    const modulation = modulationFor(st);
    const hasModulation = modulationActive(modulation);

    // 0. Continuous drawn automation: update each automated track's live bus at
    // the current playhead so volume/pan/send sweeps are smooth even between
    // notes. (Filter cutoff is applied at note-on, identically in the bounce.)
    if (!cachedNow && (laneIndex.any || hasModulation)) {
      for (const track of activeTracks) {
        const trackLanes = laneIndex.byTrack.get(track.id) || EMPTY_LANES;
        if (trackLanes.length === 0 && !hasModulation) continue;
        const routing = this.resolveBus(track, st, masterDest, fxDest);
        const params = resolveParamsCached(
          track,
          curSongBeat,
          this.getTrackControllers(st.controllers, track.id),
          trackLanes,
          modulation
        );
        this.getLiveTrackBus(
          ctx,
          track,
          routing,
          params,
          ctx.currentTime,
          this.getTrackPlaybackStrip(track, st)
        );
      }
    }

    // Frozen tracks still need live fader/pan/send updates even without lanes.
    if (!cachedNow) {
      for (const track of activeTracks) {
        if (!this.getFrozenEntry(track)) continue;
        const routing = this.resolveBus(track, st, masterDest, fxDest);
        const params = resolveParamsCached(
          track,
          curSongBeat,
          this.getTrackControllers(st.controllers, track.id),
          laneIndex.byTrack.get(track.id) || EMPTY_LANES,
          modulation
        );
        this.getLiveTrackBus(
          ctx,
          track,
          routing,
          params,
          ctx.currentTime,
          this.getTrackPlaybackStrip(track, st)
        );
      }
    }

    // Step through 16th-note subdivisions inside (winStart, winEnd]
    // Using 1/16th ticks (0.25 beat) for drums, synths, metronome AND checking exact sampler events
    const firstAbsStep = Math.floor(winStart * 4) + 1;
    const lastAbsStep = Math.floor(winEnd * 4);

    // 1. Schedule Sampler Track chop events + multi-sample clips
    //    (both support arbitrary unquantized beatStart!)
    const segStartBeat = mapElapsedWithBounds(
      anchor,
      winStart,
      loopStart,
      loopEnd,
      loopLen,
      totalBeats
    );
    const segEndBeat = mapElapsedWithBounds(
      anchor,
      winEnd,
      loopStart,
      loopEnd,
      loopLen,
      totalBeats
    );
    const winLenBeats = winEnd - winStart;
    const wrapped = segEndBeat < segStartBeat;

    if (this.performancePlayback && wrapped) {
      // Stop the previous loop pass's cached voices and restart from the
      // brace at the exact boundary in context time.
      audioEngine.stopVoicesByPrefix("cache:", 0.006);
      const wrapDelta = loopEnd - segStartBeat;
      this.schedulePerformancePlayback(
        loopStart,
        elapsedTimeAtBeat(winStart + Math.max(0, wrapDelta))
      );
    }

    if (wrapped) {
      this.scheduleClipsAtLoopWrap(
        segStartBeat,
        winStart,
        loopStart,
        loopEnd,
        schedule,
        anchor,
        loopPath,
        st,
        masterDest,
        activeTracks
      );
    }

    // Dedicated sidechain ducks (kick -> bass etc.). Cached key hits + bounded
    // window scan: only hits inside (segStart, segStart+len] are visited.
    if (st.mix) {
      const entries = this.getSidechainEntries(st.mix, st.tracks, totalBeats);
      for (const entry of entries) {
        const hits = entry.hits;
        if (!wrapped) {
          let lo = 0;
          let hi = hits.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (hits[mid] < segStartBeat) lo = mid + 1;
            else hi = mid;
          }
          for (let k = lo; k < hits.length; k++) {
            const delta = hits[k] - segStartBeat;
            if (delta > winLenBeats) break;
            if (!(delta >= 0)) continue;
            if (this.shouldUseCachedAt(hits[k])) continue;
            const when = elapsedTimeAtBeat(winStart + delta);
            mixerEngine.scheduleDuck(
              entry.targetId,
              when,
              entry.depth,
              entry.release
            );
          }
        } else {
          for (const h of hits) {
            let delta: number;
            if (h > segStartBeat) {
              delta = h - segStartBeat;
            } else {
              delta = loopEnd - segStartBeat + (h - loopStart);
            }
            // Include delta === 0 so the kick on beat 1 ducks the bass at transport
            // start; the lookahead window never overlaps a hit twice.
            if (!(delta >= 0 && delta <= winLenBeats)) continue;
            if (this.shouldUseCachedAt(h)) continue;
            const when = elapsedTimeAtBeat(winStart + delta);
            mixerEngine.scheduleDuck(entry.targetId, when, entry.depth, entry.release);
          }
        }
      }
    }

    for (const track of active.samplers) {
      if (this.getFrozenEntry(track)) continue;
      if (track.volume <= 0.005) continue;
      const events = track.events;
      const hasEvents = Boolean(events && events.length > 0);
      const trackClips = effectiveClips(track, st.bpm, st.playbackSpeed ?? 1);
      const hasClips = trackClips.length > 0;
      const patternSources = patternSourcesByTrack.get(track.id) || [];
      const hasPatterns = patternSources.length > 0;
      const suppressLegacy = hasPatterns || performanceMode;
      if (!hasEvents && !hasClips && !hasPatterns) continue;

      const samplerRouting = this.resolveBus(track, st, masterDest, fxDest);
      const derived = getTrackDerived(track);
      const mutedBars = derived.mutedBars;
      const trackBuffer = this.resolveTrackBuffer(track);
      const trackSlices = Array.isArray(track.slices) ? track.slices : st.slices;
      const strip = st.mix?.strips?.[track.id];
      const trackLanes = laneIndex.byTrack.get(track.id) || EMPTY_LANES;
      const trackCtrls = this.getTrackControllers(st.controllers, track.id);

      if (hasEvents && !suppressLegacy) {
        for (const ev of derived.sortedEvents) {
          const b = ev.beatStart;
          const barIdx = Math.floor(b / perBar);
          if (mutedBars.has(barIdx)) continue;
          if (this.shouldUseCachedAt(b)) continue;
          const delta = eventDeltaBeats(b, segStartBeat, segEndBeat, winLenBeats, loopStart, loopEnd);
          if (delta === null) continue;
          const slice = trackSlices[ev.sliceIndex];
          if (!slice || (ev.gain ?? 1) <= 0.001 || ev.velocity <= 0.001) continue;
          const when = elapsedTimeAtBeat(winStart + delta);
          const params = resolveParamsCached(track, b, trackCtrls, trackLanes, modulation);
          const trackBus = this.getLiveTrackBus(
            ctx,
            track,
            samplerRouting,
            params,
            when,
            strip
          );
          const gateSec =
            ev.durationBeats > 0
              ? scheduleSecondsBetween(schedule, b, b + ev.durationBeats)
              : undefined;
          if (
            mappingIsActive(track.samplerMapping) &&
            mappingCoversSlice(track.samplerMapping, ev.sliceIndex)
          ) {
            const ticks = resolveMappedEvent({
              mapping: track.samplerMapping,
              sliceIndex: ev.sliceIndex,
              key: track.samplerMapping.defaultKey + ev.chromaticOffset,
              velocity: ev.velocity,
              slice,
              defaultBuffer: trackBuffer,
              resolveBuffer: (id) => projectAssets.getBuffer(id),
              playbackSpeed: st.playbackSpeed,
              gateSec,
              gain: ev.gain ?? 1,
              roundRobin: liveRoundRobinState(track.id),
            });
            for (const tick of ticks) {
              audioEngine.triggerMappedZone(tick.buffer, tick.play, {
                dest: trackBus,
                when,
                chokeGroup: tick.chokeGroup,
                voiceKey: `map:${track.id}:${ev.id}:${tick.zone.id}`,
              });
            }
            // A covered slice never falls back to the legacy voice: a velocity
            // gap in an authored mapping must be silent, not a full-volume hit.
            continue;
          }
          const normalizedSlice =
            slice.pan >= -1 && slice.pan <= 1
              ? slice
              : { ...slice, pan: Math.max(-1, Math.min(1, slice.pan)) };
          audioEngine.triggerSlice(normalizedSlice, {
            chromaticOffset: ev.chromaticOffset,
            velocity: ev.velocity,
            gain: ev.gain ?? 1,
            voiceKey: `seq:${track.id}:${ev.id}`,
            dest: trackBus,
            when,
            buffer: trackBuffer,
            gateSec:
              ev.durationBeats > 0
                ? scheduleSecondsBetween(schedule, b, b + ev.durationBeats)
                : undefined,
            fadeInSec:
              ev.fadeInBeats ? scheduleSecondsBetween(schedule, b, b + ev.fadeInBeats) : undefined,
            fadeOutSec:
              ev.fadeOutBeats
                ? scheduleSecondsBetween(schedule, b, b + ev.fadeOutBeats)
                : undefined,
          });
        }
      }

      if (hasClips && !suppressLegacy) {
        for (const { clip, deltaBeats } of clipsStartingInWindow(
          trackClips,
          segStartBeat,
          segEndBeat,
          winLenBeats,
          loopStart,
          loopEnd
        )) {
          if (clip.endBeat <= clip.startBeat + 0.0001) continue;
          if (this.shouldUseCachedAt(clip.startBeat)) continue;
          if (mutedBars.has(Math.floor(clip.startBeat / perBar))) continue;
          const when = elapsedTimeAtBeat(winStart + deltaBeats);
          this.triggerClip(track, clip, when, st, masterDest, samplerRouting);
        }
      }

      if (hasPatterns) {
        for (const source of patternSources) {
          for (const { hit, atBeat, deltaBeats } of patternHitsInWindow(
            source,
            segStartBeat,
            segEndBeat,
            winLenBeats,
            loopStart,
            loopEnd
          )) {
            if (hit.kind !== "slice") continue;
            const barIdx = Math.floor(atBeat / perBar);
            if (mutedBars.has(barIdx)) continue;
            if (this.shouldUseCachedAt(atBeat)) continue;
            const slice = trackSlices[hit.event.sliceIndex];
            const gain = hitGain(source, hit.event.gain);
            const velocity = hitVelocity(source, hit.event.velocity);
            if (!slice || gain <= 0.001 || velocity <= 0.001) continue;
            const when = elapsedTimeAtBeat(winStart + deltaBeats);
            const params = resolveParamsCached(track, atBeat, trackCtrls, trackLanes);
            if (params.volume <= 0.005) continue;
            const trackBus = this.getLiveTrackBus(
              ctx,
              track,
              samplerRouting,
              params,
              when,
              strip
            );
            const normalizedSlice =
              slice.pan >= -1 && slice.pan <= 1
                ? slice
                : { ...slice, pan: Math.max(-1, Math.min(1, slice.pan)) };
            audioEngine.triggerSlice(normalizedSlice, {
              chromaticOffset: hit.event.chromaticOffset + hitTranspose(source),
              velocity,
              gain,
              voiceKey: `pat:${track.id}:${source.pattern.id}:${
                source.clipId || source.sceneId || "launcher"
              }:${atBeat.toFixed(4)}:${hit.event.id}`,
              dest: trackBus,
              when,
              buffer: trackBuffer,
              gateSec:
                hit.event.durationBeats > 0
                  ? scheduleSecondsBetween(schedule, atBeat, atBeat + hit.event.durationBeats)
                  : undefined,
              fadeInSec: hit.event.fadeInBeats
                ? scheduleSecondsBetween(schedule, atBeat, atBeat + hit.event.fadeInBeats)
                : undefined,
              fadeOutSec: hit.event.fadeOutBeats
                ? scheduleSecondsBetween(schedule, atBeat, atBeat + hit.event.fadeOutBeats)
                : undefined,
            });
          }
        }
      }
    }

    // 1b. Pattern hits for drum/synth tracks (arrangement pattern clips or
    // active launcher slots). Hits are derived by the shared pure scheduler, so
    // the same window math powers live playback and every offline render.
    for (const track of [...active.drums, ...active.synths]) {
      const patternSources = patternSourcesByTrack.get(track.id) || [];
      if (patternSources.length === 0) continue;
      if (this.getFrozenEntry(track)) continue;
      // A zeroed fader mutes the main output, but multi-out lanes bypass the
      // instrument fader; the per-hit checks below decide lane by lane.
      const derived = getTrackDerived(track);
      const mutedBars = derived.mutedBars;
      const routing = this.resolveBus(track, st, masterDest, fxDest);
      const strip = st.mix?.strips?.[track.id];
      const trackLanes = laneIndex.byTrack.get(track.id) || EMPTY_LANES;
      const trackCtrls = this.getTrackControllers(st.controllers, track.id);
      for (const source of patternSources) {
        for (const { hit, atBeat, deltaBeats } of patternHitsInWindow(
          source,
          segStartBeat,
          segEndBeat,
          winLenBeats,
          loopStart,
          loopEnd
        )) {
          const barIdx = Math.floor(atBeat / perBar);
          if (mutedBars.has(barIdx)) continue;
          if (this.shouldUseCachedAt(atBeat)) continue;
          const params = resolveParamsCached(track, atBeat, trackCtrls, trackLanes);
          const laneMap = routingPlan.laneConnectionsByTrack.get(track.id);
          const hasMultiOutLanes =
            hit.kind === "drums" &&
            hit.lanes.some((lane) => (laneMap?.get(lane)?.length || 0) > 0);
          if (params.volume <= 0.005 && !hasMultiOutLanes) continue;
          const swingOffsetSec = isSwungStep(atBeat, sig)
            ? swingOffsetSeconds(schedule, atBeat, swing)
            : 0;
          const when = elapsedTimeAtBeat(winStart + deltaBeats) + swingOffsetSec;
          const trackBus = this.getLiveTrackBus(
            ctx,
            track,
            routing,
            params,
            when,
            strip,
            routingPlan
          );
          if (hit.kind === "drums" && track.type === "drums") {
            const velocity = Math.max(
              0,
              Math.min(2, 0.9 * source.gain * source.velocityScale)
            );
            for (const lane of hit.lanes) {
              const laneBus = this.getLiveLaneBus(ctx, track, lane, routingPlan, masterDest);
              if (!laneBus && params.volume <= 0.005) continue;
              triggerDrumVoice(ctx, laneBus ?? trackBus, lane, when, velocity);
            }
          } else if (hit.kind === "synth" && track.type === "synth") {
            const voice = source.pattern.content.synthVoice || track.synthVoice || "moog808";
            const patch = source.pattern.content.synthPatch || track.synthPatch;
            const baseCutoff = patch?.filterCutoff ?? 1200;
            const cutoff =
              params.filterCutoffHz ??
              Math.max(60, Math.min(18000, baseCutoff * params.filterCutoffMult));
            const modPatch =
              patch && Math.abs(cutoff - baseCutoff) > 0.5
                ? { ...patch, filterCutoff: cutoff }
                : patch;
            for (const note of hit.notes) {
              const lengthBeats = Math.max(0.05, (note.lengthSteps || 2.5) * 0.25);
              const durSec = Math.max(
                0.08,
                scheduleSecondsBetween(schedule, atBeat, atBeat + lengthBeats)
              );
              triggerSynthVoice(
                ctx,
                trackBus,
                Math.max(0, Math.min(127, Math.round(note.midi + hitTranspose(source)))),
                voice,
                durSec,
                when,
                hitVelocity(source, note.velocity),
                modPatch,
                track.id,
                pitchModFromStep(note)
              );
            }
          }
        }
      }
    }

    // 2. Schedule 16th-note grid steps for Metronome, Drums, and Multi-Bar NovaSynth tracks
    const beatUnitSteps = Math.max(1, Math.round(16 / Math.max(1, sig?.denominator || 4)));
    const drums = active.drums;
    const synths = active.synths;
    // Pre-resolve track-local patterns/automation/controller lists once per
    // arrangement edit, not every 20 ms tick.
    const prep = this.getSchedulePreps(active, perBarSteps, lanes, st.controllers, st.mix);
    const drumPrep = prep.drums;
    const synthPrep = prep.synths;

    for (let absStep = firstAbsStep; absStep <= lastAbsStep; absStep++) {
      if (absStep < 0) continue;
      const elapsedAtStep = absStep * 0.25;
      const songBeat = mapElapsedWithBounds(
        anchor,
        elapsedAtStep,
        loopStart,
        loopEnd,
        loopLen,
        totalBeats
      );
      const barIdx = Math.floor(songBeat / perBar);
      const stepInBarNow = stepInBarFast(songBeat, perBar, perBarSteps);
      const swingOffsetSec = swingOffsetSeconds(schedule, songBeat, swing);
      const stepTime = Math.max(ctx.currentTime, elapsedTimeAtBeat(elapsedAtStep) + swingOffsetSec);

      // Metronome pulses on the meter's beat unit (quarter notes in x/4,
      // eighth notes in x/8), with the bar downbeat accented.
      if (st.metronome && stepInBarNow % beatUnitSteps === 0) {
        triggerMetronomeClick(ctx, masterDest, stepTime, stepInBarNow === 0);
      }
      if (this.shouldUseCachedAt(songBeat)) continue;

      for (const prep of drumPrep) {
        const track = prep.track;
        if (this.getFrozenEntry(track)) continue;
        if (performanceMode || (patternSourcesByTrack.get(track.id)?.length || 0) > 0) continue;
        if (prep.derived.mutedBars.has(barIdx)) continue;
        if (!track.drumGrid) continue;
        const patternStep =
          (barIdx % prep.pattern.patternBars) * perBarSteps + stepInBarNow;
        const hits = prep.pattern.hits[patternStep];
        if (!hits || hits.length === 0) continue;
        const paramsAtStep = resolveParamsCached(track, songBeat, prep.ctrls, prep.lanes, modulation);
        const laneMap = routingPlan.laneConnectionsByTrack.get(track.id);
        const needsTrackBus = hits.some((lane) => !(laneMap?.get(lane)?.length));
        // A multi-out lane bypasses the instrument fader, so a zeroed track
        // fader only silences the lanes that still use the main output.
        const routing = this.resolveBus(track, st, masterDest, fxDest);
        const trackBus = needsTrackBus
          ? this.getLiveTrackBus(
              ctx,
              track,
              routing,
              paramsAtStep,
              stepTime,
              prep.strip,
              routingPlan
            )
          : null;
        for (const lane of hits) {
          const laneBus = this.getLiveLaneBus(ctx, track, lane, routingPlan, masterDest);
          if (!laneBus && paramsAtStep.volume <= 0.005) continue;
          const dest = laneBus ?? trackBus;
          if (!dest) continue;
          const hit = drumHitAt(track, lane, patternStep, Math.round(songBeat * 4));
          if (!hit) continue;
          const offsetBeats = hit.offsetSteps * 0.25;
          const offsetSec =
            offsetBeats >= 0
              ? scheduleSecondsBetween(schedule, songBeat, songBeat + offsetBeats)
              : -scheduleSecondsBetween(schedule, songBeat + offsetBeats, songBeat);
          triggerDrumVoice(
            ctx,
            dest,
            lane,
            Math.max(ctx.currentTime, stepTime + offsetSec),
            hit.velocity
          );
        }
      }

      for (const prep of synthPrep) {
        const track = prep.track;
        if (this.getFrozenEntry(track)) continue;
        if (performanceMode || (patternSourcesByTrack.get(track.id)?.length || 0) > 0) continue;
        if (prep.derived.mutedBars.has(barIdx)) continue;
        const steps = track.synthSteps;
        if (!steps || steps.length === 0) continue;
        const patStep = (barIdx * perBarSteps + stepInBarNow) % prep.pattern.patLen;
        const hits = prep.pattern.hits[patStep];
        if (!hits || hits.length === 0) continue;
        const paramsAtStep = resolveParamsCached(track, songBeat, prep.ctrls, prep.lanes, modulation);
        if (paramsAtStep.volume <= 0.005) continue;
        const routing = this.resolveBus(track, st, masterDest, fxDest);
        const trackBus = this.getLiveTrackBus(
          ctx,
          track,
          routing,
          paramsAtStep,
          stepTime,
          prep.strip
        );
        const voice = track.synthVoice || "moog808";
        const baseCutoff = track.synthPatch?.filterCutoff ?? 1200;
        const cutoff =
          paramsAtStep.filterCutoffHz ??
          Math.max(60, Math.min(18000, baseCutoff * paramsAtStep.filterCutoffMult));
        const modPatch =
          track.synthPatch && Math.abs(cutoff - baseCutoff) > 0.5
            ? { ...track.synthPatch, filterCutoff: cutoff }
            : track.synthPatch;
        for (const note of hits) {
          for (const hit of expandSynthNote(note, track.id, Math.round(songBeat * 4))) {
            const offsetBeats = hit.offsetSteps * 0.25;
            const hitBeat = Math.max(0, songBeat + offsetBeats);
            const offsetSec =
              offsetBeats >= 0
                ? scheduleSecondsBetween(schedule, songBeat, songBeat + offsetBeats)
                : -scheduleSecondsBetween(schedule, songBeat + offsetBeats, songBeat);
            const durSec = Math.max(
              0.08,
              scheduleSecondsBetween(schedule, hitBeat, hitBeat + hit.lengthSteps * 0.25)
            );
            const hitTime = Math.max(ctx.currentTime, stepTime + offsetSec);
            if (track.instrument && track.instrument.enabled !== false) {
              try {
                triggerInstrumentNote(
                  ctx,
                  trackBus,
                  track.instrument,
                  {
                    midi: hit.midi,
                    velocity: hit.velocity,
                    durationSec: durSec,
                    startTime: hitTime,
                    trackKey: track.id,
                  },
                  { params: { filterCutoff: cutoff } }
                );
              } catch (error) {
                // A note fired before its samples finished decoding: start the
                // real load and let the UI show the loading state. Any other
                // instrument failure is a genuine error and must surface.
                if (error instanceof InstrumentError && error.code === "content-not-loaded") {
                  void prepareInstrumentTracks(ctx, [track], { throwOnError: false });
                } else {
                  throw error;
                }
              }
            } else {
              triggerSynthVoice(
                ctx,
                trackBus,
                hit.midi,
                voice,
                durSec,
                hitTime,
                hit.velocity,
                modPatch,
                track.id,
                pitchModFromStep(note)
              );
            }
          }
        }
      }
    }
  }
}

export interface BounceOptions {
  /**
   * Resolves a project asset id to its decoded buffer. Defaults to the global
   * registry; injectable for tests / alternate stores.
   */
  resolveAssetBuffer?: (assetId: string) => AudioBuffer | null;
  /** Include the tempo-map metronome click (default false). */
  includeMetronome?: boolean;
}

/**
 * Offline Unlimited Multi-Track DAW Bounce: renders EVERY active track
 * (Sampler, Drums, NovaSynth) respecting Volume, Pan, Stereo Width, Mute/Solo,
 * Per-Bar Clips, Swing, Multi-FX Buses, Mod Controllers, and Master Brickwall Limiter.
 *
 * Sampler tracks may use a per-track asset (`track.assetId`) and/or independent
 * sample clips; each clip resolves its own asset buffer through the registry.
 */
export async function bounceArrangementToWav(
  sourceBuffer: AudioBuffer | null,
  fxGraph: FxGraphState,
  state: ArrangementState,
  options?: BounceOptions
): Promise<Blob> {
  const resolveAsset = options?.resolveAssetBuffer ?? ((id: string) => projectAssets.getBuffer(id));
  let sampleRate = sourceBuffer?.sampleRate || 0;
  if (!sampleRate) {
    for (const track of state.tracks) {
      const ids = Array.from(referencedTrackAssetIds(track));
      for (const id of ids) {
        const buf = id ? resolveAsset(id) : null;
        if (buf) {
          sampleRate = buf.sampleRate;
          break;
        }
      }
      if (sampleRate) break;
    }
  }
  const sr = sampleRate || 48000;
  const bpm = Math.max(40, Math.min(240, state.bpm || 94));
  const sig = state.timeSignature;
  const perBar = beatsPerBar(sig);
  const perBarSteps = stepsPerBar(sig);
  const totalBeats = Math.max(1, meterTotalBeats(state.bars, sig));
  const schedule = createTempoSchedule(state.tempoMap, bpm, totalBeats);
  const beatToSeconds = (beat: number) => scheduleSecondsAt(schedule, beat);
  const loopDuration = scheduleDurationSeconds(schedule);
  const tailSec = 4.0;
  const swing = Math.max(0, Math.min(0.65, state.swing || 0));

  const offline = new OfflineAudioContext(2, Math.ceil((loopDuration + tailSec) * sr), sr);

  // Install worklet modules before any graph compiles (typed error if the host
  // cannot run them; never a silent bypass).
  const needsDynamics =
    graphUsesDynamicsNodes(fxGraph) ||
    (state.fxBuses || []).some((bus) => graphUsesDynamicsNodes(bus.graph));
  const needsCreative =
    graphNeedsCreativeWorklets(fxGraph) ||
    (state.fxBuses || []).some((bus) => graphNeedsCreativeWorklets(bus.graph));
  if (needsDynamics) await ensureDynamicsWorklet(offline);
  if (needsCreative) await ensureCreativeWorklets(offline);

  // Portamento state is module-level (shared with live playback). Reset it so a
  // bounce is deterministic instead of gliding the first note from the previous
  // bounce's last pitch.
  resetSynthGlideState();
  resetInstrumentPlaybackState();

  // Compile main FX graph, then attach the shared master chain (20 Hz DC
  // blocker -> brickwall limiter) exactly as live playback does.
  const fxEngine = new NodeGraphEngine(offline);
  fxEngine.compile(fxGraph, state.bpm, { beatToSeconds });
  const { dcBlocker: masterHighpass } = buildMasterChain(offline, fxEngine.output);

  if (options?.includeMetronome) {
    scheduleOfflineMetronome(
      offline,
      masterHighpass,
      schedule,
      0,
      0,
      totalBeats,
      state.timeSignature
    );
  }

  const busEngines = new Map<string, NodeGraphEngine>();
  if (state.fxBuses && state.fxBuses.length > 0) {
    for (const b of state.fxBuses) {
      // Muted buses are still compiled and routed into (gain 0) so a track on a
      // muted bus is silent here exactly like it is during live playback.
      // Skipping the engine used to drop those tracks into the main FX chain.
      const eng = new NodeGraphEngine(offline);
      eng.compile(b.graph, state.bpm, { beatToSeconds });
      const bg = offline.createGain();
      bg.gain.value = b.muted ? 0 : Math.max(0, Math.min(1.4, b.volume ?? 1));
      eng.output.connect(bg).connect(masterHighpass);
      busEngines.set(b.id, eng);
    }
  }

  const activeTracks = getActiveTracks(state.tracks, state.folders);
  const defaultFxBusId = state.fxBuses?.[0]?.id || "fx-1";
  const modulation = modulationFor(state);

  // Pattern sources: performance mode replays the recorded launcher pass;
  // otherwise each track's arrangement pattern clips play. Pattern automation
  // is merged into the same lane list the rest of the bounce uses.
  const performanceMode = Boolean(state.launcher?.performanceMode && state.launcherPerformance);
  const launcherSources = state.launcherPerformance
    ? simulateLauncherSources(state.launcherPerformance, state.tracks, totalBeats)
    : new Map<string, PatternPlaySource[]>();
  const patternSourcesByTrack = new Map<string, PatternPlaySource[]>();
  for (const track of state.tracks) {
    const sources = performanceMode
      ? launcherSources.get(track.id) || []
      : patternSourcesForTrack(track, { totalBeats });
    if (sources.length > 0) patternSourcesByTrack.set(track.id, sources);
  }
  const effectiveLanes = buildEffectiveAutomation(
    state.automation,
    state.tracks,
    patternSourcesByTrack,
    totalBeats
  );

  // Instrument samples must be decoded before the offline graph is built. A
  // missing/failed sample is a hard error: the bounce must never render a
  // silently empty instrument track.
  await prepareInstrumentTracks(offline, activeTracks, { throwOnError: true, pin: false });

  for (const track of activeTracks) {
    const hasVolumeLane = effectiveLanes.some(
      (l) => l.enabled && l.trackId === track.id && l.param === "volume" && l.points.length > 0
    );
    const modulationControlsVolume =
      (state.automationClips || []).some(
        (clip) => clip.enabled && clip.trackId === track.id && clip.param === "volume"
      ) ||
      (state.macros || []).some((macro) =>
        macro.targets.some((target) => target.trackId === track.id && target.param === "volume")
      ) ||
      (state.modRoutes || []).some(
        (route) => route.enabled && route.targetTrackId === track.id && route.targetParam === "volume"
      ) ||
      (state.parameterLinks || []).some(
        (link) => link.enabled && link.targetTrackId === track.id && link.targetParam === "volume"
      );
    if (track.volume <= 0.005 && !hasVolumeLane && !modulationControlsVolume) continue;
    const mutedBars = new Set(track.mutedBars || []);
    const busId =
      track.fxBusId && track.fxBusId !== "dry"
        ? track.fxBusId
        : track.sendToFx
          ? defaultFxBusId
          : "dry";
    const selectedBusEngine = busId !== "dry" ? busEngines.get(busId) : undefined;
    // A muted FX bus ends at a zero-gain return, so a track routed through it is
    // inaudible. Reproduce that instead of silently falling back to the main FX
    // chain (which used to make muted buses audible in the bounce only).
    if (busId !== "dry" && !selectedBusEngine) {
      const busDef = (state.fxBuses || []).find((b) => b.id === busId);
      if (busDef && busDef.muted) continue;
    }
    const busNode = selectedBusEngine
      ? selectedBusEngine.input
      : track.sendToFx
        ? fxEngine.input
        : null;
    const send = selectedBusEngine || track.sendToFx ? track.fxSendLevel ?? 1 : 0;
    const routed = routeTrackOutputLegacy(
      offline,
      masterHighpass,
      busNode,
      track.volume,
      track.pan,
      track.stereoWidth ?? 1,
      send
    );
    const trackGain = routed.node;
    const trackCtrls = (state.controllers || []).filter(
      (c) => c.enabled && c.targetTrackId === track.id
    );
    const trackLanes = effectiveLanes.filter(
      (l) => l.enabled && l.trackId === track.id && l.points.length > 0
    );

    // Automate volume/pan/send across the whole song. 32 samples per beat is
    // smooth enough for long fades while staying trivial to render, and uses the
    // exact same resolver as live playback so the bounce matches what was heard.
    if (
      trackCtrls.length > 0 ||
      trackLanes.length > 0 ||
      modulationActive(modulation)
    ) {
      const activeModRoute = (param: "volume" | "pan" | "filterCutoff" | "send") =>
        (state.modRoutes || []).some(
          (route) => route.enabled && route.targetTrackId === track.id && route.targetParam === param
        );
      const linkedParam = (param: "volume" | "pan" | "filterCutoff" | "send") =>
        (state.parameterLinks || []).some(
          (link) => link.enabled && link.targetTrackId === track.id && link.targetParam === param
        );
      const macroParam = (param: "volume" | "pan" | "filterCutoff" | "send") =>
        (state.macros || []).some((macro) =>
          macro.targets.some((target) => target.trackId === track.id && target.param === param)
        );
      const clipParam = (param: "volume" | "pan" | "filterCutoff" | "send") =>
        (state.automationClips || []).some(
          (clip) => clip.enabled && clip.trackId === track.id && clip.param === param
        );
      const autoVolume =
        trackLanes.some((l) => l.param === "volume") ||
        trackCtrls.some((c) => c.targetParam === "volume" && c.depth > 0.005) ||
        clipParam("volume") ||
        macroParam("volume") ||
        activeModRoute("volume") ||
        linkedParam("volume");
      const autoPan =
        trackLanes.some((l) => l.param === "pan") ||
        trackCtrls.some((c) => c.targetParam === "pan" && c.depth > 0.005) ||
        clipParam("pan") ||
        macroParam("pan") ||
        activeModRoute("pan") ||
        linkedParam("pan");
      const autoSend =
        trackLanes.some((l) => l.param === "send") ||
        clipParam("send") ||
        macroParam("send") ||
        activeModRoute("send") ||
        linkedParam("send");
      const exact =
        trackCtrls.length === 0 &&
        !modulationActive(modulation) &&
        trackLanes.every((l) => l.points.every((pt) => pt.curve === "linear"));
      const writeParam = (
        param: AudioParam,
        value: number,
        t: number,
        first: boolean,
        last: { value: number },
        automated: boolean
      ) => {
        if (!automated) return;
        if (first) {
          param.setValueAtTime(value, t);
          last.value = value;
        } else if (value !== last.value) {
          param.linearRampToValueAtTime(value, t);
          last.value = value;
        }
      };
      const lastVol = { value: NaN };
      const lastPan = { value: NaN };
      const lastDry = { value: NaN };
      const lastWet = { value: NaN };
      const writeAt = (beat: number, t: number, first: boolean) => {
        const params = resolveParamsCached(track, beat, trackCtrls, trackLanes, modulation);
        writeParam(trackGain.gain, Math.max(0.0001, params.volume), t, first, lastVol, autoVolume);
        writeParam(routed.panner.pan, params.pan, t, first, lastPan, autoPan);
        if (routed.dryGain) writeParam(routed.dryGain.gain, 1 - params.send, t, first, lastDry, autoSend);
        if (routed.wetGain) writeParam(routed.wetGain.gain, params.send, t, first, lastWet, autoSend);
      };
      if (exact) {
        const beats: number[] = [0, totalBeats];
        for (const lane of trackLanes) {
          for (const pt of lane.points) {
            if (pt.beat > 0 && pt.beat < totalBeats) beats.push(pt.beat);
          }
        }
        beats.sort((a, b) => a - b);
        let prev = Number.NaN;
        let first = true;
        for (const beat of beats) {
          if (beat === prev) continue;
          prev = beat;
          writeAt(beat, scheduleSecondsAt(schedule, beat), first);
          first = false;
        }
      } else {
        const samples = Math.max(2, Math.ceil(totalBeats * 32));
        writeAt(0, 0, true);
        for (let i = 1; i <= samples; i++) {
          const beat = (i / samples) * totalBeats;
          writeAt(beat, scheduleSecondsAt(schedule, beat), false);
        }
      }
    }

    const patternSources = patternSourcesByTrack.get(track.id) || [];
    if (patternSources.length > 0) {
      const patternBuffer =
        track.type === "sampler"
          ? track.noSample
            ? null
            : track.assetId
              ? resolveAsset(track.assetId)
              : sourceBuffer
          : null;
      schedulePatternSourcesOffline(offline, track, patternSources, 0, totalBeats, {
        schedule,
        playbackSpeed: state.playbackSpeed || 1,
        swing,
        timeSignature: sig || { numerator: 4, denominator: 4 },
        slices: state.slices,
        trackBuffer: patternBuffer,
        resolveAsset,
        paramsAtBeat: (beat) =>
          resolveParamsCached(track, beat, trackCtrls, trackLanes),
        mutedBars,
        perBar,
        destination: trackGain,
        voicePrefix: "bounce-pattern",
      });
    } else if (performanceMode) {
      // Performance mode with no active slot for this track: silence.
    } else if (track.type === "sampler") {
      // Per-track default asset replaces the legacy global buffer for chop
      // events; each clip below resolves its own asset independently.
      const trackBuffer = track.noSample
        ? null
        : track.assetId
          ? resolveAsset(track.assetId)
          : sourceBuffer;
      const trackSr = trackBuffer?.sampleRate || sr;
      const trackSlices = Array.isArray(track.slices) ? track.slices : state.slices;
      if (trackBuffer && track.events && track.events.length > 0) {
        const sortedEvents = [...track.events].sort((a, b) => a.beatStart - b.beatStart);
        // Pre-plan mapped voices so round robin and choke groups are resolved
        // for the whole track before any voice is scheduled.
        const mappedEventTicks = new Map<number, ReturnType<typeof resolveMappedEvent>>();
        if (mappingIsActive(track.samplerMapping)) {
          const rr = createRoundRobinState();
          for (let i = 0; i < sortedEvents.length; i++) {
            const ev = sortedEvents[i];
            if (mutedBars.has(Math.floor(ev.beatStart / perBar))) continue;
            const slice = trackSlices[ev.sliceIndex];
            if (!slice || (ev.gain ?? 1) <= 0.001 || ev.velocity <= 0.001) continue;
            const ticks = resolveMappedEvent({
              mapping: track.samplerMapping,
              sliceIndex: ev.sliceIndex,
              key: track.samplerMapping.defaultKey + ev.chromaticOffset,
              velocity: ev.velocity,
              slice,
              defaultBuffer: trackBuffer,
              resolveBuffer: (id) => resolveAsset(id),
              playbackSpeed: state.playbackSpeed,
              gateSec:
              ev.durationBeats > 0
                ? scheduleSecondsBetween(schedule, ev.beatStart, ev.beatStart + ev.durationBeats)
                : undefined,
              gain: ev.gain ?? 1,
              roundRobin: rr,
            });
            if (mappingCoversSlice(track.samplerMapping!, ev.sliceIndex)) {
              mappedEventTicks.set(i, ticks);
            }
          }
        }
        for (let evIdx = 0; evIdx < sortedEvents.length; evIdx++) {
          const ev = sortedEvents[evIdx];
          const barIdx = Math.floor(ev.beatStart / perBar);
          if (mutedBars.has(barIdx)) continue;
          const slice = trackSlices[ev.sliceIndex];
          if (!slice) continue;
          if ((ev.gain ?? 1) <= 0.001 || ev.velocity <= 0.001) continue;
          const startTime = scheduleSecondsAt(schedule, ev.beatStart);
          const mappedTicks = mappedEventTicks.get(evIdx);
          if (mappedTicks !== undefined) {
            for (const tick of mappedTicks) {
              let cutTime = Infinity;
              if (tick.chokeGroup > 0) {
                for (let j = evIdx + 1; j < sortedEvents.length; j++) {
                  const nextEv = sortedEvents[j];
                  if (mutedBars.has(Math.floor(nextEv.beatStart / perBar))) continue;
                  const nextTicks = mappedEventTicks.get(j);
                  let matches = false;
                  if (nextTicks) {
                    matches = nextTicks.some((t) => t.chokeGroup === tick.chokeGroup);
                  } else {
                    const nextSlice = trackSlices[nextEv.sliceIndex];
                    matches = Boolean(nextSlice && nextSlice.chokeGroup === tick.chokeGroup);
                  }
                  if (matches) {
                    cutTime = scheduleSecondsAt(schedule, nextEv.beatStart);
                    break;
                  }
                }
              }
              const cutLen = cutTime - startTime;
              const play =
                cutLen > 0.001 && cutLen < tick.play.durationSec
                  ? { ...tick.play, durationSec: cutLen, gateLimited: true }
                  : tick.play;
              scheduleMappedVoice(offline, tick.buffer, play, trackGain, startTime);
            }
            continue;
          }
          const startSample = Math.floor(slice.start * trackSr);
          const endSample = Math.min(trackBuffer.length, Math.floor(slice.end * trackSr));
          const sliceBuf = getSliceBuffer(offline, trackBuffer, startSample, endSample, slice.reverse);

          const srcNode = offline.createBufferSource();
          srcNode.buffer = sliceBuf;
          const rate =
            Math.pow(
              2,
              (slice.pitchSemitones + ev.chromaticOffset + slice.detuneCents / 100) / 12
            ) * (state.playbackSpeed || 1.0);
          srcNode.playbackRate.value = rate;

          // Choke emulation: live playback cuts a voice at the next hit in the same
          // choke group (scoped per track bus), so cap this gate at that next hit.
          let cutTime = Infinity;
          if (slice.chokeGroup > 0) {
            for (let j = evIdx + 1; j < sortedEvents.length; j++) {
              const nextEv = sortedEvents[j];
              if (mutedBars.has(Math.floor(nextEv.beatStart / perBar))) continue;
              const nextSlice = trackSlices[nextEv.sliceIndex];
              if (!nextSlice || nextSlice.chokeGroup !== slice.chokeGroup) continue;
              cutTime = scheduleSecondsAt(schedule, nextEv.beatStart);
              break;
            }
          }

          const env = offline.createGain();
          const peak = slice.gain * ev.velocity * (ev.gain ?? 1);
          const intrinsicSec = Math.max(0.02, (slice.end - slice.start) / rate);
          const gateSec =
            ev.durationBeats > 0
              ? scheduleSecondsBetween(schedule, ev.beatStart, ev.beatStart + ev.durationBeats)
              : Infinity;
          if (slice.triggerMode === "loop") srcNode.loop = true;
          const naturalSec =
            slice.triggerMode === "loop"
              ? Number.isFinite(gateSec)
                ? Math.max(intrinsicSec, gateSec)
                : intrinsicSec
              : Math.min(intrinsicSec, gateSec);
          const cutLen = cutTime - startTime;
          const choked = cutLen > 0 && cutLen < naturalSec;
          const playSec = Math.max(0.02, Math.min(naturalSec, choked ? cutLen : naturalSec));
          const fadeInSec = Math.max(
            0,
            scheduleSecondsBetween(schedule, ev.beatStart, ev.beatStart + (ev.fadeInBeats ?? 0))
          );
          const fadeOutSec = Math.max(
            0,
            scheduleSecondsBetween(schedule, ev.beatStart, ev.beatStart + (ev.fadeOutBeats ?? 0))
          );
          const releaseSec = choked ? 0.008 : Math.max(fadeOutSec, Math.min(0.12, slice.release));
          const atk = Math.max(
            0.002,
            Math.min(
              Math.max(slice.attack, Math.min(fadeInSec, playSec * 0.95)),
              playSec * 0.95
            )
          );
          const fadeStart = startTime + Math.max(atk, playSec - releaseSec);
          env.gain.setValueAtTime(0.0001, startTime);
          env.gain.linearRampToValueAtTime(peak, startTime + atk);
          env.gain.setValueAtTime(peak * slice.sustain, fadeStart);
          env.gain.linearRampToValueAtTime(0.0001, startTime + playSec);

          const slicePan = offline.createStereoPanner();
          slicePan.pan.value = slice.pan;

          srcNode.connect(env).connect(slicePan).connect(trackGain);
          srcNode.start(startTime);
          srcNode.stop(startTime + playSec + 0.02);
        }
      }

      // Multi-sample clips: independent asset, trim offset, gain and fades.
      // Take-lane comps and crossfades resolve through the same effective clip
      // list as live playback, so the bounce is sample-identical.
      const bounceClips = effectiveClips(track, state.bpm, state.playbackSpeed ?? 1);
      if (bounceClips.length > 0) {
        for (const clip of bounceClips) {
          if (clip.endBeat <= clip.startBeat + 0.0001) continue;
          if (mutedBars.has(Math.floor(clip.startBeat / perBar))) continue;
          const clipBuffer = resolveAsset(clip.assetId);
          if (!clipBuffer) continue;
          const play = resolveClipPlay(clip, {
            bpm: state.bpm,
            tempoMap: state.tempoMap,
            totalBeats,
            playbackSpeed: state.playbackSpeed,
            assetDurationSec: clipBuffer.duration,
          });
          if (!play) continue;
          const sourceForClip = clip.reverse
            ? getReversedBuffer(offline, clipBuffer)
            : clipBuffer;
          const clipGain = offline.createGain();
          clipGain.gain.value = 1;
          clipGain.connect(trackGain);
          triggerClipVoice(
            offline,
            sourceForClip,
            play,
            clipGain,
            scheduleSecondsAt(schedule, clip.startBeat)
          );
        }
      }

    } else if (track.type === "drums" && track.drumGrid) {
      const mutedSet = new Set(track.mutedDrums || []);
      const total16ths = Math.round(totalBeats * 4);
      const longest = Math.max(1, ...DRUM_LANES.map((l) => track.drumGrid?.[l.id]?.length ?? 0));
      const patternBars = Math.max(1, Math.ceil(longest / perBarSteps));
      for (let s = 0; s < total16ths; s++) {
        const beat = s * 0.25;
        const barIdx = Math.floor(beat / perBar);
        if (mutedBars.has(barIdx)) continue;
        const stepInBarNow = stepInBar(beat, sig);
        const patternStep = (barIdx % patternBars) * perBarSteps + stepInBarNow;
        const swingOffset = isSwungStep(beat, sig) ? swingOffsetSeconds(schedule, beat, swing) : 0;
        const t = scheduleSecondsAt(schedule, beat) + swingOffset;
        for (const lane of DRUM_LANES) {
          const arr = track.drumGrid[lane.id];
          if (!arr || arr.length === 0 || mutedSet.has(lane.id)) continue;
          if (arr[patternStep % arr.length]) {
            const hit = drumHitAt(track, lane.id, patternStep, s);
            if (!hit) continue;
            const offsetBeat = hit.offsetSteps * 0.25;
            triggerDrumVoice(
              offline,
              trackGain,
              lane.id,
              Math.max(0, t + scheduleSecondsBetween(schedule, beat, beat + offsetBeat)),
              hit.velocity
            );
          }
        }
      }
    } else if (track.type === "synth" && track.synthSteps && track.synthSteps.length > 0) {
      const voice = track.synthVoice || "moog808";
      const patLen = getSynthPatternSteps(track.synthSteps, perBarSteps);
      const total16ths = Math.round(totalBeats * 4);
      for (let s = 0; s < total16ths; s++) {
        const beat = s * 0.25;
        const barIdx = Math.floor(beat / perBar);
        if (mutedBars.has(barIdx)) continue;
        const stepInBarNow = stepInBar(beat, sig);
        const patStep = (barIdx * perBarSteps + stepInBarNow) % patLen;
        const swingOffset = isSwungStep(beat, sig) ? swingOffsetSeconds(schedule, beat, swing) : 0;
        const t = scheduleSecondsAt(schedule, beat) + swingOffset;
        const params = resolveParamsCached(track, beat, trackCtrls, trackLanes, modulation);
        const baseCutoff = track.synthPatch?.filterCutoff ?? 1200;
        const cutoff =
          params.filterCutoffHz ??
          Math.max(60, Math.min(18000, baseCutoff * params.filterCutoffMult));
        const modPatch =
          track.synthPatch && Math.abs(cutoff - baseCutoff) > 0.5
            ? { ...track.synthPatch, filterCutoff: cutoff }
            : track.synthPatch;
        for (const note of track.synthSteps) {
          if (note.step % patLen === patStep) {
            for (const hit of expandSynthNote(note, track.id, s)) {
              const offsetBeat = hit.offsetSteps * 0.25;
              const hitBeat = Math.max(0, beat + offsetBeat);
              const durSec = Math.max(
                0.08,
                scheduleSecondsBetween(schedule, hitBeat, hitBeat + hit.lengthSteps * 0.25)
              );
              const hitTime = Math.max(
                0,
                t + scheduleSecondsBetween(schedule, beat, beat + offsetBeat)
              );
              if (track.instrument && track.instrument.enabled !== false) {
                triggerInstrumentNote(
                  offline,
                  trackGain,
                  track.instrument,
                  {
                    midi: hit.midi,
                    velocity: hit.velocity,
                    durationSec: durSec,
                    startTime: hitTime,
                    trackKey: `bounce:${track.id}`,
                  },
                  { params: { filterCutoff: cutoff } }
                );
              } else {
                triggerSynthVoice(
                  offline,
                  trackGain,
                  hit.midi,
                  voice,
                  durSec,
                  hitTime,
                  hit.velocity,
                  modPatch,
                  `bounce:${track.id}`,
                  pitchModFromStep(note)
                );
              }
            }
          }
        }
      }
    }
  }

  const rendered = await offline.startRendering();
  fxEngine.dispose();
  for (const eng of busEngines.values()) {
    try {
      eng.dispose();
    } catch {}
  }
  return encodeWav(rendered);
}
