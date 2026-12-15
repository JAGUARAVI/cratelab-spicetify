import {
  DawTrack,
  DawTrackType,
  FxBus,
  FxGraphState,
  LoopRegion,
  ModController,
  QuantizeGrid,
  Slice,
} from "../types";
import { audioEngine } from "./AudioEngine";
import { DRUM_LANES, getDrumPresetGrid, triggerDrumVoice, triggerSynthVoice } from "./DrumSynth";
import { NodeGraphEngine } from "./NodeGraphEngine";
import { encodeWav } from "./WavExporter";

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
}

function getActiveTracks(tracks: DawTrack[]): DawTrack[] {
  const hasSolo = tracks.some((t) => t.solo);
  return tracks.filter((t) => (hasSolo ? t.solo : !t.muted));
}

export function evalModController(ctrl: ModController, beat: number): number {
  const rate = Math.max(0.25, ctrl.rateBeats || 4);
  const phase = ((beat / rate) % 1 + 1) % 1; // 0 .. 1
  if (ctrl.wave === "sine") return 0.5 + 0.5 * Math.sin(phase * Math.PI * 2);
  if (ctrl.wave === "triangle") return phase < 0.5 ? phase * 2 : 2 - phase * 2;
  if (ctrl.wave === "saw") return phase;
  if (ctrl.wave === "square") return phase < 0.5 ? 1 : 0;
  // "pump": classic sidechain ducking curve (ducks at beat start, recovers smoothly)
  return Math.pow(phase, 0.55);
}

function getModulatedParams(
  track: DawTrack,
  beat: number,
  controllers?: ModController[]
): { volume: number; pan: number; filterCutoffMult: number } {
  let volume = track.volume;
  let pan = track.pan;
  let filterCutoffMult = 1;
  if (!controllers || controllers.length === 0) return { volume, pan, filterCutoffMult };
  for (const c of controllers) {
    if (!c.enabled || c.targetTrackId !== track.id || c.depth <= 0.005) continue;
    const val = evalModController(c, beat); // 0 .. 1
    if (c.targetParam === "volume") {
      volume *= 1 - c.depth + c.depth * val;
    } else if (c.targetParam === "pan") {
      pan = Math.max(-1, Math.min(1, pan + (val * 2 - 1) * c.depth));
    } else if (c.targetParam === "filterCutoff") {
      filterCutoffMult *= 1 - c.depth * 0.75 + val * c.depth * 1.8;
    }
  }
  return { volume, pan, filterCutoffMult };
}

function routeTrackOutput(
  ctx: BaseAudioContext,
  target: AudioNode,
  volume: number,
  pan: number,
  stereoWidth = 1.0
): AudioNode {
  const g = ctx.createGain();
  g.gain.value = Math.max(0, Math.min(1.5, volume));
  const p = ctx.createStereoPanner();
  p.pan.value = Math.max(-1, Math.min(1, pan));

  // True Mid-Side Stereo Width control (0 = Mono, 1 = Natural, 2 = Ultra-Wide)
  if (Math.abs(stereoWidth - 1) < 0.03) {
    g.connect(p).connect(target);
    return g;
  }

  const w = Math.max(0, Math.min(2, stereoWidth));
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

  g.connect(p).connect(splitter);
  splitter.connect(lToL, 0).connect(merger, 0, 0);
  splitter.connect(rToL, 1).connect(merger, 0, 0);
  splitter.connect(lToR, 0).connect(merger, 0, 1);
  splitter.connect(rToR, 1).connect(merger, 0, 1);
  merger.connect(target);
  return g;
}

interface LiveTrackBus {
  input: GainNode;
  panner: StereoPannerNode;
  width: number;
  target: AudioNode;
  extras: AudioNode[];
}

/**
 * Persistent per-track live bus. Reusing one gain/panner/width network per track
 * (instead of building a fresh chain for every drum/synth hit) keeps the Web Audio
 * graph small during long sessions, which prevents the CPU creep and dropouts that
 * happen when tens of thousands of orphaned nodes pile up.
 */
function createLiveTrackBus(
  ctx: AudioContext,
  target: AudioNode,
  volume: number,
  pan: number,
  width: number
): LiveTrackBus {
  const input = ctx.createGain();
  input.gain.value = Math.max(0, Math.min(1.5, volume));
  const panner = ctx.createStereoPanner();
  panner.pan.value = Math.max(-1, Math.min(1, pan));
  input.connect(panner);

  const w = Math.max(0, Math.min(2, width));
  const extras: AudioNode[] = [];
  if (Math.abs(w - 1) < 0.03) {
    panner.connect(target);
  } else {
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
    panner.connect(splitter);
    splitter.connect(lToL, 0).connect(merger, 0, 0);
    splitter.connect(rToL, 1).connect(merger, 0, 0);
    splitter.connect(lToR, 0).connect(merger, 0, 1);
    splitter.connect(rToR, 1).connect(merger, 0, 1);
    merger.connect(target);
    extras.push(splitter, merger, lToL, rToL, lToR, rToR);
  }
  return { input, panner, width: w, target, extras };
}

function disposeLiveTrackBus(bus: LiveTrackBus) {
  try {
    bus.input.disconnect();
    bus.panner.disconnect();
    for (const n of bus.extras) n.disconnect();
  } catch {}
}

function triggerMetronomeClick(ctx: BaseAudioContext, dest: AudioNode, t: number, isDownbeat: boolean) {  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(isDownbeat ? 1320 : 880, t);
  g.gain.setValueAtTime(isDownbeat ? 0.18 : 0.1, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);
  osc.connect(g).connect(dest);
  osc.start(t);
  osc.stop(t + 0.038);
}

function getSynthPatternSteps(steps: { step: number }[]): number {
  let maxStep = 15;
  for (const s of steps) if (s.step > maxStep) maxStep = s.step;
  return Math.ceil((maxStep + 1) / 16) * 16; // Snap pattern wrap to whole bars (16, 32, 64, ...)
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

  private getLiveTrackBus(
    ctx: AudioContext,
    track: ArrangementState["tracks"][number],
    target: AudioNode,
    volume: number,
    pan: number,
    busKey: string
  ): AudioNode {
    const width = Math.max(0, Math.min(2, track.stereoWidth ?? 1));
    const key = `${track.id}:${busKey}`;
    let bus = this.liveBuses.get(key);
    if (!bus || bus.target !== target || Math.abs(bus.width - width) > 0.03) {
      if (bus) disposeLiveTrackBus(bus);
      bus = createLiveTrackBus(ctx, target, volume, pan, width);
      this.liveBuses.set(key, bus);
    }
    bus.input.gain.setTargetAtTime(
      Math.max(0, Math.min(1.5, volume)),
      ctx.currentTime,
      0.012
    );
    bus.panner.pan.setTargetAtTime(
      Math.max(-1, Math.min(1, pan)),
      ctx.currentTime,
      0.012
    );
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

  getCurrentBeat(): number {
    return this.playheadBeat;
  }

  private getLoopBounds(st: ArrangementState): { loopStart: number; loopEnd: number; loopLen: number } {
    const totalBeats = Math.max(4, st.bars * 4);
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
    const totalBeats = Math.max(4, st.bars * 4);
    return ((raw % totalBeats) + totalBeats) % totalBeats;
  }

  seekToBeat(beat: number) {
    const st = this.getState();
    const totalBeats = Math.max(4, st.bars * 4);
    const clamped = Math.max(0, Math.min(totalBeats - 0.01, beat));
    this.playheadBeat = clamped;
    this.anchorSongBeat = clamped;
    this.lastTickElapsedBeats = -0.001;
    const ctx = audioEngine.getContext();
    if (ctx && this.running) {
      this.startCtxTime = ctx.currentTime + 0.015;
    }
    const step16 = Math.floor((clamped % 4) * 4) % 16;
    this.onBeatUpdate?.(clamped, step16);
  }

  start(fromBeat?: number) {
    const ctx = audioEngine.ensureContext();
    const st = this.getState();
    const { loopStart } = this.getLoopBounds(st);
    const startAt =
      typeof fromBeat === "number"
        ? fromBeat
        : this.playheadBeat > 0
          ? this.playheadBeat
          : loopStart;

    this.anchorSongBeat = startAt;
    this.playheadBeat = startAt;
    this.startCtxTime = ctx.currentTime + 0.02;
    this.lastTickElapsedBeats = -0.001;

    if (!this.running) {
      this.running = true;
      this.timerId = window.setInterval(() => this.tick(), 20);
    }
  }

  pause() {
    this.running = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.disposeLiveBuses();
  }

  stop() {
    this.pause();
    const st = this.getState();
    const { loopStart } = this.getLoopBounds(st);
    this.playheadBeat = loopStart;
    this.anchorSongBeat = loopStart;
    this.onBeatUpdate?.(loopStart, Math.floor((loopStart % 4) * 4) % 16);
  }

  private tick() {
    if (!this.running) return;
    const ctx = audioEngine.getContext();
    if (!ctx) return;

    const st = this.getState();
    const totalBeats = Math.max(4, st.bars * 4);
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
    const curStep16 = Math.floor((curSongBeat % 4) * 4) % 16;
    this.onBeatUpdate?.(curSongBeat, curStep16);

    const masterDest = audioEngine.getMasterOutput();
    const fxDest = audioEngine.getFxInput();
    if (!masterDest) return;

    const activeTracks = getActiveTracks(st.tracks);
    const swing = Math.max(0, Math.min(0.65, st.swing || 0));
    const defaultFxBusId = st.fxBuses?.[0]?.id || "fx-1";

    const resolveBus = (track: ArrangementState["tracks"][number]): { node: AudioNode; key: string } => {
      const busId =
        track.fxBusId && track.fxBusId !== "dry"
          ? track.fxBusId
          : track.sendToFx
            ? defaultFxBusId
            : "dry";
      if (busId !== "dry") {
        const input = audioEngine.getBusInput(busId);
        if (input) return { node: input, key: `bus:${busId}` };
        if (track.sendToFx && fxDest) return { node: fxDest, key: "fx:main" };
      }
      return { node: masterDest, key: "dry" };
    };

    // Step through 16th-note subdivisions inside (winStart, winEnd]
    // Using 1/16th ticks (0.25 beat) for drums, synths, metronome AND checking exact sampler events
    const firstAbsStep = Math.floor(winStart * 4) + 1;
    const lastAbsStep = Math.floor(winEnd * 4);

    // 1. Schedule Sampler Track events (supports arbitrary unquantized beatStart!)
    const segStartBeat = this.mapElapsedToSongBeat(winStart, st);
    const segEndBeat = this.mapElapsedToSongBeat(winEnd, st);
    const wrapped = segEndBeat < segStartBeat;

    for (const track of activeTracks) {
      if (track.type !== "sampler" || !track.events || track.events.length === 0) continue;
      const samplerBus = resolveBus(track);
      const mutedBars = new Set(track.mutedBars || []);
      for (const ev of track.events) {
        const b = ev.beatStart;
        const barIdx = Math.floor(b / 4);
        if (mutedBars.has(barIdx)) continue;
        const hit = wrapped
          ? b > segStartBeat || b <= segEndBeat
          : b > segStartBeat && b <= segEndBeat;
        if (!hit) continue;

        const slice = st.slices[ev.sliceIndex];
        if (slice) {
          audioEngine.triggerSlice(
            {
              ...slice,
              gain: slice.gain * track.volume,
              pan: Math.max(-1, Math.min(1, slice.pan + track.pan)),
            },
            {
              chromaticOffset: ev.chromaticOffset,
              velocity: ev.velocity,
              voiceKey: `seq:${track.id}:${ev.id}`,
              dest: samplerBus.node,
            }
          );
        }
      }
    }

    // 2. Schedule 16th-note grid steps for Metronome, Drums, and Multi-Bar NovaSynth tracks
    for (let absStep = firstAbsStep; absStep <= lastAbsStep; absStep++) {
      if (absStep < 0) continue;
      const elapsedAtStep = absStep * 0.25;
      const songBeat = this.mapElapsedToSongBeat(elapsedAtStep, st);
      const songStep = Math.round(songBeat * 4) % (totalBeats * 4);
      const barIdx = Math.floor(songStep / 16);
      const isOdd16th = songStep % 2 === 1;
      const swingOffsetSec = isOdd16th ? swing * 0.125 * secPerBeat : 0;
      const stepTime = Math.max(ctx.currentTime, this.startCtxTime + elapsedAtStep * secPerBeat + swingOffsetSec);

      // Metronome click on quarter notes
      if (st.metronome && songStep % 4 === 0) {
        triggerMetronomeClick(ctx, masterDest, stepTime, songStep % 16 === 0);
      }

      for (const track of activeTracks) {
        if (track.volume <= 0.005) continue;
        if (track.mutedBars && track.mutedBars.includes(barIdx)) continue;
        const trackRouting = resolveBus(track);
        const bus = trackRouting.node;

        if (track.type === "drums" && track.drumGrid) {
          const mutedSet = new Set(track.mutedDrums || []);
          let hasHit = false;
          for (const lane of DRUM_LANES) {
            const arr = track.drumGrid[lane.id];
            if (!arr || arr.length === 0 || mutedSet.has(lane.id)) continue;
            if (arr[songStep % arr.length]) {
              hasHit = true;
              break;
            }
          }
          if (!hasHit) continue;
          const mod = getModulatedParams(track, songBeat, st.controllers);
          const trackBus = this.getLiveTrackBus(ctx, track, bus, mod.volume, mod.pan, trackRouting.key);
          for (const lane of DRUM_LANES) {
            const arr = track.drumGrid[lane.id];
            if (!arr || arr.length === 0 || mutedSet.has(lane.id)) continue;
            if (arr[songStep % arr.length]) {
              triggerDrumVoice(ctx, trackBus, lane.id, stepTime, 0.9);
            }
          }
        } else if (track.type === "synth" && track.synthSteps && track.synthSteps.length > 0) {
          const patLen = getSynthPatternSteps(track.synthSteps);
          const patStep = songStep % patLen;
          const hits = track.synthSteps.filter((n) => n.step === patStep);
          if (hits.length === 0) continue;
          const mod = getModulatedParams(track, songBeat, st.controllers);
          const trackBus = this.getLiveTrackBus(ctx, track, bus, mod.volume, mod.pan, trackRouting.key);
          const voice = track.synthVoice || "moog808";
          const modPatch =
            mod.filterCutoffMult !== 1 && track.synthPatch
              ? { ...track.synthPatch, filterCutoff: Math.max(60, Math.min(18000, track.synthPatch.filterCutoff * mod.filterCutoffMult)) }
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

/**
 * Offline Unlimited Multi-Track DAW Bounce: renders EVERY active track
 * (Sampler, Drums, NovaSynth) respecting Volume, Pan, Stereo Width, Mute/Solo,
 * Per-Bar Clips, Swing, Multi-FX Buses, Mod Controllers, and Master Brickwall Limiter.
 */
export async function bounceArrangementToWav(
  sourceBuffer: AudioBuffer | null,
  fxGraph: FxGraphState,
  state: ArrangementState
): Promise<Blob> {
  const sr = sourceBuffer?.sampleRate || 48000;
  const secPerBeat = 60 / Math.max(40, Math.min(240, state.bpm || 94));
  const totalBeats = Math.max(4, state.bars * 4);
  const loopDuration = totalBeats * secPerBeat;
  const tailSec = 2.4;
  const swing = Math.max(0, Math.min(0.65, state.swing || 0));

  const offline = new OfflineAudioContext(2, Math.ceil((loopDuration + tailSec) * sr), sr);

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
      if (b.muted) continue;
      const eng = new NodeGraphEngine(offline);
      eng.compile(b.graph, state.bpm);
      const bg = offline.createGain();
      bg.gain.value = Math.max(0, Math.min(1.4, b.volume));
      eng.output.connect(bg).connect(masterHighpass);
      busEngines.set(b.id, eng);
    }
  }

  const activeTracks = getActiveTracks(state.tracks);
  const defaultFxBusId = state.fxBuses?.[0]?.id || "fx-1";

  for (const track of activeTracks) {
    if (track.volume <= 0.005) continue;
    const mutedBars = new Set(track.mutedBars || []);
    const busId =
      track.fxBusId && track.fxBusId !== "dry"
        ? track.fxBusId
        : track.sendToFx
          ? defaultFxBusId
          : "dry";
    const selectedBusEngine = busId !== "dry" ? busEngines.get(busId) : undefined;
    const targetBus = selectedBusEngine
      ? selectedBusEngine.input
      : track.sendToFx
        ? fxEngine.input
        : masterHighpass;
    const trackGain = routeTrackOutput(offline, targetBus, track.volume, track.pan, track.stereoWidth ?? 1);

    // Automate per-track ModControllers across the song duration for offline bounce
    const trackCtrls = (state.controllers || []).filter((c) => c.enabled && c.targetTrackId === track.id && c.targetParam === "volume");
    if (trackCtrls.length > 0 && trackGain instanceof GainNode) {
      const total16 = totalBeats * 4;
      for (let s = 0; s <= total16; s++) {
        const beat = s * 0.25;
        const mod = getModulatedParams(track, beat, trackCtrls);
        trackGain.gain.setValueAtTime(Math.max(0.0001, mod.volume), beat * secPerBeat);
      }
    }

    if (track.type === "sampler" && sourceBuffer && track.events) {
      for (const ev of track.events) {
        const barIdx = Math.floor(ev.beatStart / 4);
        if (mutedBars.has(barIdx)) continue;
        const slice = state.slices[ev.sliceIndex];
        if (!slice) continue;
        const startTime = ev.beatStart * secPerBeat;
        const startSample = Math.floor(slice.start * sr);
        const endSample = Math.min(sourceBuffer.length, Math.floor(slice.end * sr));
        const frameCount = Math.max(1, endSample - startSample);

        const sliceBuf = offline.createBuffer(sourceBuffer.numberOfChannels, frameCount, sr);
        for (let ch = 0; ch < sourceBuffer.numberOfChannels; ch++) {
          const src = sourceBuffer.getChannelData(ch);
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

        const env = offline.createGain();
        const peak = slice.gain * ev.velocity;
        const playSec = Math.min(
          (slice.end - slice.start) / rate,
          ev.durationBeats ? ev.durationBeats * secPerBeat : (slice.end - slice.start) / rate
        );
        const atk = Math.max(0.002, slice.attack);
        env.gain.setValueAtTime(0.0001, startTime);
        env.gain.linearRampToValueAtTime(peak, startTime + atk);
        env.gain.setValueAtTime(peak * slice.sustain, startTime + Math.max(atk, playSec - 0.015));
        env.gain.linearRampToValueAtTime(0.0001, startTime + playSec + Math.min(0.12, slice.release));

        const slicePan = offline.createStereoPanner();
        slicePan.pan.value = slice.pan;

        srcNode.connect(env).connect(slicePan).connect(trackGain);
        srcNode.start(startTime);
      }
    } else if (track.type === "drums" && track.drumGrid) {
      const mutedSet = new Set(track.mutedDrums || []);
      const total16ths = totalBeats * 4;
      for (let s = 0; s < total16ths; s++) {
        const barIdx = Math.floor(s / 16);
        if (mutedBars.has(barIdx)) continue;
        const swingOffset = s % 2 === 1 ? swing * 0.125 * secPerBeat : 0;
        const t = s * 0.25 * secPerBeat + swingOffset;
        for (const lane of DRUM_LANES) {
          const arr = track.drumGrid[lane.id];
          if (!arr || arr.length === 0 || mutedSet.has(lane.id)) continue;
          if (arr[s % arr.length]) {
            triggerDrumVoice(offline, trackGain, lane.id, t, 0.9);
          }
        }
      }
    } else if (track.type === "synth" && track.synthSteps && track.synthSteps.length > 0) {
      const voice = track.synthVoice || "moog808";
      const patLen = getSynthPatternSteps(track.synthSteps);
      const total16ths = totalBeats * 4;
      for (let s = 0; s < total16ths; s++) {
        const barIdx = Math.floor(s / 16);
        if (mutedBars.has(barIdx)) continue;
        const patStep = s % patLen;
        const swingOffset = s % 2 === 1 ? swing * 0.125 * secPerBeat : 0;
        const t = s * 0.25 * secPerBeat + swingOffset;
        for (const note of track.synthSteps) {
          if (note.step === patStep) {
            const durSec = Math.max(0.08, (note.lengthSteps || 2.5) * 0.25 * secPerBeat);
            triggerSynthVoice(
              offline,
              trackGain,
              note.midi,
              voice,
              durSec,
              t,
              note.velocity,
              track.synthPatch,
              `bounce:${track.id}`
            );
          }
        }
      }
    }
  }

  const rendered = await offline.startRendering();
  fxEngine.dispose();
  return encodeWav(rendered);
}
