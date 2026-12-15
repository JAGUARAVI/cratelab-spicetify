import {
  AutomationLane,
  ChannelStrip,
  DawTrack,
  DawTrackType,
  DrumLaneId,
  FxBus,
  FxGraphState,
  LoopRegion,
  MixState,
  ModController,
  QuantizeGrid,
  Slice,
  TimeSignature,
} from "../types";
import { audioEngine } from "./AudioEngine";
import { getReversedBuffer } from "./bufferUtils";
import { triggerClipVoice } from "./ClipVoice";
import { DRUM_LANES, getDrumPresetGrid, triggerDrumVoice, triggerSynthVoice } from "./DrumSynth";
import {
  defaultChannelStrip,
  mixerEngine,
  renderArrangementAudio,
  scheduleDuck,
} from "./MixerEngine";
import { extractSidechainHits } from "./mixUtils";
import { resetSynthGlideState } from "./ProSynthEngine";
import { NodeGraphEngine } from "./NodeGraphEngine";
import { encodeWav } from "./WavExporter";
import { projectAssets } from "../samples/assetRegistry";
import { clipsInFlightAt, clipsStartingInWindow, eventDeltaBeats, resolveClipPlay } from "../samples/clipScheduler";
import { LEGACY_ASSET_ID, SampleClip } from "../samples/clipModel";
import { evalModController, resolveTrackParams, TrackParamValues } from "../automation/automation";
import {
  beatsPerBar,
  isSwungStep,
  stepInBar,
  stepsPerBar,
  totalBeats as meterTotalBeats,
} from "../arrangement/meter";

export { evalModController };


export function quantizeBeat(beat: number, grid: QuantizeGrid, totalBeats: number): number {
  if (grid === "off") return ((beat % totalBeats) + totalBeats) % totalBeats;
  const step = grid === "1/16" ? 0.25 : grid === "1/8" ? 0.5 : 1.0;
  const snapped = Math.round(beat / step) * step;
  return ((snapped % totalBeats) + totalBeats) % totalBeats;
}

const TRACK_COLORS = ["#e2e8f0", "#38bdf8", "#a78bfa", "#34d399", "#fb923c", "#f472b6", "#facc15"];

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
  /** Project meter (default 4/4, matching legacy projects). */
  timeSignature?: TimeSignature;
  /** Bars of metronome clicked before playback starts (0..2). */
  countInBars?: number;
  /** Channel strips, master strip, send returns and A/B mix snapshots. */
  mix?: MixState;
}

function getActiveTracks(tracks: DawTrack[]): DawTrack[] {
  const hasSolo = tracks.some((t) => t.solo);
  return tracks.filter((t) => (hasSolo ? t.solo : !t.muted));
}

/** Whole-bar snap for a NovaSynth pattern length in 16th steps. */
function getSynthPatternSteps(steps: { step: number }[], perBarSteps = 16): number {
  let maxStep = perBarSteps - 1;
  for (const s of steps) if (s.step > maxStep) maxStep = s.step;
  const bars = Math.max(1, Math.ceil((maxStep + 1) / perBarSteps));
  return bars * perBarSteps;
}

interface RoutedTrackOutput {
  node: GainNode;
  panner: StereoPannerNode;
  dryGain: GainNode | null;
  wetGain: GainNode | null;
  extras: AudioNode[];
}

/**
 * Build a track output chain: gain -> pan -> optional mid/side width -> FX split.
 * When `bus` is provided the signal is split into a dry path (1 - send) to the
 * master and a wet path (send) to the FX bus, which is what makes `send`
 * automation and the static `fxSendLevel` work. Without a bus the signal goes
 * straight to the master (unchanged legacy behavior).
 */
function routeTrackOutput(
  ctx: BaseAudioContext,
  master: AudioNode,
  bus: AudioNode | null,
  volume: number,
  pan: number,
  stereoWidth = 1.0,
  send = 1
): RoutedTrackOutput {
  const g = ctx.createGain();
  g.gain.value = Math.max(0, Math.min(1.5, volume));
  const p = ctx.createStereoPanner();
  p.pan.value = Math.max(-1, Math.min(1, pan));

  let terminal: AudioNode = p;
  const extras: AudioNode[] = [];
  const w = Math.max(0, Math.min(2, stereoWidth));
  // True Mid-Side Stereo Width control (0 = Mono, 1 = Natural, 2 = Ultra-Wide)
  if (Math.abs(w - 1) >= 0.03) {
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    // L_out = ((1+w)/2)*L + ((1-w)/2)*R,  R_out = ((1-w)/2)*L + ((1+w)/2)*R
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

export interface LiveTrackBus extends RoutedTrackOutput {
  input: GainNode;
  width: number;
  master: AudioNode;
  bus: AudioNode | null;
  extras: AudioNode[];
}

/**
 * Persistent per-track live bus: channel strip (trim/EQ3/comp/parallel/sends)
 * -> fader -> pan -> true mid-side width -> FX bus or master. Reusing one bus
 * per track (instead of building a fresh chain for every drum/synth hit) keeps
 * the Web Audio graph small during long sessions, which prevents the CPU creep
 * and dropouts that happen when tens of thousands of orphaned nodes pile up.
 */
export function createLiveTrackBus(
  ctx: AudioContext,
  master: AudioNode,
  bus: AudioNode | null,
  volume: number,
  pan: number,
  width: number,
  send = 1
): LiveTrackBus {
  const routed = routeTrackOutput(ctx, master, bus, volume, pan, width, send);
  return {
    ...routed,
    input: routed.node,
    width: Math.max(0, Math.min(2, width)),
    master,
    bus,
  };
}

/** Push volume/pan/send onto a live bus at (or ahead of) `when`. */
function applyLiveBusParams(
  bus: LiveTrackBus,
  params: TrackParamValues,
  when: number,
  timeConstant = 0.012
) {
  const at = Math.max(0, when);
  bus.input.gain.setTargetAtTime(Math.max(0, Math.min(1.5, params.volume)), at, timeConstant);
  bus.panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, params.pan)), at, timeConstant);
  if (bus.dryGain) {
    bus.dryGain.gain.setTargetAtTime(Math.max(0, Math.min(1, 1 - params.send)), at, timeConstant);
  }
  if (bus.wetGain) {
    bus.wetGain.gain.setTargetAtTime(Math.max(0, Math.min(1, params.send)), at, timeConstant);
  }
}

export function disposeLiveTrackBus(bus: LiveTrackBus) {
  try {
    bus.input.disconnect();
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

/**
 * High-precision Unlimited Multi-Track DAW Master Transport & Lookahead Scheduler.
 * Supports scrubbing/seeking to any beat, draggable Loop Region, MPC Swing, Metronome,
 * Per-Bar Playlist Clips (mutedBars), Multi-Bar Synth/Drum patterns, and NovaSynth.
 */
export class DawTransport {
  private running = false;
  private startCtxTime = 0;
  private anchorSongBeat = 0; // Song beat corresponding to startCtxTime
  private playheadBeat = 0;
  private lastTickElapsedBeats = -0.001;
  private lastBpm = 0;
  private timerId: number | null = null;
  private getState: () => ArrangementState;
  private onBeatUpdate?: (beat: number, step16: number) => void;
  private liveBuses = new Map<string, LiveTrackBus>();
  /** Debounced mid-clip resume after scrubbing while the transport runs. */
  private pendingClipResumeAt: number | null = null;
  private pendingClipResumeBeat = 0;

  /**
   * Decoded buffer for a sampler track's default asset. Falls back to the
   * legacy global buffer so pre-migration projects keep working.
   */
  private resolveTrackBuffer(track: ArrangementState["tracks"][number]): AudioBuffer | null {
    // An explicit per-track asset must never silently play a different sample:
    // if it is missing/unloaded the track is silent (the UI marks it "missing").
    if (track.assetId) return projectAssets.getBuffer(track.assetId);
    return projectAssets.getBuffer(LEGACY_ASSET_ID) || audioEngine.getBuffer();
  }

  private resolveClipBuffer(assetId: string): AudioBuffer | null {
    return projectAssets.getBuffer(assetId);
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
    if (busId !== "dry") {
      const input = audioEngine.getBusInput(busId);
      if (input) return { bus: input, master: masterDest, key: `bus:${busId}` };
      if (track.sendToFx && fxDest) return { bus: fxDest, master: masterDest, key: "fx:main" };
    }
    return { bus: null, master: masterDest, key: "dry" };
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
      playbackSpeed: st.playbackSpeed,
      assetDurationSec: buffer.duration,
      atBeat: atBeat ?? clip.startBeat,
    });
    if (!play) return;

    const route = routing ?? this.resolveBus(track, st, masterDest, audioEngine.getFxInput() || masterDest);
    const params = resolveTrackParams(track, clip.startBeat, st.controllers, st.automation);
    const trackBus = this.getLiveTrackBus(ctx, track, route, params, when);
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
    secPerBeat: number,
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
    const when = this.startCtxTime + (winStart + wrapDelta) * secPerBeat;
    const atBeat = loopStart + 0.0001;
    for (const track of activeTracks) {
      if (track.type !== "sampler" || !track.clips || track.clips.length === 0) continue;
      if (track.volume <= 0.005) continue;
      const mutedBars = new Set(track.mutedBars || []);
      const routing = this.resolveBus(track, st, masterDest, audioEngine.getFxInput());
      for (const clip of clipsInFlightAt(track.clips, atBeat)) {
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
    const activeTracks = getActiveTracks(st.tracks);
    const when = Math.max(ctx.currentTime + 0.02, this.startCtxTime + 0.01);
    for (const track of activeTracks) {
      if (track.type !== "sampler" || !track.clips || track.clips.length === 0) continue;
      if (track.volume <= 0.005) continue;
      const mutedBars = new Set(track.mutedBars || []);
      const routing = this.resolveBus(track, st, masterDest, audioEngine.getFxInput());
      for (const clip of clipsInFlightAt(track.clips, fromBeat)) {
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
    when?: number
  ): AudioNode {
    const width = Math.max(0, Math.min(2, track.stereoWidth ?? 1));
    // One bus per track + routing. Continuous automation and note scheduling must
    // share the same gain/panner network, otherwise a drawn fade would only be
    // applied to a second, silent bus.
    const key = `${track.id}:${routing.key}`;
    let bus = this.liveBuses.get(key);
    if (
      !bus ||
      bus.bus !== routing.bus ||
      bus.master !== routing.master ||
      Math.abs(bus.width - width) > 0.03
    ) {
      if (bus) disposeLiveTrackBus(bus);
      bus = createLiveTrackBus(
        ctx,
        routing.master,
        routing.bus,
        params.volume,
        params.pan,
        width,
        params.send
      );
      this.liveBuses.set(key, bus);
    }
    // Schedule the level/pan at the hit time so lookahead-scheduled steps are
    // modulated where they actually sound (offline bounce automates the same way).
    applyLiveBusParams(bus, params, when ?? ctx.currentTime);
    return bus.input;
  }

  private disposeLiveBuses() {
    for (const b of this.liveBuses.values()) disposeLiveTrackBus(b);
    this.liveBuses.clear();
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

  /** True while the metronome count-in is still ticking before bar 1. */
  isCountingIn(): boolean {
    if (!this.running) return false;
    const ctx = audioEngine.getContext();
    return Boolean(ctx && ctx.currentTime < this.startCtxTime);
  }

  getCurrentBeat(): number {
    return this.playheadBeat;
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

  seekToBeat(beat: number) {
    const st = this.getState();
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
      this.pendingClipResumeAt = ctx.currentTime + 0.09;
      this.pendingClipResumeBeat = clamped;
    }
    this.onBeatUpdate?.(clamped, stepInBar(clamped, st.timeSignature));
  }

  start(fromBeat?: number) {
    const ctx = audioEngine.ensureContext();
    const st = this.getState();
    const sig = st.timeSignature;
    const { loopStart } = this.getLoopBounds(st);
    const startAt =
      typeof fromBeat === "number"
        ? fromBeat
        : this.playheadBeat > 0
          ? this.playheadBeat
          : loopStart;

    const bpm = Math.max(40, Math.min(240, st.bpm || 94));
    const secPerBeat = 60 / bpm;
    // Count-in only fires when starting from the top of the song/loop, not when
    // resuming mid-arrangement.
    const countInBars =
      Math.abs(startAt - loopStart) < 0.001 ? Math.max(0, Math.min(2, Math.round(st.countInBars || 0))) : 0;
    const normalized = sig || { numerator: 4, denominator: 4 };
    const beatUnitSec = secPerBeat * (4 / Math.max(1, normalized.denominator));
    const clicksPerBar = Math.max(1, normalized.numerator);
    const countInClicks = countInBars * clicksPerBar;
    const countInSec = countInClicks * beatUnitSec;

    this.anchorSongBeat = startAt;
    this.playheadBeat = startAt;
    this.startCtxTime = ctx.currentTime + 0.02 + countInSec;
    this.lastTickElapsedBeats = -0.001;
    this.pendingClipResumeAt = null;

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
    this.scheduleClipResumes(startAt);
  }

  pause() {
    this.running = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.pendingClipResumeAt = null;
    // Clip voices are routed through live track buses that are about to be
    // disposed; stop them explicitly so they don't linger as orphans.
    audioEngine.stopVoicesByPrefix("clip:", 0.008);
    this.disposeLiveBuses();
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
    const sig = st.timeSignature;
    const perBar = beatsPerBar(sig);
    const perBarSteps = stepsPerBar(sig);
    const totalBeats = Math.max(1, meterTotalBeats(st.bars, st.timeSignature));
    const bpmNow = Math.max(40, Math.min(240, st.bpm || 94));
    const secPerBeat = 60 / bpmNow;
    // Live BPM change (tap tempo / MCP) while playing: re-anchor the clock at the
    // current playhead so the position doesn't jump and the lookahead window
    // doesn't replay or skip 16th steps.
    if (this.lastBpm !== 0 && bpmNow !== this.lastBpm && this.running) {
      this.startCtxTime = ctx.currentTime;
      this.anchorSongBeat = this.playheadBeat;
      this.lastTickElapsedBeats = -0.001;
    }
    this.lastBpm = bpmNow;
    const nowElapsedBeats = (ctx.currentTime - this.startCtxTime) / secPerBeat;
    if (nowElapsedBeats < 0) return;

    const lookaheadBeats = 0.085 / secPerBeat;
    const winStart = Math.max(this.lastTickElapsedBeats, nowElapsedBeats - 0.02);
    const winEnd = nowElapsedBeats + lookaheadBeats;
    this.lastTickElapsedBeats = winEnd;

    const curSongBeat = this.mapElapsedToSongBeat(nowElapsedBeats, st);
    this.playheadBeat = curSongBeat;
    this.onBeatUpdate?.(curSongBeat, stepInBar(curSongBeat, sig));

    const masterDest = audioEngine.getMasterOutput();
    const fxDest = audioEngine.getFxInput();
    if (!masterDest) return;

    const activeTracks = getActiveTracks(st.tracks);
    const swing = Math.max(0, Math.min(0.65, st.swing || 0));

    // Debounced mid-clip resume after scrubbing while playing: seekToBeat()
    // stops clip voices and re-anchors the clock; restarting immediately would
    // machine-gun the clip at scrub frame-rate, so wait for the scrub to settle.
    if (this.pendingClipResumeAt !== null && ctx.currentTime >= this.pendingClipResumeAt) {
      const resumeBeat = this.pendingClipResumeBeat;
      this.pendingClipResumeAt = null;
      this.scheduleClipResumes(resumeBeat);
    }
    const lanes = st.automation;

    // 0. Continuous drawn automation: update each automated track's live bus at
    // the current playhead so volume/pan/send sweeps are smooth even between
    // notes. (Filter cutoff is applied at note-on, identically in the bounce.)
    if (lanes && lanes.some((l) => l.enabled && l.points.length > 0)) {
      for (const track of activeTracks) {
        const trackLanes = lanes.filter((l) => l.enabled && l.trackId === track.id && l.points.length > 0);
        if (trackLanes.length === 0) continue;
        const routing = this.resolveBus(track, st, masterDest, fxDest);
        const params = resolveTrackParams(track, curSongBeat, st.controllers, trackLanes);
        const bus = this.getLiveTrackBus(ctx, track, routing, params, ctx.currentTime);
        // If no source is currently sounding, the bus is still correct for the
        // next scheduled hit; keep it referenced (no-op).
        void bus;
      }
    }

    // Step through 16th-note subdivisions inside (winStart, winEnd]
    // Using 1/16th ticks (0.25 beat) for drums, synths, metronome AND checking exact sampler events
    const firstAbsStep = Math.floor(winStart * 4) + 1;
    const lastAbsStep = Math.floor(winEnd * 4);

    // 1. Schedule Sampler Track chop events + multi-sample clips
    //    (both support arbitrary unquantized beatStart!)
    const segStartBeat = this.mapElapsedToSongBeat(winStart, st);
    const segEndBeat = this.mapElapsedToSongBeat(winEnd, st);
    const winLenBeats = winEnd - winStart;
    const { loopStart, loopEnd } = this.getLoopBounds(st);
    const wrapped = segEndBeat < segStartBeat;

    if (wrapped) {
      this.scheduleClipsAtLoopWrap(
        segStartBeat,
        winStart,
        loopStart,
        loopEnd,
        secPerBeat,
        st,
        masterDest,
        activeTracks
      );
    }

    // Dedicated sidechain ducks (kick -> bass etc.). The same key-hit extraction
    // and duck shape run in the offline renderer, so stems pump identically.
    const mixState = st.mix;
    if (mixState) {
      const hitCache = new Map<string, number[]>();
      for (const targetTrack of st.tracks) {
        const strip = mixState.strips[targetTrack.id];
        if (
          !strip?.comp.enabled ||
          !strip.comp.sidechainTrackId ||
          strip.comp.sidechainDepth <= 0.005
        ) {
          continue;
        }
        const source = st.tracks.find((t) => t.id === strip.comp.sidechainTrackId);
        if (!source) continue;
        let hits = hitCache.get(source.id);
        if (!hits) {
          hits = extractSidechainHits(source, totalBeats);
          hitCache.set(source.id, hits);
        }
        for (const h of hits) {
          let delta: number;
          if (!wrapped) {
            delta = h - segStartBeat;
          } else if (h > segStartBeat) {
            delta = h - segStartBeat;
          } else {
            delta = loopEnd - segStartBeat + (h - loopStart);
          }
          // Include delta === 0 so the kick on beat 1 ducks the bass at transport
          // start; the lookahead window never overlaps a hit twice.
          if (!(delta >= 0 && delta <= winLenBeats)) continue;
          const when = this.startCtxTime + (winStart + delta) * secPerBeat;
          mixerEngine.scheduleDuck(
            targetTrack.id,
            when,
            strip.comp.sidechainDepth,
            strip.comp.sidechainRelease
          );
        }
      }
    }

    for (const track of activeTracks) {
      if (track.type !== "sampler") continue;
      if (track.volume <= 0.005) continue;
      const hasEvents = Boolean(track.events && track.events.length > 0);
      const hasClips = Boolean(track.clips && track.clips.length > 0);
      if (!hasEvents && !hasClips) continue;

      const samplerRouting = this.resolveBus(track, st, masterDest, fxDest);
      const mutedBars = new Set(track.mutedBars || []);
      const trackBuffer = this.resolveTrackBuffer(track);

      if (hasEvents) {
        const orderedEvents = [...(track.events || [])].sort((a, b) => a.beatStart - b.beatStart);
        for (const ev of orderedEvents) {
          const b = ev.beatStart;
          const barIdx = Math.floor(b / perBar);
          if (mutedBars.has(barIdx)) continue;
          const delta = eventDeltaBeats(b, segStartBeat, segEndBeat, winLenBeats, loopStart, loopEnd);
          if (delta === null) continue;
          const slice = st.slices[ev.sliceIndex];
          if (!slice || (ev.gain ?? 1) <= 0.001 || ev.velocity <= 0.001) continue;
          const when = this.startCtxTime + (winStart + delta) * secPerBeat;
          const params = resolveTrackParams(track, b, st.controllers, lanes);
          const trackBus = this.getLiveTrackBus(ctx, track, samplerRouting, params, when);
          audioEngine.triggerSlice(
            {
              ...slice,
              pan: Math.max(-1, Math.min(1, slice.pan)),
            },
            {
              chromaticOffset: ev.chromaticOffset,
              velocity: ev.velocity,
              gain: ev.gain ?? 1,
              voiceKey: `seq:${track.id}:${ev.id}`,
              dest: trackBus,
              when,
              buffer: trackBuffer,
              gateSec: ev.durationBeats > 0 ? ev.durationBeats * secPerBeat : undefined,
              fadeInSec: ev.fadeInBeats ? ev.fadeInBeats * secPerBeat : undefined,
              fadeOutSec: ev.fadeOutBeats ? ev.fadeOutBeats * secPerBeat : undefined,
            }
          );
        }
      }

      if (hasClips) {
        for (const { clip, deltaBeats } of clipsStartingInWindow(
          track.clips || [],
          segStartBeat,
          segEndBeat,
          winLenBeats,
          loopStart,
          loopEnd
        )) {
          if (clip.endBeat <= clip.startBeat + 0.0001) continue;
          if (mutedBars.has(Math.floor(clip.startBeat / perBar))) continue;
          const when = this.startCtxTime + (winStart + deltaBeats) * secPerBeat;
          this.triggerClip(track, clip, when, st, masterDest, samplerRouting);
        }
      }
    }

    // 2. Schedule 16th-note grid steps for Metronome, Drums, and Multi-Bar NovaSynth tracks
    for (let absStep = firstAbsStep; absStep <= lastAbsStep; absStep++) {
      if (absStep < 0) continue;
      const elapsedAtStep = absStep * 0.25;
      const songBeat = this.mapElapsedToSongBeat(elapsedAtStep, st);
      const barIdx = Math.floor(songBeat / perBar);
      const stepInBarNow = stepInBar(songBeat, sig);
      const swingOffsetSec = isSwungStep(songBeat, sig) ? swing * 0.125 * secPerBeat : 0;
      const stepTime = Math.max(ctx.currentTime, this.startCtxTime + elapsedAtStep * secPerBeat + swingOffsetSec);

      // Metronome pulses on the meter's beat unit (quarter notes in x/4,
      // eighth notes in x/8), with the bar downbeat accented.
      const beatUnitSteps = Math.max(1, Math.round(16 / Math.max(1, sig?.denominator || 4)));
      if (st.metronome && stepInBarNow % beatUnitSteps === 0) {
        triggerMetronomeClick(ctx, masterDest, stepTime, stepInBarNow === 0);
      }

      for (const track of activeTracks) {
        if (track.mutedBars && track.mutedBars.includes(barIdx)) continue;

        if (track.type === "drums" && track.drumGrid) {
          const mutedSet = new Set(track.mutedDrums || []);
          const longest = Math.max(
            1,
            ...DRUM_LANES.map((l) => track.drumGrid?.[l.id]?.length ?? 0)
          );
          const patternBars = Math.max(1, Math.ceil(longest / perBarSteps));
          const patternStep = (barIdx % patternBars) * perBarSteps + stepInBarNow;
          const hits: DrumLaneId[] = [];
          for (const lane of DRUM_LANES) {
            const arr = track.drumGrid[lane.id];
            if (!arr || arr.length === 0 || mutedSet.has(lane.id)) continue;
            if (arr[patternStep % arr.length]) hits.push(lane.id);
          }
          if (hits.length === 0) continue;
          const paramsAtStep = resolveTrackParams(track, songBeat, st.controllers, lanes);
          if (paramsAtStep.volume <= 0.005) continue;
          const routing = this.resolveBus(track, st, masterDest, fxDest);
          const trackBus = this.getLiveTrackBus(ctx, track, routing, paramsAtStep, stepTime);
          for (const lane of hits) {
            triggerDrumVoice(ctx, trackBus, lane, stepTime, 0.9);
          }
        } else if (track.type === "synth" && track.synthSteps && track.synthSteps.length > 0) {
          const patLen = getSynthPatternSteps(track.synthSteps, perBarSteps);
          const patStep = (barIdx * perBarSteps + stepInBarNow) % patLen;
          const hits = track.synthSteps.filter((n) => n.step % patLen === patStep);
          if (hits.length === 0) continue;
          const paramsAtStep = resolveTrackParams(track, songBeat, st.controllers, lanes);
          if (paramsAtStep.volume <= 0.005) continue;
          const routing = this.resolveBus(track, st, masterDest, fxDest);
          const trackBus = this.getLiveTrackBus(ctx, track, routing, paramsAtStep, stepTime);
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
            const durSec = Math.max(0.08, (note.lengthSteps || 2.5) * 0.25 * secPerBeat);
            triggerSynthVoice(
              ctx,
              trackBus,
              note.midi,
              voice,
              durSec,
              stepTime,
              note.velocity,
              modPatch,
              track.id
            );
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
      const ids = [track.assetId, ...(track.clips || []).map((c) => c.assetId)];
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
  const secPerBeat = 60 / Math.max(40, Math.min(240, state.bpm || 94));
  const sig = state.timeSignature;
  const perBar = beatsPerBar(sig);
  const perBarSteps = stepsPerBar(sig);
  const totalBeats = Math.max(1, meterTotalBeats(state.bars, sig));
  const loopDuration = totalBeats * secPerBeat;
  const tailSec = 4.0;
  const swing = Math.max(0, Math.min(0.65, state.swing || 0));

  const offline = new OfflineAudioContext(2, Math.ceil((loopDuration + tailSec) * sr), sr);

  // Portamento state is module-level (shared with live playback). Reset it so a
  // bounce is deterministic instead of gliding the first note from the previous
  // bounce's last pitch.
  resetSynthGlideState();

  // Transparent Master Brickwall Limiter to prevent digital clipping on hot multi-track sums
  const masterLimiter = offline.createDynamicsCompressor();
  masterLimiter.threshold.value = -1.8;
  masterLimiter.knee.value = 3.0;
  masterLimiter.ratio.value = 18;
  masterLimiter.attack.value = 0.002;
  masterLimiter.release.value = 0.09;
  masterLimiter.connect(offline.destination);

  // Brickwall DC blocker before the limiter so no asymmetric saturation or
  // convolver tail can bias the master and eat headroom.
  const masterHighpass = offline.createBiquadFilter();
  masterHighpass.type = "highpass";
  masterHighpass.frequency.value = 20;
  masterHighpass.Q.value = 0.707;
  masterHighpass.connect(masterLimiter);

  // Compile main FX graph + any extra FX Buses
  const fxEngine = new NodeGraphEngine(offline);
  fxEngine.compile(fxGraph, state.bpm);
  fxEngine.output.connect(masterHighpass);

  const busEngines = new Map<string, NodeGraphEngine>();
  if (state.fxBuses && state.fxBuses.length > 0) {
    for (const b of state.fxBuses) {
      // Muted buses are still compiled and routed into (gain 0) so a track on a
      // muted bus is silent here exactly like it is during live playback.
      // Skipping the engine used to drop those tracks into the main FX chain.
      const eng = new NodeGraphEngine(offline);
      eng.compile(b.graph, state.bpm);
      const bg = offline.createGain();
      bg.gain.value = b.muted ? 0 : Math.max(0, Math.min(1.4, b.volume ?? 1));
      eng.output.connect(bg).connect(masterHighpass);
      busEngines.set(b.id, eng);
    }
  }

  const activeTracks = getActiveTracks(state.tracks);
  const defaultFxBusId = state.fxBuses?.[0]?.id || "fx-1";

  for (const track of activeTracks) {
    const hasVolumeLane = (state.automation || []).some(
      (l) => l.enabled && l.trackId === track.id && l.param === "volume" && l.points.length > 0
    );
    if (track.volume <= 0.005 && !hasVolumeLane) continue;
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
    const routed = routeTrackOutput(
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
    const trackLanes = (state.automation || []).filter(
      (l) => l.enabled && l.trackId === track.id && l.points.length > 0
    );

    // Automate volume/pan/send across the whole song. 32 samples per beat is
    // smooth enough for long fades while staying trivial to render, and uses the
    // exact same resolver as live playback so the bounce matches what was heard.
    if (trackCtrls.length > 0 || trackLanes.length > 0) {
      const samples = Math.max(2, Math.ceil(totalBeats * 32));
      const writeAt = (beat: number, t: number, first: boolean) => {
        const params = resolveTrackParams(track, beat, trackCtrls, trackLanes);
        const volume = Math.max(0.0001, params.volume);
        if (first) {
          trackGain.gain.setValueAtTime(volume, t);
          routed.panner.pan.setValueAtTime(params.pan, t);
          routed.dryGain?.gain.setValueAtTime(1 - params.send, t);
          routed.wetGain?.gain.setValueAtTime(params.send, t);
        } else {
          trackGain.gain.linearRampToValueAtTime(volume, t);
          routed.panner.pan.linearRampToValueAtTime(params.pan, t);
          routed.dryGain?.gain.linearRampToValueAtTime(1 - params.send, t);
          routed.wetGain?.gain.linearRampToValueAtTime(params.send, t);
        }
      };
      writeAt(0, 0, true);
      for (let i = 1; i <= samples; i++) {
        const beat = (i / samples) * totalBeats;
        writeAt(beat, beat * secPerBeat, false);
      }
    }

    if (track.type === "sampler") {
      // Per-track default asset replaces the legacy global buffer for chop
      // events; each clip below resolves its own asset independently.
      const trackBuffer = track.assetId ? resolveAsset(track.assetId) : sourceBuffer;
      const trackSr = trackBuffer?.sampleRate || sr;
      if (trackBuffer && track.events && track.events.length > 0) {
        const sortedEvents = [...track.events].sort((a, b) => a.beatStart - b.beatStart);
        for (let evIdx = 0; evIdx < sortedEvents.length; evIdx++) {
          const ev = sortedEvents[evIdx];
          const barIdx = Math.floor(ev.beatStart / perBar);
          if (mutedBars.has(barIdx)) continue;
          const slice = state.slices[ev.sliceIndex];
          if (!slice) continue;
          if ((ev.gain ?? 1) <= 0.001 || ev.velocity <= 0.001) continue;
          const startTime = ev.beatStart * secPerBeat;
          const startSample = Math.floor(slice.start * trackSr);
          const endSample = Math.min(trackBuffer.length, Math.floor(slice.end * trackSr));
          const frameCount = Math.max(1, endSample - startSample);

          const sliceBuf = offline.createBuffer(trackBuffer.numberOfChannels, frameCount, trackSr);
          for (let ch = 0; ch < trackBuffer.numberOfChannels; ch++) {
            const src = trackBuffer.getChannelData(ch);
            const dst = sliceBuf.getChannelData(ch);
            if (slice.reverse) {
              for (let i = 0; i < frameCount; i++) dst[i] = src[endSample - 1 - i];
            } else {
              for (let i = 0; i < frameCount; i++) dst[i] = src[startSample + i];
            }
          }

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
              const nextSlice = state.slices[nextEv.sliceIndex];
              if (!nextSlice || nextSlice.chokeGroup !== slice.chokeGroup) continue;
              cutTime = nextEv.beatStart * secPerBeat;
              break;
            }
          }

          const env = offline.createGain();
          const peak = slice.gain * ev.velocity * (ev.gain ?? 1);
          const intrinsicSec = Math.max(0.02, (slice.end - slice.start) / rate);
          const gateSec = ev.durationBeats > 0 ? ev.durationBeats * secPerBeat : Infinity;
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
          const fadeInSec = Math.max(0, (ev.fadeInBeats ?? 0) * secPerBeat);
          const fadeOutSec = Math.max(0, (ev.fadeOutBeats ?? 0) * secPerBeat);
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
      // The voice + envelope come from the same ClipVoice module live playback
      // uses, so the bounce is sample-identical to what was heard.
      if (track.clips && track.clips.length > 0) {
        for (const clip of track.clips) {
          if (clip.endBeat <= clip.startBeat + 0.0001) continue;
          if (mutedBars.has(Math.floor(clip.startBeat / perBar))) continue;
          const clipBuffer = resolveAsset(clip.assetId);
          if (!clipBuffer) continue;
          const play = resolveClipPlay(clip, {
            bpm: state.bpm,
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
          triggerClipVoice(offline, sourceForClip, play, clipGain, clip.startBeat * secPerBeat);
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
        const swingOffset = isSwungStep(beat, sig) ? swing * 0.125 * secPerBeat : 0;
        const t = beat * secPerBeat + swingOffset;
        for (const lane of DRUM_LANES) {
          const arr = track.drumGrid[lane.id];
          if (!arr || arr.length === 0 || mutedSet.has(lane.id)) continue;
          if (arr[patternStep % arr.length]) {
            triggerDrumVoice(offline, trackGain, lane.id, t, 0.9);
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
        const swingOffset = isSwungStep(beat, sig) ? swing * 0.125 * secPerBeat : 0;
        const t = beat * secPerBeat + swingOffset;
        const params = resolveTrackParams(track, beat, state.controllers, state.automation);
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
            const durSec = Math.max(0.08, (note.lengthSteps || 2.5) * 0.25 * secPerBeat);
            triggerSynthVoice(
              offline,
              trackGain,
              note.midi,
              voice,
              durSec,
              t,
              note.velocity,
              modPatch,
              `bounce:${track.id}`
            );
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
