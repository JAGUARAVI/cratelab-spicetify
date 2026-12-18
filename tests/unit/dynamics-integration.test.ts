import assert from "node:assert/strict";
import { test } from "node:test";
import { createDspNode } from "../../src/audio/NodeGraphEngine";
import {
  defaultMasterStrip,
  normalizeMasterStrip,
} from "../../src/audio/MixerEngine";
import {
  buildDynamicsWorkletSource,
  DYNAMICS_PROCESSOR_NAME,
  dynamicsLatencySamples,
  graphUsesDynamicsNodes,
  DynamicsWorkletUnavailableError,
  ensureDynamicsWorklet,
} from "../../src/audio/dynamics/worklet";
import { createDefaultParams, NODE_DEFINITIONS } from "../../src/audio/NodeDefinitions";
import type { FxNodeData } from "../../src/types";

const DYNAMICS_TYPES = ["dyneq", "multiband", "transient", "deesser", "gate", "limiter", "mastering"] as const;

function node(type: FxNodeData["type"], params: Record<string, number | string | boolean> = {}): FxNodeData {
  return {
    id: `n-${type}`,
    type,
    label: type,
    x: 0,
    y: 0,
    bypassed: false,
    params: { ...createDefaultParams(type), ...params },
  };
}

test("every dynamics node has real params and a positive parameter count", () => {
  for (const type of DYNAMICS_TYPES) {
    const def = NODE_DEFINITIONS[type];
    assert.ok(def, `missing definition for ${type}`);
    assert.equal(def.category, "dynamics");
    assert.ok(def.deletable);
    assert.ok(def.params.length >= 5, `${type} needs real controls`);
    const keys = new Set(def.params.map((p) => p.key));
    assert.equal(keys.size, def.params.length, `${type} duplicate param keys`);
    const defaults = createDefaultParams(type);
    for (const spec of def.params) assert.ok(spec.key in defaults, `${type}.${spec.key} default`);
  }
});

test("master strip normalizes the true-peak limiter opt-in", () => {
  const defaults = defaultMasterStrip();
  assert.equal(defaults.truePeakLimiter, false);
  assert.equal(defaults.limiterLookaheadMs, 4);
  const normalized = normalizeMasterStrip({ truePeakLimiter: true, limiterLookaheadMs: 99 });
  assert.equal(normalized.truePeakLimiter, true);
  assert.equal(normalized.limiterLookaheadMs, 10);
  const low = normalizeMasterStrip({ truePeakLimiter: false, limiterLookaheadMs: 0 });
  assert.equal(low.limiterLookaheadMs, 0.5);
  assert.equal(low.truePeakLimiter, false);
});

test("graphUsesDynamicsNodes ignores bypassed and unrelated nodes", () => {
  assert.equal(graphUsesDynamicsNodes({ nodes: [] }), false);
  assert.equal(
    graphUsesDynamicsNodes({ nodes: [{ type: "compressor", bypassed: false }] }),
    false
  );
  assert.equal(
    graphUsesDynamicsNodes({ nodes: [{ type: "limiter", bypassed: true }] }),
    false
  );
  assert.equal(
    graphUsesDynamicsNodes({ nodes: [{ type: "limiter", bypassed: false }] }),
    true
  );
});

test("dynamics node creation fails with a typed error when no worklet is installed", async () => {
  const fakeCtx = {
    sampleRate: 48000,
    createGain: () => ({ connect: () => {}, disconnect: () => {}, gain: { value: 1 } }),
  } as unknown as BaseAudioContext;
  for (const type of DYNAMICS_TYPES) {
    assert.throws(
      () => createDspNode(fakeCtx, node(type), 120),
      (err: unknown) =>
        err instanceof DynamicsWorkletUnavailableError &&
        err.code === "DYNAMICS_WORKLET_UNAVAILABLE"
    );
  }
  await assert.rejects(
    ensureDynamicsWorklet(fakeCtx),
    (err: unknown) => err instanceof DynamicsWorkletUnavailableError
  );
});

test("limiter lookahead latency is real and matches the kernel delay", () => {
  assert.equal(dynamicsLatencySamples("limiter", { lookahead: 4 }, 48000), 196);
  assert.equal(dynamicsLatencySamples("limiter", { lookahead: 10 }, 48000), 484);
  assert.equal(dynamicsLatencySamples("transient", {}, 48000), 0);
});

test("worklet module source is self-contained and registers the processor", () => {
  const source = buildDynamicsWorkletSource();
  assert.ok(source.includes(`registerProcessor("${DYNAMICS_PROCESSOR_NAME}"`));
  assert.ok(source.includes("class CrateLabDynamicsProcessor"));
  assert.ok(source.length > 5000, "kernel source is embedded");
  assert.equal(/\bimport\s/.test(source), false, "worklet source cannot import");
  assert.equal(/\bexport\s/.test(source), false, "worklet source cannot export");
  for (const kind of DYNAMICS_TYPES) assert.ok(source.includes(`"${kind}"`) || source.includes(`'${kind}'`));

  // Evaluate the generated module in a minimal worklet global scope. This
  // catches mangling/stringification regressions that static checks miss.
  const registered = new Map<string, unknown>();
  const globals = globalThis as unknown as Record<string, unknown>;
  const originalProcessor = globals.AudioWorkletProcessor;
  const originalRegister = globals.registerProcessor;
  const originalRate = globals.sampleRate;
  globals.AudioWorkletProcessor = class {
    port = { postMessage() {}, onmessage: null };
  };
  globals.registerProcessor = (name: string, ctor: unknown) => registered.set(name, ctor);
  globals.sampleRate = 48000;
  try {
    // eslint-disable-next-line no-new-func
    new Function(source)();
    assert.ok(registered.has(DYNAMICS_PROCESSOR_NAME), "processor registered");
    const ctor = registered.get(DYNAMICS_PROCESSOR_NAME) as new (options: unknown) => {
      process(inputs: unknown[], outputs: unknown[]): boolean;
    };
    const node = new ctor({ processorOptions: { kind: "limiter", params: { ceiling: -1 } } });
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const keep = node.process(
      [[new Float32Array(128), new Float32Array(128)]],
      [[outL, outR]]
    );
    assert.equal(keep, true);
    assert.ok(outL.every((v) => Number.isFinite(v)));
  } finally {
    globals.AudioWorkletProcessor = originalProcessor;
    globals.registerProcessor = originalRegister;
    globals.sampleRate = originalRate as number;
  }
});
