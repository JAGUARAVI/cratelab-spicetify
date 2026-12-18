/**
 * AudioWorklet bridge for the dynamics kernels.
 *
 * The processor source is generated from the *same* self-contained factory the
 * unit tests use (`createDynamicsDsp.toString()`), so live playback, offline
 * bounce and tests cannot drift. The module is installed once per
 * BaseAudioContext and node construction is synchronous after that.
 */

import { createDynamicsDsp, type DynamicsKind, type DynamicsParams } from "./kernels";

export const DYNAMICS_PROCESSOR_NAME = "cratelab-dynamics";

export class DynamicsWorkletUnavailableError extends Error {
  readonly code = "DYNAMICS_WORKLET_UNAVAILABLE";
  constructor(message: string) {
    super(message);
    this.name = "DynamicsWorkletUnavailableError";
  }
}

let moduleUrl: string | null = null;
const readyContexts = new WeakSet<BaseAudioContext>();
const pending = new WeakMap<BaseAudioContext, Promise<void>>();

/** Builds the complete AudioWorklet module source. */
export function buildDynamicsWorkletSource(): string {
  const factorySource = createDynamicsDsp.toString();
  return `
"use strict";
const __createDynamicsDsp = (${factorySource});
const __factory = __createDynamicsDsp();
function __evalAutomation(lane, time) {
  const points = lane.points;
  if (!points || points.length === 0) return null;
  if (time <= points[0].time) return points[0].value;
  const last = points[points.length - 1];
  if (time >= last.time) return last.value;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (time >= a.time && time <= b.time) {
      if (b.curve === "hold") return a.value;
      const span = Math.max(1e-9, b.time - a.time);
      const t = (time - a.time) / span;
      return a.value + (b.value - a.value) * t;
    }
  }
  return last.value;
}
class CrateLabDynamicsProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.kind = opts.kind || "limiter";
    this.baseParams = opts.params || {};
    this.automation = opts.automation || [];
    this.dsp = __factory.create(this.kind, sampleRate, this.baseParams);
    this.frameCount = 0;
    this.meterEvery = Math.max(128, Math.round(sampleRate * 0.03));
    this.port.onmessage = (event) => {
      const data = event && event.data;
      if (!data) return;
      if (data.type === "params") {
        this.baseParams = data.params || {};
        this.dsp.setParams(this.baseParams);
      } else if (data.type === "reset") this.dsp.reset();
    };
  }
  applyAutomation() {
    if (this.automation.length === 0) return;
    const time = currentFrame / sampleRate;
    const next = {};
    for (const key in this.baseParams) next[key] = this.baseParams[key];
    for (let i = 0; i < this.automation.length; i++) {
      const lane = this.automation[i];
      const value = __evalAutomation(lane, time);
      if (value !== null) next[lane.param] = value;
    }
    this.dsp.setParams(next);
  }
  process(inputs, outputs) {
    const output = (outputs && outputs[0]) || [];
    const outL = output[0];
    const outR = output[1] || outL;
    if (!outL) return true;
    const frames = outL.length;
    this.applyAutomation();
    const input = (inputs && inputs[0]) || [];
    const inL = input[0];
    const inR = input[1] || inL;
    if (!inL) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
    } else {
      this.dsp.process(inL, inR, outL, outR, frames);
    }
    this.frameCount += frames;
    if (this.frameCount >= this.meterEvery) {
      this.frameCount = 0;
      try {
        this.port.postMessage({ type: "meters", meters: this.dsp.meters() });
      } catch (err) {
        // A closed port during teardown must not kill the audio thread.
      }
    }
    return true;
  }
}
registerProcessor(${JSON.stringify(DYNAMICS_PROCESSOR_NAME)}, CrateLabDynamicsProcessor);
`;
}

function workletModuleUrl(): string {
  if (moduleUrl) return moduleUrl;
  const source = buildDynamicsWorkletSource();
  if (typeof Blob === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) {
    throw new DynamicsWorkletUnavailableError(
      "Blob URLs are unavailable, so the dynamics AudioWorklet module cannot be installed."
    );
  }
  moduleUrl = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  return moduleUrl;
}

export function isDynamicsWorkletReady(ctx: BaseAudioContext): boolean {
  return readyContexts.has(ctx);
}

/** Installs the dynamics module on a context (idempotent, cached per context). */
export function ensureDynamicsWorklet(ctx: BaseAudioContext): Promise<void> {
  if (readyContexts.has(ctx)) return Promise.resolve();
  const existing = pending.get(ctx);
  if (existing) return existing;
  const worklet = (ctx as BaseAudioContext & { audioWorklet?: AudioWorklet }).audioWorklet;
  if (!worklet || typeof worklet.addModule !== "function") {
    const err = new DynamicsWorkletUnavailableError(
      "This audio context does not expose AudioWorklet; dynamics/mastering DSP requires a Chromium or Firefox context with worklet support."
    );
    // Store and return the *same* rejected promise: creating two would leave a
    // stored rejection with no handler (an unhandledRejection in tests/Node).
    const rejected = Promise.reject(err);
    rejected.catch(() => {});
    pending.set(ctx, rejected);
    return rejected;
  }
  const promise = (async () => {
    let url: string;
    try {
      url = workletModuleUrl();
    } catch (err) {
      throw err instanceof Error ? err : new DynamicsWorkletUnavailableError(String(err));
    }
    try {
      await worklet.addModule(url);
    } catch (err) {
      // A CSP that blocks blob: URLs can still run data: modules.
      const fallback = `data:text/javascript;base64,${base64Utf8(buildDynamicsWorkletSource())}`;
      await worklet.addModule(fallback);
    }
    readyContexts.add(ctx);
  })();
  pending.set(ctx, promise);
  return promise;
}

function base64Utf8(text: string): string {
  if (typeof btoa === "function") {
    // Encode UTF-8 safely before btoa.
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary);
  }
  // Node/test fallback (worklets are browser-only, but this keeps the helper
  // usable from Node tooling without importing Buffer).
  return "";
}

export interface DynamicsAutomationPoint {
  time: number;
  value: number;
  curve: "linear" | "hold";
}

export interface DynamicsAutomationLane {
  param: string;
  points: DynamicsAutomationPoint[];
}

export interface CreateDynamicsNodeOptions {
  kind: DynamicsKind;
  params: DynamicsParams;
  /** 2 = stereo processing (default). */
  channelCount?: number;
  /**
   * Offline-render parameter automation in context seconds. The processor
   * evaluates these per render quantum so an automated dynamics parameter uses
   * the same lane values as the live transport without needing AudioParams.
   */
  automation?: DynamicsAutomationLane[];
}

/**
 * Creates a dynamics AudioWorkletNode. Throws a typed error when the module has
 * not been installed — callers must await `ensureDynamicsWorklet` first. There
 * is deliberately no silent pass-through fallback.
 */
export function createDynamicsNode(
  ctx: BaseAudioContext,
  options: CreateDynamicsNodeOptions
): AudioWorkletNode {
  if (!readyContexts.has(ctx)) {
    throw new DynamicsWorkletUnavailableError(
      `Dynamics AudioWorklet is not installed on this context; cannot create '${options.kind}'.`
    );
  }
  const WorkletNode = (globalThis as { AudioWorkletNode?: typeof AudioWorkletNode }).AudioWorkletNode;
  if (!WorkletNode) {
    throw new DynamicsWorkletUnavailableError("AudioWorkletNode is not available in this environment.");
  }
  const channelCount = options.channelCount ?? 2;
  return new WorkletNode(ctx, DYNAMICS_PROCESSOR_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [channelCount],
    channelCount,
    channelCountMode: "explicit",
    channelInterpretation: "speakers",
    processorOptions: {
      kind: options.kind,
      params: options.params,
      automation: options.automation ?? [],
    },
  });
}

export function updateDynamicsNode(node: AudioWorkletNode, params: DynamicsParams): void {
  node.port.postMessage({ type: "params", params });
}

export function resetDynamicsNode(node: AudioWorkletNode): void {
  node.port.postMessage({ type: "reset" });
}

/** Latency (in samples) the lookahead limiter introduces at a sample rate. */
export function dynamicsLatencySamples(
  kind: DynamicsKind,
  params: DynamicsParams,
  sampleRate: number
): number {
  if (kind !== "limiter" && kind !== "mastering") return 0;
  const raw = params.lookahead;
  const ms = typeof raw === "number" && Number.isFinite(raw) ? raw : 4;
  return Math.max(1, Math.min(2048, Math.round(ms * 0.001 * sampleRate))) + 4;
}

/** True when a Fusion graph contains at least one dynamics node. */
export function graphUsesDynamicsNodes(graph: {
  nodes: Array<{ type: string; bypassed?: boolean }>;
}): boolean {
  const kinds = new Set<string>([
    "dyneq",
    "multiband",
    "transient",
    "deesser",
    "gate",
    "limiter",
    "mastering",
  ]);
  return graph.nodes.some((node) => !node.bypassed && kinds.has(node.type));
}
