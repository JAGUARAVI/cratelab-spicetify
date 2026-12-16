/**
 * Browser-safe client for the optional CrateLab Rust audio-engine sidecar.
 *
 * The local hub (`src/bridge/audio-capture-server.mjs`) exposes:
 *   POST /engine/analyze   { wavBase64 } -> acoustic analysis report
 *   POST /engine/peaks     { wavBase64, buckets } -> waveform peaks (0..1)
 *   GET  /engine/status    -> availability + limits
 *
 * `analyzeWavWithRust` / `peaksWithRust` return `null` whenever the engine is
 * unavailable (binary not installed -> HTTP 503, hub unreachable, timeout) so
 * callers can transparently fall back to the in-app JS analyzer:
 *
 *   const rust = await analyzeWavWithRust(wavBlob);
 *   const report = rust ?? analyzeAudioBuffer(audioBuffer);
 *
 * Only `fetch`, `Blob`, `btoa` and `AbortController` are used — no Node imports
 * — so this module bundles cleanly into the Spicetify app, extension and the
 * standalone browser preview.
 */

export const RUST_ENGINE_DEFAULT_BASE_URL = "http://127.0.0.1:47891";
export const RUST_ENGINE_MAX_BUCKETS = 200000;

export interface RustEngineOptions {
  /** Hub base URL. Defaults to `http://127.0.0.1:47891`. */
  baseUrl?: string;
  /** Client-side request timeout in ms. Defaults to 30000 (matches hub). */
  timeoutMs?: number;
  /** Optional caller abort signal (aborting rejects with an AbortError). */
  signal?: AbortSignal;
}

export interface RustSpectralBandsPct {
  sub_20_60Hz: number;
  bass_60_250Hz: number;
  lowMid_250_800Hz: number;
  midVocal_800_2500Hz: number;
  presence_2500_6000Hz: number;
  air_6000_16000Hz: number;
  [band: string]: number;
}

/** Mirrors the JSON returned by `cratelab-engine analyze --json` plus hub fields. */
export interface RustAnalyzeResult {
  ok: true;
  engine: "rust";
  engineVersion: string;
  elapsedMs?: number;
  durationSec: number;
  sampleRate: number;
  channels: number;
  bitsPerSample?: number;
  sampleFormat?: string;
  frameCount?: number;
  peakDbfs: number;
  samplePeakDb: number;
  truePeakDb: number;
  truePeakMethod?: string;
  rmsDbfs: number;
  crestFactorDb: number;
  integratedLufs: number;
  loudnessMethod?: string;
  clippedSamples: number;
  clippingPct?: number;
  isClipping: boolean;
  isSilent: boolean;
  stereoWidthPct: number;
  spectralCentroidHz: number;
  spectralBandsPct: RustSpectralBandsPct;
  spectralWindows?: number;
  estimatedPitch: string | null;
  estimatedPitchHz?: number | null;
  tonalSummary?: string;
  mixNotes?: string[];
  [key: string]: unknown;
}

/** Mirrors the JSON returned by `cratelab-engine peaks --json` plus hub fields. */
export interface RustPeaksResult {
  ok: true;
  engine: "rust";
  engineVersion: string;
  elapsedMs?: number;
  sampleRate: number;
  channels: number;
  durationSec: number;
  frameCount?: number;
  bucketCount: number;
  buckets: number[];
  [key: string]: unknown;
}

export interface RustEngineStatus {
  ok: boolean;
  available: boolean;
  engine: "rust" | "js";
  fallback: "js" | null;
  version: string | null;
  limits?: {
    maxBodyBytes: number;
    timeoutMs: number;
    maxBuckets: number;
  };
}

/** Thrown for non-availability failures (invalid input, engine crash, bad WAV). */
export class RustEngineError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "RustEngineError";
    this.status = status;
    this.code = code;
  }
}

export type RustWavInput = string | Blob | ArrayBuffer | Uint8Array;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

async function toWavBase64(input: RustWavInput): Promise<string> {
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (trimmed.startsWith("data:")) {
      const comma = trimmed.indexOf(",");
      return comma >= 0 ? trimmed.slice(comma + 1) : trimmed;
    }
    return trimmed;
  }
  let bytes: Uint8Array;
  if (typeof Blob !== "undefined" && input instanceof Blob) {
    bytes = new Uint8Array(await input.arrayBuffer());
  } else if (input instanceof Uint8Array) {
    bytes = input;
  } else if (input instanceof ArrayBuffer) {
    bytes = new Uint8Array(input);
  } else {
    // Cross-realm buffers / ArrayBufferViews (e.g. iframe/worker buffers).
    bytes = new Uint8Array(input as unknown as ArrayBufferLike);
  }
  return bytesToBase64(bytes);
}

function engineUrl(opts: RustEngineOptions, path: string): string {
  const base = (opts.baseUrl ?? RUST_ENGINE_DEFAULT_BASE_URL).replace(/\/+$/, "");
  return `${base}${path}`;
}

function makeAbort(opts: RustEngineOptions, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
  didTimeout: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, timeoutMs));
  const onAbort = () => controller.abort();
  const external = opts.signal;
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener("abort", onAbort);
    },
  };
}

async function postEngine<T>(
  path: "analyze" | "peaks",
  body: Record<string, unknown>,
  opts: RustEngineOptions
): Promise<T | null> {
  const abort = makeAbort(opts, opts.timeoutMs ?? 30000);
  let res: Response;
  try {
    res = await fetch(engineUrl(opts, `/engine/${path}`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: abort.signal,
    });
  } catch (err) {
    abort.cleanup();
    // Caller-initiated cancellation must stay observable.
    if (opts.signal?.aborted && !abort.didTimeout()) {
      if (err instanceof Error && err.name === "AbortError") throw err;
      const abortErr = new Error("The operation was aborted.");
      abortErr.name = "AbortError";
      throw abortErr;
    }
    // Hub offline, connection refused, timeout, CORS/network failure: unavailable.
    return null;
  }
  abort.cleanup();

  let payload: Record<string, unknown> | null = null;
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    payload = null;
  }

  // Binary not installed / disabled: callers should fall back to JS.
  if (res.status === 503 || payload?.code === "ENGINE_UNAVAILABLE") return null;

  if (!res.ok || !payload || payload.ok !== true) {
    const code = typeof payload?.code === "string" ? payload.code : "ENGINE_HTTP_ERROR";
    const message =
      typeof payload?.error === "string"
        ? payload.error
        : `Rust engine request failed with HTTP ${res.status}.`;
    throw new RustEngineError(message, res.status, code);
  }
  return payload as unknown as T;
}

/**
 * Analyse a WAV blob (or base64/bytes) with the Rust sidecar.
 * Returns `null` when the engine is unavailable so callers can fall back to JS.
 * Throws `RustEngineError` for invalid input or engine failures.
 */
export async function analyzeWavWithRust(
  wav: RustWavInput,
  opts: RustEngineOptions = {}
): Promise<RustAnalyzeResult | null> {
  const wavBase64 = await toWavBase64(wav);
  return postEngine<RustAnalyzeResult>("analyze", { wavBase64 }, opts);
}

/**
 * Compute waveform peak buckets (0..1) with the Rust sidecar.
 * `buckets` is clamped to 1..=200000. Returns `null` when unavailable.
 */
export async function peaksWithRust(
  wav: RustWavInput,
  buckets: number,
  opts: RustEngineOptions = {}
): Promise<RustPeaksResult | null> {
  if (!Number.isFinite(buckets) || buckets < 1) {
    throw new RustEngineError(`buckets must be a number >= 1 (got ${buckets})`, 0, "INVALID_BUCKETS");
  }
  const count = Math.min(RUST_ENGINE_MAX_BUCKETS, Math.floor(buckets));
  const wavBase64 = await toWavBase64(wav);
  return postEngine<RustPeaksResult>("peaks", { wavBase64, buckets: count }, opts);
}

/** Query `/engine/status`. Returns `null` when the hub itself is unreachable. */
export async function getRustEngineStatus(
  opts: RustEngineOptions = {}
): Promise<RustEngineStatus | null> {
  const abort = makeAbort(opts, opts.timeoutMs ?? 5000);
  try {
    const res = await fetch(engineUrl(opts, "/engine/status"), { signal: abort.signal });
    if (!res.ok) return null;
    return (await res.json()) as RustEngineStatus;
  } catch {
    return null;
  } finally {
    abort.cleanup();
  }
}

/** Convenience probe: `true` when the hub is reachable and the binary is installed. */
export async function isRustEngineAvailable(opts: RustEngineOptions = {}): Promise<boolean> {
  const status = await getRustEngineStatus(opts);
  return Boolean(status?.available);
}
