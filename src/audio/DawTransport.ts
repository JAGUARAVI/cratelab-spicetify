import {
  ChannelStrip,
  DawTrack,
  DawTrackType,
  FxBus,
  FxGraphState,
  LoopRegion,
  MixState,
  ModController,
  QuantizeGrid,
  Slice,
} from "../types";
import { audioEngine } from "./AudioEngine";
import { DRUM_LANES, getDrumPresetGrid, triggerDrumVoice, triggerSynthVoice } from "./DrumSynth";
import {
  defaultChannelStrip,
  mixerEngine,
  renderArrangementAudio,
  scheduleDuck,
} from "./MixerEngine";
import {
  extractSidechainHits,
  getActiveTracks,
  getModulatedParams,
  getSynthPatternSteps,
} from "./mixUtils";
import { encodeWav } from "./WavExporter";

export { evalModController } from "./mixUtils";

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
  /** Channel strips, master strip, send returns and A/B mix snapshots. */
  mix?: MixState;
}

export interface LiveTrackBus {
  input: GainNode;
  fader: GainNode;
  panner: StereoPannerNode;
  chain: ReturnType<typeof mixerEngine.getLiveChannel>;
  chainKey: string;
  width: number;
  target: AudioNode;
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
  target: AudioNode,
  trackId: string,
  volume: number,
  pan: number,
  width: number,
  strip: ChannelStrip,
  busKey: string
): LiveTrackBus {
  const chainKey = `${trackId}:${busKey}`;
  const chain = mixerEngine.getLiveChannel(ctx, trackId, strip, volume, chainKey);
  const fader = ctx.createGain();
  fader.gain.value = Math.max(0, Math.min(1.5, volume));
  const panner = ctx.createStereoPanner();
  panner.pan.value = Math.max(-1, Math.min(1, pan));
  chain.output.connect(fader).connect(panner);
  // Meter post-fader so pulling a fader down visibly drops the channel meter.
  chain.tapMeter(fader);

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
  return { input: chain.input, fader, panner, chain, chainKey, width: w, target, extras };
}

export function disposeLiveTrackBus(bus: LiveTrackBus) {
  try {
    bus.fader.disconnect();
    bus.panner.disconnect();
    for (const n of bus.extras) n.disconnect();
  } catch {}
  // The channel chain (its EQ/comp/send nodes) is owned by the mixer registry.
  mixerEngine.releaseChannel(bus.chainKey);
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

  private getLiveTrackBus(
    ctx: AudioContext,
    track: ArrangementState["tracks"][number],
    target: AudioNode,
    volume: number,
    pan: number,
    busKey: string,
    when?: number
  ): AudioNode {
    const width = Math.max(0, Math.min(2, track.stereoWidth ?? 1));
    const key = `${track.id}:${busKey}`;
    const strip = this.getState().mix?.strips[track.id] ?? defaultChannelStrip(track.id);
    let bus = this.liveBuses.get(key);
    if (!bus || bus.target !== target || Math.abs(bus.width - width) > 0.03) {
      if (bus) disposeLiveTrackBus(bus);
      bus = createLiveTrackBus(ctx, target, track.id, volume, pan, width, strip, busKey);
      this.liveBuses.set(key, bus);
    }
    // Strip edits (EQ/comp/sends) apply to the next scheduled hit without a
    // rebuild; the chain itself smooths parameter changes.
    bus.chain.update(strip, volume);
    // Schedule the level/pan at the hit time so lookahead-scheduled steps are
    // modulated where they actually sound (offline bounce automates the same way).
    const at = Math.max(ctx.currentTime, when ?? ctx.currentTime);
    bus.fader.gain.setTargetAtTime(
      Math.max(0, Math.min(1.5, volume)),
      at,
      0.012
    );
    bus.panner.pan.setTargetAtTime(
      Math.max(-1, Math.min(1, pan)),
      at,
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
    // Snap scrubbing to the 16th grid so lane indexing and playback stay aligned.
    const snapped = Math.round(beat * 4) / 4;
    const clamped = Math.max(0, Math.min(totalBeats - 0.01, snapped));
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
    // Fresh playback session -> fresh live loudness integration.
    mixerEngine.resetMeters();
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
    mixerEngine.resetMeters();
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
    const winLenBeats = winEnd - winStart;
    const { loopStart, loopEnd } = this.getLoopBounds(st);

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
      if (track.type !== "sampler" || !track.events || track.events.length === 0) continue;
      const samplerRouting = resolveBus(track);
      const mutedBars = new Set(track.mutedBars || []);
      // Chronological order keeps choke groups (and overlapping hits) in musical
      // order even if the event list was edited out of order.
      const orderedEvents = [...track.events].sort((a, b) => a.beatStart - b.beatStart);
      for (const ev of orderedEvents) {
        const b = ev.beatStart;
        const barIdx = Math.floor(b / 4);
        if (mutedBars.has(barIdx)) continue;
        // Elapsed-beat distance from the window start to this event. Keeps hits
        // sample-accurate (instead of firing at tick time) and accounts for the
        // loop wrap inside the window.
        let delta: number;
        if (!wrapped) {
          delta = b - segStartBeat;
        } else if (b > segStartBeat) {
          delta = b - segStartBeat;
        } else {
          delta = loopEnd - segStartBeat + (b - loopStart);
        }
        if (!(delta > 0 && delta <= winLenBeats)) continue;

        const slice = st.slices[ev.sliceIndex];
        if (slice) {
          const when = this.startCtxTime + (winStart + delta) * secPerBeat;
          const mod = getModulatedParams(track, b, st.controllers);
          const trackBus = this.getLiveTrackBus(
            ctx,
            track,
            samplerRouting.node,
            mod.volume,
            mod.pan,
            samplerRouting.key,
            when
          );
          audioEngine.triggerSlice(
            {
              ...slice,
              pan: Math.max(-1, Math.min(1, slice.pan)),
            },
            {
              chromaticOffset: ev.chromaticOffset,
              velocity: ev.velocity,
              voiceKey: `seq:${track.id}:${ev.id}`,
              dest: trackBus,
              when,
              // Clip length, exactly like the offline bounce's playSec cap.
              gateSec: ev.durationBeats > 0 ? ev.durationBeats * secPerBeat : undefined,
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
          const trackBus = this.getLiveTrackBus(ctx, track, bus, mod.volume, mod.pan, trackRouting.key, stepTime);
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
          const trackBus = this.getLiveTrackBus(ctx, track, bus, mod.volume, mod.pan, trackRouting.key, stepTime);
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
  // Full mix render: channel strips, send returns, master strip + limiter.
  // The renderer lives in MixerEngine so stems/range bounces share the exact
  // same signal chain.
  const rendered = await renderArrangementAudio(sourceBuffer, fxGraph, state, {
    applyMaster: true,
    includeReturns: true,
  });
  return encodeWav(rendered.buffer);
}
