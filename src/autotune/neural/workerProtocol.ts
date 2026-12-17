/**
 * Message protocol for off-audio-thread neural pitch detection.
 *
 * The shipping DSP node never uses this. The research path can construct a
 * module worker (`new Worker(workerUrl, { type: "module" })`) so ONNX Runtime
 * inference, resampling and model loading never run in the audio callback or
 * on the main thread. The worker URL is supplied by the caller; nothing is
 * bundled unless the feature is explicitly enabled.
 */

import { NeuralPitchOptions, NeuralPitchTrack } from "./types";

export interface NeuralWorkerInitRequest {
  type: "init";
  ortUrl: string;
  modelUrl: string;
  executionProviders?: string[];
  verifyHash?: boolean;
  intraOpNumThreads?: number;
}

export interface NeuralWorkerAnalyzeRequest {
  type: "analyze";
  id: number;
  channels: Float32Array[];
  sampleRate: number;
  options: Omit<NeuralPitchOptions, "onProgress">;
}

export interface NeuralWorkerDisposeRequest {
  type: "dispose";
  id: number;
}

export type NeuralWorkerRequest =
  | NeuralWorkerInitRequest
  | NeuralWorkerAnalyzeRequest
  | NeuralWorkerDisposeRequest;

export interface NeuralWorkerReadyResponse {
  type: "ready";
  loadMs: number;
  executionProviders: string[];
  modelId: string;
}

export interface NeuralWorkerResultResponse {
  type: "result";
  id: number;
  track: NeuralPitchTrack;
}

export interface NeuralWorkerErrorResponse {
  type: "error";
  id: number;
  code: string;
  message: string;
}

export interface NeuralWorkerProgressResponse {
  type: "progress";
  id: number;
  fraction: number;
}

export type NeuralWorkerResponse =
  | NeuralWorkerReadyResponse
  | NeuralWorkerResultResponse
  | NeuralWorkerErrorResponse
  | NeuralWorkerProgressResponse;

export interface NeuralWorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  addEventListener(type: "message", listener: (event: { data: NeuralWorkerResponse }) => void): void;
  addEventListener(type: "error", listener: (event: { message?: string; error?: unknown }) => void): void;
  removeEventListener?(type: "message", listener: (event: { data: NeuralWorkerResponse }) => void): void;
}
