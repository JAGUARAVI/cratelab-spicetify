/**
 * Native (Rust bridge) sample streaming for large libraries.
 *
 * Chromium cannot memory-map multi-GB sample libraries, so the Rust bridge
 * streams PCM windows from disk. This client is real: it talks to the
 * documented `/native/sample/*` endpoints and throws a typed error when the
 * bridge or the sample is unavailable — it never pretends a stream was loaded.
 */

export type NativeStreamErrorCode =
  | "NATIVE_UNAVAILABLE"
  | "SAMPLE_NOT_FOUND"
  | "STREAM_FAILED"
  | "INVALID_RESPONSE";

export class NativeSampleStreamError extends Error {
  readonly code: NativeStreamErrorCode;
  readonly status?: number;
  readonly detail?: string;

  constructor(code: NativeStreamErrorCode, message: string, status?: number, detail?: string) {
    super(message);
    this.name = "NativeSampleStreamError";
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

export interface NativeSampleInfo {
  path: string;
  frames: number;
  sampleRate: number;
  channels: number;
  durationSec: number;
  format: string;
}

export interface NativePcmWindow {
  channels: Float32Array[];
  sampleRate: number;
  channelsCount: number;
  frames: number;
  startFrame: number;
}

export interface NativeStreamClientOptions {
  baseUrl: string;
  /** Bearer token from the bridge config. */
  token?: string;
  /** Request timeout in milliseconds. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function trimUrl(url: string): string {
  return String(url || "").replace(/\/+$/, "");
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/**
 * Splits interleaved f32le PCM into planar channel arrays. The bridge sends
 * `channels * frames` float32 values in frame-major order.
 */
export function deinterleaveF32(
  bytes: Uint8Array,
  channels: number,
  frames: number
): Float32Array[] {
  const expected = channels * frames * 4;
  if (bytes.byteLength < expected) {
    throw new NativeSampleStreamError(
      "INVALID_RESPONSE",
      `PCM window is truncated: got ${bytes.byteLength} bytes, expected ${expected}.`
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, expected);
  const out: Float32Array[] = Array.from({ length: channels }, () => new Float32Array(frames));
  let offset = 0;
  for (let frame = 0; frame < frames; frame++) {
    for (let ch = 0; ch < channels; ch++) {
      out[ch][frame] = view.getFloat32(offset, true);
      offset += 4;
    }
  }
  return out;
}

export class NativeSampleStreamClient {
  private readonly baseUrl: string;
  private readonly token?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly infoCache = new Map<string, NativeSampleInfo>();

  constructor(options: NativeStreamClientOptions) {
    this.baseUrl = trimUrl(options.baseUrl);
    this.token = options.token;
    this.timeoutMs = Math.max(1000, options.timeoutMs ?? 15000);
    this.fetchImpl = options.fetchImpl || fetch;
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { Accept: "application/json, application/octet-stream" };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  private async request(url: string): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        headers: this.headers(),
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) {
        let payload: any = null;
        try {
          payload = await res.json();
        } catch {}
        const code: NativeStreamErrorCode =
          res.status === 404
            ? "SAMPLE_NOT_FOUND"
            : res.status >= 500
              ? "STREAM_FAILED"
              : "NATIVE_UNAVAILABLE";
        throw new NativeSampleStreamError(
          code,
          payload?.error || `Native bridge returned HTTP ${res.status}.`,
          res.status,
          payload?.detail
        );
      }
      return res;
    } catch (err) {
      if (err instanceof NativeSampleStreamError) throw err;
      const message = err instanceof Error ? err.message : String(err);
      throw new NativeSampleStreamError(
        "NATIVE_UNAVAILABLE",
        `Rust bridge is unreachable: ${message}`,
        undefined,
        this.baseUrl
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async isAvailable(): Promise<boolean> {
    try {
      const res = await this.request(`${this.baseUrl}/native/health`);
      const payload = (await res.json()) as { ok?: boolean };
      return payload?.ok !== false;
    } catch {
      return false;
    }
  }

  /** Asks the bridge for sample metadata without transferring PCM. */
  async getInfo(path: string): Promise<NativeSampleInfo> {
    if (!path) {
      throw new NativeSampleStreamError("SAMPLE_NOT_FOUND", "A sample path is required.");
    }
    const cached = this.infoCache.get(path);
    if (cached) return cached;
    const res = await this.request(
      `${this.baseUrl}/native/sample/info?path=${encodeURIComponent(path)}`
    );
    let payload: any;
    try {
      payload = await res.json();
    } catch (err) {
      throw new NativeSampleStreamError(
        "INVALID_RESPONSE",
        `Native bridge returned invalid sample metadata: ${(err as Error).message}`
      );
    }
    const sampleRate = Number(payload?.sampleRate);
    const channels = Number(payload?.channels);
    const frames = Number(payload?.frames);
    if (!(sampleRate > 0) || !(channels > 0) || !(frames >= 0)) {
      throw new NativeSampleStreamError(
        "INVALID_RESPONSE",
        "Native bridge sample metadata is missing sampleRate/channels/frames."
      );
    }
    const info: NativeSampleInfo = {
      path,
      sampleRate,
      channels,
      frames,
      durationSec: frames / sampleRate,
      format: typeof payload?.format === "string" ? payload.format : "f32le",
    };
    this.infoCache.set(path, info);
    return info;
  }

  /** Reads one PCM window (interleaved f32le) from the bridge. */
  async readWindow(path: string, startFrame: number, frames: number): Promise<NativePcmWindow> {
    const info = await this.getInfo(path);
    const start = Math.max(0, Math.min(info.frames, Math.floor(startFrame)));
    const count = Math.max(0, Math.min(info.frames - start, Math.floor(frames)));
    if (count === 0) {
      return {
        channels: Array.from({ length: info.channels }, () => new Float32Array(0)),
        sampleRate: info.sampleRate,
        channelsCount: info.channels,
        frames: 0,
        startFrame: start,
      };
    }
    const res = await this.request(
      `${this.baseUrl}/native/sample/stream?path=${encodeURIComponent(path)}&startFrame=${start}&frames=${count}`
    );
    const contentType = res.headers.get("content-type") || "";
    let bytes: Uint8Array;
    if (contentType.includes("application/json")) {
      // The bridge may answer with base64 for browsers/proxies that strip binary.
      const payload = (await res.json()) as { dataBase64?: string };
      if (typeof payload?.dataBase64 !== "string") {
        throw new NativeSampleStreamError(
          "INVALID_RESPONSE",
          "Native stream JSON response has no dataBase64 field."
        );
      }
      bytes = decodeBase64ToBytes(payload.dataBase64);
    } else {
      bytes = new Uint8Array(await res.arrayBuffer());
    }
    const planar = deinterleaveF32(bytes, info.channels, count);
    return {
      channels: planar,
      sampleRate: info.sampleRate,
      channelsCount: info.channels,
      frames: count,
      startFrame: start,
    };
  }

  /**
   * Streams the whole asset into planar PCM in bounded windows. The bridge
   * reads from disk per window; callers can stop after the first window if they
   * only need a preview.
   */
  async readAll(
    path: string,
    options: { windowFrames?: number; maxFrames?: number; onProgress?: (frames: number, total: number) => void } = {}
  ): Promise<{ info: NativeSampleInfo; channels: Float32Array[]; frames: number }> {
    const info = await this.getInfo(path);
    const total = Math.min(info.frames, Math.max(0, options.maxFrames ?? info.frames));
    const windowFrames = Math.max(1024, Math.floor(options.windowFrames ?? info.sampleRate * 2));
    const channels = Array.from({ length: info.channels }, () => new Float32Array(total));
    let written = 0;
    while (written < total) {
      const frames = Math.min(windowFrames, total - written);
      const window = await this.readWindow(path, written, frames);
      for (let ch = 0; ch < channels.length; ch++) {
        channels[ch].set(window.channels[ch], written);
      }
      written += window.frames;
      options.onProgress?.(written, total);
      if (window.frames === 0) break;
    }
    return { info, channels, frames: written };
  }
}

/** Threshold above which the UI offers bridge streaming instead of a full decode. */
export const NATIVE_STREAM_THRESHOLD_SEC = 120;

export function shouldStreamSample(durationSec: number): boolean {
  return Number.isFinite(durationSec) && durationSec >= NATIVE_STREAM_THRESHOLD_SEC;
}

export interface DecodedNativeAsset {
  buffer: AudioBuffer;
  info: NativeSampleInfo;
  streamed: true;
}

/**
 * Loads a large sample through the Rust bridge into an AudioBuffer.
 *
 * Throws `NativeSampleStreamError("NATIVE_UNAVAILABLE")` when the bridge is
 * absent. Callers must surface that error (or explicitly decode locally) — this
 * function never silently falls back and pretends the stream succeeded.
 */
export async function loadSampleThroughBridge(
  client: NativeSampleStreamClient,
  ctx: BaseAudioContext,
  path: string,
  options: { windowFrames?: number; onProgress?: (frames: number, total: number) => void } = {}
): Promise<DecodedNativeAsset> {
  const { info, channels, frames } = await client.readAll(path, {
    windowFrames: options.windowFrames,
    onProgress: options.onProgress,
  });
  if (frames <= 0) {
    throw new NativeSampleStreamError(
      "STREAM_FAILED",
      `The native bridge returned no audio frames for "${path}".`
    );
  }
  const buffer = ctx.createBuffer(
    Math.max(1, info.channels),
    frames,
    info.sampleRate
  );
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    buffer.getChannelData(ch).set(channels[ch].subarray(0, frames));
  }
  return { buffer, info, streamed: true };
}
