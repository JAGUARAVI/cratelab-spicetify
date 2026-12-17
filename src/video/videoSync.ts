/**
 * Frame-accurate video/transport synchronisation.
 *
 * The transport speaks quarter-note beats; video speaks seconds/frames. This
 * module is the only place that converts between them, so seek, play, scrub and
 * export all agree on the same mapping. All math is pure and testable; the
 * engine drives a real HTMLVideoElement when one is attached.
 */

export const STANDARD_FRAME_RATES = [23.976, 24, 25, 29.97, 30, 47.952, 48, 50, 59.94, 60] as const;

export interface VideoClipInfo {
  name: string;
  fileName: string;
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  sizeBytes?: number;
}

export interface VideoSyncSettings {
  /** Positive: video starts later than the song. Negative: video starts earlier. */
  offsetSec: number;
  fps: number;
  /** Use drop-frame timecode for 29.97/59.94. */
  dropFrame: boolean;
}

export const DEFAULT_VIDEO_SYNC: VideoSyncSettings = {
  offsetSec: 0,
  fps: 30,
  dropFrame: false,
};

export function clampVideoOffset(offsetSec: number, durationSec = Infinity): number {
  const value = Number.isFinite(offsetSec) ? offsetSec : 0;
  const limit = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 24 * 3600;
  return Math.max(-limit, Math.min(limit, value));
}

export function clampFps(fps: number): number {
  const value = Number.isFinite(fps) && fps > 0 ? fps : 30;
  return Math.max(1, Math.min(240, Math.round(value * 1000) / 1000));
}

/** Picks the closest broadcast frame rate, or keeps the measured value. */
export function snapFrameRate(measured: number): number {
  const value = clampFps(measured);
  let best = value;
  let bestDelta = Infinity;
  for (const standard of STANDARD_FRAME_RATES) {
    const delta = Math.abs(value - standard);
    if (delta < bestDelta) {
      bestDelta = delta;
      best = standard;
    }
  }
  return bestDelta <= 0.75 ? best : value;
}

export function isDropFrameRate(fps: number): boolean {
  return Math.abs(fps - 29.97) < 0.02 || Math.abs(fps - 59.94) < 0.02;
}

export function nominalFps(fps: number): number {
  return Math.round(clampFps(fps));
}

// ---------------------------------------------------------------------------
// Timecode
// ---------------------------------------------------------------------------

function pad2(value: number): string {
  return String(Math.max(0, Math.floor(value))).padStart(2, "0");
}

/**
 * Converts an absolute frame index to SMPTE timecode. Drop-frame formats use
 * `;` before frames, matching broadcast conventions.
 */
export function framesToTimecode(frame: number, fps: number, dropFrame = false): string {
  const rate = clampFps(fps);
  const nominal = nominalFps(rate);
  let frames = Math.max(0, Math.floor(frame));
  if (dropFrame && isDropFrameRate(rate)) {
    const dropFrames = nominal > 30 ? 4 : 2;
    const framesPerMinute = nominal * 60 - dropFrames;
    const framesPer10Minutes = nominal * 600 - dropFrames * 9;
    const tenMinuteChunks = Math.floor(frames / framesPer10Minutes);
    const remainder = frames % framesPer10Minutes;
    frames += dropFrames * 9 * tenMinuteChunks;
    if (remainder > dropFrames) {
      frames += dropFrames * Math.floor((remainder - dropFrames) / framesPerMinute);
    }
  }
  const ff = frames % nominal;
  const totalSeconds = Math.floor(frames / nominal);
  const ss = totalSeconds % 60;
  const mm = Math.floor(totalSeconds / 60) % 60;
  const hh = Math.floor(totalSeconds / 3600) % 24;
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}${dropFrame && isDropFrameRate(rate) ? ";" : ":"}${pad2(ff)}`;
}

/** Parses `HH:MM:SS:FF` / `HH:MM:SS;FF` into an absolute frame index. */
export function timecodeToFrames(timecode: string, fps: number, dropFrame = false): number {
  const match = timecode.trim().match(/^(\d{1,2}):(\d{1,2}):(\d{1,2})[:;.](\d{1,3})$/);
  if (!match) throw new Error(`Invalid timecode "${timecode}" (expected HH:MM:SS:FF).`);
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  const ss = Number(match[3]);
  const ff = Number(match[4]);
  const rate = clampFps(fps);
  const nominal = nominalFps(rate);
  const totalMinutes = hh * 60 + mm;
  let frames = ((hh * 60 + mm) * 60 + ss) * nominal + ff;
  if (dropFrame && isDropFrameRate(rate)) {
    const dropFrames = nominal > 30 ? 4 : 2;
    frames -= dropFrames * (totalMinutes - Math.floor(totalMinutes / 10));
  }
  return frames;
}

export function secondsToTimecode(seconds: number, fps: number, dropFrame = false): string {
  return framesToTimecode(Math.floor(seconds * clampFps(fps)), fps, dropFrame);
}

// ---------------------------------------------------------------------------
// Beat <-> video time
// ---------------------------------------------------------------------------

export function beatToSeconds(beat: number, bpm: number): number {
  return (Math.max(0, beat) * 60) / Math.max(1, bpm);
}

export function secondsToBeat(seconds: number, bpm: number): number {
  return (Math.max(0, seconds) * Math.max(1, bpm)) / 60;
}

/** Song beat -> position inside the video file (seconds). */
export function beatToVideoSeconds(
  beat: number,
  options: { bpm: number; offsetSec?: number; startBeat?: number }
): number {
  return beatToSeconds(beat - (options.startBeat || 0), options.bpm) + (options.offsetSec || 0);
}

/** Video position -> song beat. */
export function videoSecondsToBeat(
  seconds: number,
  options: { bpm: number; offsetSec?: number; startBeat?: number }
): number {
  return secondsToBeat(seconds - (options.offsetSec || 0), options.bpm) + (options.startBeat || 0);
}

export function frameAtBeat(
  beat: number,
  options: { bpm: number; offsetSec?: number; fps: number; startBeat?: number }
): number {
  return Math.round(beatToVideoSeconds(beat, options) * clampFps(options.fps));
}

export function beatAtFrame(
  frame: number,
  options: { bpm: number; offsetSec?: number; fps: number; startBeat?: number }
): number {
  return videoSecondsToBeat(frame / clampFps(options.fps), options);
}

export interface VideoSyncAction {
  /** Seek target when a hard correction is needed. */
  seekTo: number | null;
  /** Playback rate to apply (1 = native). */
  rate: number;
  play: boolean;
  pause: boolean;
  /** Drift in frames (positive = video ahead of the transport). */
  driftFrames: number;
}

/**
 * Decides what a video element should do for the current transport state.
 * Seeks on large drift (scrub/seek), trims with a tiny rate change otherwise
 * instead of constantly re-seeking (which would stutter playback).
 */
export function planVideoSync(options: {
  playing: boolean;
  currentTime: number;
  desiredTime: number;
  fps: number;
  /** Hard-seek threshold in frames. */
  seekThresholdFrames?: number;
  /** Rate-correction threshold in frames. */
  rateThresholdFrames?: number;
  maxRateAdjustment?: number;
}): VideoSyncAction {
  const fps = clampFps(options.fps);
  const driftSeconds = options.currentTime - options.desiredTime;
  const driftFrames = driftSeconds * fps;
  const desired = Math.max(0, options.desiredTime);
  const seekThreshold = options.seekThresholdFrames ?? 2;
  const rateThreshold = options.rateThresholdFrames ?? 0.5;
  const maxAdjust = options.maxRateAdjustment ?? 0.04;
  if (!options.playing) {
    const shouldSeek = Math.abs(driftFrames) > 0.5;
    return {
      seekTo: shouldSeek ? desired : null,
      rate: 1,
      play: false,
      pause: true,
      driftFrames,
    };
  }
  if (Math.abs(driftFrames) > seekThreshold) {
    return { seekTo: desired, rate: 1, play: true, pause: false, driftFrames };
  }
  if (Math.abs(driftFrames) > rateThreshold) {
    const adjustment = Math.max(-maxAdjust, Math.min(maxAdjust, -driftSeconds * 0.35));
    return { seekTo: null, rate: 1 + adjustment, play: true, pause: false, driftFrames };
  }
  return { seekTo: null, rate: 1, play: true, pause: false, driftFrames };
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export interface VideoElementLike {
  currentTime: number;
  paused: boolean;
  playbackRate: number;
  duration: number;
  play: () => Promise<void> | void;
  pause: () => void;
}

export interface VideoSyncEngineOptions {
  fps?: number;
  offsetSec?: number;
  bpm?: number;
  element?: VideoElementLike | null;
  onError?: (message: string) => void;
}

/**
 * Keeps an attached video element locked to the transport. `updateTransport`
 * receives the live playhead (~30 Hz); `tick` runs on rAF and corrects drift.
 */
export class VideoSyncEngine {
  private element: VideoElementLike | null = null;
  private fps: number;
  private offsetSec: number;
  private bpm: number;
  private playing = false;
  private lastBeat = 0;
  private lastBeatAt = 0;
  private lastSeekAt = 0;
  private wantPlaying = false;
  private rafId: number | null = null;
  private disposed = false;
  private onError?: (message: string) => void;
  /** Diagnostics for the UI/tests. */
  lastDriftFrames = 0;
  lastTimecode = framesToTimecode(0, 30);
  seekCount = 0;

  constructor(options: VideoSyncEngineOptions = {}) {
    this.fps = clampFps(options.fps ?? 30);
    this.offsetSec = clampVideoOffset(options.offsetSec ?? 0);
    this.bpm = Math.max(1, options.bpm ?? 120);
    this.element = options.element ?? null;
    this.onError = options.onError;
  }

  attach(element: VideoElementLike | null): void {
    this.element = element;
    this.wantPlaying = false;
    if (element) this.sync(true, Date.now());
  }

  setBpm(bpm: number): void {
    this.bpm = Math.max(1, bpm);
  }

  setFps(fps: number): void {
    this.fps = clampFps(fps);
  }

  setOffset(offsetSec: number): void {
    this.offsetSec = clampVideoOffset(offsetSec);
    this.sync(true, Date.now());
  }

  get settings(): VideoSyncSettings {
    return { offsetSec: this.offsetSec, fps: this.fps, dropFrame: isDropFrameRate(this.fps) };
  }

  get current(): { beat: number; time: number; frame: number; timecode: string } {
    const time = this.element?.currentTime ?? 0;
    const beat = videoSecondsToBeat(time, { bpm: this.bpm, offsetSec: this.offsetSec });
    const frame = Math.round(time * this.fps);
    return {
      beat,
      time,
      frame,
      timecode: framesToTimecode(frame, this.fps, isDropFrameRate(this.fps)),
    };
  }

  /** Live transport update from the playhead store. */
  updateTransport(beat: number, playing: boolean, nowMs = Date.now()): void {
    this.lastBeat = Math.max(0, beat);
    this.lastBeatAt = nowMs;
    this.playing = playing;
    this.wantPlaying = playing;
    this.sync(playing, nowMs);
  }

  private desiredTime(nowMs = Date.now()): number {
    const elapsed = this.playing ? Math.max(0, nowMs - this.lastBeatAt) / 1000 : 0;
    return Math.max(
      0,
      beatToSeconds(this.lastBeat, this.bpm) + elapsed + this.offsetSec
    );
  }

  private sync(forceSeek: boolean, nowMs: number): void {
    const el = this.element;
    if (!el || this.disposed) return;
    const desired = this.desiredTime(nowMs);
    if (forceSeek || !this.playing) {
      if (!Number.isFinite(el.duration) || desired <= el.duration + 0.05) {
        if (Math.abs(el.currentTime - desired) > 0.002) {
          try {
            el.currentTime = desired;
            this.seekCount++;
            this.lastSeekAt = nowMs;
          } catch (err) {
            this.onError?.(`Video seek failed: ${String((err as Error)?.message || err)}`);
          }
        }
      }
      if (!this.playing) {
        if (!el.paused) {
          try {
            el.pause();
          } catch {}
        }
        return;
      }
      // Force-seek during playback still needs to (re)start the element.
      this.startPlayback(el);
      if (Math.abs(el.playbackRate - 1) > 0.001) {
        try {
          el.playbackRate = 1;
        } catch {}
      }
      return;
    }
    // Playing: only seek if the element is far off, otherwise trim via rAF.
    const plan = planVideoSync({
      playing: true,
      currentTime: el.currentTime,
      desiredTime: desired,
      fps: this.fps,
    });
    this.lastDriftFrames = plan.driftFrames;
    if (plan.seekTo !== null && nowMs - this.lastSeekAt > 220) {
      try {
        el.currentTime = plan.seekTo;
        this.seekCount++;
        this.lastSeekAt = nowMs;
      } catch (err) {
        this.onError?.(`Video seek failed: ${String((err as Error)?.message || err)}`);
      }
    }
    if (this.wantPlaying && el.paused) {
      this.startPlayback(el);
    }
    if (Math.abs(el.playbackRate - plan.rate) > 0.001) {
      try {
        el.playbackRate = plan.rate;
      } catch {}
    }
  }

  private startPlayback(el: VideoElementLike): void {
    try {
      const result = el.play();
      if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch((err) =>
          this.onError?.(`Video playback blocked: ${String((err as Error)?.message || err)}`)
        );
      }
    } catch (err) {
      this.onError?.(`Video playback blocked: ${String((err as Error)?.message || err)}`);
    }
  }

  /** Manual tick (tests call this; the UI runs it from rAF). */
  tick(nowMs = Date.now()): void {
    const el = this.element;
    if (!el || this.disposed) return;
    if (!this.playing) {
      if (!el.paused) {
        try {
          el.pause();
        } catch {}
      }
      this.lastTimecode = framesToTimecode(Math.round(el.currentTime * this.fps), this.fps);
      return;
    }
    const desired = this.desiredTime(nowMs);
    const plan = planVideoSync({
      playing: true,
      currentTime: el.currentTime,
      desiredTime: desired,
      fps: this.fps,
    });
    this.lastDriftFrames = plan.driftFrames;
    if (plan.seekTo !== null && nowMs - this.lastSeekAt > 220) {
      try {
        el.currentTime = plan.seekTo;
        this.seekCount++;
        this.lastSeekAt = nowMs;
      } catch {}
    }
    if (Math.abs(el.playbackRate - plan.rate) > 0.001) {
      try {
        el.playbackRate = plan.rate;
      } catch {}
    }
    this.lastTimecode = framesToTimecode(Math.round(el.currentTime * this.fps), this.fps);
  }

  start(): void {
    if (this.disposed || this.rafId !== null) return;
    if (typeof requestAnimationFrame !== "function") return;
    const loop = () => {
      this.tick(Date.now());
      if (!this.disposed) this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
  }

  destroy(): void {
    this.disposed = true;
    this.stop();
    this.element = null;
  }
}

// ---------------------------------------------------------------------------
// Browser probes
// ---------------------------------------------------------------------------

/**
 * Measures a playing video's frame rate with requestVideoFrameCallback. The
 * caller must have started playback (user gesture); returns null when the API
 * is unavailable so the UI can ask for a manual rate instead of guessing.
 */
export async function measureVideoFrameRate(
  video: HTMLVideoElement,
  options: { sampleMs?: number; signal?: AbortSignal } = {}
): Promise<number | null> {
  const anyVideo = video as HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: (now: number, metadata: { mediaTime: number }) => void) => number;
    cancelVideoFrameCallback?: (handle: number) => void;
  };
  if (typeof anyVideo.requestVideoFrameCallback !== "function") return null;
  const sampleMs = Math.max(300, Math.min(4000, options.sampleMs ?? 1200));
  const deltas: number[] = [];
  let lastMediaTime: number | null = null;
  return new Promise((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      options.signal?.removeEventListener("abort", finish);
      if (deltas.length < 4) {
        resolve(null);
        return;
      }
      const sorted = [...deltas].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      resolve(median > 0 ? snapFrameRate(1 / median) : null);
    };
    const onFrame = (_now: number, metadata: { mediaTime: number }) => {
      if (done) return;
      if (lastMediaTime !== null && metadata.mediaTime > lastMediaTime) {
        deltas.push(metadata.mediaTime - lastMediaTime);
      }
      lastMediaTime = metadata.mediaTime;
      if (typeof anyVideo.requestVideoFrameCallback === "function") {
        anyVideo.requestVideoFrameCallback(onFrame);
      }
    };
    options.signal?.addEventListener("abort", finish);
    timer = setTimeout(finish, sampleMs);
    anyVideo.requestVideoFrameCallback(onFrame);
  });
}

export interface ProbedVideo {
  durationSec: number;
  width: number;
  height: number;
  url: string;
}

/**
 * Starts a muted, hidden playback of a local video URL and measures its real
 * frame cadence. Returns null when rVFC is unavailable or playback is blocked;
 * the UI then keeps the user-selected/default rate instead of guessing.
 */
export async function detectVideoFrameRate(url: string): Promise<number | null> {
  if (typeof document === "undefined") return null;
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Video metadata timeout")), 8000);
      video.onloadeddata = () => {
        clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        clearTimeout(timer);
        reject(new Error("Video decode error"));
      };
    });
    await video.play();
    const measured = await measureVideoFrameRate(video, { sampleMs: 1000 });
    video.pause();
    return measured ? snapFrameRate(measured) : null;
  } catch {
    return null;
  } finally {
    try {
      video.pause();
      video.removeAttribute("src");
      video.load();
    } catch {}
  }
}

/**
 * Loads a local video file into a hidden element to read duration/dimensions.
 * Returns an object URL the caller owns (revoke it when replacing the clip).
 */
export function probeVideoFile(file: File, timeoutMs = 12000): Promise<ProbedVideo> {
  return new Promise((resolve, reject) => {
    if (typeof document === "undefined") {
      reject(new Error("Video probing needs a browser document."));
      return;
    }
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    let settled = false;
    const finish = (error?: string) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.removeAttribute("src");
      video.load();
      if (error) {
        URL.revokeObjectURL(url);
        reject(new Error(error));
        return;
      }
      resolve({
        durationSec: Number.isFinite(video.duration) ? video.duration : 0,
        width: video.videoWidth,
        height: video.videoHeight,
        url,
      });
    };
    const timer = window.setTimeout(() => finish("Timed out reading the video metadata."), timeoutMs);
    video.onloadedmetadata = () => finish();
    video.onerror = () => finish(`Could not decode "${file.name}" (unsupported codec or corrupt file).`);
    video.src = url;
  });
}
