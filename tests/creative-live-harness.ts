/**
 * Live-vs-offline parity harness for the creative AudioWorklet processors.
 *
 * Runs the exact same graph in an OfflineAudioContext and in a realtime
 * AudioContext, captures the realtime output with a dedicated worklet, aligns
 * the two streams and compares them. This proves the live path (used during
 * playback in Spotify) and the offline path (bounces/caches) share one DSP,
 * not just one source file.
 */
import { NodeGraphEngine } from "../src/audio/NodeGraphEngine";
import { ensureCreativeWorklets } from "../src/audio/creative/worklets";
import type { FxGraphState } from "../src/types";

type Result = { name: string; ok: boolean; detail: string };
const results: Result[] = [];

function record(name: string, ok: boolean, detail: string) {
  results.push({ name, ok, detail });
}

const SR = 48000;

function makeTone(seconds: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR));
  for (let i = 0; i < out.length; i++) {
    out[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / SR) + 0.15 * Math.sin((2 * Math.PI * 110 * i) / SR);
  }
  return out;
}

function makeGraph(type: FxGraphState["nodes"][number]["type"], params: Record<string, any>): FxGraphState {
  return {
    nodes: [
      { id: "in", type: "input", label: "in", x: 0, y: 0, bypassed: false, params: {} },
      { id: "fx", type, label: "fx", x: 100, y: 0, bypassed: false, params },
      { id: "out", type: "output", label: "out", x: 200, y: 0, bypassed: false, params: { volume: 1, limiter: false } },
    ],
    connections: [
      { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "fx", toPort: 0 },
      { id: "c2", fromNodeId: "fx", fromPort: 0, toNodeId: "out", toPort: 0 },
    ],
  };
}

const CAPTURE_SOURCE = `
class Capture extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input.length > 0) {
      const ch = new Float32Array(input[0].length);
      ch.set(input[0]);
      this.port.postMessage({ ch });
    }
    return true;
  }
}
registerProcessor('cl-test-capture', Capture);
`;

async function offlineRender(graph: FxGraphState, tone: Float32Array): Promise<Float32Array> {
  const ctx = new OfflineAudioContext(1, tone.length, SR);
  await ensureCreativeWorklets(ctx);
  const engine = new NodeGraphEngine(ctx);
  engine.compile(graph, 120);
  engine.output.connect(ctx.destination);
  const buffer = ctx.createBuffer(1, tone.length, SR);
  buffer.copyToChannel(tone, 0);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(engine.input);
  source.start(0);
  const rendered = await ctx.startRendering();
  return rendered.getChannelData(0).slice();
}

function concat(chunks: Float32Array[]): Float32Array {
  let length = 0;
  for (const chunk of chunks) length += chunk.length;
  const out = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function liveRender(graph: FxGraphState, tone: Float32Array): Promise<{ samples: Float32Array; state: string; sampleRate: number }> {
  const ctx = new AudioContext({ sampleRate: SR });
  try {
    // Build and arm the graph while the context is suspended: the first block
    // after resume corresponds to sample 0, exactly like OfflineAudioContext.
    await ctx.suspend();
    await ensureCreativeWorklets(ctx);
    const captureUrl = URL.createObjectURL(new Blob([CAPTURE_SOURCE], { type: "text/javascript" }));
    await ctx.audioWorklet.addModule(captureUrl);

    const engine = new NodeGraphEngine(ctx);
    engine.compile(graph, 120);
    const zero = ctx.createGain();
    zero.gain.value = 0;
    zero.connect(ctx.destination);
    engine.output.connect(zero);

    const capture = new AudioWorkletNode(ctx, "cl-test-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    engine.output.connect(capture);
    capture.connect(zero);

    const chunks: Float32Array[] = [];
    let received = 0;
    capture.port.onmessage = (event) => {
      const chunk = new Float32Array(event.data.ch);
      chunks.push(chunk);
      received += chunk.length;
    };

    const buffer = ctx.createBuffer(1, tone.length, SR);
    buffer.copyToChannel(tone, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(engine.input);
    source.start(0);

    await ctx.resume();

    const target = tone.length + 8192;
    const deadline = performance.now() + 8000;
    while (received < target && performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const state = ctx.state;
    return { samples: concat(chunks), state, sampleRate: ctx.sampleRate };
  } finally {
    await ctx.close().catch(() => {});
  }
}

function bestShift(
  offline: Float32Array,
  live: Float32Array,
  maxShift: number
): { shift: number; correlation: number } {
  const count = Math.min(8192, offline.length, live.length);
  let best = { shift: 0, correlation: -1 };
  for (let shift = -maxShift; shift <= maxShift; shift++) {
    const refStart = Math.max(0, shift);
    const liveStart = Math.max(0, -shift);
    const n = Math.min(count, offline.length - refStart, live.length - liveStart);
    let dot = 0;
    let aSq = 0;
    let bSq = 0;
    for (let i = 0; i < n; i++) {
      const a = offline[refStart + i];
      const b = live[liveStart + i];
      dot += a * b;
      aSq += a * a;
      bSq += b * b;
    }
    const correlation = dot / Math.sqrt(aSq * bSq + 1e-12);
    if (correlation > best.correlation) best = { shift, correlation };
  }
  return best;
}

async function checkParity(label: string, graph: FxGraphState, tolerance: number) {
  const tone = makeTone(0.85);
  const offline = await offlineRender(graph, tone);
  const live = await liveRender(graph, tone);
  if (live.samples.length < 4096) {
    record(label, false, `live capture too short (${live.samples.length}) state=${live.state}`);
    return;
  }
  const firstNonZero = (data: Float32Array) => {
    for (let i = 0; i < data.length; i++) if (Math.abs(data[i]) > 1e-4) return i;
    return -1;
  };
  const aligned = bestShift(offline, live.samples, 512);
  const refStart = Math.max(0, aligned.shift);
  const liveStart = Math.max(0, -aligned.shift);
  let maxDiff = 0;
  let energy = 0;
  let liveEnergy = 0;
  const count = Math.min(
    offline.length - refStart,
    live.samples.length - liveStart,
    16384
  );
  for (let i = 0; i < count; i++) {
    const a = offline[refStart + i];
    const b = live.samples[liveStart + i];
    maxDiff = Math.max(maxDiff, Math.abs(b - a));
    energy += a * a;
    liveEnergy += b * b;
  }
  const levelRatio = Math.sqrt(liveEnergy / Math.max(1e-12, energy));
  const ok =
    live.sampleRate === SR &&
    count > 4096 &&
    energy / count > 1e-5 &&
    maxDiff <= tolerance &&
    levelRatio > 0.98 &&
    levelRatio < 1.02;
  record(
    label,
    ok,
    `state=${live.state} sr=${live.sampleRate} first=${firstNonZero(offline)}/${firstNonZero(live.samples)} shift=${aligned.shift} corr=${aligned.correlation.toFixed(4)} samples=${count} maxDiff=${maxDiff.toExponential(2)} level=${levelRatio.toFixed(4)}`
  );
}

async function main() {
  try {
    await checkParity(
      "bitcrusher live output matches offline sample-for-sample",
      makeGraph("bitcrusher", { bits: 6, downsample: 11, dither: 0, mix: 1 }),
      1e-6
    );
    await checkParity(
      "granular live output matches offline",
      makeGraph("granular", {
        position: 0.6,
        size: 0.07,
        density: 26,
        pitch: 5,
        spray: 0.2,
        mix: 0.8,
      }),
      1e-4
    );
    await checkParity(
      "spectral freeze live output matches offline",
      makeGraph("spectral", {
        mode: "freeze",
        fftSize: "1024",
        freeze: 0.7,
        smear: 0.5,
        shift: 0,
        mix: 0.8,
      }),
      1e-4
    );
  } catch (err) {
    record("live/offline parity harness", false, String((err as Error)?.stack || err));
  }

  await fetch("/result", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ok: results.every((result) => result.ok), results }),
  });
}

main();
