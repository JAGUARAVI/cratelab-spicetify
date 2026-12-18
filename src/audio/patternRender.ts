/**
 * Offline pattern rendering helper.
 *
 * Schedules pattern hits into any BaseAudioContext destination (OfflineAudioContext
 * for bounces/stems, or a unit-test graph). Live playback uses the same hit math
 * from `patterns/schedule` but routes through the shared AudioEngine voices.
 */

import {
  DawTrack,
  DrumLaneId,
  Slice,
  TimeSignature,
} from "../types";
import { getSliceBuffer, getReversedBuffer } from "./bufferUtils";
import { DRUM_LANES, triggerDrumVoice, triggerSynthVoice } from "./DrumSynth";
import { pitchModFromStep } from "./ProSynthEngine";
import { TrackParamValues } from "../automation/automation";
import {
  PatternPlaySource,
  hitGain,
  hitTranspose,
  hitVelocity,
  patternHitsInRange,
} from "../patterns/schedule";
import { isSwungStep } from "../arrangement/meter";
import {
  TempoSchedule,
  scheduleSecondsBetween,
  swingOffsetSeconds,
} from "../arrangement/tempoScheduling";

export interface PatternRenderOptions {
  /** Tempo schedule for the whole arrangement (variable BPM aware). */
  schedule: TempoSchedule;
  playbackSpeed: number;
  swing: number;
  timeSignature: TimeSignature;
  /** Project-level slices used when the track has no private chop bank. */
  slices: Slice[];
  trackBuffer: AudioBuffer | null;
  resolveAsset: (assetId: string) => AudioBuffer | null;
  paramsAtBeat: (beat: number) => TrackParamValues;
  mutedBars: Set<number>;
  perBar: number;
  /** Destination gain node for this track (already routed/fader-controlled). */
  destination: AudioNode;
  /** Optional multi-out lane tap: returns the lane's matrix input when routed. */
  laneDestination?: (lane: DrumLaneId) => AudioNode | null;
  /** Voice key prefix so repeat renders cannot collide. */
  voicePrefix: string;
}

/** Schedules one pattern source range. Returns the number of hits scheduled. */
export function schedulePatternSourcesOffline(
  ctx: BaseAudioContext,
  track: DawTrack,
  sources: PatternPlaySource[],
  fromBeat: number,
  toBeat: number,
  opts: PatternRenderOptions
): number {
  let scheduled = 0;
  for (const source of sources) {
    for (const { hit, atBeat } of patternHitsInRange(source, fromBeat, toBeat)) {
      if (opts.mutedBars.has(Math.floor(atBeat / Math.max(1, opts.perBar)))) continue;
      const params = opts.paramsAtBeat(atBeat);
      // Multi-out drum lanes bypass the instrument fader, so a zeroed fader
      // must not silence a lane that has its own matrix destination.
      if (hit.kind !== "drums" && params.volume <= 0.005) continue;
      const t = scheduleSecondsBetween(opts.schedule, fromBeat, atBeat);
      if (hit.kind === "slice" && track.type === "sampler") {
        scheduled += scheduleSliceHit(ctx, track, source, hit.event, atBeat, t, fromBeat, opts);
      } else if (hit.kind === "drums" && track.type === "drums") {
        const swingOffset = isSwungStep(atBeat, opts.timeSignature)
          ? swingOffsetSeconds(opts.schedule, atBeat, opts.swing)
          : 0;
        const when = t + swingOffset;
        const velocity = Math.max(
          0,
          Math.min(2, 0.9 * source.gain * source.velocityScale)
        );
        for (const lane of hit.lanes as DrumLaneId[]) {
          const laneDest = opts.laneDestination?.(lane) ?? null;
          if (!laneDest && params.volume <= 0.005) continue;
          triggerDrumVoice(ctx, laneDest ?? opts.destination, lane, when, velocity);
        }
        scheduled++;
      } else if (hit.kind === "synth" && track.type === "synth") {
        const swingOffset = isSwungStep(atBeat, opts.timeSignature)
          ? swingOffsetSeconds(opts.schedule, atBeat, opts.swing)
          : 0;
        const when = t + swingOffset;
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
            scheduleSecondsBetween(opts.schedule, atBeat, atBeat + lengthBeats)
          );
          const midi = Math.max(
            0,
            Math.min(127, Math.round(note.midi + hitTranspose(source)))
          );
          triggerSynthVoice(
            ctx,
            opts.destination,
            midi,
            voice,
            durSec,
            when,
            hitVelocity(source, note.velocity),
            modPatch,
            `${opts.voicePrefix}:${track.id}`,
            pitchModFromStep(note)
          );
        }
        scheduled++;
      }
    }
  }
  return scheduled;
}

function scheduleSliceHit(
  ctx: BaseAudioContext,
  track: DawTrack,
  source: PatternPlaySource,
  event: NonNullable<PatternPlaySource["pattern"]["content"]["events"]>[number],
  atBeat: number,
  startTime: number,
  fromBeat: number,
  opts: PatternRenderOptions
): number {
  if (!opts.trackBuffer) return 0;
  const trackSlices = Array.isArray(track.slices) ? track.slices : opts.slices;
  const slice = trackSlices[event.sliceIndex];
  if (!slice) return 0;
  const gain = hitGain(source, event.gain);
  const velocity = hitVelocity(source, event.velocity);
  if (gain <= 0.001 || velocity <= 0.001) return 0;

  const trackSr = opts.trackBuffer.sampleRate;
  const startSample = Math.floor(slice.start * trackSr);
  const endSample = Math.min(opts.trackBuffer.length, Math.floor(slice.end * trackSr));
  const sliceBuf = getSliceBuffer(
    ctx,
    opts.trackBuffer,
    startSample,
    endSample,
    slice.reverse
  );

  const srcNode = ctx.createBufferSource();
  srcNode.buffer = sliceBuf;
  const transpose = hitTranspose(source, event.chromaticOffset + slice.detuneCents / 100);
  const rate = Math.pow(2, (slice.pitchSemitones + transpose) / 12) * (opts.playbackSpeed || 1);
  srcNode.playbackRate.value = rate;

  const peak = slice.gain * velocity * gain;
  const intrinsicSec = Math.max(0.02, (slice.end - slice.start) / rate);
  const gateSec =
    event.durationBeats > 0
      ? scheduleSecondsBetween(opts.schedule, atBeat, atBeat + event.durationBeats)
      : Infinity;
  if (slice.triggerMode === "loop") srcNode.loop = true;
  const naturalSec =
    slice.triggerMode === "loop"
      ? Number.isFinite(gateSec)
        ? Math.max(intrinsicSec, gateSec)
        : intrinsicSec
      : Math.min(intrinsicSec, gateSec);
  const playSec = Math.max(0.02, naturalSec);
  const fadeInSec = Math.max(
    0,
    scheduleSecondsBetween(opts.schedule, atBeat, atBeat + (event.fadeInBeats ?? 0))
  );
  const fadeOutSec = Math.max(
    0,
    scheduleSecondsBetween(opts.schedule, atBeat, atBeat + (event.fadeOutBeats ?? 0))
  );
  const releaseSec = Math.max(fadeOutSec, Math.min(0.12, slice.release));
  const atk = Math.max(0.002, Math.min(Math.max(slice.attack, Math.min(fadeInSec, playSec * 0.95)), playSec * 0.95));
  const fadeStart = startTime + Math.max(atk, playSec - releaseSec);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, startTime);
  env.gain.linearRampToValueAtTime(peak, startTime + atk);
  env.gain.setValueAtTime(peak * slice.sustain, fadeStart);
  env.gain.linearRampToValueAtTime(0.0001, startTime + playSec);

  const pan = ctx.createStereoPanner();
  pan.pan.value = Math.max(-1, Math.min(1, slice.pan));
  srcNode.connect(env).connect(pan).connect(opts.destination);
  srcNode.start(startTime);
  srcNode.stop(startTime + playSec + 0.02);
  void atBeat;
  void fromBeat;
  return 1;
}

/** Shared helper for the offline drum/synth voice enumeration. */
export function drumLaneList(): DrumLaneId[] {
  return DRUM_LANES.map((lane) => lane.id);
}
