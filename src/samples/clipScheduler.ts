/**
 * Pure clip scheduling math — shared by live playback and offline bounce.
 *
 * Keeping this module free of Web Audio + React is deliberate: both render
 * paths (DawTransport live lookahead and bounceArrangementToWav) call the same
 * functions, so "live sounds like the bounce" is enforced by construction
 * rather than by duplicating envelope code. It is also what the Node test
 * harness exercises without an audio runtime.
 */

import { clamp, ClipFadeCurve, MIN_CLIP_BEATS, SampleClip, secondsPerBeat } from "./clipModel";
import type { TempoMap } from "../types";
import { secondsAtBeat } from "../arrangement/tempoMap";

export interface ClipTimingOptions {
  bpm: number;
  /** Optional variable-BPM map; timing derives from it when provided. */
  tempoMap?: TempoMap;
  /** Arrangement length in beats (required for tempo-map conversion). */
  totalBeats?: number;
  /** Song varispeed (0.5..1.5). */
  playbackSpeed?: number;
  /** Decoded asset length, seconds. */
  assetDurationSec: number;
  /** Start mid-clip (seek / resume). Defaults to the clip's startBeat. */
  atBeat?: number;
}

export interface ResolvedClipPlay {
  /** Offset to pass to `AudioBufferSourceNode.start(when, offset)`. */
  readOffsetSec: number;
  /** Source material consumed, seconds (before playbackRate). */
  sourceSpanSec: number;
  /** Sounding timeline length, seconds, after trim/clamp. */
  durationSec: number;
  playbackRate: number;
  gain: number;
  fadeInSec: number;
  fadeOutSec: number;
  loop: boolean;
  loopStartSec: number;
  loopEndSec: number;
  reverse: boolean;
  /** How much of the timeline clip was skipped (seek into the clip), seconds. */
  skippedSec: number;
  /** Fade/crossfade shape applied by the shared gain envelope. */
  fadeCurve: ClipFadeCurve;
  /** Drawn gain envelope, normalized 0..1 over the clip duration. */
  envelope: ClipEnvelopePosition[];
}

export interface ClipEnvelopePosition {
  position: number;
  gain: number;
}

export interface GainPoint {
  timeSec: number;
  gain: number;
}

/**
 * Clip playback offsets/rate/length for one performance of a clip.
 * Returns null when the clip would be silent (zero length, offset past EOF).
 */
export function resolveClipPlay(
  clip: SampleClip,
  opts: ClipTimingOptions
): ResolvedClipPlay | null {
  const assetDur = Number(opts.assetDurationSec);
  if (!Number.isFinite(assetDur) || assetDur <= 0) return null;

  const spb = secondsPerBeat(opts.bpm);
  const speed = clamp(opts.playbackSpeed ?? 1, 0.25, 4);
  const semis = clamp(clip.pitchSemitones ?? 0, -48, 48);
  const playbackRate = Math.pow(2, semis / 12) * speed;

  const totalBeats = Number.isFinite(opts.totalBeats)
    ? Math.max(1, opts.totalBeats as number)
    : Number.POSITIVE_INFINITY;
  // Clip bounds are musical (beats). With a tempo map the region's real
  // seconds come from the map; the audio's playbackRate is never changed, so
  // samples are gated by their beat region rather than time-stretched.
  const spanSeconds = (fromBeat: number, toBeat: number): number => {
    if (!opts.tempoMap || !Number.isFinite(totalBeats)) {
      return Math.max(0, toBeat - fromBeat) * spb;
    }
    const from = secondsAtBeat(opts.tempoMap, fromBeat, totalBeats, opts.bpm);
    const to = secondsAtBeat(opts.tempoMap, toBeat, totalBeats, opts.bpm);
    return Math.max(0, to - from);
  };

  const startBeat = Math.max(0, clip.startBeat);
  const endBeat = Math.max(startBeat + MIN_CLIP_BEATS, clip.endBeat);
  const timelineDur = spanSeconds(startBeat, endBeat);
  const atBeat = clamp(opts.atBeat ?? startBeat, startBeat, endBeat);
  const skippedSec = spanSeconds(startBeat, atBeat);
  const remainingSec = timelineDur - skippedSec;
  if (remainingSec <= 0.001) return null;

  // Source position after the clip's own trim offset plus any seek skip.
  const sourceOffset = Math.max(0, clip.offsetSec || 0) + skippedSec * playbackRate;
  if (sourceOffset >= assetDur) return null;

  const loop = Boolean(clip.loop);
  const reverse = Boolean(clip.reverse);
  let sourceSpan = remainingSec * playbackRate;
  let durationSec = remainingSec;

  if (!loop) {
    const available = assetDur - sourceOffset;
    if (available <= 0.001) return null;
    if (sourceSpan > available) {
      sourceSpan = available;
      durationSec = sourceSpan / playbackRate;
    }
  }

  if (durationSec <= 0.001) return null;

  const fadeInSec = clamp(clip.fadeInSec || 0, 0, durationSec);
  const fadeOutSec = clamp(clip.fadeOutSec || 0, 0, Math.max(0, durationSec - fadeInSec));

  // Reversed playback reads a mirrored region: original [offset, offset+span]
  // maps to reversed-buffer [dur-offset-span, dur-offset].
  const readOffsetSec = reverse
    ? Math.max(0, assetDur - sourceOffset - sourceSpan)
    : sourceOffset;

  const loopStartSec = readOffsetSec;
  const loopEndSec = Math.min(assetDur, readOffsetSec + sourceSpan);

  const clipBeats = Math.max(MIN_CLIP_BEATS, endBeat - startBeat);
  const envelope: ClipEnvelopePosition[] = (clip.envelope || [])
    .map((point) => ({
      position: clamp(point.beat / clipBeats, 0, 1),
      gain: clamp(point.gain, 0, 2),
    }))
    .sort((a, b) => a.position - b.position);
  const fadeCurve: ClipFadeCurve =
    clip.fadeCurve === "equalPower" || clip.fadeCurve === "sCurve" ? clip.fadeCurve : "linear";

  return {
    readOffsetSec,
    sourceSpanSec: sourceSpan,
    durationSec,
    playbackRate,
    gain: clamp(clip.gain ?? 1, 0, 2) * clamp(clip.regionGain ?? 1, 0, 2),
    fadeInSec,
    fadeOutSec,
    loop,
    loopStartSec,
    loopEndSec,
    reverse,
    skippedSec,
    fadeCurve,
    envelope,
  };
}

/**
 * Fade shape evaluated at `x` (0..1). `equalPower` is sin(pi/2 * x); using it
 * for a fade-in and its mirror for a fade-out keeps `in² + out² = 1` through a
 * crossfade, so overlapping clips do not dip in the middle.
 */
export function fadeCurveValue(x: number, curve: ClipFadeCurve = "linear"): number {
  const t = clamp(x, 0, 1);
  if (curve === "equalPower") return Math.sin((t * Math.PI) / 2);
  if (curve === "sCurve") return t * t * (3 - 2 * t);
  return t;
}

function envelopeGainAt(position: number, envelope: ClipEnvelopePosition[]): number {
  if (envelope.length === 0) return 1;
  const p = clamp(position, 0, 1);
  if (p <= envelope[0].position) return envelope[0].gain;
  for (let i = 0; i + 1 < envelope.length; i++) {
    const a = envelope[i];
    const b = envelope[i + 1];
    if (p <= b.position) {
      const span = b.position - a.position;
      if (span <= 1e-9) return b.gain;
      const f = (p - a.position) / span;
      return a.gain + (b.gain - a.gain) * f;
    }
  }
  return envelope[envelope.length - 1].gain;
}

/**
 * Piecewise-linear gain automation for a clip. Both the live/offline Web Audio
 * voices and the Node render harness apply exactly these points.
 *
 * The envelope is the product of the fade in, the fade out and the drawn clip
 * envelope. Curve fades are sampled at 8 subdivisions because Web Audio gain
 * ramps are linear; a linear fade therefore still produces just its endpoints
 * while equal-power crossfades produce a smooth sin/cos pair.
 *
 * A 1.5 ms de-click attack and a 4 ms release are enforced even with zero
 * configured fades so butt-joined clips never click.
 */
export function clipGainPoints(play: ResolvedClipPlay): GainPoint[] {
  const dur = Math.max(0.002, play.durationSec);
  const peak = clamp(play.gain, 0, 2);
  const minGain = 0.0001;
  const curve: ClipFadeCurve = play.fadeCurve || "linear";
  const envelope = play.envelope || [];

  const attack = Math.max(0.0015, Math.min(play.fadeInSec, dur * 0.5));
  const release = Math.max(0.004, Math.min(play.fadeOutSec, Math.max(0, dur - attack)));
  const releaseStart = Math.max(attack, dur - release);

  if (peak <= 0.0002) {
    return [
      { timeSec: 0, gain: minGain },
      { timeSec: dur, gain: minGain },
    ];
  }

  const positions = new Set<number>([0, attack, releaseStart, dur]);
  // Curve fades need intermediate points; linear ramps do not.
  const steps = curve === "linear" ? 1 : 8;
  for (let i = 1; i <= steps; i++) {
    positions.add((attack * i) / steps);
    positions.add(releaseStart + (release * i) / steps);
  }
  for (const point of envelope) positions.add(point.position * dur);
  // The envelope is piecewise-linear; sample its breakpoints exactly.
  for (const point of envelope) positions.add(point.position * dur);

  const times = Array.from(positions)
    .filter((time) => time >= 0 && time <= dur + 1e-9)
    .sort((a, b) => a - b);
  const points: GainPoint[] = [];
  for (const time of times) {
    const progress = dur > 0 ? clamp(time / dur, 0, 1) : 0;
    const fadeIn = time <= 0 ? 0 : fadeCurveValue(time / attack, curve);
    const fadeOut =
      time >= dur ? 0 : fadeCurveValue((dur - time) / Math.max(1e-9, release), curve);
    const env = envelopeGainAt(progress, envelope);
    const gain = Math.max(minGain, Math.min(2, peak) * fadeIn * fadeOut * env);
    // Keep times strictly increasing (duplicate boundaries collapse to the last
    // evaluated value so no zero-length ramp is scheduled).
    if (points.length > 0 && Math.abs(points[points.length - 1].timeSec - time) < 1e-7) {
      points[points.length - 1] = { timeSec: time, gain };
    } else {
      points.push({ timeSec: time, gain });
    }
  }
  if (points.length === 0) points.push({ timeSec: 0, gain: minGain });
  return points;
}

/**
 * Elapsed-beat distance from a scheduling-window start to an event/clip,
 * accounting for the loop brace wrapping inside the window. This is the
 * sample-accurate scheduler core (the old inline sampler-event math).
 *
 * Returns null when the event does not fall inside (winStart, winStart+winLen].
 */
export function eventDeltaBeats(
  beat: number,
  segStartBeat: number,
  segEndBeat: number,
  winLenBeats: number,
  loopStart: number,
  loopEnd: number
): number | null {
  const wrapped = segEndBeat < segStartBeat;
  let delta: number;
  if (!wrapped) {
    delta = beat - segStartBeat;
  } else if (beat > segStartBeat) {
    delta = beat - segStartBeat;
  } else {
    delta = loopEnd - segStartBeat + (beat - loopStart);
  }
  if (!(delta > 0 && delta <= winLenBeats)) return null;
  return delta;
}

/** Clips whose start lands inside the scheduler window (loop-wrap aware). */
export function clipsStartingInWindow(
  clips: readonly SampleClip[],
  segStartBeat: number,
  segEndBeat: number,
  winLenBeats: number,
  loopStart: number,
  loopEnd: number
): Array<{ clip: SampleClip; deltaBeats: number }> {
  const out: Array<{ clip: SampleClip; deltaBeats: number }> = [];
  for (const clip of clips) {
    const delta = eventDeltaBeats(
      clip.startBeat,
      segStartBeat,
      segEndBeat,
      winLenBeats,
      loopStart,
      loopEnd
    );
    if (delta !== null) out.push({ clip, deltaBeats: delta });
  }
  out.sort((a, b) => a.deltaBeats - b.deltaBeats);
  return out;
}

/** Clips already sounding at `beat` (used when starting/scrubbing mid-clip). */
export function clipsInFlightAt(
  clips: readonly SampleClip[],
  beat: number
): SampleClip[] {
  return clips.filter((c) => c.startBeat < beat - 0.0001 && c.endBeat > beat + 0.0001);
}

/** Beat position where a clip's audible tail ends (after rate clamp). */
export function clipAudibleEndBeat(
  clip: SampleClip,
  play: ResolvedClipPlay,
  bpm: number,
  atBeat: number
): number {
  const spb = secondsPerBeat(bpm);
  const start = atBeat;
  return start + play.durationSec / spb;
}

/** Snap a beat to a grid (used by drop/drag UI and MCP clip creation). */
export function snapBeat(beat: number, gridBeats: number): number {
  if (!Number.isFinite(beat)) return 0;
  if (!(gridBeats > 0)) return Math.max(0, beat);
  return Math.max(0, Math.round(beat / gridBeats) * gridBeats);
}

/** Natural timeline length of an asset at a tempo, in beats. */
export function beatsForAsset(durationSec: number, bpm: number, playbackSpeed = 1): number {
  const spb = secondsPerBeat(bpm);
  const secs = Math.max(0.01, durationSec) / clamp(playbackSpeed, 0.25, 4);
  return Math.max(MIN_CLIP_BEATS, secs / spb);
}
