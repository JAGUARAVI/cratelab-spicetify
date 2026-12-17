/**
 * Module worker entry point for neural pitch detection.
 *
 * Load this as a separate research asset, e.g.
 *   new Worker(new URL("./neuralPitchWorker.js", import.meta.url), { type: "module" })
 *
 * ONNX Runtime Web is imported from the URL supplied by the caller so the main
 * CrateLab bundle never contains ORT. The model URL is fetched and hash-checked
 * inside the worker.
 */

import { detectPitchSwiftF0, loadSwiftF0, SwiftF0Session } from "./swiftf0";
import {
  NeuralWorkerErrorResponse,
  NeuralWorkerProgressResponse,
  NeuralWorkerRequest,
  NeuralWorkerResultResponse,
  NeuralWorkerReadyResponse,
} from "./workerProtocol";
import { OrtModuleLike } from "./types";

interface WorkerScope {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: NeuralWorkerRequest }) => void) | null;
}

const scope = globalThis as unknown as WorkerScope;
let session: SwiftF0Session | null = null;

function post(message: NeuralWorkerReadyResponse | NeuralWorkerResultResponse | NeuralWorkerErrorResponse | NeuralWorkerProgressResponse) {
  scope.postMessage(message);
}

scope.onmessage = async (event) => {
  const request = event.data;
  if (!request || typeof request !== "object") return;

  if (request.type === "init") {
    try {
      const ort = (await import(/* @vite-ignore */ request.ortUrl)) as OrtModuleLike;
      session = await loadSwiftF0({
        ort,
        model: request.modelUrl,
        verifyHash: request.verifyHash,
        executionProviders: request.executionProviders,
        intraOpNumThreads: request.intraOpNumThreads,
      });
      post({
        type: "ready",
        loadMs: session.loadMs,
        executionProviders: session.executionProviders,
        modelId: session.descriptor.id,
      });
    } catch (error) {
      post({
        type: "error",
        id: -1,
        code: (error as { code?: string }).code ?? "SESSION_FAILED",
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (request.type === "analyze") {
    if (!session) {
      post({
        type: "error",
        id: request.id,
        code: "SESSION_FAILED",
        message: "Worker has not loaded SwiftF0 yet.",
      });
      return;
    }
    try {
      const track = await detectPitchSwiftF0(session, request.channels, request.sampleRate, {
        ...request.options,
        onProgress: (fraction) => post({ type: "progress", id: request.id, fraction }),
      });
      post({ type: "result", id: request.id, track });
    } catch (error) {
      post({
        type: "error",
        id: request.id,
        code: (error as { code?: string }).code ?? "INFERENCE_FAILED",
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (request.type === "dispose") {
    try {
      await session?.session.release?.();
    } catch {
      // Session release is best-effort.
    }
    session = null;
    post({ type: "result", id: request.id, track: emptyTrack() });
  }
};

function emptyTrack() {
  return {
    frames: [],
    hopSec: 0.016,
    sampleRate: 0,
    source: "neural" as const,
    modelId: "disposed",
    warnings: ["Worker disposed."],
    analysisMs: 0,
  };
}
