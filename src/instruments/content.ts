import { InstrumentError } from "./errors";
import { INSTRUMENT_CONTENT_BY_KEY, INSTRUMENT_CONTENT_FILES, INSTRUMENT_CONTENT_VERSION } from "./content/generated";

export { INSTRUMENT_CONTENT_BY_KEY, INSTRUMENT_CONTENT_FILES, INSTRUMENT_CONTENT_VERSION };

export type ContentLoadState = "idle" | "loading" | "ready" | "error";

export interface ContentEntryInfo {
  key: string;
  state: ContentLoadState;
  bytes: number;
  pinned: boolean;
  error?: string;
  instrument: string;
  sizeBytes: number;
}

interface CacheEntry {
  key: string;
  buffer: AudioBuffer | null;
  bytes: number;
  state: ContentLoadState;
  error?: string;
  lastUsed: number;
  pinned: boolean;
}

/** 128 MiB of decoded PCM is roughly 23 minutes of 32 kHz mono content. */
export const DEFAULT_CONTENT_BUDGET_BYTES = 128 * 1024 * 1024;

type Loader = (ctx: BaseAudioContext, dataUrl: string, key: string) => Promise<AudioBuffer>;

function decodedBytes(buffer: AudioBuffer): number {
  return buffer.length * Math.max(1, buffer.numberOfChannels) * 4;
}

async function decodeDataUrl(
  ctx: BaseAudioContext,
  dataUrl: string,
  key: string
): Promise<AudioBuffer> {
  if (typeof fetch !== "function" || typeof ctx.decodeAudioData !== "function") {
    throw new InstrumentError(
      "content-decode-failed",
      "Audio decoding is unavailable in this context",
      { key }
    );
  }
  const response = await fetch(dataUrl);
  if (!response.ok) {
    throw new InstrumentError("content-decode-failed", `HTTP ${response.status} loading ${key}`, {
      key,
    });
  }
  const bytes = await response.arrayBuffer();
  // decodeAudioData detaches its input in some engines; hand it a copy.
  return ctx.decodeAudioData(bytes.slice(0));
}

/**
 * Decoded instrument content cache with a hard memory budget and LRU eviction.
 *
 * Decoding is async (data URL -> AudioBuffer); playback is synchronous and
 * must only ever call `get()`. Instruments are preloaded when assigned to a
 * track (and before every offline bounce), so `get()` returning null is a real
 * "not loaded" state the UI surfaces — never a silent substitution.
 */
export class InstrumentContentCache {
  private entries = new Map<string, CacheEntry>();
  private listeners = new Set<() => void>();
  private loader: Loader;
  private clock = 0;
  private version = 0;
  budgetBytes: number;

  constructor(budgetBytes = DEFAULT_CONTENT_BUDGET_BYTES, loader?: Loader) {
    this.budgetBytes = Math.max(0, budgetBytes);
    this.loader = loader || decodeDataUrl;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    this.version++;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // UI listeners must never break audio startup.
      }
    }
  }

  getVersion(): number {
    return this.version;
  }

  /** Registers an already-decoded buffer (tests, Rust streaming, project import). */
  registerBuffer(key: string, buffer: AudioBuffer, pinned = false): void {
    const bytes = decodedBytes(buffer);
    const entry: CacheEntry = {
      key,
      buffer,
      bytes,
      state: "ready",
      lastUsed: ++this.clock,
      pinned,
      error: undefined,
    };
    this.entries.set(key, entry);
    this.evictIfNeeded(key);
    this.emit();
  }

  setPinned(key: string, pinned: boolean): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.pinned = pinned;
  }

  /** Pins a set of keys and unpins everything else (used for the active track). */
  setPinnedKeys(keys: Iterable<string>): void {
    const next = new Set(keys);
    for (const entry of this.entries.values()) {
      entry.pinned = next.has(entry.key);
    }
    this.evictIfNeeded();
    this.emit();
  }

  pinnedKeys(): string[] {
    return Array.from(this.entries.values())
      .filter((e) => e.pinned)
      .map((e) => e.key);
  }

  has(key: string): boolean {
    return this.entries.get(key)?.state === "ready";
  }

  get(key: string): AudioBuffer | null {
    const entry = this.entries.get(key);
    if (!entry || entry.state !== "ready" || !entry.buffer) return null;
    entry.lastUsed = ++this.clock;
    return entry.buffer;
  }

  status(key: string): ContentLoadState {
    return this.entries.get(key)?.state || "idle";
  }

  info(key: string): ContentEntryInfo | null {
    const file = INSTRUMENT_CONTENT_BY_KEY[key];
    const entry = this.entries.get(key);
    if (!file && !entry) return null;
    return {
      key,
      state: entry?.state || "idle",
      bytes: entry?.bytes || 0,
      pinned: Boolean(entry?.pinned),
      error: entry?.error,
      instrument: file?.instrument || "unknown",
      sizeBytes: file?.sizeBytes || 0,
    };
  }

  entriesInfo(): ContentEntryInfo[] {
    return INSTRUMENT_CONTENT_FILES.map((file) => this.info(file.key)).filter(
      (entry): entry is ContentEntryInfo => Boolean(entry)
    );
  }

  residentBytes(): number {
    let total = 0;
    for (const entry of this.entries.values()) {
      if (entry.state === "ready") total += entry.bytes;
    }
    return total;
  }

  readyCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) if (entry.state === "ready") count++;
    return count;
  }

  private evictIfNeeded(protect?: string): void {
    let total = this.residentBytes();
    if (total <= this.budgetBytes) return;
    const candidates = Array.from(this.entries.values())
      .filter((e) => e.state === "ready" && !e.pinned && e.key !== protect)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    for (const entry of candidates) {
      if (total <= this.budgetBytes) break;
      this.entries.delete(entry.key);
      total -= entry.bytes;
    }
  }

  /**
   * Ensures every requested key is decoded. Resolves once all are resident.
   * Throws `content-not-found` for unknown keys and `content-decode-failed` for
   * corrupt data; failures are kept on the entry so the UI can show them.
   */
  async ensureLoaded(ctx: BaseAudioContext, keys: Iterable<string>): Promise<void> {
    const wanted = Array.from(new Set(keys));
    const missing = wanted.filter((key) => this.entries.get(key)?.state !== "ready");
    if (missing.length === 0) {
      for (const key of wanted) {
        const entry = this.entries.get(key);
        if (entry) entry.lastUsed = ++this.clock;
      }
      return;
    }

    for (const key of missing) {
      const file = INSTRUMENT_CONTENT_BY_KEY[key];
      if (!file) {
        throw new InstrumentError("content-not-found", `Unknown instrument content "${key}"`, {
          key,
        });
      }
      const existing = this.entries.get(key);
      if (existing?.state === "loading") continue;
      this.entries.set(key, {
        key,
        buffer: existing?.buffer || null,
        bytes: existing?.bytes || 0,
        state: "loading",
        lastUsed: ++this.clock,
        pinned: existing?.pinned || false,
      });
    }
    this.emit();

    await Promise.all(
      missing.map(async (key) => {
        const file = INSTRUMENT_CONTENT_BY_KEY[key]!;
        try {
          const buffer = await this.loader(ctx, file.dataUrl, key);
          const bytes = decodedBytes(buffer);
          if (bytes > this.budgetBytes) {
            throw new InstrumentError(
              "content-budget-exceeded",
              `Content "${key}" needs ${(bytes / 1048576).toFixed(1)} MiB, above the ${(
                this.budgetBytes / 1048576
              ).toFixed(1)} MiB budget`,
              { key, bytes, budgetBytes: this.budgetBytes }
            );
          }
          const existing = this.entries.get(key);
          this.entries.set(key, {
            key,
            buffer,
            bytes,
            state: "ready",
            lastUsed: ++this.clock,
            pinned: existing?.pinned || false,
          });
          this.evictIfNeeded(key);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.entries.set(key, {
            key,
            buffer: null,
            bytes: 0,
            state: "error",
            error: message,
            lastUsed: ++this.clock,
            pinned: false,
          });
          this.emit();
          if (error instanceof InstrumentError) throw error;
          throw new InstrumentError("content-decode-failed", `Could not decode "${key}": ${message}`, {
            key,
          });
        }
        this.emit();
      })
    );
  }

  /** Drops decoded buffers (metadata/status stays). */
  release(keys?: Iterable<string>): void {
    if (!keys) {
      for (const entry of this.entries.values()) {
        entry.buffer = null;
        entry.bytes = 0;
        entry.state = "idle";
      }
    } else {
      for (const key of keys) {
        const entry = this.entries.get(key);
        if (!entry) continue;
        entry.buffer = null;
        entry.bytes = 0;
        entry.state = "idle";
      }
    }
    this.emit();
  }
}

/** Process-wide cache shared by live playback, previews and offline bounces. */
export const instrumentContent = new InstrumentContentCache();

/** Replaces the budget (UI "memory budget" preference); returns effective bytes. */
export function setInstrumentContentBudget(bytes: number): number {
  const safe = Math.max(16 * 1024 * 1024, Math.min(1024 * 1024 * 1024, Math.round(bytes)));
  instrumentContent.budgetBytes = safe;
  return safe;
}
