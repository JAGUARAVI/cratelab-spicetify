import {
  AutomationLane,
  ChannelStrip,
  DawTrack,
  DrumLaneId,
  FxGraphState,
  MasterStrip,
  MixExportOptions,
  MixFormat,
  MixGroup,
  MixNormalizeMode,
  MixReturn,
  MixRouting,
  MixSnapshot,
  MixState,
  ModController,
  RoutingConnection,
} from "../types";
import {
  MAX_CHANNEL_LATENCY_SAMPLES,
  ResolvedRoutingConnection,
  RoutingPlan,
  computeRoutingPlan,
  defaultMixRouting,
  normalizeMixRouting,
  routingTopologySignature,
  trackReachesGroup,
} from "./routing";
import { DRUM_LANES, triggerDrumVoice, triggerSynthVoice } from "./DrumSynth";
import { generateReverbIR } from "./ImpulseGen";
import { NodeGraphEngine } from "./NodeGraphEngine";
import { ensureCreativeWorklets, graphNeedsCreativeWorklets } from "./creative/worklets";
import { pitchModFromStep, resetSynthGlideState } from "./ProSynthEngine";
import { encodeWavForFormat } from "./WavExporter";
import {
  extractSidechainHits,
  getActiveTracks,
  getSynthPatternSteps,
  routeTrackOutputSplit,
} from "./mixUtils";
import { resolveTrackParams, type ModulationContext } from "../automation/automation";
import {
  createDynamicsNode,
  DynamicsWorkletUnavailableError,
  ensureDynamicsWorklet,
  graphUsesDynamicsNodes,
  isDynamicsWorkletReady,
  updateDynamicsNode,
} from "./dynamics/worklet";
import type { DynamicsMeters } from "./dynamics/kernels";
import { drumHitAt, expandSynthNote } from "../composition/performance";
import { projectAssets } from "../samples/assetRegistry";
import { resolveClipPlay } from "../samples/clipScheduler";
import { effectiveClips } from "../arrangement/takes";
import { triggerClipVoice } from "./ClipVoice";
import { getReversedBuffer, getSliceBuffer } from "./bufferUtils";
import { createRoundRobinState, mappingIsActive } from "../sampler/mappingModel";
import { mappingCoversSlice, resolveMappedEvent } from "../sampler/mappedEvent";
import { scheduleMappedVoice } from "../sampler/voiceGraph";
import {
  DEFAULT_PARALLEL_MAX_SECONDS,
  DEFAULT_PARALLEL_SECTION_SECONDS,
  RenderCancelledError,
  SectionStitcher,
  isParallelRenderSupported,
  planRenderRangeChunks,
  renderSectionsStreaming,
  resolveRenderConcurrency,
} from "./ParallelRender";
import type { ArrangementState } from "./DawTransport";
import type { RenderRange } from "./RenderCache";
import {
  TempoSchedule,
  createTempoSchedule,
  scheduleSecondsAt,
  scheduleSecondsBetween,
  swingOffsetSeconds,
  tempoMapSignatureFull,
} from "../arrangement/tempoScheduling";
import {
  buildEffectiveAutomation,
  PatternPlaySource,
  patternSourcesForTrack,
  simulateLauncherSources,
} from "../patterns/schedule";
import { schedulePatternSourcesOffline } from "./patternRender";
import { beatsPerBar } from "../arrangement/meter";

// ---------------------------------------------------------------------------
// Small numeric helpers
// ---------------------------------------------------------------------------

export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

export function gainToDb(gain: number): number {
  return 20 * Math.log10(Math.max(1e-9, gain));
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

/**
 * Shared parameter writer: audio-rate smoothing when live, instant values when
 * rendering offline so bounces are deterministic.
 */
function setParam(ctx: BaseAudioContext, param: AudioParam, value: number, tau = 0.02) {
  if (!Number.isFinite(value)) return;
  if (ctx instanceof AudioContext) {
    param.setTargetAtTime(value, ctx.currentTime, tau);
  } else {
    param.setValueAtTime(value, 0);
  }
}

/** Metronome click used by opt-in offline renders (monitoring/stem previews). */
function triggerOfflineMetronomeClick(
  ctx: BaseAudioContext,
  dest: AudioNode,
  t: number,
  isDownbeat: boolean
) {
  if (!Number.isFinite(t) || t < 0) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(isDownbeat ? 1320 : 880, t);
  gain.gain.setValueAtTime(isDownbeat ? 0.18 : 0.1, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);
  osc.connect(gain).connect(dest);
  osc.start(t);
  osc.stop(t + 0.038);
}

/**
 * Beat positions of metronome clicks (beat unit + bar downbeats) inside
 * `[0, endBeat)`. Shared by the live metronome and opt-in offline click.
 */
export function metronomeClickBeats(
  endBeat: number,
  timeSignature: { numerator: number; denominator: number } | undefined
): Array<{ beat: number; downbeat: boolean }> {
  const numerator = Math.max(1, Math.round(timeSignature?.numerator || 4));
  const denominator = Math.max(1, Math.round(timeSignature?.denominator || 4));
  const beatUnit = 4 / denominator;
  const barBeats = numerator * beatUnit;
  const clicks: Array<{ beat: number; downbeat: boolean }> = [];
  if (!(beatUnit > 0) || !(barBeats > 0)) return clicks;
  for (let beat = 0; beat < endBeat - 1e-9; beat += beatUnit) {
    clicks.push({ beat, downbeat: Math.abs(beat % barBeats) < 1e-6 });
  }
  return clicks;
}

/**
 * Schedules metronome clicks through the tempo map. Used only when a caller
 * explicitly asks for the click; delivery bounces and cache chunks omit it.
 */
export function scheduleOfflineMetronome(
  ctx: BaseAudioContext,
  dest: AudioNode,
  schedule: TempoSchedule,
  renderStartBeat: number,
  renderStartSeconds: number,
  endBeat: number,
  timeSignature: { numerator: number; denominator: number } | undefined
) {
  for (const click of metronomeClickBeats(endBeat, timeSignature)) {
    const { beat, downbeat } = click;
    if (beat < renderStartBeat - 1e-9) continue;
    const t = scheduleSecondsAt(schedule, beat) - renderStartSeconds;
    triggerOfflineMetronomeClick(ctx, dest, t, downbeat);
  }
}

// ---------------------------------------------------------------------------
// Defaults & normalisation
// ---------------------------------------------------------------------------

export function defaultChannelStrip(trackId: string): ChannelStrip {
  return {
    trackId,
    inputTrimDb: 0,
    outputTrimDb: 0,
    eq: { enabled: true, low: 0, mid: 0, high: 0, midFreq: 800 },
    comp: {
      enabled: false,
      threshold: -18,
      ratio: 3,
      attack: 0.01,
      release: 0.12,
      makeupDb: 0,
      mix: 1,
      sidechainTrackId: null,
      sidechainDepth: 0,
      sidechainRelease: 0.18,
    },
    sends: { reverb: 0, delay: 0 },
    latencySamples: 0,
  };
}

export function defaultMasterStrip(): MasterStrip {
  return {
    inputTrimDb: 0,
    limiterEnabled: true,
    ceilingDb: -1,
    limiterRelease: 0.1,
    mono: false,
    dim: false,
    dimDb: 12,
    targetLufs: -14,
    truePeakLimiter: false,
    limiterLookaheadMs: 4,
  };
}

export function defaultMixReturns(): MixReturn[] {
  return [
    {
      id: "verb",
      name: "Room Reverb",
      kind: "reverb",
      level: 0.9,
      muted: false,
      decay: 2.2,
      tone: 0.45,
      feedback: 0,
    },
    {
      id: "delay",
      name: "Tape Delay",
      kind: "delay",
      level: 0.8,
      muted: false,
      decay: 0.25,
      tone: 4200,
      feedback: 0.32,
    },
  ];
}

export function createDefaultMixState(tracks: DawTrack[]): MixState {
  const strips: Record<string, ChannelStrip> = {};
  for (const t of tracks) strips[t.id] = defaultChannelStrip(t.id);
  return {
    strips,
    master: defaultMasterStrip(),
    returns: defaultMixReturns(),
    snapshots: [],
    activeSnapshotId: null,
    routing: defaultMixRouting(),
  };
}

/** Merges a persisted/partial strip over the defaults (also used by MCP patches). */
export function normalizeChannelStrip(
  partial: Partial<ChannelStrip> | undefined,
  trackId: string
): ChannelStrip {
  const d = defaultChannelStrip(trackId);
  if (!partial) return d;
  const eq: Partial<ChannelStrip["eq"]> = partial.eq || {};
  const comp: Partial<ChannelStrip["comp"]> = partial.comp || {};
  const sends: Partial<ChannelStrip["sends"]> = partial.sends || {};
  return {
    ...d,
    ...partial,
    trackId,
    inputTrimDb: clamp(numOr(partial.inputTrimDb, d.inputTrimDb), -24, 12),
    outputTrimDb: clamp(numOr(partial.outputTrimDb, d.outputTrimDb), -24, 12),
    eq: {
      enabled: typeof eq.enabled === "boolean" ? eq.enabled : d.eq.enabled,
      low: clamp(numOr(eq.low, d.eq.low), -18, 18),
      mid: clamp(numOr(eq.mid, d.eq.mid), -18, 18),
      high: clamp(numOr(eq.high, d.eq.high), -18, 18),
      midFreq: clamp(numOr(eq.midFreq, d.eq.midFreq), 200, 6000),
    },
    comp: {
      enabled: typeof comp.enabled === "boolean" ? comp.enabled : d.comp.enabled,
      threshold: clamp(numOr(comp.threshold, d.comp.threshold), -60, 0),
      ratio: clamp(numOr(comp.ratio, d.comp.ratio), 1, 20),
      attack: clamp(numOr(comp.attack, d.comp.attack), 0.001, 0.2),
      release: clamp(numOr(comp.release, d.comp.release), 0.02, 1),
      makeupDb: clamp(numOr(comp.makeupDb, d.comp.makeupDb), 0, 18),
      mix: clamp01(numOr(comp.mix, d.comp.mix)),
      sidechainTrackId:
        comp.sidechainTrackId === null
          ? null
          : typeof comp.sidechainTrackId === "string" && comp.sidechainTrackId
            ? comp.sidechainTrackId
            : d.comp.sidechainTrackId,
      sidechainDepth: clamp(numOr(comp.sidechainDepth, d.comp.sidechainDepth), 0, 0.95),
      sidechainRelease: clamp(numOr(comp.sidechainRelease, d.comp.sidechainRelease), 0.03, 1.2),
    },
    sends: {
      reverb: clamp01(numOr(sends.reverb, d.sends.reverb)),
      delay: clamp01(numOr(sends.delay, d.sends.delay)),
    },
    latencySamples: Math.round(
      clamp(numOr(partial.latencySamples, d.latencySamples ?? 0), 0, MAX_CHANNEL_LATENCY_SAMPLES)
    ),
  };
}

export function numOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function normalizeMasterStrip(partial: Partial<MasterStrip> | undefined): MasterStrip {
  const d = defaultMasterStrip();
  if (!partial) return d;
  return {
    ...d,
    ...partial,
    inputTrimDb: clamp(numOr(partial.inputTrimDb, d.inputTrimDb), -24, 12),
    ceilingDb: clamp(numOr(partial.ceilingDb, d.ceilingDb), -6, 0),
    limiterRelease: clamp(numOr(partial.limiterRelease, d.limiterRelease), 0.02, 0.5),
    dimDb: clamp(numOr(partial.dimDb, d.dimDb), 0, 24),
    targetLufs: clamp(numOr(partial.targetLufs, d.targetLufs), -24, -6),
    limiterEnabled:
      typeof partial.limiterEnabled === "boolean" ? partial.limiterEnabled : d.limiterEnabled,
    mono: typeof partial.mono === "boolean" ? partial.mono : d.mono,
    dim: typeof partial.dim === "boolean" ? partial.dim : d.dim,
    truePeakLimiter:
      typeof partial.truePeakLimiter === "boolean" ? partial.truePeakLimiter : d.truePeakLimiter,
    limiterLookaheadMs: clamp(numOr(partial.limiterLookaheadMs, d.limiterLookaheadMs ?? 4), 0.5, 10),
  };
}

export function normalizeMixReturn(
  partial: Partial<MixReturn>,
  fallback: MixReturn
): MixReturn {
  return {
    ...fallback,
    ...partial,
    id: partial.id || fallback.id,
    kind: partial.kind === "delay" ? "delay" : partial.kind === "reverb" ? "reverb" : fallback.kind,
    level: clamp(numOr(partial.level, fallback.level), 0, 1.4),
    decay: clamp(numOr(partial.decay, fallback.decay), 0.05, 8),
    tone: clamp(numOr(partial.tone, fallback.tone), 0, 14000),
    feedback: clamp(numOr(partial.feedback, fallback.feedback), 0, 0.85),
  };
}

/** Guarantees every current track/group has a strip and removed ids are pruned. */
export function ensureMixState(mix: MixState | undefined, tracks: DawTrack[]): MixState {
  const base = mix || createDefaultMixState(tracks);
  const routing = normalizeMixRouting(base.routing, tracks);
  const strips: Record<string, ChannelStrip> = {};
  const trackIds = new Set(tracks.map((t) => t.id));
  for (const t of tracks) {
    const strip = normalizeChannelStrip(base.strips?.[t.id], t.id);
    // A removed key track must not leave a dangling sidechain reference.
    if (strip.comp.sidechainTrackId && !trackIds.has(strip.comp.sidechainTrackId)) {
      strip.comp.sidechainTrackId = null;
    }
    strips[t.id] = strip;
  }
  // Group buses own a first-class channel strip too (trim/EQ/comp/sends/latency).
  for (const group of routing.groups) {
    if (strips[group.id]) continue;
    strips[group.id] = normalizeChannelStrip(base.strips?.[group.id], group.id);
  }
  const fallbackReturns = defaultMixReturns();
  const returns = fallbackReturns.map((fb) => {
    const found = (base.returns || []).find((r) => r.id === fb.id);
    return normalizeMixReturn(found || {}, fb);
  });
  return {
    strips,
    master: normalizeMasterStrip(base.master),
    returns,
    snapshots: Array.isArray(base.snapshots) ? base.snapshots : [],
    activeSnapshotId: base.activeSnapshotId ?? null,
    routing,
  };
}

/** Keeps A/B slots pinned while capping the snapshot list. */
export function mergeMixSnapshots(
  existing: MixSnapshot[],
  snapshot: MixSnapshot,
  max = 8
): MixSnapshot[] {
  const deduped = [...existing.filter((s) => s.name !== snapshot.name), snapshot].sort(
    (a, b) => a.savedAt - b.savedAt
  );
  const pinned = deduped.filter((s) => s.name === "A" || s.name === "B");
  const others = deduped.filter((s) => s.name !== "A" && s.name !== "B");
  const room = Math.max(0, max - pinned.length);
  return [...pinned, ...others.slice(-room)].sort((a, b) => a.savedAt - b.savedAt);
}

export function captureMixSnapshot(
  mix: MixState,
  tracks: DawTrack[],
  name?: string
): MixSnapshot {
  const normalized = ensureMixState(mix, tracks);
  return {
    id: `mix-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    name: name?.trim() || `Mix ${normalized.snapshots.length + 1}`,
    savedAt: Date.now(),
    tracks: tracks.map((t) => ({
      id: t.id,
      volume: t.volume,
      pan: t.pan,
      stereoWidth: t.stereoWidth,
      muted: t.muted,
      solo: t.solo,
    })),
    strips: JSON.parse(JSON.stringify(normalized.strips)),
    master: { ...normalized.master },
    returns: JSON.parse(JSON.stringify(normalized.returns)),
    routing: JSON.parse(JSON.stringify(normalized.routing ?? defaultMixRouting())),
  };
}

// ---------------------------------------------------------------------------
// Live/offline channel strip DSP (EQ3 -> compressor -> parallel blend -> sends)
// ---------------------------------------------------------------------------

export interface ChannelChain {
  input: GainNode;
  output: GainNode;
  /** Sidechain duck gain (1 = open, <1 = ducked). */
  duck: GainNode;
  sendReverb: GainNode;
  sendDelay: GainNode;
  analyser: AnalyserNode;
  /** Repoints the meter tap (live buses meter post-fader). */
  tapMeter(source: AudioNode): void;
  update(strip: ChannelStrip, trackVolume?: number): void;
  dispose(): void;
}

export function createChannelChain(
  ctx: BaseAudioContext,
  strip: ChannelStrip,
  withMeter = true,
  trackVolume = 1
): ChannelChain {
  const input = ctx.createGain();
  // Declared insert latency is materialized here so PDC can align shorter
  // parallel paths against a real delay instead of a claimed one. The delay node
  // is created lazily so zero-latency strips keep the historical node graph.
  let insertDelay: DelayNode | null = null;
  let insertLatencySec = 0;
  const low = ctx.createBiquadFilter();
  low.type = "lowshelf";
  low.frequency.value = 120;
  const mid = ctx.createBiquadFilter();
  mid.type = "peaking";
  mid.frequency.value = strip.eq.midFreq || 800;
  mid.Q.value = 1.0;
  const high = ctx.createBiquadFilter();
  high.type = "highshelf";
  high.frequency.value = 3800;
  const duck = ctx.createGain();
  duck.gain.value = 1;
  const comp = ctx.createDynamicsCompressor();
  const dry = ctx.createGain();
  const wet = ctx.createGain();
  const output = ctx.createGain();

  input.connect(low).connect(mid).connect(high).connect(duck);
  duck.connect(dry).connect(output);
  // wet stays wired to output; the compressor path is only connected while the
  // compressor is enabled so a bypassed strip does not run DynamicsCompressorNode
  // DSP on every sample (offline and live).
  wet.connect(output);
  let compWired = false;
  const wireCompressor = (enabled: boolean, force = false) => {
    if (!force && compWired === enabled) return;
    if (!force) {
      if (enabled) {
        duck.connect(comp);
        comp.connect(wet);
      } else {
        try {
          duck.disconnect(comp);
          comp.disconnect(wet);
        } catch {}
      }
    }
    compWired = enabled;
  };

  const sendReverb = ctx.createGain();
  const sendDelay = ctx.createGain();
  sendReverb.gain.value = 0;
  sendDelay.gain.value = 0;
  output.connect(sendReverb);
  output.connect(sendDelay);

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.4;
  if (withMeter) output.connect(analyser);

  const nodes: AudioNode[] = [
    input,
    low,
    mid,
    high,
    duck,
    comp,
    dry,
    wet,
    output,
    sendReverb,
    sendDelay,
    analyser,
  ];

  /** Wires/unwires the declared insert-latency delay node in place. */
  const applyInsertLatency = (seconds: number) => {
    const next = clamp(seconds, 0, 5);
    if (Math.abs(next - insertLatencySec) < 1e-9) return;
    if (next <= 1e-9) {
      if (insertDelay) {
        try {
          input.disconnect(insertDelay);
          insertDelay.disconnect(low);
        } catch {}
        input.connect(low);
        const index = nodes.indexOf(insertDelay);
        if (index >= 0) nodes.splice(index, 1);
        insertDelay = null;
      }
      insertLatencySec = 0;
      return;
    }
    if (!insertDelay) {
      insertDelay = ctx.createDelay(5.0);
      try {
        input.disconnect(low);
      } catch {}
      input.connect(insertDelay).connect(low);
      nodes.push(insertDelay);
    }
    insertDelay.delayTime.value = next;
    insertLatencySec = next;
  };

  const chain: ChannelChain = {
    input,
    output,
    duck,
    sendReverb,
    sendDelay,
    analyser,
    tapMeter(source: AudioNode) {
      try {
        output.disconnect(analyser);
      } catch {}
      source.connect(analyser);
    },
    update(next: ChannelStrip, trackVolume = 1) {
      const s = normalizeChannelStrip(next, next.trackId);
      const c = s.comp;
      const vol = clamp(trackVolume, 0, 1.5);
      const mix = c.enabled ? clamp01(c.mix) : 0;
      const values = {
        input: dbToGain(s.inputTrimDb),
        latency: clamp((s.latencySamples ?? 0) / Math.max(1, ctx.sampleRate), 0, 5),
        output: dbToGain(s.outputTrimDb),
        low: s.eq.enabled ? s.eq.low : 0,
        mid: s.eq.enabled ? s.eq.mid : 0,
        high: s.eq.enabled ? s.eq.high : 0,
        midFreq: clamp(s.eq.midFreq, 200, 6000),
        threshold: c.enabled ? clamp(c.threshold, -60, 0) : 0,
        ratio: c.enabled ? clamp(c.ratio, 1, 20) : 1,
        attack: c.enabled ? clamp(c.attack, 0.001, 0.2) : 0.003,
        release: c.enabled ? clamp(c.release, 0.02, 1) : 0.25,
        knee: c.enabled ? 6 : 0,
        dry: 1 - mix,
        wet: mix * dbToGain(clamp(c.makeupDb, 0, 18)),
        sendReverb: clamp01(s.sends.reverb) * vol,
        sendDelay: clamp01(s.sends.delay) * vol,
      };
      // Skip unchanged AudioParam writes so live strip refreshes (and repeated
      // offline updates) don't queue redundant automation events.
      const last = lastApplied;
      wireCompressor(c.enabled);
      if (values.input !== last.input) setParam(ctx, input.gain, values.input);
      if (values.latency !== last.latency) applyInsertLatency(values.latency);
      if (values.output !== last.output) setParam(ctx, output.gain, values.output);
      if (values.low !== last.low) setParam(ctx, low.gain, values.low);
      if (values.mid !== last.mid) setParam(ctx, mid.gain, values.mid);
      if (values.high !== last.high) setParam(ctx, high.gain, values.high);
      if (values.midFreq !== last.midFreq) setParam(ctx, mid.frequency, values.midFreq);
      if (values.threshold !== last.threshold) setParam(ctx, comp.threshold, values.threshold);
      if (values.ratio !== last.ratio) setParam(ctx, comp.ratio, values.ratio);
      if (values.attack !== last.attack) setParam(ctx, comp.attack, values.attack);
      if (values.release !== last.release) setParam(ctx, comp.release, values.release);
      if (values.knee !== last.knee) setParam(ctx, comp.knee, values.knee);
      if (values.dry !== last.dry) setParam(ctx, dry.gain, values.dry);
      if (values.wet !== last.wet) setParam(ctx, wet.gain, values.wet);
      if (values.sendReverb !== last.sendReverb) setParam(ctx, sendReverb.gain, values.sendReverb);
      if (values.sendDelay !== last.sendDelay) setParam(ctx, sendDelay.gain, values.sendDelay);
      lastApplied = values;
    },
    dispose() {
      wireCompressor(false, false);
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch {}
      }
    },
  };

  let lastApplied: {
    input: number;
    latency: number;
    output: number;
    low: number;
    mid: number;
    high: number;
    midFreq: number;
    threshold: number;
    ratio: number;
    attack: number;
    release: number;
    knee: number;
    dry: number;
    wet: number;
    sendReverb: number;
    sendDelay: number;
  } = {
    input: NaN,
    latency: NaN,
    output: NaN,
    low: NaN,
    mid: NaN,
    high: NaN,
    midFreq: NaN,
    threshold: NaN,
    ratio: NaN,
    attack: NaN,
    release: NaN,
    knee: NaN,
    dry: NaN,
    wet: NaN,
    sendReverb: NaN,
    sendDelay: NaN,
  };

  chain.update(strip, trackVolume);
  return chain;
}

// ---------------------------------------------------------------------------
// Routing matrix graph builders (shared by live transport and offline renderer)
// ---------------------------------------------------------------------------

function wireStereoWidth(
  ctx: BaseAudioContext,
  source: AudioNode,
  width: number
): { terminal: AudioNode; nodes: AudioNode[] } {
  const w = clamp(width, 0, 2);
  if (Math.abs(w - 1) < 0.03) return { terminal: source, nodes: [] };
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
  source.connect(splitter);
  splitter.connect(lToL, 0).connect(merger, 0, 0);
  splitter.connect(rToL, 1).connect(merger, 0, 0);
  splitter.connect(lToR, 0).connect(merger, 0, 1);
  splitter.connect(rToR, 1).connect(merger, 0, 1);
  return { terminal: merger, nodes: [splitter, merger, lToL, rToL, lToR, rToR] };
}

export interface RoutingConnectionTap {
  connectionId: string;
  gain: GainNode;
  delay: DelayNode | null;
  lastGain?: number;
  lastDelaySamples?: number;
}

export interface TrackRoutingGraph {
  /** Destination for new voices (the channel chain input). */
  input: GainNode;
  fader: GainNode;
  panner: StereoPannerNode;
  dryGain: GainNode | null;
  wetGain: GainNode | null;
  connections: RoutingConnectionTap[];
  nodes: AudioNode[];
  /** True when the cached width network matches the requested width. */
  width: number;
}

export interface TrackRoutingGraphOptions {
  volume: number;
  pan: number;
  stereoWidth: number;
  send: number;
  fxBus: AudioNode | null;
  connections: ResolvedRoutingConnection[];
  delays: Map<string, number>;
  resolveTarget: (targetId: string) => AudioNode;
}

/**
 * Builds the post-strip routing network: fader -> pan -> width -> one gain/delay
 * tap per matrix connection (plus the FX send split). Used identically by live
 * playback and the offline bounce.
 */
export function buildTrackRoutingGraph(
  ctx: BaseAudioContext,
  channel: ChannelChain,
  opts: TrackRoutingGraphOptions
): TrackRoutingGraph {
  const volume = clamp(opts.volume, 0, 1.5);
  const pan = clamp(opts.pan, -1, 1);
  const send = clamp01(opts.send);
  const fader = ctx.createGain();
  fader.gain.value = volume;
  const panner = ctx.createStereoPanner();
  panner.pan.value = pan;

  const width = clamp(opts.stereoWidth, 0, 2);
  const widthNet = wireStereoWidth(ctx, panner, width);
  channel.output.connect(fader).connect(panner);
  const terminal = widthNet.terminal;

  let dryGain: GainNode | null = null;
  let wetGain: GainNode | null = null;
  if (opts.fxBus) {
    dryGain = ctx.createGain();
    dryGain.gain.value = 1 - send;
    wetGain = ctx.createGain();
    wetGain.gain.value = send;
    terminal.connect(dryGain);
    terminal.connect(wetGain).connect(opts.fxBus);
  }

  const nodes: AudioNode[] = [fader, panner, ...widthNet.nodes];
  if (dryGain) nodes.push(dryGain);
  if (wetGain) nodes.push(wetGain);

  const connections: RoutingConnectionTap[] = [];
  for (const connection of opts.connections) {
    const sourceNode =
      connection.tap === "preFader" ? channel.output : dryGain ?? terminal;
    const gain = ctx.createGain();
    gain.gain.value = clamp(connection.gain, 0, 1.5);
    let delay: DelayNode | null = null;
    const delaySamples = Math.max(0, opts.delays.get(connection.id) ?? 0);
    let tail: AudioNode = gain;
    if (delaySamples > 0) {
      delay = ctx.createDelay(5.0);
      delay.delayTime.value = Math.min(5, delaySamples / Math.max(1, ctx.sampleRate));
      gain.connect(delay);
      tail = delay;
      nodes.push(delay);
    }
    sourceNode.connect(gain);
    tail.connect(opts.resolveTarget(connection.targetId));
    nodes.push(gain);
    connections.push({
      connectionId: connection.id,
      gain,
      delay,
      lastGain: clamp(connection.gain, 0, 1.5),
      lastDelaySamples: delaySamples,
    });
  }

  return {
    input: channel.input,
    fader,
    panner,
    dryGain,
    wetGain,
    connections,
    nodes,
    width,
  };
}

/** Applies live fader/pan/send and matrix-gain changes in place. */
export function updateTrackRoutingGraph(
  graph: TrackRoutingGraph,
  opts: Pick<TrackRoutingGraphOptions, "volume" | "pan" | "send" | "connections" | "delays">,
  at: number,
  timeConstant = 0.012
) {
  const t = Math.max(0, at);
  graph.fader.gain.setTargetAtTime(clamp(opts.volume, 0, 1.5), t, timeConstant);
  graph.panner.pan.setTargetAtTime(clamp(opts.pan, -1, 1), t, timeConstant);
  const send = clamp01(opts.send);
  if (graph.dryGain) graph.dryGain.gain.setTargetAtTime(1 - send, t, timeConstant);
  if (graph.wetGain) graph.wetGain.gain.setTargetAtTime(send, t, timeConstant);
  updateRoutingConnectionTaps(graph, opts.connections, opts.delays, t, timeConstant);
}

/** Updates matrix gain/PDC-delay nodes only when their target value changed. */
export function updateRoutingConnectionTaps(
  graph: { connections: RoutingConnectionTap[] },
  connections: Array<{ id: string; gain: number }>,
  delays: Map<string, number>,
  at: number,
  timeConstant = 0.012
) {
  const t = Math.max(0, at);
  const byId = new Map(connections.map((c) => [c.id, c]));
  for (const tap of graph.connections) {
    const connection = byId.get(tap.connectionId);
    if (!connection) continue;
    const gain = clamp(connection.gain, 0, 1.5);
    if (gain !== tap.lastGain) {
      tap.gain.gain.setTargetAtTime(gain, t, timeConstant);
      tap.lastGain = gain;
    }
    if (tap.delay) {
      const samples = Math.max(0, delays.get(connection.id) ?? 0);
      if (samples !== tap.lastDelaySamples) {
        tap.delay.delayTime.setTargetAtTime(
          Math.min(5, samples / Math.max(1, tap.delay.context.sampleRate)),
          t,
          0.001
        );
        tap.lastDelaySamples = samples;
      }
    }
  }
}

export interface GroupRoutingGraph {
  input: GainNode;
  chain: ChannelChain;
  fader: GainNode;
  panner: StereoPannerNode;
  analyser: AnalyserNode | null;
  connections: RoutingConnectionTap[];
  nodes: AudioNode[];
  width: number;
}

export interface GroupRoutingGraphOptions {
  group: MixGroup;
  strip: ChannelStrip;
  vcaGain: number;
  audible: boolean;
  connections: ResolvedRoutingConnection[];
  delays: Map<string, number>;
  resolveTarget: (targetId: string) => AudioNode;
  /** Optional pre-created input so nested groups can be wired in any order. */
  input?: GainNode;
  withMeter?: boolean;
}

/**
 * Builds a group summing bus: input -> group strip -> fader (VCA/mute) -> pan ->
 * width -> matrix taps. Group connection taps each carry their own PDC delay so
 * a bus that fans out to differently-latent parents stays aligned.
 */
export function buildGroupRoutingGraph(
  ctx: BaseAudioContext,
  opts: GroupRoutingGraphOptions
): GroupRoutingGraph {
  const input = opts.input ?? ctx.createGain();
  const effectiveVolume =
    clamp(opts.group.volume, 0, 1.5) *
    clamp(opts.vcaGain, 0, 4) *
    (opts.audible ? 1 : 0);
  const chain = createChannelChain(ctx, opts.strip, false, effectiveVolume);
  input.connect(chain.input);

  const fader = ctx.createGain();
  fader.gain.value = effectiveVolume;
  const panner = ctx.createStereoPanner();
  panner.pan.value = clamp(opts.group.pan, -1, 1);
  const width = clamp(opts.group.stereoWidth ?? 1, 0, 2);
  chain.output.connect(fader).connect(panner);
  const widthNet = wireStereoWidth(ctx, panner, width);
  const terminal = widthNet.terminal;

  let analyser: AnalyserNode | null = null;
  if (opts.withMeter) {
    analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.4;
    terminal.connect(analyser);
  }

  const nodes: AudioNode[] = [input, chain.input, chain.output, fader, panner, ...widthNet.nodes];
  if (analyser) nodes.push(analyser);
  const connections: RoutingConnectionTap[] = [];
  for (const connection of opts.connections) {
    const gain = ctx.createGain();
    gain.gain.value = clamp(connection.gain, 0, 1.5);
    let delay: DelayNode | null = null;
    const delaySamples = Math.max(0, opts.delays.get(connection.id) ?? 0);
    let tail: AudioNode = gain;
    if (delaySamples > 0) {
      delay = ctx.createDelay(5.0);
      delay.delayTime.value = Math.min(5, delaySamples / Math.max(1, ctx.sampleRate));
      gain.connect(delay);
      tail = delay;
      nodes.push(delay);
    }
    terminal.connect(gain);
    tail.connect(opts.resolveTarget(connection.targetId));
    nodes.push(gain);
    connections.push({
      connectionId: connection.id,
      gain,
      delay,
      lastGain: clamp(connection.gain, 0, 1.5),
      lastDelaySamples: delaySamples,
    });
  }

  return {
    input,
    chain,
    fader,
    panner,
    analyser,
    connections,
    nodes,
    width,
  };
}

export function updateGroupRoutingGraph(
  graph: GroupRoutingGraph,
  group: MixGroup,
  strip: ChannelStrip,
  vcaGain: number,
  audible: boolean,
  connections: ResolvedRoutingConnection[],
  delays: Map<string, number>,
  at: number
) {
  const t = Math.max(0, at);
  const effectiveVolume =
    clamp(group.volume, 0, 1.5) * clamp(vcaGain, 0, 4) * (audible ? 1 : 0);
  graph.chain.update(strip, effectiveVolume);
  graph.fader.gain.setTargetAtTime(effectiveVolume, t, 0.012);
  graph.panner.pan.setTargetAtTime(clamp(group.pan, -1, 1), t, 0.012);
  updateRoutingConnectionTaps(graph, connections, delays, t, 0.012);
}

export interface LaneRoutingGraph {
  input: GainNode;
  nodes: AudioNode[];
}

/**
 * Multi-out drum lane tap: voices go straight into this bus and fan out to the
 * matrix destinations, bypassing the parent instrument fader (standard multi-out
 * behavior). PDC delays come from the routing plan.
 */
export function buildLaneRoutingGraph(
  ctx: BaseAudioContext,
  connections: Array<{ id: string; gain: number; targetId: string }>,
  delays: Map<string, number>,
  resolveTarget: (targetId: string) => AudioNode
): LaneRoutingGraph {
  const input = ctx.createGain();
  const nodes: AudioNode[] = [input];
  for (const connection of connections) {
    const gain = ctx.createGain();
    gain.gain.value = clamp(connection.gain, 0, 1.5);
    let tail: AudioNode = gain;
    const delaySamples = Math.max(0, delays.get(connection.id) ?? 0);
    if (delaySamples > 0) {
      const delay = ctx.createDelay(5.0);
      delay.delayTime.value = Math.min(5, delaySamples / Math.max(1, ctx.sampleRate));
      gain.connect(delay);
      nodes.push(delay);
      tail = delay;
    }
    input.connect(gain);
    tail.connect(resolveTarget(connection.targetId));
    nodes.push(gain);
  }
  return { input, nodes };
}

export function disposeRoutingGraph(graph: {
  nodes: AudioNode[];
  chain?: ChannelChain;
}) {
  try {
    graph.chain?.dispose();
  } catch {}
  for (const node of graph.nodes) {
    try {
      node.disconnect();
    } catch {}
  }
}

/** Schedules one sidechain duck on a channel's gain param (shared live/offline). */
export function scheduleDuck(
  param: AudioParam,
  atSec: number,
  depth: number,
  releaseSec: number
) {
  const d = clamp(depth, 0, 0.95);
  if (d <= 0.001) return;
  const t = Math.max(0, atSec);
  try {
    param.setValueAtTime(1, t);
    param.linearRampToValueAtTime(1 - d, t + 0.004);
    param.setTargetAtTime(1, t + 0.01, Math.max(0.03, releaseSec) / 3);
  } catch {}
}

// ---------------------------------------------------------------------------
// Send returns (reverb / delay)
// ---------------------------------------------------------------------------

export interface SendReturnChain {
  input: GainNode;
  output: GainNode;
  update(ret: MixReturn): void;
  dispose(): void;
}

export function createSendReturnChain(
  ctx: BaseAudioContext,
  ret: MixReturn
): SendReturnChain {
  const input = ctx.createGain();
  const output = ctx.createGain();
  output.gain.value = ret.muted ? 0 : ret.level;
  const nodes: AudioNode[] = [input, output];

  if (ret.kind === "reverb") {
    const convolver = ctx.createConvolver();
    const trim = ctx.createGain();
    trim.gain.value = 0.8;
    input.connect(convolver).connect(trim).connect(output);
    nodes.push(convolver, trim);
    let sig = "";
    let pendingIr: ReturnType<typeof setTimeout> | null = null;
    const buildIr = (r: MixReturn) => {
      try {
        convolver.buffer = generateReverbIR(ctx, "hall", clamp(r.decay, 0.3, 8), clamp(r.tone, 0, 1));
      } catch {}
    };
    const apply = (r: MixReturn) => {
      const nextSig = `${r.decay.toFixed(1)}:${r.tone.toFixed(2)}`;
      if (nextSig !== sig) {
        sig = nextSig;
        // Live sliders can fire dozens of times per second; regenerate the
        // impulse response on a short debounce so dragging stays smooth.
        if (ctx instanceof AudioContext) {
          if (pendingIr !== null) clearTimeout(pendingIr);
          const snapshot = { ...r };
          pendingIr = setTimeout(() => {
            pendingIr = null;
            buildIr(snapshot);
          }, 120);
        } else {
          buildIr(r);
        }
      }
      setParam(ctx, output.gain, r.muted ? 0 : clamp(r.level, 0, 1.4));
    };
    apply(ret);
    return {
      input,
      output,
      update: apply,
      dispose() {
        if (pendingIr !== null) clearTimeout(pendingIr);
        for (const n of nodes) {
          try {
            n.disconnect();
          } catch {}
        }
      },
    };
  }

  const delay = ctx.createDelay(2.0);
  const tone = ctx.createBiquadFilter();
  tone.type = "lowpass";
  tone.frequency.value = clamp(ret.tone, 600, 14000);
  const feedback = ctx.createGain();
  const wet = ctx.createGain();
  wet.gain.value = 0.7;
  input.connect(delay);
  delay.connect(tone).connect(feedback).connect(delay);
  tone.connect(wet).connect(output);
  nodes.push(delay, tone, feedback, wet);

  const apply = (r: MixReturn) => {
    setParam(ctx, delay.delayTime, clamp(r.decay, 0.03, 1.5), 0.05);
    setParam(ctx, tone.frequency, clamp(r.tone, 600, 14000), 0.05);
    setParam(ctx, feedback.gain, clamp(r.feedback, 0, 0.85));
    setParam(ctx, output.gain, r.muted ? 0 : clamp(r.level, 0, 1.4));
  };
  apply(ret);
  return {
    input,
    output,
    update: apply,
    dispose() {
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch {}
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Master chain (trim -> DC block -> mono matrix -> limiter -> safety clip -> dim)
// ---------------------------------------------------------------------------

export interface MasterChain {
  input: GainNode;
  output: GainNode;
  update(strip: MasterStrip): void;
  /** True-peak limiter meters (only when the TP limiter is active). */
  getMeters?: () => DynamicsMeters | undefined;
  /** Reported lookahead latency in samples (0 for the stock limiter). */
  getLatencySamples?: () => number;
  /** Typed worklet installation error, if the TP limiter could not run. */
  getError?: () => Error | null;
  dispose(): void;
}

const softClipCurveCache = new Map<number, Float32Array<ArrayBuffer>>();

function makeSoftClipCurve(ceiling: number): Float32Array<ArrayBuffer> {
  const cached = softClipCurveCache.get(ceiling);
  if (cached) return cached;
  const n = 4097;
  const curve = new Float32Array(n);
  const c = clamp(ceiling, 0.05, 1);
  const knee = c * 0.9;
  const room = Math.max(1e-4, c - knee);
  for (let i = 0; i < n; i++) {
    // WaveShaper maps input [-1, 1] to index 0..n-1; values outside are clamped.
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x);
    if (a <= knee) {
      curve[i] = x;
    } else {
      const over = a - knee;
      const y = knee + room * Math.tanh(over / room);
      curve[i] = Math.sign(x) * y;
    }
  }
  if (softClipCurveCache.size >= 16) {
    const oldest = softClipCurveCache.keys().next().value;
    if (oldest !== undefined) softClipCurveCache.delete(oldest);
  }
  softClipCurveCache.set(ceiling, curve);
  return curve;
}

export function createMasterChain(
  ctx: BaseAudioContext,
  strip: MasterStrip,
  options: { allowAsyncWorklet?: boolean } = {}
): MasterChain {
  const input = ctx.createGain();
  const trim = ctx.createGain();
  const dcBlock = ctx.createBiquadFilter();
  dcBlock.type = "highpass";
  dcBlock.frequency.value = 20;
  dcBlock.Q.value = 0.707;
  const splitter = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(2);
  const lToL = ctx.createGain();
  const rToL = ctx.createGain();
  const lToR = ctx.createGain();
  const rToR = ctx.createGain();
  const limiter = ctx.createDynamicsCompressor();
  const safety = ctx.createWaveShaper();
  safety.oversample = "2x";
  const dim = ctx.createGain();
  const output = ctx.createGain();

  input.connect(trim).connect(dcBlock).connect(splitter);
  splitter.connect(lToL, 0).connect(merger, 0, 0);
  splitter.connect(rToL, 1).connect(merger, 0, 0);
  splitter.connect(lToR, 0).connect(merger, 0, 1);
  splitter.connect(rToR, 1).connect(merger, 0, 1);
  merger.connect(limiter).connect(safety).connect(dim).connect(output);

  const nodes: AudioNode[] = [
    input,
    trim,
    dcBlock,
    splitter,
    merger,
    lToL,
    rToL,
    lToR,
    rToR,
    limiter,
    safety,
    dim,
    output,
  ];

  let lastCeilingKey = Number.NaN;
  let tpNode: AudioWorkletNode | null = null;
  let tpMeters: DynamicsMeters | undefined;
  let tpWanted = false;
  let tpAttaching = false;
  let tpError: Error | null = null;
  let latestStrip = normalizeMasterStrip(strip);

  const tpParams = (m: MasterStrip) => ({
    ceiling: m.ceilingDb,
    release: clamp(m.limiterRelease, 0.005, 2),
    lookahead: clamp(m.limiterLookaheadMs ?? 4, 0.5, 10),
    inputGain: 0,
    stereoLink: true,
  });

  const attachTruePeak = () => {
    if (!tpWanted || tpNode) {
      if (tpNode) updateDynamicsNode(tpNode, tpParams(latestStrip));
      return;
    }
    if (!isDynamicsWorkletReady(ctx)) {
      if (options.allowAsyncWorklet === false) {
        throw new DynamicsWorkletUnavailableError(
          "The master true-peak limiter requires the dynamics AudioWorklet, but it is not installed on this offline context."
        );
      }
      if (!tpAttaching) {
        tpAttaching = true;
        void ensureDynamicsWorklet(ctx)
          .then(() => {
            tpAttaching = false;
            if (tpWanted) attachTruePeak();
          })
          .catch((err) => {
            tpAttaching = false;
            tpError = err instanceof Error ? err : new Error(String(err));
          });
      }
      return;
    }
    try {
      const node = createDynamicsNode(ctx, { kind: "limiter", params: tpParams(latestStrip) });
      node.port.onmessage = (event: MessageEvent) => {
        const payload = event.data as { type?: string; meters?: DynamicsMeters };
        if (payload?.type === "meters" && payload.meters) tpMeters = payload.meters;
      };
      merger.connect(node);
      node.connect(dim);
      try {
        merger.disconnect(limiter);
      } catch {}
      tpNode = node;
    } catch (err) {
      tpError = err instanceof Error ? err : new Error(String(err));
    }
  };

  const detachTruePeak = () => {
    if (tpNode) {
      try {
        tpNode.port.onmessage = null;
        tpNode.port.close();
      } catch {}
      try {
        merger.disconnect(tpNode);
        tpNode.disconnect();
      } catch {}
      tpNode = null;
      tpMeters = undefined;
      try {
        merger.connect(limiter);
      } catch {}
    }
  };

  const chain: MasterChain = {
    input,
    output,
    update(next: MasterStrip) {
      const m = normalizeMasterStrip(next);
      latestStrip = m;
      setParam(ctx, trim.gain, dbToGain(m.inputTrimDb));
      // Mono check: L_out = R_out = (L + R) * 0.5.
      const same = m.mono ? 0.5 : 1;
      const cross = m.mono ? 0.5 : 0;
      setParam(ctx, lToL.gain, same);
      setParam(ctx, rToL.gain, cross);
      setParam(ctx, lToR.gain, cross);
      setParam(ctx, rToR.gain, same);

      if (m.limiterEnabled) {
        setParam(ctx, limiter.threshold, clamp(m.ceilingDb - 1.5, -24, 0));
        setParam(ctx, limiter.knee, 0);
        setParam(ctx, limiter.ratio, 20);
        setParam(ctx, limiter.attack, 0.001);
        setParam(ctx, limiter.release, clamp(m.limiterRelease, 0.02, 0.5));
      } else {
        setParam(ctx, limiter.threshold, 0);
        setParam(ctx, limiter.knee, 0);
        setParam(ctx, limiter.ratio, 1);
        setParam(ctx, limiter.attack, 0.003);
        setParam(ctx, limiter.release, 0.25);
      }
      if (m.ceilingDb !== lastCeilingKey) {
        lastCeilingKey = m.ceilingDb;
        try {
          safety.curve = makeSoftClipCurve(dbToGain(m.ceilingDb));
        } catch {}
      }
      setParam(ctx, dim.gain, m.dim ? dbToGain(-clamp(m.dimDb, 0, 24)) : 1);

      tpWanted = Boolean(m.truePeakLimiter && m.limiterEnabled);
      if (tpWanted) attachTruePeak();
      else detachTruePeak();
    },
    getMeters: () => (tpNode ? tpMeters : undefined),
    getLatencySamples: () =>
      tpNode ? Math.max(1, Math.round(clamp(latestStrip.limiterLookaheadMs ?? 4, 0.5, 10) * 0.001 * ctx.sampleRate)) + 4 : 0,
    getError: () => tpError,
    dispose() {
      detachTruePeak();
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch {}
      }
    },
  };
  chain.update(strip);
  return chain;
}

// ---------------------------------------------------------------------------
// Loudness metering (ITU-R BS.1770-4 K-weighting + gated integrated LUFS)
// ---------------------------------------------------------------------------

interface BiquadState {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

function makeBiquad(b0: number, b1: number, b2: number, a1: number, a2: number): BiquadState {
  return { b0, b1, b2, a1, a2, x1: 0, x2: 0, y1: 0, y2: 0 };
}

/** K-weighting stage 1 (high shelf) + stage 2 (high-pass) for any sample rate. */
function kWeightFilters(sampleRate: number): [BiquadState, BiquadState] {
  const fs = sampleRate;
  // Stage 1: high shelf, +4 dB above ~1.7 kHz.
  const f0 = 1681.974450955533;
  const G = 3.999843853973347;
  const Q = 0.7071752369554196;
  const K1 = Math.tan((Math.PI * f0) / fs);
  const Vh = Math.pow(10, G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  const a0 = 1 + K1 / Q + K1 * K1;
  const shelf = makeBiquad(
    (Vh + (Vb * K1) / Q + K1 * K1) / a0,
    (2 * (K1 * K1 - Vh)) / a0,
    (Vh - (Vb * K1) / Q + K1 * K1) / a0,
    (2 * (K1 * K1 - 1)) / a0,
    (1 - K1 / Q + K1 * K1) / a0
  );
  // Stage 2: 38 Hz high-pass.
  const f2 = 38.13547087602444;
  const Q2 = 0.5003270373238773;
  const K2 = Math.tan((Math.PI * f2) / fs);
  const a02 = 1 + K2 / Q2 + K2 * K2;
  const hp = makeBiquad(
    1 / a02,
    -2 / a02,
    1 / a02,
    (2 * (K2 * K2 - 1)) / a02,
    (1 - K2 / Q2 + K2 * K2) / a02
  );
  return [shelf, hp];
}

function biquadSample(f: BiquadState, x: number): number {
  const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
  f.x2 = f.x1;
  f.x1 = x;
  f.y2 = f.y1;
  f.y1 = y;
  return y;
}

export interface LoudnessReport {
  integratedLufs: number;
  shortTermLufs: number;
  truePeakDb: number;
  samplePeakDb: number;
  rmsDb: number;
  crestDb: number;
  clippedSamples: number;
  durationSec: number;
  channelCount: number;
}

/** Cubic (4x) oversampled true-peak estimate — no dependencies. */
function estimateTruePeak(channels: Float32Array[]): number {
  let peak = 0;
  // Seed with the raw sample peak so buffers shorter than a cubic window still
  // produce a meaningful ceiling instead of -180 dB.
  for (const data of channels) {
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > peak) peak = a;
    }
  }
  for (const data of channels) {
    const n = data.length;
    for (let i = 1; i < n - 2; i++) {
      const p0 = data[i - 1];
      const p1 = data[i];
      const p2 = data[i + 1];
      const p3 = data[i + 2];
      const a = Math.abs(p1);
      if (a > peak) peak = a;
      for (let k = 1; k < 4; k++) {
        const t = k / 4;
        const t2 = t * t;
        const t3 = t2 * t;
        const y =
          0.5 *
          (2 * p1 +
            (-p0 + p2) * t +
            (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
            (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
        const ay = Math.abs(y);
        if (ay > peak) peak = ay;
      }
    }
  }
  return peak;
}

export function measureLoudness(buffer: AudioBuffer): LoudnessReport {
  const sr = buffer.sampleRate;
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) channels.push(buffer.getChannelData(ch));
  const frames = buffer.length;
  const blockSize = Math.max(1, Math.round(0.4 * sr));
  const hop = Math.max(1, Math.round(0.1 * sr));
  const numBlocks = frames >= blockSize ? Math.floor((frames - blockSize) / hop) + 1 : 0;
  const blockEnergies: number[] = new Array(numBlocks).fill(0);

  let samplePeak = 0;
  let clipped = 0;
  let totalEnergy = 0;
  let totalCount = 0;

  // K-weight each channel in one streaming pass with a block-length ring
  // buffer: computes sample stats, overlapping 400 ms block energies and the
  // sub-400 ms fallback without allocating a full-length weighted copy.
  const ring = numBlocks > 0 ? new Float32Array(blockSize) : null;
  let channelWeightedTotal = 0;
  for (let ch = 0; ch < channels.length; ch++) {
    const src = channels[ch];
    const [shelf, hp] = kWeightFilters(sr);
    if (ring) ring.fill(0);
    let ringSum = 0;
    let ringIndex = 0;
    let nextBlockEnd = blockSize - 1;
    let blockIndex = 0;
    let filteredEnergy = 0;
    for (let i = 0; i < src.length; i++) {
      const raw = src[i];
      const a = raw < 0 ? -raw : raw;
      if (a > samplePeak) samplePeak = a;
      if (a >= 0.999) clipped++;
      totalEnergy += raw * raw;
      totalCount++;
      const v = biquadSample(hp, biquadSample(shelf, raw));
      const sq = v * v;
      if (ring) {
        ringSum += sq - ring[ringIndex];
        ring[ringIndex] = sq;
        ringIndex++;
        if (ringIndex === blockSize) ringIndex = 0;
        if (i === nextBlockEnd) {
          if (blockIndex < numBlocks) blockEnergies[blockIndex] += ringSum / blockSize;
          blockIndex++;
          nextBlockEnd += hop;
        }
      } else {
        filteredEnergy += sq;
      }
    }
    if (!ring) channelWeightedTotal += filteredEnergy / Math.max(1, src.length);
  }
  // Sub-400 ms bounces (very short range selections) still need a reading.
  if (numBlocks === 0 && frames > 0) blockEnergies.push(channelWeightedTotal);

  const lufsOf = (energy: number) => -0.691 + 10 * Math.log10(Math.max(1e-12, energy));
  const absGated = blockEnergies.filter((e) => lufsOf(e) > -70);
  let integrated = -Infinity;
  if (absGated.length > 0) {
    const meanAbs = absGated.reduce((a, b) => a + b, 0) / absGated.length;
    const relGate = lufsOf(meanAbs) - 10;
    const gated = absGated.filter((e) => lufsOf(e) > relGate);
    const mean = gated.reduce((a, b) => a + b, 0) / Math.max(1, gated.length);
    integrated = lufsOf(mean);
  }

  const stBlocks = blockEnergies.slice(-30); // 3 s short-term window
  const shortTerm =
    stBlocks.length > 0
      ? lufsOf(stBlocks.reduce((a, b) => a + b, 0) / stBlocks.length)
      : -Infinity;

  const rms = Math.sqrt(totalEnergy / Math.max(1, totalCount));
  const truePeak = estimateTruePeak(channels);

  return {
    integratedLufs: Number.isFinite(integrated) ? Number(integrated.toFixed(2)) : -Infinity,
    shortTermLufs: Number.isFinite(shortTerm) ? Number(shortTerm.toFixed(2)) : -Infinity,
    truePeakDb: Number((gainToDb(truePeak || 1e-9)).toFixed(2)),
    samplePeakDb: Number((gainToDb(samplePeak || 1e-9)).toFixed(2)),
    rmsDb: Number((gainToDb(rms || 1e-9)).toFixed(2)),
    crestDb: Number((gainToDb(samplePeak || 1e-9) - gainToDb(rms || 1e-9)).toFixed(2)),
    clippedSamples: clipped,
    durationSec: Number((frames / sr).toFixed(3)),
    channelCount: buffer.numberOfChannels,
  };
}

/**
 * Replaces non-finite samples (NaN / Infinity from a pathological patch) and
 * clamps absurd outliers so a bad voice can never poison an entire export.
 */
export function sanitizeBuffer(buffer: AudioBuffer): number {
  let fixed = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const d = buffer.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      const v = d[i];
      if (!Number.isFinite(v)) {
        d[i] = 0;
        fixed++;
      } else if (v > 16 || v < -16) {
        d[i] = Math.max(-16, Math.min(16, v));
        fixed++;
      }
    }
  }
  return fixed;
}

export function applyFades(buffer: AudioBuffer, fadeInSec = 0, fadeOutSec = 0) {
  const sr = buffer.sampleRate;
  const n = buffer.length;
  const inFrames = Math.min(n, Math.max(0, Math.round(fadeInSec * sr)));
  const outFrames = Math.min(n, Math.max(0, Math.round(fadeOutSec * sr)));
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const d = buffer.getChannelData(ch);
    for (let i = 0; i < inFrames; i++) d[i] *= i / inFrames;
    for (let i = 0; i < outFrames; i++) {
      const idx = n - 1 - i;
      d[idx] *= i / outFrames;
    }
  }
}

/**
 * Normalises a rendered master in place. `lufs` targets integrated loudness and
 * then backs off if the true-peak estimate would exceed -1 dBTP; `peak` scales
 * the loudest sample to -1 dBFS.
 */
export function normalizeBuffer(
  buffer: AudioBuffer,
  mode: MixNormalizeMode,
  targetLufs: number,
  before?: LoudnessReport
): number {
  if (mode === "off") return 0;
  const pre = before ?? measureLoudness(buffer);
  let gainDb = 0;
  if (mode === "lufs" && Number.isFinite(pre.integratedLufs)) {
    gainDb = clamp(targetLufs - pre.integratedLufs, -24, 24);
  } else if (mode === "peak") {
    gainDb = clamp(-1 - pre.samplePeakDb, -24, 24);
  }
  if (Math.abs(gainDb) < 0.01) return 0;

  const applyGain = (db: number) => {
    const g = dbToGain(db);
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const d = buffer.getChannelData(ch);
      for (let i = 0; i < d.length; i++) d[i] *= g;
    }
  };
  applyGain(gainDb);

  // Predicted true peak after the lift; scale back if it would exceed -1 dBTP.
  const predictedTp = pre.truePeakDb + gainDb;
  if (predictedTp > -1) {
    const fixDb = -1 - predictedTp;
    applyGain(fixDb);
    gainDb += fixDb;
  }
  return Number(gainDb.toFixed(2));
}

// ---------------------------------------------------------------------------
// Offline arrangement renderer (master, stems, bus bounces, range bounces)
// ---------------------------------------------------------------------------

export interface RenderArrangementOptions {
  mix?: MixState;
  /** Render only these tracks (stem export). */
  trackIds?: string[];
  /** Render only tracks routed to this FX return bus. */
  busId?: string;
  /** Render the subtree feeding one group bus (group stem). */
  groupStemId?: string;
  startBeat?: number;
  endBeat?: number;
  /**
   * Extra beats rendered before `startBeat` and trimmed off afterwards, so
   * sustained 808s, sliced tails and reverb from just before the selection are
   * present in a range bounce instead of being chopped at the boundary.
   */
  preRollBeats?: number;
  /** Render sample rate override (e.g. 32 kHz draft cache, 48 kHz studio). */
  sampleRate?: number;
  /**
   * Render the selected track's post-channel-strip signal before volume/pan/
   * width/FX routing (used by track source freeze). The returned buffer can be
   * fed back through a neutral live channel chain for exact live routing.
   */
  preRouting?: boolean;
  /** Skip the 20 Hz output high-pass when applyMaster is false (cache renders). */
  bypassOutputHighpass?: boolean;
  /** Apply the master strip + limiter (default true). Stems usually disable this. */
  applyMaster?: boolean;
  /**
   * Render the metronome click into the output. Off by default: delivery
   * bounces and performance caches must never contain the click. When enabled
   * the clicks follow the same tempo map as live playback.
   */
  metronome?: boolean;
  includeReturns?: boolean;
  /** Ignore mute/solo (defaults to true for stems/bus renders). */
  ignoreMuteSolo?: boolean;
  tailSeconds?: number;
  /** Resolves a project asset id to a decoded buffer (defaults to projectAssets). */
  resolveAssetBuffer?: (assetId: string) => AudioBuffer | null;
  normalize?: MixNormalizeMode;
  targetLufs?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
  /**
   * Split a long full-mix render into independently rendered chunks and stitch
   * them with parallel OfflineAudioContexts. Only applies to full-mix master
   * renders (`applyMaster` true, no stem/bus selection); stems and cache chunks
   * are already parallelised by their callers.
   */
  parallel?: boolean;
  /** Render concurrency override; defaults to the hardware-aware bounded value. */
  concurrency?: number;
  /** Cap concurrency to 2 while Spotify is playing live audio. */
  playbackActive?: boolean;
  /** Cancels a parallel render between chunks. */
  signal?: AbortSignal;
  /** Minimum range length before `parallel` engages (default 45 s). */
  parallelMinSeconds?: number;
  /** Maximum range length rendered in parallel (default 360 s, memory guard). */
  parallelMaxSeconds?: number;
  /** Chunk target length for the parallel full-mix split (default 45 s). */
  parallelChunkSeconds?: number;
  /** Progress for parallel full-mix chunk renders. */
  onChunkProgress?: (completed: number, total: number, section: RenderRange) => void;
  /** Called once if a parallel pass falls back to sequential chunk rendering. */
  onParallelFallback?: (reason: string) => void;
  /** @internal Raw chunk render: skip sanitize/fades/normalize/loudness. */
  rawChunk?: boolean;
}

export interface RenderedMix {
  buffer: AudioBuffer;
  report: LoudnessReport;
  normalizeGainDb: number;
  tracksRendered: number;
  startBeat: number;
  endBeat: number;
}

/** Longest audible tail from send returns and FX-bus reverbs, capped for sanity. */
export function estimateTailSeconds(state: ArrangementState, mix: MixState): number {
  let tail = 4;
  for (const r of mix.returns) {
    if (r.kind === "reverb") {
      tail = Math.max(tail, r.decay + 0.5);
    } else {
      const fb = clamp(r.feedback, 0, 0.85);
      const repeats = fb > 0.001 ? Math.log(0.001) / Math.log(fb) : 0;
      tail = Math.max(tail, r.decay * Math.max(0, repeats) + 0.2);
    }
  }
  for (const bus of state.fxBuses || []) {
    for (const node of bus.graph.nodes) {
      if (node.type !== "reverb") continue;
      const decay = numOr(node.params.decay, 3);
      const mixAmount = numOr(node.params.mix, 1);
      if (mixAmount > 0.001) tail = Math.max(tail, clamp(decay, 0.2, 12) + 0.5);
    }
  }
  return Math.min(14, tail);
}

/** Effective bus a track plays through (mirrors live playback routing). */
export function resolveEffectiveFxBusId(
  track: Pick<DawTrack, "fxBusId" | "sendToFx">,
  fxBuses?: Array<{ id: string }>
): string {
  const defaultFxBusId = fxBuses?.[0]?.id || "fx-1";
  return track.fxBusId && track.fxBusId !== "dry"
    ? track.fxBusId
    : track.sendToFx
      ? defaultFxBusId
      : "dry";
}

function resolveTrackBusId(track: DawTrack, state: ArrangementState): string {
  return resolveEffectiveFxBusId(track, state.fxBuses);
}

const EMPTY_LANES: AutomationLane[] = [];
const EMPTY_CONTROLLERS: ModController[] = [];

interface ResolvedRenderPlan {
  sr: number;
  bpm: number;
  secPerBeat: number;
  tempoMap: ArrangementState["tempoMap"];
  tempoSignature: string;
  schedule: TempoSchedule;
  bars: number;
  totalBeats: number;
  startBeat: number;
  endBeat: number;
  preRollBeats: number;
  renderStartBeat: number;
  rangeBeats: number;
  durationSec: number;
  mix: MixState;
  tailSec: number;
  totalSeconds: number;
  swing: number;
  resolveAsset: (assetId: string) => AudioBuffer | null;
  applyMaster: boolean;
  includeReturns: boolean;
  ignoreMuteSolo: boolean;
}

function resolveRenderPlan(
  sourceBuffer: AudioBuffer | null,
  state: ArrangementState,
  opts: RenderArrangementOptions
): ResolvedRenderPlan {
  const requestedSampleRate =
    typeof opts.sampleRate === "number" && Number.isFinite(opts.sampleRate)
      ? Math.max(8000, Math.min(192000, opts.sampleRate))
      : sourceBuffer?.sampleRate || 48000;
  const sr = requestedSampleRate;
  const bpm = Number.isFinite(state.bpm) ? Math.max(40, Math.min(240, state.bpm)) : 94;
  const secPerBeat = 60 / bpm;
  const bars = Number.isFinite(state.bars) ? Math.max(1, state.bars) : 4;
  const totalBeats = Math.max(4, bars * 4);
  const schedule = createTempoSchedule(state.tempoMap, bpm, totalBeats);
  const requestedStart = Number.isFinite(opts.startBeat) ? (opts.startBeat as number) : 0;
  const requestedEnd = Number.isFinite(opts.endBeat) ? (opts.endBeat as number) : totalBeats;
  const startBeat = clamp(requestedStart, 0, totalBeats - 0.25);
  const endBeat = clamp(requestedEnd, startBeat + 0.25, totalBeats);
  const preRollBeats = Number.isFinite(opts.preRollBeats)
    ? Math.max(0, opts.preRollBeats as number)
    : 0;
  const renderStartBeat = Math.max(0, startBeat - preRollBeats);
  const rangeBeats = endBeat - renderStartBeat;
  const durationSec =
    scheduleSecondsAt(schedule, endBeat) - scheduleSecondsAt(schedule, renderStartBeat);
  const mix = ensureMixState(opts.mix ?? state.mix, state.tracks);
  const tailSec = Math.max(0, opts.tailSeconds ?? estimateTailSeconds(state, mix));
  const totalSeconds = durationSec + tailSec;
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    throw new Error("Cannot render an empty arrangement range.");
  }
  // Guard against pathological bar counts (e.g. an agent setting 9999 bars):
  // an OfflineAudioContext that long would exhaust browser memory.
  if (totalSeconds > 900) {
    throw new Error(
      `Render is too long (${(totalSeconds / 60).toFixed(1)} min). Bounce a shorter beat range or reduce bars.`
    );
  }
  return {
    sr,
    bpm,
    secPerBeat,
    tempoMap: state.tempoMap,
    tempoSignature: tempoMapSignatureFull(state.tempoMap, bpm),
    schedule,
    bars,
    totalBeats,
    startBeat,
    endBeat,
    preRollBeats,
    renderStartBeat,
    rangeBeats,
    durationSec,
    mix,
    tailSec,
    totalSeconds,
    swing: Math.max(0, Math.min(0.65, state.swing || 0)),
    resolveAsset: opts.resolveAssetBuffer ?? ((id: string) => projectAssets.getBuffer(id)),
    applyMaster: opts.applyMaster !== false,
    includeReturns: opts.includeReturns !== false,
    ignoreMuteSolo: opts.ignoreMuteSolo ?? Boolean(opts.trackIds || opts.busId || opts.groupStemId),
  };
}

function shouldRenderInParallel(
  plan: ResolvedRenderPlan,
  opts: RenderArrangementOptions
): boolean {
  if (opts.parallel !== true || !plan.applyMaster || opts.preRouting) return false;
  // The additional metronome pass is not chunk-stitchable without doubling
  // clicks in overlapping tails; keep those renders sequential.
  if (opts.metronome) return false;
  if ((opts.trackIds && opts.trackIds.length > 0) || opts.busId) return false;
  if (!isParallelRenderSupported()) return false;
  const minSeconds =
    Number.isFinite(opts.parallelMinSeconds) && (opts.parallelMinSeconds as number) >= 0
      ? (opts.parallelMinSeconds as number)
      : DEFAULT_PARALLEL_SECTION_SECONDS;
  const maxSeconds =
    Number.isFinite(opts.parallelMaxSeconds) && (opts.parallelMaxSeconds as number) > 0
      ? (opts.parallelMaxSeconds as number)
      : DEFAULT_PARALLEL_MAX_SECONDS;
  return plan.totalSeconds >= minSeconds && plan.totalSeconds <= maxSeconds;
}

export async function renderArrangementAudio(
  sourceBuffer: AudioBuffer | null,
  fxGraph: FxGraphState,
  state: ArrangementState,
  opts: RenderArrangementOptions = {}
): Promise<RenderedMix> {
  const plan = resolveRenderPlan(sourceBuffer, state, opts);
  if (shouldRenderInParallel(plan, opts)) {
    return renderArrangementAudioParallel(sourceBuffer, fxGraph, state, opts, plan);
  }
  return renderArrangementAudioSingle(sourceBuffer, fxGraph, state, opts, plan);
}

async function renderArrangementAudioSingle(
  sourceBuffer: AudioBuffer | null,
  fxGraph: FxGraphState,
  state: ArrangementState,
  opts: RenderArrangementOptions,
  plan: ResolvedRenderPlan
): Promise<RenderedMix> {
  const {
    sr,
    bpm,
    secPerBeat,
    schedule,
    totalBeats,
    startBeat,
    endBeat,
    renderStartBeat,
    durationSec,
    mix,
    tailSec,
    swing,
    resolveAsset,
    applyMaster,
    includeReturns,
    ignoreMuteSolo,
  } = plan;

  const renderStartSeconds = scheduleSecondsAt(schedule, renderStartBeat);
  const renderSecondsAt = (beat: number): number => scheduleSecondsAt(schedule, beat) - renderStartSeconds;

  const offline = new OfflineAudioContext(
    2,
    Math.max(1, Math.ceil((durationSec + tailSec) * sr)),
    sr
  );

  // Dynamics nodes, the master true-peak limiter and creative time/pitch nodes
  // all run as real AudioWorklets. Install the modules before compiling any
  // graph; a missing worklet surfaces a typed render error instead of silently
  // bypassing the processors or rendering the dry signal.
  const needsDynamics =
    (applyMaster && Boolean(mix.master.truePeakLimiter)) ||
    graphUsesDynamicsNodes(fxGraph) ||
    (state.fxBuses || []).some((bus) => graphUsesDynamicsNodes(bus.graph));
  const needsCreative =
    graphNeedsCreativeWorklets(fxGraph) ||
    (state.fxBuses || []).some((bus) => graphNeedsCreativeWorklets(bus.graph));
  if (needsDynamics) await ensureDynamicsWorklet(offline);
  if (needsCreative) await ensureCreativeWorklets(offline);

  // Portamento state is module-level (shared with live playback). Reset it so a
  // render is deterministic instead of gliding the first note from the previous.
  resetSynthGlideState();

  const masterIn = offline.createGain();
  const preRouting = Boolean(opts.preRouting);
  let masterChain: MasterChain | null = null;
  if (applyMaster) {
    masterChain = createMasterChain(offline, mix.master, { allowAsyncWorklet: false });
    masterIn.connect(masterChain.input);
    masterChain.output.connect(offline.destination);
  } else if (preRouting || opts.bypassOutputHighpass) {
    // Cache/freeze renders must not add monitor filtering that playback will
    // not apply; the live master chain is still used during cached playback.
    masterIn.connect(offline.destination);
  } else {
    const hp = offline.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 20;
    hp.Q.value = 0.707;
    masterIn.connect(hp).connect(offline.destination);
  }

  // Optional offline click: follows the same map as the live metronome. Off by
  // default so bounces/stems/performance caches stay click-free.
  if (opts.metronome) {
    scheduleOfflineMetronome(
      offline,
      masterIn,
      schedule,
      renderStartBeat,
      renderStartSeconds,
      endBeat,
      state.timeSignature
    );
  }

  // Group/VCA/matrix resolution. Computed before track selection so stems,
  // bounces and live playback share exact gains and PDC delays.
  const routingPlan = computeRoutingPlan(state.tracks, mix, state.folders);

  // Track selection (stems / bus / group stem / full mix).
  let renderTracks = state.tracks;
  if (opts.trackIds && opts.trackIds.length > 0) {
    const wanted = new Set(opts.trackIds);
    renderTracks = renderTracks.filter((t) => wanted.has(t.id));
  }
  if (opts.busId) {
    renderTracks = renderTracks.filter((t) => resolveTrackBusId(t, state) === opts.busId);
  }
  if (opts.groupStemId) {
    const groupId = opts.groupStemId;
    renderTracks = renderTracks.filter((t) => trackReachesGroup(routingPlan, t.id, groupId));
  }
  if (!ignoreMuteSolo) {
    renderTracks = renderTracks.filter((t) => routingPlan.audibleTracks.has(t.id));
  }

  // Master FX graph (legacy single graph) is only needed when a track falls
  // back to it; compiling every bus for a one-track stem wastes CPU/time.
  const usedBusIds = new Set<string>();
  let needsMainFx = false;
  if (!preRouting) {
    for (const t of renderTracks) {
      const busId = resolveTrackBusId(t, state);
      if (busId !== "dry") usedBusIds.add(busId);
      // Tracks that route to the legacy main graph, or to a bus id that no longer
      // exists, fall back to the main Fusion graph exactly like live playback.
      if (t.sendToFx && (!state.fxBuses?.some((b) => b.id === busId) || busId === "dry")) {
        needsMainFx = true;
      }
    }
  }

  const fxEngine = new NodeGraphEngine(offline);
  const beatToSeconds = (beat: number) => scheduleSecondsAt(schedule, beat);
  if (needsMainFx) {
    fxEngine.compile(fxGraph, bpm, { startBeat: renderStartBeat, beatToSeconds });
    fxEngine.output.connect(masterIn);
  }

  const busEngines = new Map<string, NodeGraphEngine>();
  if (!preRouting) {
    for (const b of state.fxBuses || []) {
      if (!usedBusIds.has(b.id)) continue;
      const eng = new NodeGraphEngine(offline);
      eng.compile(b.graph, bpm, { startBeat: renderStartBeat, beatToSeconds });
      const bg = offline.createGain();
      bg.gain.value = b.muted ? 0 : Math.max(0, Math.min(1.4, b.volume ?? 1));
      eng.output.connect(bg).connect(masterIn);
      busEngines.set(b.id, eng);
    }
  }

  // Dedicated send returns beyond the FX buses (reverb + delay).
  const returnChains = new Map<string, SendReturnChain>();
  const needReturns =
    !preRouting &&
    includeReturns &&
    renderTracks.some((t) => {
      const s = mix.strips[t.id];
      return s && Math.max(s.sends.reverb, s.sends.delay) > 0.001;
    }) ||
    routingPlan.routing.groups.some((g) => {
      const s = mix.strips[g.id];
      return s && Math.max(s.sends.reverb, s.sends.delay) > 0.001;
    });
  if (needReturns) {
    for (const r of mix.returns) {
      const chain = createSendReturnChain(offline, r);
      chain.output.connect(masterIn);
      returnChains.set(r.id, chain);
    }
  }

  // Nested group buses. Inputs are created first so any parent/child order can
  // be wired; each group's own strip latency is inside createChannelChain and
  // its outgoing matrix edges carry PDC compensation delays.
  const groupInputs = new Map<string, GainNode>();
  for (const group of routingPlan.routing.groups) {
    groupInputs.set(group.id, offline.createGain());
  }
  const resolveRouteTarget = (targetId: string): AudioNode =>
    targetId === "master" ? masterIn : groupInputs.get(targetId) ?? masterIn;
  const groupGraphs = new Map<string, GroupRoutingGraph>();
  if (!preRouting) {
    for (const group of routingPlan.routing.groups) {
      const graph = buildGroupRoutingGraph(offline, {
        group,
        strip: mix.strips[group.id] || defaultChannelStrip(group.id),
        vcaGain: routingPlan.vcaGain.get(group.id) ?? 1,
        audible: ignoreMuteSolo || routingPlan.audibleGroups.has(group.id),
        connections: routingPlan.connectionsBySource.get(group.id) ?? [],
        delays: routingPlan.delaysByConnectionId,
        resolveTarget: resolveRouteTarget,
        input: groupInputs.get(group.id),
      });
      if (needReturns) {
        const verb = returnChains.get("verb");
        const delay = returnChains.get("delay");
        if (verb) graph.chain.sendReverb.connect(verb.input);
        if (delay) graph.chain.sendDelay.connect(delay.input);
      }
      groupGraphs.set(group.id, graph);
    }
  }

  const songTotalBeats = totalBeats;

  // Pattern sources for this render range plus the pattern-automation merge.
  const performanceMode = Boolean(state.launcher?.performanceMode && state.launcherPerformance);
  const launcherSources = state.launcherPerformance
    ? simulateLauncherSources(state.launcherPerformance, state.tracks, songTotalBeats)
    : new Map<string, PatternPlaySource[]>();
  const patternSourcesByTrack = new Map<string, PatternPlaySource[]>();
  for (const track of state.tracks) {
    const sources = performanceMode
      ? launcherSources.get(track.id) || []
      : patternSourcesForTrack(track, { totalBeats: songTotalBeats });
    if (sources.length > 0) patternSourcesByTrack.set(track.id, sources);
  }
  const effectiveLanes = buildEffectiveAutomation(
    state.automation,
    state.tracks,
    patternSourcesByTrack,
    songTotalBeats
  );

  // Index automation/controllers/sidechain key hits once instead of filtering
  // the project arrays for every track.
  const lanesByTrack = new Map<string, AutomationLane[]>();
  for (const lane of effectiveLanes) {
    if (!lane.enabled || lane.points.length === 0) continue;
    const list = lanesByTrack.get(lane.trackId);
    if (list) list.push(lane);
    else lanesByTrack.set(lane.trackId, [lane]);
  }
  const ctrlsByTrack = new Map<string, ModController[]>();
  for (const ctrl of state.controllers || []) {
    if (!ctrl.enabled || ctrl.targetTrackId === undefined) continue;
    const list = ctrlsByTrack.get(ctrl.targetTrackId);
    if (list) list.push(ctrl);
    else ctrlsByTrack.set(ctrl.targetTrackId, [ctrl]);
  }
  const sidechainHitCache = new Map<string, number[]>();
  const sidechainHitsFor = (id: string): number[] => {
    let hits = sidechainHitCache.get(id);
    if (!hits) {
      hits = extractSidechainHits(
        state.tracks.find((t) => t.id === id),
        songTotalBeats
      );
      sidechainHitCache.set(id, hits);
    }
    return hits;
  };

  const modulation: ModulationContext = {
    clips: state.automationClips,
    macros: state.macros,
    routes: state.modRoutes,
    links: state.parameterLinks,
    tracks: state.tracks,
  };
  const hasModulation = Boolean(
    (modulation.clips && modulation.clips.length > 0) ||
      (modulation.macros && modulation.macros.length > 0) ||
      (modulation.routes && modulation.routes.length > 0) ||
      (modulation.links && modulation.links.length > 0)
  );

  for (const track of renderTracks) {
    // A zeroed instrument fader silences the main output but must not kill
    // multi-out lanes, which deliberately bypass the instrument fader.
    const hasLaneOut = (routingPlan.laneConnectionsByTrack.get(track.id)?.size || 0) > 0;
    if (track.volume <= 0.005 && !ignoreMuteSolo && !hasLaneOut) continue;
    const mutedBars = new Set(track.mutedBars || []);
    const busId = resolveTrackBusId(track, state);
    const busDef = (state.fxBuses || []).find((b) => b.id === busId);
    const selectedBusEngine = busId !== "dry" ? busEngines.get(busId) : undefined;
    // A muted FX bus is inaudible live (return gain 0) and here (bus gain 0).
    if (busId !== "dry" && busDef && busDef.muted) continue;

    const busNode = selectedBusEngine
      ? selectedBusEngine.input
      : track.sendToFx && needsMainFx
        ? fxEngine.input
        : null;

    const strip = mix.strips[track.id] || defaultChannelStrip(track.id);
    const vcaGain = routingPlan.vcaGain.get(track.id) ?? 1;
    const effectiveVolume = Math.max(0, Math.min(1.5, track.volume * vcaGain));
    const chain = createChannelChain(offline, strip, false, effectiveVolume);
    let routed: TrackRoutingGraph | null = null;
    if (preRouting) {
      chain.output.connect(masterIn);
    } else {
      routed = buildTrackRoutingGraph(offline, chain, {
        volume: effectiveVolume,
        pan: track.pan,
        stereoWidth: track.stereoWidth ?? 1,
        send: track.fxSendLevel ?? 1,
        fxBus: busNode,
        connections: routingPlan.connectionsBySource.get(track.id) ?? [],
        delays: routingPlan.delaysByConnectionId,
        resolveTarget: resolveRouteTarget,
      });
      if (needReturns) {
        const verb = returnChains.get("verb");
        const delay = returnChains.get("delay");
        if (verb) chain.sendReverb.connect(verb.input);
        if (delay) chain.sendDelay.connect(delay.input);
      }
    }

    // Per-track ModControllers and drawn automation (volume/pan/send) across
    // the render range. resolveTrackParams is the live resolver, so bounces
    // reproduce fades, pumps and send moves instead of only static values.
    const trackCtrls = ctrlsByTrack.get(track.id) || EMPTY_CONTROLLERS;
    const trackLanes = lanesByTrack.get(track.id) || EMPTY_LANES;
    const staticTrackParams =
      trackCtrls.length === 0 && trackLanes.length === 0 && !hasModulation
        ? resolveTrackParams(track, 0, EMPTY_CONTROLLERS, EMPTY_LANES)
        : null;
    if (!preRouting && routed && (trackCtrls.length > 0 || trackLanes.length > 0 || hasModulation)) {
      const hasLane = (param: AutomationLane["param"]) =>
        trackLanes.some((l) => l.param === param);
      const hasCtrl = (param: ModController["targetParam"]) =>
        trackCtrls.some((c) => c.targetParam === param && c.depth > 0.005);
      const hasClip = (param: AutomationLane["param"]) =>
        (state.automationClips || []).some(
          (clip) => clip.enabled && clip.trackId === track.id && clip.param === param
        );
      const hasMacro = (param: AutomationLane["param"]) =>
        (state.macros || []).some((macro) =>
          macro.targets.some((target) => target.trackId === track.id && target.param === param)
        );
      const hasRoute = (param: AutomationLane["param"]) =>
        (state.modRoutes || []).some(
          (route) => route.enabled && route.targetTrackId === track.id && route.targetParam === param
        );
      const hasLink = (param: AutomationLane["param"]) =>
        (state.parameterLinks || []).some(
          (link) => link.enabled && link.targetTrackId === track.id && link.targetParam === param
        );
      const autoVolume =
        hasLane("volume") || hasCtrl("volume") || hasClip("volume") || hasMacro("volume") || hasRoute("volume") || hasLink("volume");
      const autoPan =
        hasLane("pan") || hasCtrl("pan") || hasClip("pan") || hasMacro("pan") || hasRoute("pan") || hasLink("pan");
      const autoSend =
        hasLane("send") || hasClip("send") || hasMacro("send") || hasRoute("send") || hasLink("send");
      // Purely linear envelopes + no LFO controllers are piecewise-linear in
      // beat, so writing the breakpoints with linear ramps is exact and avoids
      // thousands of redundant samples. Controllers/eased curves keep the dense
      // resolver sampling (with unchanged-value writes skipped).
      const exactBreakpoints =
        trackCtrls.length === 0 &&
        !hasModulation &&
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
      const lastRev = { value: NaN };
      const lastDly = { value: NaN };
      const writeAtBeat = (beat: number, t: number, first: boolean) => {
        const params = resolveTrackParams(track, beat, trackCtrls, trackLanes, modulation);
        const volume = Math.max(0.0001, Math.min(1.5, params.volume * vcaGain));
        writeParam(routed.fader.gain, volume, t, first, lastVol, autoVolume);
        writeParam(
          routed.panner.pan,
          Math.max(-1, Math.min(1, params.pan)),
          t,
          first,
          lastPan,
          autoPan
        );
        if (routed.dryGain && routed.wetGain) {
          writeParam(routed.dryGain.gain, 1 - params.send, t, first, lastDry, autoSend);
          writeParam(routed.wetGain.gain, params.send, t, first, lastWet, autoSend);
        }
        if (autoVolume) {
          writeParam(
            chain.sendReverb.gain,
            strip.sends.reverb * volume,
            t,
            first,
            lastRev,
            true
          );
          writeParam(chain.sendDelay.gain, strip.sends.delay * volume, t, first, lastDly, true);
        }
      };
      if (exactBreakpoints) {
        const spanBeats = endBeat - renderStartBeat;
        const beats: number[] = [renderStartBeat, endBeat];
        for (const lane of trackLanes) {
          for (const pt of lane.points) {
            if (pt.beat > renderStartBeat && pt.beat < endBeat) beats.push(pt.beat);
          }
        }
        beats.sort((a, b) => a - b);
        let prevBeat = Number.NaN;
        let first = true;
        for (const beat of beats) {
          if (beat === prevBeat) continue;
          prevBeat = beat;
          const t = spanBeats > 0 ? renderSecondsAt(beat) : 0;
          writeAtBeat(beat, t, first);
          first = false;
        }
      } else {
        const samples = Math.max(2, Math.ceil((endBeat - renderStartBeat) * 32));
        for (let i = 0; i <= samples; i++) {
          const beat = renderStartBeat + (i / samples) * (endBeat - renderStartBeat);
          const t = renderSecondsAt(beat);
          writeAtBeat(beat, t, i === 0);
        }
      }
    }

    // Sidechain ducking driven by the selected key track's transients.
    if (strip.comp.enabled && strip.comp.sidechainTrackId && strip.comp.sidechainDepth > 0.005) {
      const hits = sidechainHitsFor(strip.comp.sidechainTrackId);
      for (const h of hits) {
        if (h < renderStartBeat || h >= endBeat) continue;
        scheduleDuck(
          chain.duck.gain,
          renderSecondsAt(h),
          strip.comp.sidechainDepth,
          strip.comp.sidechainRelease
        );
      }
    }

    // Multi-out lane graphs must exist for both legacy grids and pattern
    // hits, so build them before either source schedules audio.
    const laneGraphs = new Map<DrumLaneId, LaneRoutingGraph>();
    if (!preRouting) {
      const byLane = routingPlan.laneConnectionsByTrack.get(track.id);
      if (byLane) {
        for (const [lane, connections] of byLane) {
          laneGraphs.set(
            lane,
            buildLaneRoutingGraph(
              offline,
              connections,
              routingPlan.delaysByLaneConnectionId,
              resolveRouteTarget
            )
          );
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
      schedulePatternSourcesOffline(offline, track, patternSources, renderStartBeat, endBeat, {
        schedule,
        playbackSpeed: state.playbackSpeed || 1,
        swing,
        timeSignature: state.timeSignature || { numerator: 4, denominator: 4 },
        slices: state.slices,
        trackBuffer: patternBuffer,
        resolveAsset,
        paramsAtBeat: (beat) =>
          staticTrackParams ?? resolveTrackParams(track, beat, trackCtrls, trackLanes),
        mutedBars,
        perBar: beatsPerBar(state.timeSignature),
        destination: chain.input,
        laneDestination: (lane) => laneGraphs.get(lane)?.input ?? null,
        voicePrefix: "render-pattern",
      });
    } else if (performanceMode) {
      // Performance mode with no active slot: silent.
    } else if (track.type === "sampler") {
      const trackBuffer = track.noSample
        ? null
        : track.assetId
          ? resolveAsset(track.assetId)
          : sourceBuffer;
      const trackSr = trackBuffer?.sampleRate || sr;
      const trackSlices = Array.isArray(track.slices) ? track.slices : state.slices;
      const sortedEvents = trackBuffer
        ? [...(track.events || [])].sort((a, b) => a.beatStart - b.beatStart)
        : [];
      const mappedEventTicks = new Map<number, ReturnType<typeof resolveMappedEvent>>();
      if (trackBuffer && mappingIsActive(track.samplerMapping)) {
        const rr = createRoundRobinState();
        for (let i = 0; i < sortedEvents.length; i++) {
          const ev = sortedEvents[i];
          if (mutedBars.has(Math.floor(ev.beatStart / 4))) continue;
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
        if (!trackBuffer) continue;
        const ev = sortedEvents[evIdx];
        if (ev.beatStart < renderStartBeat || ev.beatStart >= endBeat) continue;
        const barIdx = Math.floor(ev.beatStart / 4);
        if (mutedBars.has(barIdx)) continue;
        const slice = trackSlices[ev.sliceIndex];
        if (!slice) continue;
        const startTime = renderSecondsAt(ev.beatStart);
        const mappedTicks = mappedEventTicks.get(evIdx);
        if (mappedTicks !== undefined) {
          for (const tick of mappedTicks) {
            let cutTime = Infinity;
            if (tick.chokeGroup > 0) {
              for (let j = evIdx + 1; j < sortedEvents.length; j++) {
                const nextEv = sortedEvents[j];
                if (mutedBars.has(Math.floor(nextEv.beatStart / 4))) continue;
                const nextTicks = mappedEventTicks.get(j);
                let matches = false;
                if (nextTicks) {
                  matches = nextTicks.some((t) => t.chokeGroup === tick.chokeGroup);
                } else {
                  const nextSlice = trackSlices[nextEv.sliceIndex];
                  matches = Boolean(nextSlice && nextSlice.chokeGroup === tick.chokeGroup);
                }
                if (matches) {
                  cutTime = renderSecondsAt(nextEv.beatStart);
                  break;
                }
              }
            }
            const cutLen = cutTime - startTime;
            const play =
              cutLen > 0.001 && cutLen < tick.play.durationSec
                ? { ...tick.play, durationSec: cutLen, gateLimited: true }
                : tick.play;
            scheduleMappedVoice(offline, tick.buffer, play, chain.input, startTime);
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

        // Choke emulation: cap the gate at the next hit in the same choke group.
        let cutTime = Infinity;
        if (slice.chokeGroup > 0) {
          for (let j = evIdx + 1; j < sortedEvents.length; j++) {
            const nextEv = sortedEvents[j];
            if (mutedBars.has(Math.floor(nextEv.beatStart / 4))) continue;
            const nextSlice = trackSlices[nextEv.sliceIndex];
            if (!nextSlice || nextSlice.chokeGroup !== slice.chokeGroup) continue;
            cutTime = renderSecondsAt(nextEv.beatStart);
            break;
          }
        }

        const env = offline.createGain();
        const peak = slice.gain * ev.velocity;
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
        const preFade = choked ? 0.008 : 0.015;
        const endFade = choked ? 0.008 : Math.min(0.12, slice.release);
        const atk = Math.max(0.002, slice.attack);
        const fadeStart = startTime + Math.max(atk, playSec - preFade);
        env.gain.setValueAtTime(0.0001, startTime);
        env.gain.linearRampToValueAtTime(peak, startTime + atk);
        env.gain.setValueAtTime(peak * slice.sustain, fadeStart);
        env.gain.linearRampToValueAtTime(
          0.0001,
          Math.max(fadeStart, startTime + playSec + endFade)
        );

        const slicePan = offline.createStereoPanner();
        slicePan.pan.value = slice.pan;

        srcNode.connect(env).connect(slicePan).connect(chain.input);
        srcNode.start(startTime);
        srcNode.stop(startTime + playSec + endFade + 0.02);
      }

      // Multi-sample clips: each clip resolves its own asset and uses the same
      // ClipVoice envelope as live playback, so stems and master bounces carry
      // imported samples and timeline clips, not just the legacy chop buffer.
      for (const clip of effectiveClips(track, bpm, state.playbackSpeed ?? 1)) {
        if (clip.endBeat <= clip.startBeat + 0.0001) continue;
        if (clip.endBeat <= renderStartBeat || clip.startBeat >= endBeat) continue;
        if (mutedBars.has(Math.floor(clip.startBeat / 4))) continue;
        const clipBuffer = resolveAsset(clip.assetId);
        if (!clipBuffer) continue;
        const atBeat = Math.max(clip.startBeat, renderStartBeat);
        const play = resolveClipPlay(clip, {
          bpm,
          tempoMap: plan.tempoMap,
          totalBeats,
          playbackSpeed: state.playbackSpeed,
          assetDurationSec: clipBuffer.duration,
          atBeat,
        });
        if (!play || play.durationSec <= 0.001) continue;
        const sourceForClip = clip.reverse ? getReversedBuffer(offline, clipBuffer) : clipBuffer;
        const when = renderSecondsAt(atBeat);
        triggerClipVoice(offline, sourceForClip, play, chain.input, when);
      }
    } else if (track.type === "drums" && track.drumGrid) {
      const mutedSet = new Set(track.mutedDrums || []);
      const firstStep = Math.ceil(renderStartBeat * 4);
      const lastStep = Math.floor(endBeat * 4) - 1;
      for (let s = firstStep; s <= lastStep; s++) {
        const beat = s * 0.25;
        const barIdx = Math.floor(beat / 4);
        if (mutedBars.has(barIdx)) continue;
        const swingOffset = swingOffsetSeconds(schedule, beat, swing);
        const t = renderSecondsAt(beat) + swingOffset;
        for (const lane of DRUM_LANES) {
          const arr = track.drumGrid[lane.id];
          if (!arr || arr.length === 0 || mutedSet.has(lane.id)) continue;
          if (arr[s % arr.length]) {
            const hit = drumHitAt(track, lane.id, s % arr.length, s);
            if (!hit) continue;
            const offsetBeat = hit.offsetSteps * 0.25;
            triggerDrumVoice(
              offline,
              laneGraphs.get(lane.id)?.input ?? chain.input,
              lane.id,
              Math.max(0, t + scheduleSecondsBetween(schedule, beat, beat + offsetBeat)),
              hit.velocity
            );
          }
        }
      }
    } else if (track.type === "synth" && track.synthSteps && track.synthSteps.length > 0) {
      const voice = track.synthVoice || "moog808";
      const patLen = getSynthPatternSteps(track.synthSteps);
      const firstStep = Math.ceil(renderStartBeat * 4);
      const lastStep = Math.floor(endBeat * 4) - 1;
      for (let s = firstStep; s <= lastStep; s++) {
        const beat = s * 0.25;
        const barIdx = Math.floor(beat / 4);
        if (mutedBars.has(barIdx)) continue;
        const patStep = s % patLen;
        const swingOffset = swingOffsetSeconds(schedule, beat, swing);
        const t = renderSecondsAt(beat) + swingOffset;
        const params =
          staticTrackParams ?? resolveTrackParams(track, beat, trackCtrls, trackLanes, modulation);
        const baseCutoff = track.synthPatch?.filterCutoff ?? 1200;
        const cutoff =
          params.filterCutoffHz ??
          Math.max(60, Math.min(18000, baseCutoff * params.filterCutoffMult));
        const modPatch =
          track.synthPatch && Math.abs(cutoff - baseCutoff) > 0.5
            ? { ...track.synthPatch, filterCutoff: cutoff }
            : track.synthPatch;
        for (const note of track.synthSteps) {
          if (note.step === patStep) {
            for (const hit of expandSynthNote(note, track.id, s)) {
              const offsetBeat = hit.offsetSteps * 0.25;
              const hitBeat = Math.max(0, beat + offsetBeat);
              const durSec = Math.max(
                0.08,
                scheduleSecondsBetween(schedule, hitBeat, hitBeat + hit.lengthSteps * 0.25)
              );
              triggerSynthVoice(
                offline,
                chain.input,
                hit.midi,
                voice,
                durSec,
                Math.max(0, t + scheduleSecondsBetween(schedule, beat, beat + offsetBeat)),
                hit.velocity,
                modPatch,
                `render:${track.id}`,
                pitchModFromStep(note)
              );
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
  for (const graph of groupGraphs.values()) disposeRoutingGraph(graph);
  for (const r of returnChains.values()) r.dispose();
  masterChain?.dispose();

  // Trim the pre-roll (range bounces) so the delivered file starts exactly on
  // the selected beat, while still carrying overlapping tails into the first
  // sample.
  let outputBuffer = rendered;
  const cropOffsetFrames = Math.round(renderSecondsAt(startBeat) * sr);
  if (cropOffsetFrames > 0 && cropOffsetFrames < rendered.length) {
    const wantedFrames = Math.min(
      rendered.length - cropOffsetFrames,
      Math.ceil((renderSecondsAt(endBeat) + tailSec) * sr)
    );
    const cropped = offline.createBuffer(2, wantedFrames, sr);
    for (let ch = 0; ch < 2; ch++) {
      const src = rendered.getChannelData(ch);
      cropped.copyToChannel(src.subarray(cropOffsetFrames, cropOffsetFrames + wantedFrames), ch);
    }
    outputBuffer = cropped;
  }

  if (opts.rawChunk) {
    // Internal parallel-chunk pass: the parent render applies sanitize, fades,
    // normalization and loudness once after stitching/mastering.
    const frames = outputBuffer.length;
    return {
      buffer: outputBuffer,
      report: {
        integratedLufs: -Infinity,
        shortTermLufs: -Infinity,
        truePeakDb: -Infinity,
        samplePeakDb: -Infinity,
        rmsDb: -Infinity,
        crestDb: 0,
        clippedSamples: 0,
        durationSec: frames / outputBuffer.sampleRate,
        channelCount: outputBuffer.numberOfChannels,
      },
      normalizeGainDb: 0,
      tracksRendered: renderTracks.length,
      startBeat,
      endBeat,
    };
  }

  return finalizeRenderedMix(outputBuffer, mix, opts, renderTracks.length, startBeat, endBeat);
}

/**
 * Shared final pass for sequential and parallel renders: NaN/outlier cleanup,
 * fades, optional normalization and the loudness report.
 */
function finalizeRenderedMix(
  outputBuffer: AudioBuffer,
  mix: MixState,
  opts: RenderArrangementOptions,
  tracksRendered: number,
  startBeat: number,
  endBeat: number
): RenderedMix {
  sanitizeBuffer(outputBuffer);
  if ((opts.fadeInSec || 0) > 0 || (opts.fadeOutSec || 0) > 0) {
    applyFades(outputBuffer, opts.fadeInSec || 0, opts.fadeOutSec || 0);
  }
  const preNormalizeReport =
    opts.normalize && opts.normalize !== "off" ? measureLoudness(outputBuffer) : undefined;
  const normalizeGainDb = preNormalizeReport
    ? normalizeBuffer(
        outputBuffer,
        opts.normalize as MixNormalizeMode,
        opts.targetLufs ?? mix.master.targetLufs,
        preNormalizeReport
      )
    : 0;
  const report = measureLoudness(outputBuffer);

  return {
    buffer: outputBuffer,
    report,
    normalizeGainDb,
    tracksRendered,
    startBeat,
    endBeat,
  };
}

/**
 * Parallel master bounce for long arrangements.
 *
 * Each chunk is rendered through the normal mixer path *without* the master
 * chain, so chunk graphs stay independent. Chunks are stitched on the beat grid
 * (main bodies copied, overlapping FX tails added in beat order) and the master
 * strip/limiter is applied exactly once over the whole timeline. That keeps
 * limiter behaviour continuous while parallelising the expensive synthesis.
 */
async function renderArrangementAudioParallel(
  sourceBuffer: AudioBuffer | null,
  fxGraph: FxGraphState,
  state: ArrangementState,
  opts: RenderArrangementOptions,
  plan: ResolvedRenderPlan
): Promise<RenderedMix> {
  const requestedChunkSeconds =
    Number.isFinite(opts.parallelChunkSeconds) && (opts.parallelChunkSeconds as number) > 0
      ? (opts.parallelChunkSeconds as number)
      : Math.max(
          DEFAULT_PARALLEL_SECTION_SECONDS,
          Math.min(60, plan.tailSec * 2)
        );
  // Multi-sample clips are re-triggered at a chunk start when they cross a
  // boundary. Keep boundaries out of clips so a clip is rendered by exactly one
  // chunk and its tail is not duplicated during stitching.
  const routingPlan = computeRoutingPlan(state.tracks, plan.mix, state.folders);
  const activeTracks = plan.ignoreMuteSolo
    ? state.tracks
    : state.tracks.filter((t) => routingPlan.audibleTracks.has(t.id));
  const clipRanges: RenderRange[] = [];
  for (const track of activeTracks) {
    for (const clip of effectiveClips(track, plan.bpm, state.playbackSpeed ?? 1)) {
      if (clip.endBeat > plan.startBeat + 1e-6 && clip.startBeat < plan.endBeat - 1e-6) {
        clipRanges.push({ startBeat: clip.startBeat, endBeat: clip.endBeat });
      }
    }
  }
  const sections = planRenderRangeChunks(
    { startBeat: plan.startBeat, endBeat: plan.endBeat },
    {
      bpm: plan.bpm,
      tempoMap: plan.tempoMap,
      beatsPerBar: 4,
      chunkBars: 8,
      maxSeconds: requestedChunkSeconds,
      avoidCrossing: clipRanges,
    }
  );
  const concurrency = resolveRenderConcurrency({
    requested: opts.concurrency,
    playbackActive: opts.playbackActive,
  });
  const oversizedChunk = sections.find(
    (section) =>
      scheduleSecondsBetween(plan.schedule, section.startBeat, section.endBeat) >
      Math.max(120, requestedChunkSeconds * 2)
  );
  if (sections.length < 2 || concurrency < 2 || oversizedChunk) {
    return renderArrangementAudioSingle(
      sourceBuffer,
      fxGraph,
      state,
      { ...opts, parallel: false },
      plan
    );
  }

  // A 1-frame context only exists to allocate the stitched AudioBuffer; its
  // buffer is valid across OfflineAudioContexts at the same sample rate.
  const scratch = new OfflineAudioContext(2, 1, plan.sr);
  const stitcher = new SectionStitcher({
    totalBeats: plan.endBeat,
    bpm: plan.bpm,
    tempoMap: plan.tempoMap,
    sampleRate: plan.sr,
    tailSeconds: plan.tailSec,
    originBeat: plan.startBeat,
    channels: 2,
    createBuffer: (channels, length, sampleRate) =>
      scratch.createBuffer(channels, length, sampleRate),
  });

  await renderSectionsStreaming(
    sections,
    async (section, context) => {
      if (opts.signal?.aborted) throw new RenderCancelledError();
      const childOpts: RenderArrangementOptions = {
        ...opts,
        startBeat: section.startBeat,
        endBeat: section.endBeat,
        preRollBeats: context.index === 0 ? plan.preRollBeats : 0,
        tailSeconds: plan.tailSec,
        applyMaster: false,
        bypassOutputHighpass: true,
        includeReturns: true,
        normalize: "off",
        targetLufs: undefined,
        fadeInSec: 0,
        fadeOutSec: 0,
        parallel: false,
        rawChunk: true,
        signal: undefined,
        onChunkProgress: undefined,
      };
      const childPlan = resolveRenderPlan(sourceBuffer, state, childOpts);
      const rendered = await renderArrangementAudioSingle(
        sourceBuffer,
        fxGraph,
        state,
        childOpts,
        childPlan
      );
      return rendered.buffer;
    },
    (buffer, section) => {
      stitcher.add({ startBeat: section.startBeat, endBeat: section.endBeat }, buffer);
    },
    {
      concurrency,
      signal: opts.signal,
      onProgress: opts.onChunkProgress,
      onFallback: opts.onParallelFallback,
    }
  );

  const stitched = stitcher.finish();
  const mastered = await renderMasterChainBuffer(stitched, plan.mix.master);
  return finalizeRenderedMix(
    mastered,
    plan.mix,
    opts,
    activeTracks.length,
    plan.startBeat,
    plan.endBeat
  );
}

/** Runs an already-rendered buffer through the master strip in one offline pass. */
async function renderMasterChainBuffer(
  buffer: AudioBuffer,
  strip: MasterStrip
): Promise<AudioBuffer> {
  const offline = new OfflineAudioContext(
    Math.max(1, buffer.numberOfChannels),
    Math.max(1, buffer.length),
    buffer.sampleRate
  );
  if (normalizeMasterStrip(strip).truePeakLimiter) {
    await ensureDynamicsWorklet(offline);
  }
  const chain = createMasterChain(offline, strip, { allowAsyncWorklet: false });
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(chain.input);
  chain.output.connect(offline.destination);
  source.start(0);
  try {
    return await offline.startRendering();
  } finally {
    chain.dispose();
  }
}

export function encodeRenderedMix(rendered: RenderedMix, format: MixFormat = "wav16"): Blob {
  return encodeWavForFormat(rendered.buffer, format);
}

export interface MixRenderResult {
  blob: Blob;
  report: LoudnessReport;
  normalizeGainDb: number;
  format: MixFormat;
  startBeat: number;
  endBeat: number;
  durationSec: number;
}

function formatFromOptions(opts: MixExportOptions): MixFormat {
  return opts.format === "wav24" ? "wav24" : "wav16";
}

function renderOptionsFromExport(
  opts: MixExportOptions,
  extra: Partial<RenderArrangementOptions>
): RenderArrangementOptions {
  return {
    normalize: opts.normalize ?? "off",
    targetLufs: opts.targetLufs,
    fadeInSec: Math.max(0, opts.fadeInSec || 0),
    fadeOutSec: Math.max(0, opts.fadeOutSec || 0),
    ...extra,
  };
}

/** Bounces the full mix (or a selected beat range) through the master strip. */
/** Optional parallel-bounce controls shared by the public mix render entry points. */
export type ParallelRenderRequest = Pick<
  RenderArrangementOptions,
  | "parallel"
  | "concurrency"
  | "playbackActive"
  | "signal"
  | "parallelMinSeconds"
  | "parallelMaxSeconds"
  | "parallelChunkSeconds"
  | "onChunkProgress"
  | "onParallelFallback"
>;

export async function renderMasterMix(
  sourceBuffer: AudioBuffer | null,
  fxGraph: FxGraphState,
  state: ArrangementState,
  opts: MixExportOptions & { startBeat?: number; endBeat?: number } & ParallelRenderRequest = {}
): Promise<MixRenderResult> {
  const format = formatFromOptions(opts);
  const rendered = await renderArrangementAudio(
    sourceBuffer,
    fxGraph,
    state,
    renderOptionsFromExport(opts, {
      startBeat: opts.startBeat,
      endBeat: opts.endBeat,
      // Two bars of pre-roll keeps sustained 808s/chords/reverb that began before
      // the selection audible after the trim.
      preRollBeats: opts.startBeat && opts.startBeat > 0 ? 8 : 0,
      applyMaster: true,
      includeReturns: true,
      // Long master bounces are chunked across bounded offline contexts unless
      // the caller explicitly opts out (tests/debugging).
      parallel: opts.parallel !== false,
      concurrency: opts.concurrency,
      playbackActive: opts.playbackActive,
      signal: opts.signal,
      parallelMinSeconds: opts.parallelMinSeconds,
      parallelMaxSeconds: opts.parallelMaxSeconds,
      parallelChunkSeconds: opts.parallelChunkSeconds,
      onChunkProgress: opts.onChunkProgress,
      onParallelFallback: opts.onParallelFallback,
    })
  );
  return {
    blob: encodeRenderedMix(rendered, format),
    report: rendered.report,
    normalizeGainDb: rendered.normalizeGainDb,
    format,
    startBeat: rendered.startBeat,
    endBeat: rendered.endBeat,
    durationSec: rendered.report.durationSec,
  };
}

/** Bounces one track (with its channel strip, bus FX and sends) as a stem. */
export async function renderTrackStem(
  sourceBuffer: AudioBuffer | null,
  fxGraph: FxGraphState,
  state: ArrangementState,
  trackId: string,
  opts: MixExportOptions & { includeMaster?: boolean } = {}
): Promise<MixRenderResult> {
  const format = formatFromOptions(opts);
  const rendered = await renderArrangementAudio(
    sourceBuffer,
    fxGraph,
    state,
    renderOptionsFromExport(opts, {
      trackIds: [trackId],
      applyMaster: Boolean(opts.includeMaster),
      includeReturns: true,
      ignoreMuteSolo: true,
    })
  );
  return {
    blob: encodeRenderedMix(rendered, format),
    report: rendered.report,
    normalizeGainDb: rendered.normalizeGainDb,
    format,
    startBeat: rendered.startBeat,
    endBeat: rendered.endBeat,
    durationSec: rendered.report.durationSec,
  };
}

/**
 * Renders one track's source + channel strip before live volume/pan/FX routing.
 * The buffer is intended for the render cache / track freeze path.
 */
export async function renderTrackFreezeAudio(
  sourceBuffer: AudioBuffer | null,
  fxGraph: FxGraphState,
  state: ArrangementState,
  trackId: string,
  opts: { sampleRate?: number } = {}
): Promise<RenderedMix> {
  return renderArrangementAudio(sourceBuffer, fxGraph, state, {
    trackIds: [trackId],
    ignoreMuteSolo: true,
    applyMaster: false,
    includeReturns: false,
    preRouting: true,
    bypassOutputHighpass: true,
    tailSeconds: 0,
    sampleRate: opts.sampleRate,
  });
}

/** Bounces every track routed to an FX return bus as a bus stem. */
export async function renderBusStem(
  sourceBuffer: AudioBuffer | null,
  fxGraph: FxGraphState,
  state: ArrangementState,
  busId: string,
  opts: MixExportOptions & { includeMaster?: boolean } = {}
): Promise<MixRenderResult> {
  const format = formatFromOptions(opts);
  const rendered = await renderArrangementAudio(
    sourceBuffer,
    fxGraph,
    state,
    renderOptionsFromExport(opts, {
      busId,
      applyMaster: Boolean(opts.includeMaster),
      includeReturns: true,
      ignoreMuteSolo: true,
    })
  );
  return {
    blob: encodeRenderedMix(rendered, format),
    report: rendered.report,
    normalizeGainDb: rendered.normalizeGainDb,
    format,
    startBeat: rendered.startBeat,
    endBeat: rendered.endBeat,
    durationSec: rendered.report.durationSec,
  };
}

/** Bounces the whole subtree that feeds a group bus (group stem). */
export async function renderGroupStem(
  sourceBuffer: AudioBuffer | null,
  fxGraph: FxGraphState,
  state: ArrangementState,
  groupId: string,
  opts: MixExportOptions & { includeMaster?: boolean } = {}
): Promise<MixRenderResult> {
  const format = formatFromOptions(opts);
  const rendered = await renderArrangementAudio(
    sourceBuffer,
    fxGraph,
    state,
    renderOptionsFromExport(opts, {
      groupStemId: groupId,
      applyMaster: Boolean(opts.includeMaster),
      includeReturns: true,
      ignoreMuteSolo: true,
    })
  );
  return {
    blob: encodeRenderedMix(rendered, format),
    report: rendered.report,
    normalizeGainDb: rendered.normalizeGainDb,
    format,
    startBeat: rendered.startBeat,
    endBeat: rendered.endBeat,
    durationSec: rendered.report.durationSec,
  };
}

export interface MixReportTrack {
  id: string;
  name: string;
  type: string;
  volume: number;
  pan: number;
  stereoWidth: number;
  muted: boolean;
  solo: boolean;
  bus: string;
  strip: ChannelStrip;
  /** Outputs from the routing matrix (implicit master included). */
  outputs: Array<{ id: string; targetId: string; gain: number; tap: string }>;
  vcaGain: number;
}

export interface MixReportRouting {
  groups: MixGroup[];
  vcas: MixRouting["vcas"];
  connections: RoutingConnection[];
  laneConnections: MixRouting["laneConnections"];
  pdc: {
    totalLatencySamples: number;
    sourceLatencySamples: Record<string, number>;
    groupInputLatencySamples: Record<string, number>;
    groupOutputLatencySamples: Record<string, number>;
    connectionDelays: Record<string, number>;
    laneDelays: Record<string, number>;
  };
  audibleTracks: string[];
  audibleGroups: string[];
  soloActive: boolean;
}

export interface MixReport {
  bpm: number;
  bars: number;
  projectDurationSec: number;
  tracks: MixReportTrack[];
  master: MasterStrip;
  returns: MixReturn[];
  snapshots: Array<{ id: string; name: string; savedAt: number }>;
  activeSnapshotId: string | null;
  routing: MixReportRouting;
  loudness?: LoudnessReport;
  normalizeGainDb?: number;
  notes: string[];
}

export function describeMix(
  state: ArrangementState,
  mix: MixState | undefined,
  loudness?: LoudnessReport
): MixReport {
  const normalized = ensureMixState(mix ?? state.mix, state.tracks);
  const plan = computeRoutingPlan(state.tracks, normalized);
  const bpm = Math.max(40, Math.min(240, state.bpm || 94));
  const totalBeats = state.bars * 4;
  const schedule = createTempoSchedule(state.tempoMap, bpm, totalBeats);
  const toRecord = (map: Map<string, number>) =>
    Object.fromEntries(Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b)));
  return {
    bpm,
    bars: state.bars,
    projectDurationSec: Number(
      (scheduleSecondsAt(schedule, totalBeats) - scheduleSecondsAt(schedule, 0)).toFixed(2)
    ),
    tracks: state.tracks.map((t) => ({
      id: t.id,
      name: t.name,
      type: t.type,
      volume: t.volume,
      pan: t.pan,
      stereoWidth: t.stereoWidth ?? 1,
      muted: t.muted,
      solo: t.solo,
      bus: resolveTrackBusId(t, state),
      strip: normalized.strips[t.id] || defaultChannelStrip(t.id),
      outputs: (plan.connectionsBySource.get(t.id) ?? []).map((c) => ({
        id: c.id,
        targetId: c.targetId,
        gain: c.gain,
        tap: c.tap,
      })),
      vcaGain: plan.vcaGain.get(t.id) ?? 1,
    })),
    master: normalized.master,
    returns: normalized.returns,
    snapshots: normalized.snapshots.map((s) => ({ id: s.id, name: s.name, savedAt: s.savedAt })),
    activeSnapshotId: normalized.activeSnapshotId,
    routing: {
      groups: plan.routing.groups,
      vcas: plan.routing.vcas,
      connections: plan.routing.connections,
      laneConnections: plan.routing.laneConnections,
      pdc: {
        totalLatencySamples: plan.totalLatencySamples,
        sourceLatencySamples: toRecord(plan.sourceLatencySamples),
        groupInputLatencySamples: toRecord(plan.groupInputLatencySamples),
        groupOutputLatencySamples: toRecord(plan.groupOutputLatencySamples),
        connectionDelays: toRecord(plan.delaysByConnectionId),
        laneDelays: toRecord(plan.delaysByLaneConnectionId),
      },
      audibleTracks: Array.from(plan.audibleTracks).sort(),
      audibleGroups: Array.from(plan.audibleGroups).sort(),
      soloActive: plan.soloActive,
    },
    loudness,
    notes: [
      "LUFS-I follows ITU-R BS.1770-4 with absolute (-70 LUFS) and relative (-10 LU) gating.",
      "True peak is a 4x cubic-oversampled estimate, not a certified dBTP meter.",
      "MP3 is not offered: no zero-dependency encoder is bundled; delivery is WAV 16/24-bit.",
      "PDC delays every shorter path to the longest insert/group chain; total latency is reported in samples.",
      "Implicit connections are unity post-fader routes to master for sources with no explicit matrix cell.",
    ],
  };
}

// ---------------------------------------------------------------------------
// Live mixer singleton: channel registry, send returns, ducking, metering
// ---------------------------------------------------------------------------

export interface LiveChannelLevel {
  peakDb: number;
  rmsDb: number;
}

export interface LiveMixMeters {
  channels: Record<string, LiveChannelLevel>;
  /** Group bus meters, keyed by group id. */
  groups: Record<string, LiveChannelLevel>;
  master: {
    peakDb: number;
    rmsDb: number;
    momentaryLufs: number;
    integratedLufs: number;
  };
}

class MixerEngine {
  private liveChannels = new Map<string, { trackId: string; chain: ChannelChain }>();
  private liveGroups = new Map<string, GroupRoutingGraph>();
  private liveGroupSignature = "";
  private liveGroupDestination: AudioNode | null = null;
  private sendInputs = new Map<string, GainNode>();
  private returnChains = new Map<string, SendReturnChain>();
  private returnDestination: AudioNode | null = null;
  private sendConnected = new Set<string>();
  private liveEnergySum = 0;
  private liveEnergyBlocks = 0;
  private liveChunkEnergies: number[] = [];
  private liveMeterFilters: [BiquadState, BiquadState] | null = null;
  private liveMeterSampleRate = 0;
  private meterBufs = new Map<number, Float32Array<ArrayBuffer>>();

  /**
   * Returns the live channel chain for a track/bus pair. `key` scopes the chain
   * to the routing destination so a routing change creates a clean chain instead
   * of reusing a stale fader/pan network.
   */
  getLiveChannel(
    ctx: AudioContext,
    trackId: string,
    strip: ChannelStrip,
    trackVolume = 1,
    key = trackId
  ): ChannelChain {
    const existing = this.liveChannels.get(key);
    if (existing && existing.trackId === trackId) {
      existing.chain.update(strip, trackVolume);
      return existing.chain;
    }
    if (existing) this.releaseChannel(key);
    const chain = createChannelChain(ctx, strip, true);
    chain.sendReverb.connect(this.getSendInput(ctx, "verb"));
    chain.sendDelay.connect(this.getSendInput(ctx, "delay"));
    this.liveChannels.set(key, { trackId, chain });
    this.ensureSendConnected("verb");
    this.ensureSendConnected("delay");
    chain.update(strip, trackVolume);
    return chain;
  }

  releaseChannel(key: string) {
    const entry = this.liveChannels.get(key);
    if (!entry) return;
    entry.chain.dispose();
    this.liveChannels.delete(key);
  }

  /**
   * Builds/updates the live nested group bus graph. Topology changes rebuild;
   * fader/pan/mute/VCA/strip/connection-gain/PDC changes update in place.
   * Returns true when the graph was rebuilt (callers must then re-create track
   * buses that referenced the old group inputs).
   */
  syncLiveGroups(
    ctx: AudioContext,
    destination: AudioNode,
    routing: MixRouting,
    strips: Record<string, ChannelStrip>,
    plan: RoutingPlan
  ): boolean {
    const signature = routingTopologySignature(routing);
    let rebuilt = false;
    if (signature !== this.liveGroupSignature || destination !== this.liveGroupDestination) {
      this.disposeLiveGroups();
      this.liveGroupDestination = destination;
      this.liveGroupSignature = signature;
      rebuilt = true;

      const inputs = new Map<string, GainNode>();
      for (const group of routing.groups) inputs.set(group.id, ctx.createGain());
      const resolveTarget = (targetId: string): AudioNode =>
        targetId === "master" ? destination : inputs.get(targetId) ?? destination;
      for (const group of routing.groups) {
        const graph = buildGroupRoutingGraph(ctx, {
          group,
          strip: strips[group.id] || defaultChannelStrip(group.id),
          vcaGain: plan.vcaGain.get(group.id) ?? 1,
          audible: plan.audibleGroups.has(group.id),
          connections: plan.connectionsBySource.get(group.id) ?? [],
          delays: plan.delaysByConnectionId,
          resolveTarget,
          input: inputs.get(group.id),
          withMeter: true,
        });
        graph.chain.sendReverb.connect(this.getSendInput(ctx, "verb"));
        graph.chain.sendDelay.connect(this.getSendInput(ctx, "delay"));
        this.ensureSendConnected("verb");
        this.ensureSendConnected("delay");
        this.liveGroups.set(group.id, graph);
      }
    }

    const at = ctx.currentTime;
    for (const group of routing.groups) {
      const graph = this.liveGroups.get(group.id);
      if (!graph) continue;
      updateGroupRoutingGraph(
        graph,
        group,
        strips[group.id] || defaultChannelStrip(group.id),
        plan.vcaGain.get(group.id) ?? 1,
        plan.audibleGroups.has(group.id),
        plan.connectionsBySource.get(group.id) ?? [],
        plan.delaysByConnectionId,
        at
      );
    }
    return rebuilt;
  }

  getLiveGroupInput(groupId: string): AudioNode | null {
    return this.liveGroups.get(groupId)?.input ?? null;
  }

  getLiveGroupAnalysers(): Array<[string, AnalyserNode]> {
    const out: Array<[string, AnalyserNode]> = [];
    for (const [id, graph] of this.liveGroups) {
      if (graph.analyser) out.push([id, graph.analyser]);
    }
    return out;
  }

  disposeLiveGroups() {
    for (const graph of this.liveGroups.values()) disposeRoutingGraph(graph);
    this.liveGroups.clear();
    this.liveGroupSignature = "";
    this.liveGroupDestination = null;
    this.resetMeters();
  }

  getSendInput(ctx: AudioContext, returnId: string): GainNode {
    let node = this.sendInputs.get(returnId);
    if (!node) {
      node = ctx.createGain();
      node.gain.value = 1;
      this.sendInputs.set(returnId, node);
    }
    return node;
  }

  /** Wires a stable send input to its return chain exactly once per destination. */
  private ensureSendConnected(returnId: string) {
    if (this.sendConnected.has(returnId)) return;
    const input = this.sendInputs.get(returnId);
    const ret = this.returnChains.get(returnId);
    if (!input || !ret) return;
    try {
      input.connect(ret.input);
      this.sendConnected.add(returnId);
    } catch {}
  }

  /** Creates/updates the live reverb and delay returns behind the channel sends. */
  syncReturns(ctx: AudioContext, destination: AudioNode, returns: MixReturn[]) {
    if (this.returnDestination !== destination) {
      for (const chain of this.returnChains.values()) chain.dispose();
      this.returnChains.clear();
      this.sendConnected.clear();
      this.returnDestination = destination;
    }
    const seen = new Set<string>();
    for (const r of returns) {
      seen.add(r.id);
      let chain = this.returnChains.get(r.id);
      if (!chain) {
        chain = createSendReturnChain(ctx, r);
        chain.output.connect(destination);
        this.returnChains.set(r.id, chain);
      }
      chain.update(r);
      this.ensureSendConnected(r.id);
    }
    for (const [id, chain] of Array.from(this.returnChains.entries())) {
      if (seen.has(id)) continue;
      chain.dispose();
      this.returnChains.delete(id);
    }
  }

  scheduleDuck(trackId: string, atSec: number, depth: number, releaseSec: number) {
    // A track can have more than one live chain at once (sequenced bus plus the
    // manual performance bus); duck every copy so the key is audible everywhere.
    for (const entry of this.liveChannels.values()) {
      if (entry.trackId === trackId) {
        scheduleDuck(entry.chain.duck.gain, atSec, depth, releaseSec);
      }
    }
  }

  getChannelChain(trackId: string): ChannelChain | undefined {
    let target: ChannelChain | undefined;
    for (const entry of this.liveChannels.values()) {
      if (entry.trackId === trackId) target = entry.chain;
    }
    return target;
  }

  releaseLiveChannels() {
    for (const entry of this.liveChannels.values()) entry.chain.dispose();
    this.liveChannels.clear();
    this.resetMeters();
  }

  resetMeters() {
    this.liveEnergySum = 0;
    this.liveEnergyBlocks = 0;
    this.liveChunkEnergies = [];
    this.liveMeterFilters = null;
    this.liveMeterSampleRate = 0;
  }

  private meterPeak = 0;
  private meterRms = 0;

  /** Reads an analyser into the shared scratch buffer, storing peak/rms in fields. */
  private readAnalyser(analyser: AnalyserNode): void {
    const size = analyser.fftSize;
    let data = this.meterBufs.get(size);
    if (!data) {
      data = new Float32Array(size);
      this.meterBufs.set(size, data);
    }
    analyser.getFloatTimeDomainData(data);
    let peak = 0;
    let sum = 0;
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
      sum += v * v;
    }
    this.meterPeak = peak;
    this.meterRms = Math.sqrt(sum / Math.max(1, data.length));
  }

  /**
   * Reads every live channel meter plus the master analyser and keeps a rolling
   * gated loudness estimate for the master strip. Called from the Mixer UI rAF.
   */
  sampleLive(masterAnalyser: AnalyserNode | null): LiveMixMeters {
    const channels: Record<string, LiveChannelLevel> = {};
    for (const entry of this.liveChannels.values()) {
      this.readAnalyser(entry.chain.analyser);
      channels[entry.trackId] = {
        peakDb: Number(gainToDb(this.meterPeak || 1e-9).toFixed(1)),
        rmsDb: Number(gainToDb(this.meterRms || 1e-9).toFixed(1)),
      };
    }
    const groups: Record<string, LiveChannelLevel> = {};
    for (const [groupId, graph] of this.liveGroups) {
      if (!graph.analyser) continue;
      this.readAnalyser(graph.analyser);
      groups[groupId] = {
        peakDb: Number(gainToDb(this.meterPeak || 1e-9).toFixed(1)),
        rmsDb: Number(gainToDb(this.meterRms || 1e-9).toFixed(1)),
      };
    }
    let peakDb = -120;
    let rmsDb = -120;
    let momentaryLufs = -70;
    if (masterAnalyser) {
      this.readAnalyser(masterAnalyser);
      peakDb = Number(gainToDb(this.meterPeak || 1e-9).toFixed(1));
      rmsDb = Number(gainToDb(this.meterRms || 1e-9).toFixed(1));

      const sr = masterAnalyser.context.sampleRate;
      if (!this.liveMeterFilters || this.liveMeterSampleRate !== sr) {
        this.liveMeterFilters = kWeightFilters(sr);
        this.liveMeterSampleRate = sr;
      }
      const data = this.meterBufs.get(masterAnalyser.fftSize);
      let energy = 0;
      if (data) {
        const [shelf, hp] = this.liveMeterFilters;
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = biquadSample(hp, biquadSample(shelf, data[i]));
          sum += v * v;
        }
        // The analyser downmixes stereo; x2 approximates the BS.1770 channel sum.
        energy = (sum / Math.max(1, data.length)) * 2;
      }
      this.liveChunkEnergies.push(energy);
      if (this.liveChunkEnergies.length > 8) this.liveChunkEnergies.shift(); // ~400 ms
      const momentaryEnergy =
        this.liveChunkEnergies.reduce((a, b) => a + b, 0) /
        Math.max(1, this.liveChunkEnergies.length);
      momentaryLufs = Number(
        (-0.691 + 10 * Math.log10(Math.max(1e-12, momentaryEnergy))).toFixed(1)
      );
      if (momentaryLufs > -70) {
        this.liveEnergySum += energy;
        this.liveEnergyBlocks++;
      }
    }
    const integratedEnergy = this.liveEnergyBlocks > 0 ? this.liveEnergySum / this.liveEnergyBlocks : 0;
    return {
      channels,
      groups,
      master: {
        peakDb,
        rmsDb,
        momentaryLufs,
        integratedLufs: Number(
          (-0.691 + 10 * Math.log10(Math.max(1e-12, integratedEnergy))).toFixed(1)
        ),
      },
    };
  }
}

export const mixerEngine = new MixerEngine();
