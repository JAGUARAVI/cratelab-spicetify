import { DawTrack, ModController, TrackFolder } from "../types";
import { effectiveClips, getAudibleTracks } from "../arrangement/takes";

/**
 * Pure arrangement/mix helpers shared by the live DawTransport scheduler and the
 * offline MixerEngine renderer. Keeping one copy is what guarantees that a stem
 * or master bounce sounds like what the mixer plays live.
 */

export function getActiveTracks(tracks: DawTrack[], folders: TrackFolder[] = []): DawTrack[] {
  return getAudibleTracks(tracks, folders);
}

export function evalModController(ctrl: ModController, beat: number): number {
  const rate = Math.max(0.25, ctrl.rateBeats || 4);
  const phase = ((beat / rate) % 1 + 1) % 1; // 0 .. 1
  if (ctrl.wave === "custom" && ctrl.curve && ctrl.curve.length >= 2) {
    const n = ctrl.curve.length;
    const x = phase * (n - 1);
    const i = Math.floor(x);
    const f = x - i;
    const a = ctrl.curve[i] ?? 0;
    const b = ctrl.curve[Math.min(n - 1, i + 1)] ?? a;
    return Math.max(0, Math.min(1, a + (b - a) * f));
  }
  if (ctrl.wave === "sine") return 0.5 + 0.5 * Math.sin(phase * Math.PI * 2);
  if (ctrl.wave === "triangle") return phase < 0.5 ? phase * 2 : 2 - phase * 2;
  if (ctrl.wave === "saw") return phase;
  if (ctrl.wave === "square") return phase < 0.5 ? 1 : 0;
  // "pump": classic sidechain ducking curve (ducks at beat start, recovers smoothly)
  return Math.pow(phase, 0.55);
}

export function getModulatedParams(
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

export function getSynthPatternSteps(steps: { step: number }[]): number {
  let maxStep = 15;
  for (const s of steps) if (s.step > maxStep) maxStep = s.step;
  return Math.ceil((maxStep + 1) / 16) * 16; // Snap pattern wrap to whole bars (16, 32, 64, ...)
}

/**
 * Per-track fader + pan + true Mid-Side stereo width control (0 = mono,
 * 1 = natural, 2 = ultra-wide). Used by the offline mixer renderer.
 */
export function routeTrackOutput(
  ctx: BaseAudioContext,
  target: AudioNode,
  volume: number,
  pan: number,
  stereoWidth = 1.0
): { node: GainNode; panner: StereoPannerNode } {
  const g = ctx.createGain();
  g.gain.value = Math.max(0, Math.min(1.5, volume));
  const p = ctx.createStereoPanner();
  p.pan.value = Math.max(-1, Math.min(1, pan));

  // True Mid-Side Stereo Width control (0 = Mono, 1 = Natural, 2 = Ultra-Wide)
  if (Math.abs(stereoWidth - 1) < 0.03) {
    g.connect(p).connect(target);
    return { node: g, panner: p };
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
  return { node: g, panner: p };
}

/**
 * Returns the beats at which a sidechain key track produces a transient.
 *
 * Drum tracks key off the kick lane (falling back to sub808 when no kick is
 * programmed); sampler tracks key off their clip starts; synth tracks key off
 * note starts. This is the shared source for both live ducking and the offline
 * bounce, so a kick→bass pump lines up in both.
 */
export function extractSidechainHits(track: DawTrack | undefined, totalBeats: number): number[] {
  if (!track) return [];
  const maxBeats = Math.max(1, totalBeats);
  const hits: number[] = [];
  const push = (beat: number) => {
    if (beat < 0 || beat >= maxBeats || hits.length > 4096) return;
    hits.push(beat);
  };

  if (track.type === "drums" && track.drumGrid) {
    const muted = new Set(track.mutedDrums || []);
    // Kick is the classic sidechain key; fall back to the 808 lane.
    let lane = track.drumGrid.kick;
    if (!lane || muted.has("kick") || !lane.some(Boolean)) {
      lane = track.drumGrid.sub808;
      if (!lane || muted.has("sub808") || !lane.some(Boolean)) return [];
    }
    const total16 = Math.ceil(maxBeats * 4);
    for (let s = 0; s < total16; s++) {
      if (lane[s % lane.length]) push(s / 4);
    }
    return hits;
  }

  if (track.type === "sampler" && (track.events || (track.clips?.length || 0) > 0 || (track.takeLanes?.length || 0) > 0)) {
    for (const ev of track.events || []) push(ev.beatStart);
    for (const clip of effectiveClips(track)) push(clip.startBeat);
    return hits.sort((a, b) => a - b);
  }

  if (track.type === "synth" && track.synthSteps && track.synthSteps.length > 0) {
    const patLen = getSynthPatternSteps(track.synthSteps);
    const steps = new Set(track.synthSteps.map((n) => n.step % patLen));
    const total16 = Math.ceil(maxBeats * 4);
    for (let s = 0; s < total16; s++) {
      if (steps.has(s % patLen)) push(s / 4);
    }
  }
  return hits;
}

export interface RoutedTrackOutputSplit {
  node: GainNode;
  panner: StereoPannerNode;
  dryGain: GainNode | null;
  wetGain: GainNode | null;
  extras: AudioNode[];
}

/**
 * Full routing chain used by offline renders: gain -> pan -> optional width ->
 * FX send split. With a bus, the signal splits into a dry path to master and a
 * wet path to the bus, so `fxSendLevel` and drawn send automation match live
 * playback. Without a bus it goes straight to master.
 */
export function routeTrackOutputSplit(
  ctx: BaseAudioContext,
  master: AudioNode,
  bus: AudioNode | null,
  volume: number,
  pan: number,
  stereoWidth = 1.0,
  send = 1
): RoutedTrackOutputSplit {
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

  const wet = Math.max(0, Math.min(1, send));
  const dryGain = ctx.createGain();
  dryGain.gain.value = 1 - wet;
  const wetGain = ctx.createGain();
  wetGain.gain.value = wet;
  terminal.connect(dryGain).connect(master);
  terminal.connect(wetGain).connect(bus);
  extras.push(dryGain, wetGain);
  return { node: g, panner: p, dryGain, wetGain, extras };
}
