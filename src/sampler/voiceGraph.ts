/**
 * Web Audio voice graph for a resolved sampler zone.
 *
 * One function builds the same graph for `AudioContext`, `OfflineAudioContext`
 * and stem renders: source(s) -> filter -> amp envelope -> panner -> dest, with
 * optional LFO modulation. Loops either use native loop points or a real
 * overlapping crossfade chain; very long crossfaded sustains switch to a
 * prepared crossfade loop buffer so the node count stays bounded.
 */

import type { ResolvedZonePlay } from "./zonePlayback";
import { ampEnvelopePoints, filterEnvelopePoints, lfoTargetRange } from "./zonePlayback";
import { getCrossfadeLoopBuffer } from "./crossfade";
import { buildGranularSchedule, granularSeed, granularWindowCurve } from "./granular";
import { getReversedBuffer } from "../audio/bufferUtils";

export interface MappedVoiceGraph {
  /** First source, used for lifetime bookkeeping. */
  source: AudioBufferSourceNode;
  /** Last source/oscillator scheduled; its end is the voice's true end. */
  lastSource: AudioScheduledSourceNode;
  envGain: GainNode;
  panner: StereoPannerNode;
  /** Every extra source/oscillator the graph started (loop chain, LFO). */
  extraSources: AudioScheduledSourceNode[];
  /** Nodes to disconnect when the voice ends. */
  extraNodes: AudioNode[];
  /** Context time the voice reaches silence. */
  endTime: number;
}

export interface MappedVoiceOptions {
  /** Upper bound for a held loop when no sequencer gate is present. */
  maxLoopSec?: number;
}

const MIN_GAIN = 0.0001;
const CROSSFADE_CHAIN_LIMIT = 32;

function connectLfo(
  ctx: BaseAudioContext,
  play: ResolvedZonePlay,
  filter: BiquadFilterNode | null,
  amp: GainNode,
  panner: StereoPannerNode,
  source: AudioBufferSourceNode | null,
  when: number,
  pitchTargets?: AudioBufferSourceNode[]
): { oscillator: OscillatorNode; gain: GainNode } | null {
  const lfo = play.lfo;
  if (!lfo.enabled || lfo.depth <= 0.0001) return null;
  const range = lfoTargetRange(lfo, play);
  let target: AudioParam | null = null;
  let amount = 0;
  switch (lfo.target) {
    case "filterCutoff":
      if (!filter) return null;
      target = filter.frequency;
      // Keep the modulated cutoff inside the declared range.
      amount = Math.max(
        0.01,
        Math.min(play.filterCutoffHz - range.min, range.max - play.filterCutoffHz)
      );
      break;
    case "pitch":
      target = source?.detune ?? null;
      amount = 1200 * lfo.depth;
      break;
    case "amp":
      target = amp.gain;
      amount = lfo.depth * 0.5;
      break;
    case "pan":
      target = panner.pan;
      amount = lfo.depth;
      break;
  }
  if (!target) return null;

  const osc = ctx.createOscillator();
  osc.type = lfo.wave;
  osc.frequency.setValueAtTime(Math.max(0.01, lfo.rateHz), when);
  const depth = ctx.createGain();
  depth.gain.setValueAtTime(amount, when);
  if (lfo.target === "pitch" && pitchTargets && pitchTargets.length > 0) {
    osc.connect(depth);
    for (const grainSource of pitchTargets) depth.connect(grainSource.detune);
  } else {
    osc.connect(depth).connect(target);
  }
  // A retriggering LFO starts exactly with the note; a free-running one starts
  // from the current context clock so its phase is not aligned to the note.
  osc.start(lfo.retrigger ? when : Math.min(ctx.currentTime, when));
  // The voice owns its LFO: stop it with the voice instead of leaving a free
  // oscillator running for the lifetime of the AudioContext.
  try {
    osc.stop(when + Math.max(0.02, play.durationSec) + 0.1);
  } catch {}
  return { oscillator: osc, gain: depth };
}

/** Schedules one resolved zone into `dest`. */
export function scheduleMappedVoice(
  ctx: BaseAudioContext,
  buffer: AudioBuffer,
  play: ResolvedZonePlay,
  dest: AudioNode,
  when: number,
  options: MappedVoiceOptions = {}
): MappedVoiceGraph | null {
  if (!buffer || buffer.duration <= 0) return null;
  const durationSec = Math.max(0.005, play.durationSec);
  const rate = Math.max(0.01, Math.abs(play.playbackRate));
  const startSec = Math.max(0, Math.min(buffer.duration - 0.0005, play.startSec));
  const endSec = Math.max(startSec + 0.001, Math.min(buffer.duration, play.endSec));

  const amp = ctx.createGain();
  amp.gain.setValueAtTime(MIN_GAIN, when);
  const points = ampEnvelopePoints(play);
  for (let i = 1; i < points.length; i++) {
    amp.gain.linearRampToValueAtTime(
      Math.max(MIN_GAIN, points[i].gain * play.gain),
      when + Math.max(points[i].t, 0.0005)
    );
  }

  const panner = ctx.createStereoPanner();
  panner.pan.setValueAtTime(Math.max(-1, Math.min(1, play.pan)), when);

  let filter: BiquadFilterNode | null = null;
  const needsFilter =
    play.filter.enabled || (play.lfo.enabled && play.lfo.target === "filterCutoff");
  if (needsFilter) {
    filter = ctx.createBiquadFilter();
    filter.type = play.filter.enabled ? play.filter.type : "lowpass";
    filter.Q.setValueAtTime(play.filter.enabled ? play.filter.resonance : 0.0001, when);
    filter.frequency.setValueAtTime(
      Math.max(20, Math.min(20000, play.filterCutoffHz)),
      when
    );
    if (play.filter.enabled) {
      for (const point of filterEnvelopePoints(play)) {
        if (point.t <= 0) continue;
        filter.frequency.linearRampToValueAtTime(
          Math.max(20, Math.min(20000, point.hz)),
          when + point.t
        );
      }
    }
    filter.connect(amp);
  }

  const extraSources: AudioScheduledSourceNode[] = [];
  const extraNodes: AudioNode[] = [];
  let source: AudioBufferSourceNode | null = null;
  let lastSource: AudioScheduledSourceNode | null = null;

  const makeSource = (): AudioBufferSourceNode => {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.setValueAtTime(rate, when);
    src.connect(filter ?? amp);
    return src;
  };

  const loopStart = Math.max(startSec, Math.min(endSec - 0.002, play.loopStartSec));
  const loopEnd = Math.max(loopStart + 0.002, Math.min(endSec, play.loopEndSec));
  const loopLen = loopEnd - loopStart;
  const xf = Math.min(play.crossfadeSec, Math.max(0, loopLen - 0.002));
  let granularSources: AudioBufferSourceNode[] | null = null;

  if (play.granular?.enabled) {
    // Real granular stream: one short windowed source per grain, all feeding
    // the shared filter/amp/panner. Source length is scaled by the grain rate
    // so each grain occupies its configured output duration.
    // Granular playback still obeys the zone's key/root/tuning and song
    // varispeed: fold the resolved playback rate into per-grain pitch.
    const keySemitones = 12 * Math.log2(Math.max(0.01, Math.abs(play.playbackRate)));
    const schedule = buildGranularSchedule({
      durationSec,
      regionStartSec: startSec,
      regionEndSec: endSec,
      settings: {
        ...play.granular,
        pitchSemitones: play.granular.pitchSemitones + keySemitones,
      },
      seed: granularSeed(`${play.zoneId}:${play.key}:${when.toFixed(4)}`),
    });
    if (schedule.grains.length === 0) {
      try {
        amp.disconnect();
        filter?.disconnect();
        panner.disconnect();
      } catch {}
      return null;
    }
    const grainBus = ctx.createGain();
    grainBus.gain.setValueAtTime(1, when);
    grainBus.connect(filter ?? amp);
    extraNodes.push(grainBus);
    granularSources = [];

    const needsReversed =
      play.granular.reverse ||
      schedule.grains.some((grain) => grain.reversed);
    const reversedBuffer = needsReversed ? getReversedBuffer(ctx, buffer) : null;

    for (const grain of schedule.grains) {
      const activeBuffer = grain.reversed && reversedBuffer ? reversedBuffer : buffer;
      const maxOffset = Math.max(0, activeBuffer.duration - 0.001);
      const forwardEnd = grain.sourceStartSec + grain.sourceLenSec;
      const rawOffset = grain.reversed
        ? buffer.duration - forwardEnd
        : grain.sourceStartSec;
      const offset = Math.max(0, Math.min(maxOffset, rawOffset));
      const readLen = Math.max(
        0.0005,
        Math.min(grain.sourceLenSec, activeBuffer.duration - offset)
      );
      const outputLen = Math.max(0.0005, readLen / Math.max(0.01, grain.rate));
      const t0 = when + grain.timeSec;
      if (t0 >= when + durationSec - 0.0005) break;

      const src = ctx.createBufferSource();
      src.buffer = activeBuffer;
      src.playbackRate.setValueAtTime(Math.max(0.01, grain.rate), t0);

      const grainGain = ctx.createGain();
      const curve = granularWindowCurve(grain.window, outputLen);
      const scaled = new Float32Array(curve.length);
      for (let i = 0; i < curve.length; i++) scaled[i] = curve[i] * grain.gain;
      // setValueCurveAtTime owns the param over the grain; no other event may
      // overlap it on this per-grain gain node.
      grainGain.gain.setValueCurveAtTime(scaled, t0, outputLen);

      const grainPan = ctx.createStereoPanner();
      grainPan.pan.setValueAtTime(
        Math.max(-1, Math.min(1, grain.pan)),
        t0
      );

      src.connect(grainGain).connect(grainPan).connect(grainBus);
      src.start(t0, offset, readLen);
      src.stop(t0 + outputLen + 0.01);
      extraSources.push(src);
      extraNodes.push(grainGain, grainPan);
      granularSources.push(src);
      if (!source) source = src;
      lastSource = src;
    }
    if (!source) {
      try {
        amp.disconnect();
        filter?.disconnect();
        panner.disconnect();
        grainBus.disconnect();
      } catch {}
      return null;
    }
  }

  if (play.granular?.enabled) {
    // Granular stream already scheduled above.
  } else if (play.loopEnabled && xf > 0.0015) {
    const period = Math.max(0.001, loopLen - xf);
    const attackLen = loopStart - startSec;
    const maxDuration = Math.max(durationSec, options.maxLoopSec ?? 0);
    const soundingLen = Math.max(
      play.naturalSec,
      Math.min(maxDuration, options.maxLoopSec ?? Math.max(30, durationSec))
    );
    const remaining = Math.max(0, soundingLen - attackLen / rate);
    const iterations = 1 + Math.ceil(Math.max(0, remaining - loopLen / rate) / (period / rate));

    if (iterations > CROSSFADE_CHAIN_LIMIT) {
      // Long sustain: one prepared loop period is seamless and cheap.
      const loopBuffer = getCrossfadeLoopBuffer(
        ctx,
        buffer,
        loopStart,
        loopEnd,
        xf,
        play.crossfadeCurve
      );
      if (attackLen > 0.002) {
        const attackSrc = makeSource();
        attackSrc.start(when, startSec, Math.min(attackLen, buffer.duration - startSec));
        extraSources.push(attackSrc);
      }
      const src = ctx.createBufferSource();
      src.buffer = loopBuffer;
      src.playbackRate.setValueAtTime(rate, when);
      src.loop = true;
      src.loopStart = 0;
      src.loopEnd = loopBuffer.duration;
      const loopGain = ctx.createGain();
      loopGain.gain.setValueAtTime(1, when);
      src.connect(loopGain).connect(filter ?? amp);
      const loopStartTime = when + attackLen / rate;
      src.start(loopStartTime);
      src.stop(when + durationSec + 0.05);
      extraSources.push(src);
      extraNodes.push(loopGain);
      source = src;
      lastSource = src;
    } else {
      if (attackLen > 0.002) {
        const attackSrc = makeSource();
        attackSrc.start(when, startSec, Math.min(attackLen, buffer.duration - startSec));
        attackSrc.stop(when + attackLen / rate + 0.01);
        extraSources.push(attackSrc);
        if (!source) source = attackSrc;
      }
      const loopStartTime = when + attackLen / rate;
      const xfSounding = xf / rate;
      const periodSounding = period / rate;
      const count = Math.max(1, Math.min(CROSSFADE_CHAIN_LIMIT, iterations));
      for (let k = 0; k < count; k++) {
        const src = makeSource();
        const gain = ctx.createGain();
        const t0 = loopStartTime + k * periodSounding;
        const playLen = Math.min(loopLen / rate, Math.max(0, soundingLen - attackLen / rate - k * periodSounding));
        if (playLen <= 0.002) break;
        const sourceLen = Math.min(loopLen, Math.max(0.002, playLen * rate));
        const srcStop = t0 + sourceLen / rate;
        gain.gain.setValueAtTime(k === 0 ? 1 : MIN_GAIN, t0);
        if (k > 0) {
          gain.gain.linearRampToValueAtTime(1, t0 + Math.min(xfSounding, sourceLen / rate));
        }
        const fadeStart = Math.max(t0 + (k > 0 ? xfSounding : 0), srcStop - Math.min(xfSounding, sourceLen / rate));
        if (srcStop - fadeStart > 0.0005) {
          gain.gain.setValueAtTime(1, fadeStart);
          gain.gain.linearRampToValueAtTime(MIN_GAIN, srcStop);
        }
        src.connect(gain).connect(filter ?? amp);
        src.start(t0, loopStart, sourceLen);
        src.stop(srcStop + 0.01);
        extraSources.push(src);
        extraNodes.push(gain);
        if (!source) source = src;
        lastSource = src;
      }
    }
  } else if (play.loopEnabled) {
    const src = makeSource();
    src.loop = true;
    src.loopStart = loopStart;
    src.loopEnd = loopEnd;
    src.start(when, startSec);
    src.stop(when + durationSec + 0.05);
    source = src;
    extraSources.push(src);
    lastSource = src;
  } else {
    const src = makeSource();
    const srcLen = Math.min(endSec - startSec, Math.max(0.001, durationSec * rate));
    src.start(when, startSec, srcLen);
    src.stop(when + durationSec + 0.03);
    source = src;
    lastSource = src;
  }

  if (!source) {
    try {
      amp.disconnect();
      filter?.disconnect();
      panner.disconnect();
    } catch {}
    return null;
  }

  amp.connect(panner).connect(dest);
  if (filter) extraNodes.push(filter);

  const lfo = connectLfo(ctx, play, filter, amp, panner, source, when, granularSources ?? undefined);
  if (lfo) {
    extraSources.push(lfo.oscillator);
    extraNodes.push(lfo.gain);
  }

  return {
    source,
    lastSource: lastSource ?? source,
    envGain: amp,
    panner,
    extraSources,
    extraNodes,
    endTime: when + durationSec,
  };
}
