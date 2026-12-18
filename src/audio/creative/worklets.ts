/**
 * AudioWorklet registration for the creative FX processors.
 *
 * A Blob URL keeps the worklet in the same bundle as the app and works both in
 * Spotify's Chromium and in OfflineAudioContexts. Registration is cached per
 * BaseAudioContext (live and each offline render context get their own module
 * registry, as the Web Audio spec requires).
 */
import type { FxGraphState } from "../../types";
import { CREATIVE_WORKLET_SOURCE } from "./creativeWorkletSource";

export const CREATIVE_WORKLET_NODES = {
  bitcrusher: "cl-bitcrusher",
  vocoder: "cl-vocoder",
  pitchcorrect: "cl-pitchcorrect",
  granular: "cl-granular",
  spectral: "cl-spectral",
} as const;

export type CreativeWorkletKind = keyof typeof CREATIVE_WORKLET_NODES;

export class CreativeWorkletError extends Error {
  readonly code = "CREATIVE_WORKLET_UNAVAILABLE";
  constructor(message: string) {
    super(message);
    this.name = "CreativeWorkletError";
  }
}

interface WorkletState {
  promise: Promise<void> | null;
  ready: boolean;
  error: Error | null;
  url: string | null;
}

const states = new WeakMap<BaseAudioContext, WorkletState>();

function stateFor(ctx: BaseAudioContext): WorkletState {
  let state = states.get(ctx);
  if (!state) {
    state = { promise: null, ready: false, error: null, url: null };
    states.set(ctx, state);
  }
  return state;
}

/** True when this context has the creative worklet module loaded. */
export function isCreativeWorkletReady(ctx: BaseAudioContext | null | undefined): boolean {
  if (!ctx) return false;
  return stateFor(ctx).ready;
}

/**
 * Registers the creative processors on a context. Resolves immediately when
 * already registered; rejects with a typed error when AudioWorklet is missing.
 */
export function ensureCreativeWorklets(ctx: BaseAudioContext): Promise<void> {
  const state = stateFor(ctx);
  if (state.ready) return Promise.resolve();
  if (state.error) return Promise.reject(state.error);
  if (state.promise) return state.promise;

  const worklet = (ctx as BaseAudioContext & { audioWorklet?: AudioWorklet }).audioWorklet;
  if (!worklet || typeof worklet.addModule !== "function") {
    const error = new CreativeWorkletError(
      "AudioWorklet is unavailable in this context; creative time/pitch effects cannot run."
    );
    state.error = error;
    return Promise.reject(error);
  }
  if (typeof Blob === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
    const error = new CreativeWorkletError(
      "This host cannot create a worklet module (Blob/URL unavailable)."
    );
    state.error = error;
    return Promise.reject(error);
  }

  const url = URL.createObjectURL(new Blob([CREATIVE_WORKLET_SOURCE], { type: "text/javascript" }));
  state.url = url;
  state.promise = worklet
    .addModule(url)
    .then(() => {
      state.ready = true;
    })
    .catch((err: unknown) => {
      state.error =
        err instanceof Error
          ? err
          : new CreativeWorkletError(`Failed to register creative worklets: ${String(err)}`);
      throw state.error;
    });

  return state.promise;
}

/** Creates one of the registered processors, failing loudly when not ready. */
export function createCreativeWorkletNode(
  ctx: BaseAudioContext,
  kind: CreativeWorkletKind,
  options: AudioWorkletNodeOptions = {}
): AudioWorkletNode {
  const state = stateFor(ctx);
  if (!state.ready) {
    throw new CreativeWorkletError(
      `Creative processor "${kind}" was requested before its module finished loading.`
    );
  }
  if (typeof AudioWorkletNode === "undefined") {
    throw new CreativeWorkletError("AudioWorkletNode is not available in this environment.");
  }
  return new AudioWorkletNode(ctx, CREATIVE_WORKLET_NODES[kind], {
    numberOfInputs: kind === "vocoder" ? 2 : 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    channelCountMode: "max",
    ...options,
  });
}

const WORKLET_NODE_TYPES = new Set<string>([
  "bitcrusher",
  "vocoder",
  "pitchcorrect",
  "granular",
  "spectral",
]);

/** True when a graph contains one or more AudioWorklet-backed nodes. */
export function graphNeedsCreativeWorklets(graph: FxGraphState | null | undefined): boolean {
  if (!graph) return false;
  return graph.nodes.some((node) => !node.bypassed && WORKLET_NODE_TYPES.has(node.type));
}

/** True when a single node type is AudioWorklet-backed. */
export function nodeTypeNeedsCreativeWorklet(type: string): boolean {
  return WORKLET_NODE_TYPES.has(type);
}
