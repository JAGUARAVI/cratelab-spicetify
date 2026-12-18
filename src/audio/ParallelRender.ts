/**
 * Parallel offline-render primitives.
 *
 * CrateLab runs inside Spotify's Chromium (CEF). Web Audio's
 * `OfflineAudioContext` is not exposed to Web Workers, so the DSP cannot be
 * moved into worker threads. It *is* legal to run several offline contexts at
 * once, and Chromium renders each context on its own native audio render
 * thread — that is the real parallelism this module schedules. Chunk graph
 * construction still happens on the main thread, but it is a small fraction of
 * a bounce next to the native DSP pass.
 *
 * The module is deliberately free of AudioContext / DOM work at import time so
 * scheduling, chunk planning and stitching can be unit-tested in plain Node.
 */

import type { RenderRange } from "./RenderCache";
import type { TempoMap } from "../types";
import { secondsAtBeat, tempoMapRange } from "../arrangement/tempoMap";

const BEAT_PRECISION = 1_000_000;
const BEAT_EPSILON = 1e-6;
const MAX_CONCURRENCY = 32;
const DEFAULT_MAX_CONCURRENCY = 4;
/** Longest default chunk for a single parallel full-mix pass. */
export const DEFAULT_PARALLEL_SECTION_SECONDS = 45;
/** Never parallelise a master pass above this length on memory-constrained hosts. */
export const DEFAULT_PARALLEL_MAX_SECONDS = 360;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundBeat(value: number): number {
  const rounded = Math.round(value * BEAT_PRECISION) / BEAT_PRECISION;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function clampBpm(value: unknown): number {
  return isFiniteNumber(value) ? clamp(value, 40, 240) : 120;
}

function normalizeBeatRange(range: RenderRange | undefined | null): RenderRange | null {
  if (!range) return null;
  const start = roundBeat(isFiniteNumber(range.startBeat) ? Math.max(0, range.startBeat) : 0);
  const end = roundBeat(isFiniteNumber(range.endBeat) ? range.endBeat : start);
  if (!(end > start + BEAT_EPSILON)) return null;
  return { startBeat: start, endBeat: end };
}

/* -------------------------------------------------------------------------- */
/* Capability and concurrency                                                  */
/* -------------------------------------------------------------------------- */

/** True when the host exposes Web Audio offline rendering. */
export function isParallelRenderSupported(): boolean {
  return typeof OfflineAudioContext === "function";
}

/** Hardware thread count, defensively normalised for older CEF builds. */
export function detectHardwareConcurrency(): number {
  const raw =
    typeof navigator !== "undefined" && isFiniteNumber(navigator.hardwareConcurrency)
      ? navigator.hardwareConcurrency
      : 4;
  return clamp(Math.floor(raw), 1, 64);
}

export interface RenderConcurrencyOptions {
  /** Caller-requested limit; clamped to the safe budget. */
  requested?: number;
  /** Override for tests / diagnostics. */
  hardwareConcurrency?: number;
  /** Keep extra headroom while Spotify is playing live audio. */
  playbackActive?: boolean;
  /** Upper bound (default 4, max 32). */
  max?: number;
  /** Lower bound (default 1). */
  min?: number;
}

/**
 * Bounded render concurrency.
 *
 * One hardware thread is always reserved for the Spotify renderer/UI. The
 * default cap is 4 contexts: each context allocates its own output buffer and
 * its own FX graph, so more than that starts trading memory and renderer
 * responsiveness for diminishing speed-up. During live playback the budget is
 * halved (max 2) so offline DSP cannot starve the real-time audio thread.
 */
export function resolveRenderConcurrency(options: RenderConcurrencyOptions = {}): number {
  const max = isFiniteNumber(options.max)
    ? clamp(Math.floor(options.max), 1, MAX_CONCURRENCY)
    : DEFAULT_MAX_CONCURRENCY;
  const min = isFiniteNumber(options.min) ? clamp(Math.floor(options.min), 1, max) : 1;
  const hardware = isFiniteNumber(options.hardwareConcurrency)
    ? clamp(Math.floor(options.hardwareConcurrency), 1, 64)
    : detectHardwareConcurrency();
  const budget = Math.max(min, Math.min(max, hardware - 1));
  const playbackCap = options.playbackActive
    ? Math.max(min, Math.min(budget, 2))
    : budget;
  const requested = isFiniteNumber(options.requested) && options.requested > 0
    ? Math.floor(options.requested)
    : playbackCap;
  return clamp(requested, min, playbackCap);
}

/** Normalises an arbitrary concurrency value into 1..32. */
export function normalizeConcurrency(value: unknown, fallback = 1): number {
  if (!isFiniteNumber(value) || value <= 0) {
    return clamp(Math.floor(fallback), 1, MAX_CONCURRENCY);
  }
  return clamp(Math.floor(value), 1, MAX_CONCURRENCY);
}

/* -------------------------------------------------------------------------- */
/* Cancellation                                                               */
/* -------------------------------------------------------------------------- */

/** Rejection used when a render is cancelled; callers should not surface it as a failure. */
export class RenderCancelledError extends Error {
  readonly code = "RENDER_CANCELLED";
  readonly completed: number;
  readonly total: number;

  constructor(completed = 0, total = 0) {
    super("Render cancelled");
    this.name = "RenderCancelledError";
    this.completed = completed;
    this.total = total;
  }
}

export function isRenderCancelledError(error: unknown): error is RenderCancelledError {
  return (
    error instanceof RenderCancelledError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "RENDER_CANCELLED")
  );
}

/* -------------------------------------------------------------------------- */
/* Bounded task pool                                                          */
/* -------------------------------------------------------------------------- */

export interface BoundedTaskContext {
  index: number;
  signal: AbortSignal;
}

export interface BoundedTaskOptions<R> {
  concurrency?: number;
  signal?: AbortSignal;
  /** Called after each successful task with the input-order index. */
  onProgress?: (completed: number, total: number, index: number) => void;
  onResult?: (index: number, value: R) => void;
  /** When false, results are not retained (streaming renders that free buffers). */
  retainResults?: boolean;
}

/**
 * Runs `task` over `items` with at most `concurrency` tasks in flight.
 *
 * - results are returned in input order, never completion order;
 * - the first failure stops scheduling new work but lets already-running tasks
 *   settle, so contexts and their output buffers are released predictably;
 * - aborting `signal` does the same and rejects with `RenderCancelledError`
 *   after the in-flight tasks drain.
 */
export async function runBoundedTasks<T, R>(
  items: readonly T[],
  task: (item: T, context: BoundedTaskContext) => Promise<R>,
  options: BoundedTaskOptions<R> = {}
): Promise<R[]> {
  const total = items.length;
  if (total === 0) return [];
  if (options.signal?.aborted) throw new RenderCancelledError(0, total);

  const limit = normalizeConcurrency(options.concurrency, 1);
  const controller = new AbortController();
  const forwardAbort = () => controller.abort();
  options.signal?.addEventListener("abort", forwardAbort, { once: true });

  const results = new Array<R>(total);
  let nextIndex = 0;
  let completed = 0;
  let firstError: unknown = null;
  let stopped = false;

  const worker = async () => {
    while (true) {
      if (stopped || controller.signal.aborted) return;
      const index = nextIndex++;
      if (index >= total) return;
      try {
        const value = await task(items[index], { index, signal: controller.signal });
        if (stopped || controller.signal.aborted) return;
        if (options.retainResults !== false) results[index] = value;
        completed++;
        options.onResult?.(index, value);
        options.onProgress?.(completed, total, index);
      } catch (error) {
        if (firstError === null) firstError = error;
        stopped = true;
        controller.abort();
        return;
      }
    }
  };

  const workerCount = Math.min(limit, total);
  try {
    await Promise.all(Array.from({ length: workerCount }, worker));
  } finally {
    options.signal?.removeEventListener("abort", forwardAbort);
  }

  if (options.signal?.aborted) throw new RenderCancelledError(completed, total);
  if (firstError !== null) throw firstError;
  return results;
}

/* -------------------------------------------------------------------------- */
/* Chunk planning                                                             */
/* -------------------------------------------------------------------------- */

export interface ChunkPlanOptions {
  bpm?: number;
  /** Variable-BPM map; keeps the seconds budget honest on ramps. */
  tempoMap?: TempoMap;
  beatsPerBar?: number;
  chunkBars?: number;
  /** Hard cap for one chunk; smaller chunks improve parallelism but pay more tails. */
  maxSeconds?: number;
  /**
   * Ranges (for example multi-sample clips) a chunk boundary must not fall
   * strictly inside. Boundaries are moved to the earliest start of a covering
   * range so a clip is rendered by exactly one chunk instead of being
   * re-triggered at the boundary and doubled during tail stitching.
   */
  avoidCrossing?: readonly RenderRange[];
}

/**
 * Splits a beat range into consecutive, bar-aligned render chunks.
 *
 * Unlike `planRenderSections`, the first chunk starts at `range.startBeat`
 * (which may be a mid-bar selection) and the last one ends exactly at
 * `range.endBeat`. The union of the output is always the input range: no gaps,
 * no overlaps, deterministic ordering.
 */
export function planRenderRangeChunks(
  range: RenderRange,
  options: ChunkPlanOptions = {}
): RenderRange[] {
  const normalized = normalizeBeatRange(range);
  if (!normalized) return [];

  const bpm = clampBpm(options.bpm);
  const beatsPerBar =
    isFiniteNumber(options.beatsPerBar) && options.beatsPerBar > 0
      ? options.beatsPerBar
      : 4;
  const chunkBars =
    isFiniteNumber(options.chunkBars) && options.chunkBars > 0
      ? Math.floor(options.chunkBars)
      : 8;
  const maxSeconds =
    isFiniteNumber(options.maxSeconds) && options.maxSeconds > 0
      ? options.maxSeconds
      : DEFAULT_PARALLEL_SECTION_SECONDS;

  let chunkBeats = beatsPerBar * chunkBars;
  // Use the fastest tempo present so no chunk can exceed the seconds budget
  // when the map ramps or jumps.
  const fastestBpm = Array.isArray(options.tempoMap) && options.tempoMap.length > 0
    ? tempoMapRange(options.tempoMap, bpm).max
    : bpm;
  const maxBeats = maxSeconds * (fastestBpm / 60);
  if (chunkBeats > maxBeats) {
    const bars = Math.max(1, Math.floor(maxBeats / beatsPerBar));
    chunkBeats = beatsPerBar * bars;
  }
  if (!(chunkBeats > 0) || !Number.isFinite(chunkBeats)) {
    return [normalized];
  }

  const chunks: RenderRange[] = [];
  const avoid = (Array.isArray(options.avoidCrossing) ? options.avoidCrossing : [])
    .filter(
      (range): range is RenderRange =>
        Boolean(range) &&
        Number.isFinite(range.startBeat) &&
        Number.isFinite(range.endBeat) &&
        range.endBeat > range.startBeat + BEAT_EPSILON
    )
    .map((range) => ({ startBeat: range.startBeat, endBeat: range.endBeat }));

  const coveringRange = (beat: number): RenderRange | null => {
    let covering: RenderRange | null = null;
    for (const range of avoid) {
      if (range.startBeat < beat - BEAT_EPSILON && range.endBeat > beat + BEAT_EPSILON) {
        if (!covering || range.startBeat < covering.startBeat) covering = range;
      }
    }
    return covering;
  };

  const boundaries: number[] = [];
  let cursor = normalized.startBeat;
  let guard = 0;
  while (cursor < normalized.endBeat - BEAT_EPSILON) {
    if (++guard > 100_000) break;
    // Next absolute chunk boundary strictly after the cursor.
    let next = Math.ceil(cursor / chunkBeats - BEAT_EPSILON) * chunkBeats;
    if (!(next > cursor + BEAT_EPSILON)) next = cursor + chunkBeats;
    next = Math.min(normalized.endBeat, next);
    if (next < normalized.endBeat - BEAT_EPSILON) {
      // Never place a boundary inside a clip; move it to the earliest covering
      // clip start, or past the clip end when the clip began before this range.
      let adjusted = next;
      for (let walk = 0; walk < 64; walk++) {
        const covering = coveringRange(adjusted);
        if (!covering) break;
        if (covering.startBeat > normalized.startBeat + BEAT_EPSILON) {
          if (!(covering.startBeat < adjusted - BEAT_EPSILON)) break;
          adjusted = covering.startBeat;
        } else {
          const end = Math.min(normalized.endBeat, covering.endBeat);
          if (!(end > adjusted + BEAT_EPSILON)) break;
          adjusted = end;
        }
      }
      next = adjusted;
    }
    if (next > cursor + BEAT_EPSILON) {
      boundaries.push(roundBeat(next));
      cursor = next;
    } else {
      // A clip starts at the cursor; just advance to the next grid boundary.
      cursor = Math.min(normalized.endBeat, cursor + chunkBeats);
    }
  }

  let chunkStart = normalized.startBeat;
  for (const boundary of boundaries) {
    if (boundary <= chunkStart + BEAT_EPSILON) continue;
    const end = Math.min(normalized.endBeat, boundary);
    chunks.push({ startBeat: roundBeat(chunkStart), endBeat: roundBeat(end) });
    chunkStart = end;
  }
  if (normalized.endBeat > chunkStart + BEAT_EPSILON) {
    chunks.push({
      startBeat: roundBeat(chunkStart),
      endBeat: roundBeat(normalized.endBeat),
    });
  }
  return chunks;
}

/* -------------------------------------------------------------------------- */
/* Frame math and stitching                                                   */
/* -------------------------------------------------------------------------- */

/** Exact frame index for a beat position, rounded once from the beat grid. */
export function beatToFrame(
  beat: number,
  bpm: number,
  sampleRate: number,
  originBeat = 0,
  tempoMap?: TempoMap
): number {
  const rate = isFiniteNumber(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const target = isFiniteNumber(beat) ? beat : 0;
  const origin = isFiniteNumber(originBeat) ? originBeat : 0;
  if (Array.isArray(tempoMap) && tempoMap.length > 0) {
    const total = Math.max(target, origin, 1);
    const seconds =
      secondsAtBeat(tempoMap, Math.max(0, target), total, clampBpm(bpm)) -
      secondsAtBeat(tempoMap, Math.max(0, origin), total, clampBpm(bpm));
    return Math.max(0, Math.round(seconds * rate));
  }
  const beats = target - origin;
  return Math.max(0, Math.round((beats * 60) / clampBpm(bpm) * rate));
}

export interface SectionRenderBuffer {
  startBeat: number;
  endBeat: number;
  buffer: AudioBuffer;
}

export interface SectionStitcherOptions {
  /** End of the delivered timeline (beat 0 or `originBeat` starts the buffer). */
  totalBeats: number;
  bpm?: number;
  /** Variable-BPM map used for beat <-> frame conversion. */
  tempoMap?: TempoMap;
  sampleRate: number;
  /** Extra frames kept after `totalBeats` for the final FX tail. */
  tailSeconds?: number;
  originBeat?: number;
  channels?: number;
  /** Injectable buffer factory for tests / non-browser hosts. */
  createBuffer?: (channels: number, length: number, sampleRate: number) => AudioBuffer;
}

interface TailChunk {
  offset: number;
  order: number;
  data: Float32Array[];
}

/**
 * Deterministic, memory-bounded stitcher for independently rendered chunks.
 *
 * Main (non-overlapping) chunk bodies are copied as soon as a chunk finishes, so
 * completed buffers can be released immediately. Overlapping FX tails are
 * copied into compact tail buffers and added in *beat order* at `finish()`,
 * which makes the result independent of completion order and therefore
 * bit-identical across runs.
 */
export class SectionStitcher {
  private readonly output: AudioBuffer;
  private readonly totalFrames: number;
  private readonly bpm: number;
  private readonly tempoMap: TempoMap | undefined;
  private readonly sampleRate: number;
  private readonly originBeat: number;
  private readonly channels: number;
  private readonly tails: TailChunk[] = [];
  private tailOrder = 0;
  private finished: AudioBuffer | null = null;

  constructor(options: SectionStitcherOptions) {
    this.bpm = clampBpm(options.bpm);
    this.tempoMap =
      Array.isArray(options.tempoMap) && options.tempoMap.length > 0 ? options.tempoMap : undefined;
    this.sampleRate =
      isFiniteNumber(options.sampleRate) && options.sampleRate > 0
        ? options.sampleRate
        : 48000;
    this.originBeat = isFiniteNumber(options.originBeat) ? options.originBeat : 0;
    this.channels = isFiniteNumber(options.channels)
      ? clamp(Math.floor(options.channels), 1, 8)
      : 2;
    const timelineBeats = Math.max(
      0,
      (isFiniteNumber(options.totalBeats) ? options.totalBeats : 0) - this.originBeat
    );
    const tailSeconds =
      isFiniteNumber(options.tailSeconds) && options.tailSeconds > 0 ? options.tailSeconds : 0;
    // Derive the timeline end from the same rounded beat->frame grid the chunks
    // use, then add whole tail frames. This keeps the last chunk's main body
    // exactly in range even when beats-per-second is not an integer.
    const timelineFrames = beatToFrame(
      this.originBeat + timelineBeats,
      this.bpm,
      this.sampleRate,
      this.originBeat,
      this.tempoMap
    );
    this.totalFrames = Math.max(
      1,
      timelineFrames + Math.ceil(tailSeconds * this.sampleRate)
    );
    this.output = createOutputBuffer(
      options.createBuffer,
      this.channels,
      this.totalFrames,
      this.sampleRate
    );
  }

  /** Allocated output length in frames. */
  get frames(): number {
    return this.totalFrames;
  }

  /** Adds one rendered chunk. May be called in any completion order. */
  add(section: RenderRange, buffer: AudioBuffer): void {
    if (this.finished) throw new Error("Cannot add a section after finish().");
    if (!buffer) return;
    if (buffer.sampleRate !== this.sampleRate) {
      throw new Error(
        `Cannot stitch ${buffer.sampleRate} Hz chunk into a ${this.sampleRate} Hz render.`
      );
    }
    const offset = beatToFrame(
      section.startBeat,
      this.bpm,
      this.sampleRate,
      this.originBeat,
      this.tempoMap
    );
    if (offset >= this.totalFrames) return;

    const endFrame = beatToFrame(
      section.endBeat,
      this.bpm,
      this.sampleRate,
      this.originBeat,
      this.tempoMap
    );
    const mainFrames = Math.min(
      buffer.length,
      Math.max(0, Math.min(this.totalFrames, endFrame) - offset)
    );
    for (let ch = 0; ch < this.channels; ch++) {
      const src = buffer.getChannelData(Math.min(ch, buffer.numberOfChannels - 1));
      const dst = this.output.getChannelData(ch);
      for (let i = 0; i < mainFrames; i++) dst[offset + i] = src[i];
    }

    const tailStart = offset + mainFrames;
    const tailFrames = Math.min(buffer.length - mainFrames, this.totalFrames - tailStart);
    if (tailFrames <= 0) return;

    const data: Float32Array[] = [];
    for (let ch = 0; ch < this.channels; ch++) {
      const src = buffer.getChannelData(Math.min(ch, buffer.numberOfChannels - 1));
      const tail = new Float32Array(tailFrames);
      tail.set(src.subarray(mainFrames, mainFrames + tailFrames));
      data.push(tail);
    }
    this.tails.push({ offset: tailStart, order: this.tailOrder++, data });
  }

  /** Writes stashed tails in beat order and returns the assembled buffer. */
  finish(): AudioBuffer {
    if (this.finished) return this.finished;
    const ordered = [...this.tails].sort(
      (a, b) => a.offset - b.offset || a.order - b.order
    );
    for (const tail of ordered) {
      for (let ch = 0; ch < this.channels; ch++) {
        const dst = this.output.getChannelData(ch);
        const src = tail.data[ch];
        for (let i = 0; i < src.length; i++) dst[tail.offset + i] += src[i];
      }
    }
    this.tails.length = 0;
    this.finished = this.output;
    return this.output;
  }
}

/**
 * Convenience wrapper: stitches a complete set of section buffers. Input order
 * is irrelevant; output is deterministic.
 */
export function stitchSectionBuffers(
  sections: readonly SectionRenderBuffer[],
  options: SectionStitcherOptions
): AudioBuffer {
  const stitcher = new SectionStitcher(options);
  const ordered = (Array.isArray(sections) ? sections : [])
    .filter((section) => section && section.buffer && section.endBeat > section.startBeat)
    .slice()
    .sort((a, b) => a.startBeat - b.startBeat || a.endBeat - b.endBeat);
  for (const section of ordered) stitcher.add(section, section.buffer);
  return stitcher.finish();
}

function createOutputBuffer(
  factory: SectionStitcherOptions["createBuffer"],
  channels: number,
  length: number,
  sampleRate: number
): AudioBuffer {
  if (factory) return factory(channels, length, sampleRate);
  if (typeof AudioBuffer === "function") {
    return new AudioBuffer({ numberOfChannels: channels, length, sampleRate });
  }
  throw new Error("SectionStitcher needs a createBuffer factory outside a browser.");
}

/* -------------------------------------------------------------------------- */
/* Section scheduling                                                         */
/* -------------------------------------------------------------------------- */

export interface SectionRenderContext {
  index: number;
  total: number;
  signal: AbortSignal;
}

export type SectionRenderFn<R> = (
  section: RenderRange,
  context: SectionRenderContext
) => Promise<R>;

export interface SectionRenderOptions {
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number, section: RenderRange) => void;
  /** Called once if the parallel pass fails and the remaining chunks go sequential. */
  onFallback?: (reason: string) => void;
  /** Defaults to true; tests can disable the retry to assert error propagation. */
  allowSequentialFallback?: boolean;
}

async function renderSectionsCore<R>(
  sections: readonly RenderRange[],
  renderSection: SectionRenderFn<R>,
  options: SectionRenderOptions,
  accept: (index: number, value: R, section: RenderRange) => void,
  retainResults: boolean
): Promise<{ completed: number; total: number }> {
  const total = sections.length;
  if (total === 0) return { completed: 0, total: 0 };
  if (options.signal?.aborted) throw new RenderCancelledError(0, total);

  const done = new Array<boolean>(total).fill(false);
  let completed = 0;

  // A signal used by the sequential fallback (and by the simple sequential path).
  const fallbackController = new AbortController();
  const forwardAbort = () => fallbackController.abort();
  options.signal?.addEventListener("abort", forwardAbort, { once: true });
  const sequentialSignal = options.signal ?? fallbackController.signal;

  const commit = (index: number, value: R) => {
    if (done[index]) return;
    done[index] = true;
    completed++;
    accept(index, value, sections[index]);
    options.onProgress?.(completed, total, sections[index]);
  };

  try {
    const concurrency = normalizeConcurrency(options.concurrency, 1);
    if (concurrency <= 1 || total === 1) {
      for (let index = 0; index < total; index++) {
        if (sequentialSignal.aborted) throw new RenderCancelledError(completed, total);
        const value = await renderSection(sections[index], {
          index,
          total,
          signal: sequentialSignal,
        });
        commit(index, value);
      }
      return { completed, total };
    }

    try {
      await runBoundedTasks(
        sections,
        async (section, context) => {
          if (sequentialSignal.aborted) throw new RenderCancelledError(completed, total);
          const value = await renderSection(section, {
            index: context.index,
            total,
            signal: context.signal,
          });
          commit(context.index, value);
          return value;
        },
        { concurrency, signal: options.signal, retainResults }
      );
      return { completed, total };
    } catch (error) {
      if (sequentialSignal.aborted || isRenderCancelledError(error)) {
        throw new RenderCancelledError(completed, total);
      }
      if (options.allowSequentialFallback === false) throw error;
      options.onFallback?.(error instanceof Error ? error.message : String(error));
      // Retry only the chunks that never completed, preserving the current
      // results and keeping memory bounded to one context at a time.
      for (let index = 0; index < total; index++) {
        if (done[index]) continue;
        if (sequentialSignal.aborted) throw new RenderCancelledError(completed, total);
        const value = await renderSection(sections[index], {
          index,
          total,
          signal: sequentialSignal,
        });
        commit(index, value);
      }
      return { completed, total };
    }
  } finally {
    options.signal?.removeEventListener("abort", forwardAbort);
  }
}

/**
 * Renders sections with bounded concurrency and returns values in input order.
 * On a chunk failure it retries the unfinished chunks sequentially, which is the
 * same code path used when parallel rendering is unavailable.
 */
export async function renderSectionsInParallel<R>(
  sections: readonly RenderRange[],
  renderSection: SectionRenderFn<R>,
  options: SectionRenderOptions = {}
): Promise<R[]> {
  const results = new Array<R>(sections.length);
  await renderSectionsCore(
    sections,
    renderSection,
    options,
    (index, value) => {
      results[index] = value;
    },
    true
  );
  return results;
}

/**
 * Streaming variant: chunks are handed to `onSectionRendered` in completion
 * order and not retained. Used by full-mix bounces so a completed chunk can be
 * folded into the stitched buffer and released immediately.
 */
export async function renderSectionsStreaming<R>(
  sections: readonly RenderRange[],
  renderSection: SectionRenderFn<R>,
  onSectionRendered: (value: R, section: RenderRange, index: number) => void,
  options: SectionRenderOptions = {}
): Promise<{ completed: number; total: number }> {
  return renderSectionsCore(
    sections,
    renderSection,
    options,
    (index, value, section) => {
      onSectionRendered(value, section, index);
    },
    false
  );
}
