/**
 * Framework-agnostic render cache core.
 *
 * Performance-mix caching, render-ahead sections and track freeze all need the
 * same three primitives: a stable identity for a rendered range, a bounded
 * buffer store and a beat-range planner. Keeping them here (no AudioContext,
 * no DOM) makes the logic usable from the live engine, the offline bounce, MCP
 * handlers and plain Node tests.
 */

export type RenderCacheKind = "performance" | "track" | "section";

import type { TempoMap } from "../types";
import { secondsAtBeat } from "../arrangement/tempoMap";

export interface RenderCacheInput {
  kind: RenderCacheKind;
  fingerprint: string;
  startBeat: number;
  endBeat: number;
  bpm: number;
  sampleRate: number;
  /** 0..1 chunk index or arbitrary label, optional */
  label?: string;
  trackId?: string;
  busId?: string;
  /** AudioBuffer at runtime; tests can pass a fake object cast to AudioBuffer */
  buffer: AudioBuffer;
  createdAt?: number;
}

export interface RenderCacheEntry {
  id: string;
  kind: RenderCacheKind;
  fingerprint: string;
  startBeat: number;
  endBeat: number;
  bpm: number;
  sampleRate: number;
  label?: string;
  trackId?: string;
  busId?: string;
  buffer: AudioBuffer;
  channels: number;
  durationSec: number;
  bytes: number;
  createdAt: number;
  lastUsedAt: number;
}

export const DEFAULT_RENDER_CACHE_BYTES = 256 * 1024 * 1024;
export const DEFAULT_RENDER_SAMPLE_RATE = 44100;
export const DEFAULT_RENDER_BPM = 120;

const BYTES_PER_FLOAT32_SAMPLE = 4;
const BEAT_PRECISION = 1_000_000;
const BEAT_EPSILON = 1e-6;
const MAX_PLANNED_SECTIONS = 100_000;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function finiteOr(value: unknown, fallback: number): number {
  return isFiniteNumber(value) ? value : fallback;
}

function roundBeat(value: number): number {
  const rounded = Math.round(value * BEAT_PRECISION) / BEAT_PRECISION;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function normalizeKind(value: unknown): RenderCacheKind {
  return value === "track" || value === "section" ? value : "performance";
}

function normalizeOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readObjectNumber(value: unknown, key: string): number | undefined {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return undefined;
  const raw = (value as Record<string, unknown>)[key];
  return typeof raw === "number" ? raw : undefined;
}

/* -------------------------------------------------------------------------- */
/* Stable serialization and hashing                                            */
/* -------------------------------------------------------------------------- */

/**
 * Deterministic serialization used for fingerprints.
 *
 * - object keys are sorted, arrays keep their order;
 * - Date, Map, Set, undefined, NaN and +/-Infinity all get explicit tags;
 * - circular references are rendered as a stable back-reference;
 * - Map/Set contents are sorted so insertion order cannot change the result.
 */
export function stableSerialize(value: unknown): string {
  const stack: unknown[] = [];

  const encode = (current: unknown): string => {
    if (current === null) return "null";

    const type = typeof current;
    if (type === "undefined") return "undefined";
    if (type === "boolean") return current ? "boolean:true" : "boolean:false";
    if (type === "string") return `string:${JSON.stringify(current)}`;
    if (type === "bigint") return `bigint:${(current as bigint).toString()}`;
    if (type === "symbol") return `symbol:${String((current as symbol).description ?? "")}`;
    if (type === "function") {
      const fn = current as { name?: string };
      return `function:${typeof fn.name === "string" && fn.name.length > 0 ? fn.name : "anonymous"}`;
    }
    if (type === "number") {
      const num = current as number;
      if (Number.isNaN(num)) return "number:NaN";
      if (num === Infinity) return "number:Infinity";
      if (num === -Infinity) return "number:-Infinity";
      if (Object.is(num, -0)) return "number:0";
      return `number:${String(num)}`;
    }

    const object = current as object;

    // Circular guard: remember the ancestry path, not a global visited set, so
    // repeated (but non-circular) references still serialize in full.
    const cycleIndex = stack.indexOf(object);
    if (cycleIndex !== -1) return `circular:${cycleIndex}`;

    if (object instanceof Date) {
      const time = object.getTime();
      return Number.isFinite(time) ? `date:${object.toISOString()}` : "date:invalid";
    }
    if (object instanceof RegExp) return `regexp:${object.toString()}`;

    if (object instanceof ArrayBuffer) return `arraybuffer:${object.byteLength}`;
    if (ArrayBuffer.isView(object)) {
      const view = object as ArrayBufferView;
      if (view instanceof DataView) return `dataview:${view.byteLength}`;
      const typed = object as unknown as { length: number; [index: number]: number | bigint };
      const values: string[] = [];
      for (let i = 0; i < typed.length; i++) values.push(String(typed[i]));
      return `${object.constructor.name}:[${values.join(",")}]`;
    }

    stack.push(object);
    try {
      if (Array.isArray(object)) {
        const parts: string[] = [];
        for (let i = 0; i < object.length; i++) parts.push(encode(object[i]));
        return `array:[${parts.join(",")}]`;
      }

      if (object instanceof Map) {
        const entries: Array<[string, string]> = [];
        for (const [key, entryValue] of object.entries()) {
          entries.push([encode(key), encode(entryValue)]);
        }
        entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        return `map:{${entries.map(([key, entryValue]) => `${key}=>${entryValue}`).join(",")}}`;
      }

      if (object instanceof Set) {
        const values = Array.from(object.values(), encode);
        values.sort();
        return `set:{${values.join(",")}}`;
      }

      const record = object as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      const constructorName = (object as { constructor?: { name?: string } }).constructor?.name;
      const tag = constructorName && constructorName !== "Object" ? constructorName : "object";
      const fields = keys.map((key) => `${JSON.stringify(key)}:${encode(record[key])}`);
      return `${tag}:{${fields.join(",")}}`;
    } finally {
      stack.pop();
    }
  };

  return encode(value);
}

/** Deterministic 64-bit (two 32-bit lanes) FNV-style hash rendered as hex. */
export function hashString(value: string): string {
  const text = typeof value === "string" ? value : String(value);

  let primary = 0x811c9dc5;
  let secondary = 0x9e3779b9 ^ 0x01000193;

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    primary ^= code;
    primary = Math.imul(primary, 0x01000193);
    secondary = Math.imul(secondary ^ code, 0x85ebca6b);
  }

  primary = Math.imul(primary ^ (primary >>> 16), 0x85ebca6b);
  primary ^= primary >>> 13;
  primary = Math.imul(primary, 0xc2b2ae35);
  primary ^= primary >>> 16;

  secondary ^= secondary >>> 15;
  secondary = Math.imul(secondary, 0xc2b2ae35);
  secondary ^= secondary >>> 16;

  return (primary >>> 0).toString(16).padStart(8, "0") + (secondary >>> 0).toString(16).padStart(8, "0");
}

/** Fingerprint of any serializable value (key-order independent for objects). */
export function renderFingerprint(value: unknown): string {
  return hashString(stableSerialize(value));
}

/**
 * Deterministic cache id for one rendered scope/range. BPM and buffer contents
 * are intentionally excluded: they are expected to feed `fingerprint`.
 */
export function renderCacheEntryId(
  input: Pick<
    RenderCacheInput,
    "kind" | "fingerprint" | "startBeat" | "endBeat" | "trackId" | "busId" | "sampleRate" | "label"
  >
): string {
  const source = (input ?? {}) as Partial<RenderCacheInput>;
  const kind = normalizeKind(source.kind);
  const fingerprint = typeof source.fingerprint === "string" ? source.fingerprint : "";

  const startBeat = roundBeat(Math.max(0, finiteOr(source.startBeat, 0)));
  const endBeat = roundBeat(Math.max(startBeat, finiteOr(source.endBeat, startBeat)));
  const sampleRate = Math.max(1, roundBeat(finiteOr(source.sampleRate, DEFAULT_RENDER_SAMPLE_RATE)));

  const payload = stableSerialize([
    kind,
    fingerprint,
    startBeat,
    endBeat,
    normalizeOptionalString(source.trackId) ?? "",
    normalizeOptionalString(source.busId) ?? "",
    sampleRate,
    normalizeOptionalString(source.label) ?? "",
  ]);

  return `rc_${kind}_${hashString(payload)}`;
}

/* -------------------------------------------------------------------------- */
/* Section planning                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Splits a song into chunk-aligned render sections.
 *
 * Chunk boundaries always start at beat 0, so every section is aligned to
 * `chunkBars`. With an enabled, valid loop region only intersecting chunks are
 * returned and their edges are clamped to the loop. Invalid sizes return an
 * empty plan. Output is sorted, unique and non-overlapping.
 */
export function planRenderSections(
  totalBeats: number,
  beatsPerBar: number,
  chunkBars: number,
  loopRegion?: { enabled: boolean; startBeat: number; endBeat: number }
): Array<{ startBeat: number; endBeat: number }> {
  const total = roundBeat(finiteOr(totalBeats, 0));
  if (total <= 0) return [];

  const barLength = isFiniteNumber(beatsPerBar) && beatsPerBar > 0 ? beatsPerBar : 4;
  const chunkLengthBars = isFiniteNumber(chunkBars) && chunkBars > 0 ? chunkBars : 1;
  const chunkBeats = roundBeat(barLength * chunkLengthBars);
  if (!(chunkBeats > 0)) return [];

  let rangeStart = 0;
  let rangeEnd = total;

  if (loopRegion && loopRegion.enabled) {
    const loopStart = finiteOr(loopRegion.startBeat, Number.NaN);
    const loopEnd = finiteOr(loopRegion.endBeat, Number.NaN);
    if (Number.isFinite(loopStart) && Number.isFinite(loopEnd) && loopEnd > loopStart) {
      // A valid loop that sits entirely outside the song has nothing to render.
      const clampedStart = Math.max(0, Math.min(total, loopStart));
      const clampedEnd = Math.max(0, Math.min(total, loopEnd));
      if (clampedEnd - clampedStart <= BEAT_EPSILON) return [];
      rangeStart = roundBeat(clampedStart);
      rangeEnd = roundBeat(clampedEnd);
    }
  }

  const totalChunks = Math.ceil(total / chunkBeats - BEAT_EPSILON);
  const firstChunk = Math.max(0, Math.floor((rangeStart + BEAT_EPSILON) / chunkBeats));
  // A loop starting exactly on a boundary must not pull in the previous chunk.
  const alignedFirstChunk =
    rangeStart > 0 && Math.abs(rangeStart / chunkBeats - Math.round(rangeStart / chunkBeats)) <= BEAT_EPSILON
      ? Math.round(rangeStart / chunkBeats)
      : firstChunk;

  const sections: Array<{ startBeat: number; endBeat: number }> = [];
  for (let index = alignedFirstChunk; index < totalChunks; index++) {
    if (sections.length >= MAX_PLANNED_SECTIONS) break;

    const chunkStart = roundBeat(index * chunkBeats);
    if (chunkStart >= rangeEnd - BEAT_EPSILON) break;

    const chunkEnd = roundBeat(Math.min(total, (index + 1) * chunkBeats));
    if (chunkEnd <= rangeStart + BEAT_EPSILON) continue;

    const startBeat = roundBeat(Math.max(chunkStart, rangeStart));
    const endBeat = roundBeat(Math.min(chunkEnd, rangeEnd));
    if (endBeat - startBeat <= BEAT_EPSILON) continue;

    const previous = sections[sections.length - 1];
    if (previous && Math.abs(previous.startBeat - startBeat) <= BEAT_EPSILON) continue;
    sections.push({ startBeat, endBeat });
  }

  return sections;
}

export interface RenderRange {
  startBeat: number;
  endBeat: number;
}

/**
 * Coalesces missing render sections into fewer, larger offline ranges.
 *
 * Rendering every bar chunk in a separate OfflineAudioContext recompiles the
 * full project/FX graph and adds a tail per chunk, so an uncached 80-bar song
 * used to pay that cost 20 times. Contiguous missing sections are merged up to
 * `maxSpanSec`; already-covered sections split ranges so a partial cache is
 * preserved. Rendering section boundaries are still planned for the ready map.
 */
export function coalesceMissingRenderRanges(
  sections: RenderRange[],
  isCovered: (section: RenderRange) => boolean,
  options: { bpm?: number; tempoMap?: TempoMap; maxSpanSec?: number } = {}
): RenderRange[] {
  const bpmRaw = finiteOr(options.bpm, DEFAULT_RENDER_BPM);
  const bpm = Math.max(40, Math.min(240, bpmRaw));
  const secPerBeat = 60 / bpm;
  const maxSpanSec =
    isFiniteNumber(options.maxSpanSec) && options.maxSpanSec > 0
      ? options.maxSpanSec
      : 120;
  const spanSeconds = (fromBeat: number, toBeat: number): number => {
    if (!Array.isArray(options.tempoMap) || options.tempoMap.length === 0) {
      return Math.max(0, toBeat - fromBeat) * secPerBeat;
    }
    const total = Math.max(toBeat, fromBeat, 1);
    return Math.max(
      0,
      secondsAtBeat(options.tempoMap, toBeat, total, bpm) -
        secondsAtBeat(options.tempoMap, fromBeat, total, bpm)
    );
  };

  const ordered = (Array.isArray(sections) ? sections : [])
    .filter(
      (section) =>
        section &&
        Number.isFinite(section.startBeat) &&
        Number.isFinite(section.endBeat) &&
        section.endBeat > section.startBeat
    )
    .map((section) => ({
      startBeat: roundBeat(section.startBeat),
      endBeat: roundBeat(section.endBeat),
    }))
    .sort((a, b) => a.startBeat - b.startBeat || a.endBeat - b.endBeat);

  const ranges: RenderRange[] = [];
  let current: RenderRange | null = null;
  const flush = () => {
    if (current && current.endBeat > current.startBeat + BEAT_EPSILON) {
      ranges.push({ ...current });
    }
    current = null;
  };

  for (const section of ordered) {
    if (isCovered(section)) {
      flush();
      continue;
    }
    if (current) {
      const contiguous = section.startBeat <= current.endBeat + BEAT_EPSILON;
      const mergedSpanSec = spanSeconds(current.startBeat, section.endBeat);
      if (contiguous && mergedSpanSec <= maxSpanSec + 1e-9) {
        current.endBeat = Math.max(current.endBeat, section.endBeat);
        continue;
      }
      flush();
    }
    current = { startBeat: section.startBeat, endBeat: section.endBeat };
  }
  flush();
  return ranges;
}

/**
 * TCP-like adaptive lookahead window for streaming renders.
 *
 * `window` is the number of chunks to keep cached ahead of the currently
 * playing chunk. Start at 1. When a chunk renders comfortably faster than its
 * playback duration, double the window (slow start 1 -> 2 -> 4 -> ...); when
 * rendering is slower than real-time playback, halve it back toward 1 so a
 * heavy project never queues up the entire song. Marginal timings keep the
 * current window steady.
 */
export function adaptRenderAheadWindow(
  currentWindow: number,
  renderMs: number,
  playbackMs: number,
  options: { min?: number; max?: number; fasterThreshold?: number } = {}
): number {
  const min =
    isFiniteNumber(options.min) && options.min >= 1 ? Math.floor(options.min) : 1;
  const max =
    isFiniteNumber(options.max) && options.max >= min ? Math.floor(options.max) : 64;
  const current = Math.max(
    min,
    Math.min(max, isFiniteNumber(currentWindow) ? Math.round(currentWindow) : min)
  );
  if (
    !isFiniteNumber(renderMs) ||
    renderMs < 0 ||
    !isFiniteNumber(playbackMs) ||
    playbackMs <= 0
  ) {
    return current;
  }
  const threshold =
    isFiniteNumber(options.fasterThreshold) &&
    options.fasterThreshold > 0 &&
    options.fasterThreshold <= 1
      ? options.fasterThreshold
      : 0.9;
  if (renderMs <= playbackMs * threshold) {
    return Math.min(max, current <= 1 ? 2 : current * 2);
  }
  if (renderMs >= playbackMs) {
    return Math.max(min, Math.floor(current / 2) || min);
  }
  return current;
}

export interface AdaptiveRenderSection {
  index: number;
  section: RenderRange;
}

/**
 * Picks the next missing section inside the adaptive lookahead window around
 * `playheadBeat`. The current section is always included; `lookaheadChunks`
 * adds that many sections ahead of it (window 1 = current + next chunk, which
 * is "render 1 ahead"). With `wrap`, the scan rings around for loop playback.
 */
export function selectAdaptiveRenderSection(
  sections: RenderRange[],
  isCovered: (section: RenderRange) => boolean,
  playheadBeat: number,
  lookaheadChunks: number,
  options: { wrap?: boolean } = {}
): AdaptiveRenderSection | null {
  const ordered = (Array.isArray(sections) ? sections : [])
    .filter(
      (section) =>
        section &&
        Number.isFinite(section.startBeat) &&
        Number.isFinite(section.endBeat) &&
        section.endBeat > section.startBeat
    )
    .map((section) => ({
      startBeat: roundBeat(section.startBeat),
      endBeat: roundBeat(section.endBeat),
    }))
    .sort((a, b) => a.startBeat - b.startBeat || a.endBeat - b.endBeat);
  if (ordered.length === 0) return null;

  const beat = isFiniteNumber(playheadBeat) ? playheadBeat : 0;
  let currentIndex = ordered.findIndex((section) => beat < section.endBeat - BEAT_EPSILON);
  if (currentIndex < 0) {
    if (!options.wrap) return null;
    currentIndex = 0;
  }

  const aheadRaw = isFiniteNumber(lookaheadChunks)
    ? Math.max(0, Math.floor(lookaheadChunks))
    : 0;
  const windowCount = Math.min(ordered.length, aheadRaw + 1);
  for (let offset = 0; offset < windowCount; offset++) {
    const index = options.wrap
      ? (currentIndex + offset) % ordered.length
      : currentIndex + offset;
    if (index >= ordered.length) break;
    const section = ordered[index];
    if (!isCovered(section)) return { index, section };
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* Cache                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * In-memory LRU cache of rendered buffers.
 *
 * Entries are keyed by {@link renderCacheEntryId}; a `put` with an existing id
 * replaces the payload without changing identity. Eviction removes the least
 * recently used unpinned entry until the byte budget fits. Pinned entries are
 * never evicted (even if they alone exceed the budget) and the entry created by
 * the current `put` is always retained.
 */
export class RenderCache {
  private readonly entries = new Map<string, RenderCacheEntry>();
  private readonly pinnedIds = new Set<string>();
  private readonly byteBudget: number;
  private totalBytes = 0;
  private clock = 0;

  constructor(maxBytes: number = DEFAULT_RENDER_CACHE_BYTES) {
    this.byteBudget =
      isFiniteNumber(maxBytes) && maxBytes >= 0 ? Math.floor(maxBytes) : DEFAULT_RENDER_CACHE_BYTES;
  }

  /** Configured byte budget. */
  get maxBytes(): number {
    return this.byteBudget;
  }

  /** Bytes currently held by all entries, including pinned ones. */
  get memoryBytes(): number {
    return this.totalBytes;
  }

  get size(): number {
    return this.entries.size;
  }

  has(id: string): boolean {
    return this.entries.has(id);
  }

  put(input: RenderCacheInput): RenderCacheEntry {
    const source = (input ?? {}) as Partial<RenderCacheInput>;
    const kind = normalizeKind(source.kind);
    const fingerprint = typeof source.fingerprint === "string" ? source.fingerprint : "";
    const label = normalizeOptionalString(source.label);
    const trackId = normalizeOptionalString(source.trackId);
    const busId = normalizeOptionalString(source.busId);

    const startBeat = roundBeat(Math.max(0, finiteOr(source.startBeat, 0)));
    const endBeat = roundBeat(Math.max(startBeat, finiteOr(source.endBeat, startBeat)));
    const bpm = isFiniteNumber(source.bpm) && source.bpm > 0 ? source.bpm : DEFAULT_RENDER_BPM;
    const sampleRate =
      isFiniteNumber(source.sampleRate) && source.sampleRate > 0
        ? source.sampleRate
        : DEFAULT_RENDER_SAMPLE_RATE;

    const buffer = source.buffer as AudioBuffer;
    const length = Math.max(0, Math.floor(finiteOr(readObjectNumber(buffer, "length"), 0)));
    const channels = Math.max(1, Math.floor(finiteOr(readObjectNumber(buffer, "numberOfChannels"), 1)));
    const bytes = length * channels * BYTES_PER_FLOAT32_SAMPLE;
    const reportedDuration = readObjectNumber(buffer, "duration");
    const durationSec =
      isFiniteNumber(reportedDuration) && reportedDuration >= 0
        ? reportedDuration
        : length / sampleRate;

    const id = renderCacheEntryId({
      kind,
      fingerprint,
      startBeat,
      endBeat,
      trackId,
      busId,
      sampleRate,
      label,
    });

    const existing = this.entries.get(id);
    const createdAt = isFiniteNumber(source.createdAt)
      ? source.createdAt
      : existing
        ? existing.createdAt
        : this.stamp();

    const entry: RenderCacheEntry = {
      id,
      kind,
      fingerprint,
      startBeat,
      endBeat,
      bpm,
      sampleRate,
      label,
      trackId,
      busId,
      buffer,
      channels,
      durationSec,
      bytes,
      createdAt,
      lastUsedAt: this.stamp(),
    };

    if (existing) this.totalBytes -= existing.bytes;
    this.entries.set(id, entry);
    this.totalBytes += bytes;

    this.enforceBudget(id);
    return { ...entry };
  }

  get(id: string): RenderCacheEntry | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    entry.lastUsedAt = this.stamp();
    return { ...entry };
  }

  list(kind?: RenderCacheKind): RenderCacheEntry[] {
    const result: RenderCacheEntry[] = [];
    for (const entry of this.entries.values()) {
      if (kind === undefined || entry.kind === kind) result.push({ ...entry });
    }
    return result;
  }

  find(predicate: (entry: RenderCacheEntry) => boolean): RenderCacheEntry[] {
    const result: RenderCacheEntry[] = [];
    for (const entry of this.entries.values()) {
      if (predicate({ ...entry })) result.push({ ...entry });
    }
    return result;
  }

  latest(kind: RenderCacheKind, fingerprint?: string): RenderCacheEntry | null {
    let best: RenderCacheEntry | null = null;
    for (const entry of this.entries.values()) {
      if (entry.kind !== kind) continue;
      if (fingerprint !== undefined && entry.fingerprint !== fingerprint) continue;
      if (!best || entry.lastUsedAt >= best.lastUsedAt) best = entry;
    }
    return best ? { ...best } : null;
  }

  remove(id: string): boolean {
    return this.deleteEntry(id);
  }

  invalidate(predicate: (entry: RenderCacheEntry) => boolean): number {
    let removed = 0;
    for (const [id, entry] of Array.from(this.entries.entries())) {
      if (!predicate({ ...entry })) continue;
      if (this.deleteEntry(id)) removed++;
    }
    return removed;
  }

  clear(): void {
    this.entries.clear();
    this.pinnedIds.clear();
    this.totalBytes = 0;
  }

  setPinned(ids: Iterable<string>): void {
    this.pinnedIds.clear();
    for (const id of ids) {
      if (typeof id === "string" && id.length > 0) this.pinnedIds.add(id);
    }
  }

  isPinned(id: string): boolean {
    return this.pinnedIds.has(id);
  }

  touch(id: string): void {
    const entry = this.entries.get(id);
    if (entry) entry.lastUsedAt = this.stamp();
  }

  private stamp(): number {
    const wallClock = Date.now();
    this.clock = wallClock > this.clock ? wallClock : this.clock + 1;
    return this.clock;
  }

  private deleteEntry(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.entries.delete(id);
    this.totalBytes = Math.max(0, this.totalBytes - entry.bytes);
    return true;
  }

  private enforceBudget(protectedId: string): void {
    while (this.totalBytes > this.byteBudget) {
      let victimId: string | null = null;
      let victimUsedAt = Infinity;

      for (const [id, entry] of this.entries) {
        if (id === protectedId || this.pinnedIds.has(id)) continue;
        // Map iteration follows insertion order, so equal timestamps still
        // resolve to the oldest inserted entry (first one wins).
        if (entry.lastUsedAt < victimUsedAt) {
          victimUsedAt = entry.lastUsedAt;
          victimId = id;
        }
      }

      if (victimId === null) return;
      this.deleteEntry(victimId);
    }
  }
}


/** Process-wide render cache used by AppShell, DawTransport and MCP tools. */
export const renderCache = new RenderCache();
