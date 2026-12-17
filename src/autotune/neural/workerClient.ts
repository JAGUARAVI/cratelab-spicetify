/**
 * Main-thread client for the neural pitch worker.
 *
 * Requests are serialised: ONNX sessions are not re-entrant across concurrent
 * analyses, and the research path analyses one selection at a time. If the
 * worker cannot start or the model is unavailable, the caller should catch the
 * error and use `detectPitchYinFrames` (or the high-level
 * `detectPitchWithFallback`).
 */

import {
  NeuralPitchOptions,
  NeuralPitchTrack,
} from "./types";
import {
  NeuralWorkerLike,
  NeuralWorkerRequest,
  NeuralWorkerResponse,
} from "./workerProtocol";

export interface NeuralWorkerClientOptions {
  worker: NeuralWorkerLike;
  ortUrl: string;
  modelUrl: string;
  executionProviders?: string[];
  verifyHash?: boolean;
  intraOpNumThreads?: number;
  timeoutMs?: number;
}

interface Pending {
  resolve: (track: NeuralPitchTrack) => void;
  reject: (error: Error) => void;
  onProgress?: (fraction: number) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export class NeuralPitchWorkerClient {
  private readonly worker: NeuralWorkerLike;
  private readonly options: NeuralWorkerClientOptions;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private ready: Promise<void> | null = null;
  private disposed = false;
  /** Model load time reported by the worker (ms). */
  loadMs = 0;

  constructor(options: NeuralWorkerClientOptions) {
    this.worker = options.worker;
    this.options = options;
    this.worker.addEventListener("message", (event) => this.handleMessage(event.data));
    this.worker.addEventListener("error", (event) => {
      const message = event.message || String(event.error ?? "Worker crashed");
      for (const pending of this.pending.values()) {
        if (pending.timer) clearTimeout(pending.timer);
        pending.reject(new Error(message));
      }
      this.pending.clear();
    });
  }

  init(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Timed out loading SwiftF0 in the neural worker."));
      }, this.options.timeoutMs ?? 30000);
      const onReady = (event: { data: NeuralWorkerResponse }) => {
        if (event.data && event.data.type === "ready") {
          clearTimeout(timer);
          this.loadMs = event.data.loadMs;
          this.worker.removeEventListener?.("message", onReady);
          resolve();
        } else if (event.data && event.data.type === "error") {
          clearTimeout(timer);
          this.worker.removeEventListener?.("message", onReady);
          reject(new Error(event.data.message));
        }
      };
      const anyWorker = this.worker as unknown as {
        addEventListener(type: string, listener: (event: { data: NeuralWorkerResponse }) => void): void;
        removeEventListener?(type: string, listener: (event: { data: NeuralWorkerResponse }) => void): void;
      };
      anyWorker.addEventListener("message", onReady);
      const request: NeuralWorkerRequest = {
        type: "init",
        ortUrl: this.options.ortUrl,
        modelUrl: this.options.modelUrl,
        executionProviders: this.options.executionProviders,
        verifyHash: this.options.verifyHash,
        intraOpNumThreads: this.options.intraOpNumThreads,
      };
      this.worker.postMessage(request);
    });
    return this.ready;
  }

  async analyze(
    channels: Float32Array[],
    sampleRate: number,
    options: NeuralPitchOptions = {}
  ): Promise<NeuralPitchTrack> {
    if (this.disposed) throw new Error("Neural worker client was disposed.");
    await this.init();
    const id = this.nextId++;
    const { onProgress, ...serialisable } = options;
    const request: NeuralWorkerRequest = {
      type: "analyze",
      id,
      channels,
      sampleRate,
      options: serialisable,
    };
    return new Promise<NeuralPitchTrack>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Neural pitch analysis timed out (${id}).`));
      }, this.options.timeoutMs ?? 120000);
      this.pending.set(id, { resolve, reject, onProgress, timer });
      try {
        const transfer = channels.map((channel) => channel.buffer).filter(Boolean);
        this.worker.postMessage(request, transfer as Transferable[]);
      } catch {
        // Some Worker implementations reject transfers for non-transferable
        // views; retry without a transfer list rather than failing the analysis.
        this.worker.postMessage(request);
      }
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.worker.postMessage({ type: "dispose", id: this.nextId++ } satisfies NeuralWorkerRequest);
    } catch {
      // Ignore post-to-terminated-worker errors.
    }
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new Error("Neural worker disposed."));
    }
    this.pending.clear();
    this.worker.terminate();
  }

  private handleMessage(message: NeuralWorkerResponse): void {
    if (!message || typeof message !== "object") return;
    if (message.type === "progress") {
      this.pending.get(message.id)?.onProgress?.(message.fraction);
      return;
    }
    if (message.type === "ready") return;
    if (message.type === "error") {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new Error(`${message.code}: ${message.message}`));
      return;
    }
    if (message.type === "result") {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (pending.timer) clearTimeout(pending.timer);
      pending.resolve(message.track);
    }
  }
}
