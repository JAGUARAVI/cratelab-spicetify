/**
 * Browser integration proof for the live Auto-Tune node.
 *
 * Runs in Chromium (the engine Spotify uses). Firefox's OfflineAudioContext
 * currently drops ScriptProcessorNode blocks even for a bare passthrough, so
 * this harness intentionally runs under Chrome rather than the Firefox render
 * suite. It exercises the real graph path (`createDspNode` -> ScriptProcessor ->
 * AutotuneProcessor) and measures the output pitch with the shared YIN detector.
 */
import { NodeGraphEngine } from "../src/audio/NodeGraphEngine";
import { createAutotuneAudioNode } from "../src/autotune/live";
import { detectPitchYin } from "../src/autotune/pitch";

type Result = { name: string; ok: boolean; detail: string };
const results: Result[] = [];

function record(name: string, ok: boolean, detail: string) {
  results.push({ name, ok, detail });
}

async function run(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
  } catch (err) {
    record(name, false, `threw: ${String(err)}`);
  }
}

const SR = 48000;
const SECONDS = 2;

function detunedBuffer(ctx: OfflineAudioContext): AudioBuffer {
  const buffer = ctx.createBuffer(1, Math.ceil(SECONDS * SR), SR);
  const data = buffer.getChannelData(0);
  let phase = 0;
  for (let i = 0; i < data.length; i++) {
    phase += (2 * Math.PI * 445.1) / SR; // 20 cents sharp of A4
    data[i] = 0.4 * Math.sin(phase);
  }
  return buffer;
}

function rms(buffer: AudioBuffer, fromSec: number, toSec: number): number {
  let sum = 0;
  let count = 0;
  const from = Math.floor(fromSec * SR);
  const to = Math.min(buffer.length, Math.floor(toSec * SR));
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = from; i < to; i++) {
      sum += data[i] * data[i];
      count++;
    }
  }
  return Math.sqrt(sum / Math.max(1, count));
}

function pitchAtEnd(buffer: AudioBuffer): number | null {
  const left = buffer.getChannelData(0);
  const estimate = detectPitchYin(left.subarray(left.length - 8192), SR, {
    windowSize: 8192,
  });
  return estimate ? estimate.frequency : null;
}

const TUNE_PARAMS = {
  mode: "chromatic" as const,
  key: 0,
  scale: "chromatic" as const,
  retuneMs: 0,
  humanize: 0,
  transitionMs: 0,
  vibrato: 0,
  mix: 1,
  transposeSemitones: 0,
  tracking: 0.8,
  rangeSemitones: 12,
};

async function main() {
  await run("direct Auto-Tune node corrects pitch offline", async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(SECONDS * SR), SR);
    const source = ctx.createBufferSource();
    source.buffer = detunedBuffer(ctx);
    const node = createAutotuneAudioNode(ctx, TUNE_PARAMS);
    source.connect(node.input);
    node.output.connect(ctx.destination);
    source.start(0);
    const rendered = await ctx.startRendering();
    const pitch = pitchAtEnd(rendered);
    const level = rms(rendered, 1.2, 1.9);
    const ok = pitch !== null && Math.abs(pitch - 440) < 3 && level > 0.15;
    record(
      "direct Auto-Tune node corrects pitch offline",
      ok,
      `pitch=${pitch === null ? "none" : pitch.toFixed(2)}Hz rms=${level.toFixed(3)}`
    );
  });

  await run("Fusion graph Auto-Tune node corrects pitch offline", async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(SECONDS * SR), SR);
    const source = ctx.createBufferSource();
    source.buffer = detunedBuffer(ctx);
    const engine = new NodeGraphEngine(ctx);
    engine.compile(
      {
        nodes: [
          { id: "in", type: "input", label: "In", x: 0, y: 0, bypassed: false, params: {} },
          {
            id: "tune",
            type: "autotune",
            label: "Auto-Tune",
            x: 180,
            y: 0,
            bypassed: false,
            params: { ...TUNE_PARAMS },
          },
          {
            id: "out",
            type: "output",
            label: "Out",
            x: 360,
            y: 0,
            bypassed: false,
            params: { volume: 1, limiter: false },
          },
        ],
        connections: [
          { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "tune", toPort: 0 },
          { id: "c2", fromNodeId: "tune", fromPort: 0, toNodeId: "out", toPort: 0 },
        ],
      },
      120
    );
    engine.output.connect(ctx.destination);
    source.connect(engine.input);
    source.start(0);
    const rendered = await ctx.startRendering();
    const pitch = pitchAtEnd(rendered);
    const level = rms(rendered, 1.2, 1.9);
    const ok = pitch !== null && Math.abs(pitch - 440) < 3 && level > 0.15;
    record(
      "Fusion graph Auto-Tune node corrects pitch offline",
      ok,
      `pitch=${pitch === null ? "none" : pitch.toFixed(2)}Hz rms=${level.toFixed(3)} nodes=${engine.getNodeCount()}`
    );
    engine.dispose();
  });

  await run("Auto-Tune mix at zero is a dry offline passthrough", async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(SECONDS * SR), SR);
    const source = ctx.createBufferSource();
    const buffer = detunedBuffer(ctx);
    source.buffer = buffer;
    const node = createAutotuneAudioNode(ctx, { ...TUNE_PARAMS, mix: 0 });
    source.connect(node.input);
    node.output.connect(ctx.destination);
    source.start(0);
    const rendered = await ctx.startRendering();
    const dry = buffer.getChannelData(0);
    const wet = rendered.getChannelData(0);
    // ScriptProcessorNode adds one block of latency even at mix 0. Find that
    // integer delay, then require the waveform to be an exact dry copy.
    let bestDelay = -1;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (let delay = 0; delay <= 512; delay++) {
      let diff = 0;
      for (let i = delay + 1024; i < dry.length - 1024; i += 7) {
        diff = Math.max(diff, Math.abs(dry[i - delay] - wet[i]));
        if (diff >= bestDiff) break;
      }
      if (diff < bestDiff) {
        bestDiff = diff;
        bestDelay = delay;
      }
    }
    const ok = bestDelay >= 0 && bestDelay <= 512 && bestDiff < 1e-6;
    record(
      "Auto-Tune mix at zero is a dry offline passthrough",
      ok,
      `delay=${bestDelay} frames maxDiff=${bestDiff.toExponential(2)}`
    );
  });

  await fetch("/result", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ok: results.every((r) => r.ok), results }),
  });
}

main().catch((err) => {
  fetch("/result", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ok: false,
      results: [...results, { name: "harness", ok: false, detail: String(err) }],
    }),
  });
});
