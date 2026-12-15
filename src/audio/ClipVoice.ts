/**
 * One clip voice, shared by live playback and offline bounce.
 *
 * Both `AudioContext` and `OfflineAudioContext` are `BaseAudioContext`s, so the
 * exact same node graph + envelope automation renders a clip in either path.
 * That is what makes "two sampler tracks, two samples" sound identical live and
 * in the exported WAV.
 */

import type { ResolvedClipPlay } from "../samples/clipScheduler";
import { clipGainPoints } from "../samples/clipScheduler";

export interface ClipVoiceHandle {
  source: AudioBufferSourceNode;
  env: GainNode;
  /** Context time where the clip's envelope reaches silence. */
  endTime: number;
}

const MIN_GAIN = 0.0001;

/**
 * Schedules one clip voice into `dest` starting at context time `when`.
 * `buffer` must already be the reverse copy when `play.reverse` is true.
 */
export function triggerClipVoice(
  ctx: BaseAudioContext,
  buffer: AudioBuffer,
  play: ResolvedClipPlay,
  dest: AudioNode,
  when: number
): ClipVoiceHandle | null {
  if (!buffer || buffer.duration <= 0) return null;
  const readOffset = Math.max(0, Math.min(buffer.duration - 0.0005, play.readOffsetSec));
  if (!Number.isFinite(readOffset)) return null;

  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.setValueAtTime(Math.max(0.01, play.playbackRate), when);

  if (play.loop) {
    const loopStart = Math.max(0, Math.min(buffer.duration - 0.01, play.loopStartSec));
    const loopEnd = Math.max(
      loopStart + 0.005,
      Math.min(buffer.duration, Math.max(play.loopEndSec, loopStart + 0.005))
    );
    if (loopEnd - loopStart >= 0.005) {
      src.loop = true;
      src.loopStart = loopStart;
      src.loopEnd = loopEnd;
    }
  }

  const env = ctx.createGain();
  const points = clipGainPoints(play);
  // setValueAtTime anchors the curve; every later point is a linear ramp so a
  // clip fade can never spike above its configured gain.
  env.gain.setValueAtTime(Math.max(MIN_GAIN, points[0].gain), when + points[0].timeSec);
  for (let i = 1; i < points.length; i++) {
    env.gain.linearRampToValueAtTime(
      Math.max(MIN_GAIN, points[i].gain),
      when + points[i].timeSec
    );
  }

  src.connect(env).connect(dest);
  src.start(when, readOffset);
  src.stop(when + play.durationSec + 0.02);

  return { source: src, env, endTime: when + play.durationSec };
}

/** Clips with a nonzero (or NaN) offset would otherwise start silently. */
export function clipHasAudibleContent(play: ResolvedClipPlay | null): play is ResolvedClipPlay {
  return Boolean(play && play.durationSec > 0.001 && play.gain > 0.0002);
}
