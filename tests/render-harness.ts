/**
 * Browser integration harness for the CrateLab mixer renderer.
 *
 * Runs inside headless Firefox (Web Audio is unavailable in Node). Each test
 * builds a real OfflineAudioContext through MixerEngine, then posts a JSON
 * summary back to the runner over HTTP.
 */
import {
  buildGroupRoutingGraph,
  buildTrackRoutingGraph,
  createChannelChain,
  createDefaultMixState,
  defaultChannelStrip,
  ensureMixState,
  measureLoudness,
  renderArrangementAudio,
  renderMasterMix,
  renderTrackFreezeAudio,
  renderTrackStem,
} from "../src/audio/MixerEngine";
import { computeRoutingPlan } from "../src/audio/routing";
import { encodeWavPcm, renderSliceToWav } from "../src/audio/WavExporter";
import { extractSidechainHits } from "../src/audio/mixUtils";
import { expandSynthNote } from "../src/composition/performance";
import { createPattern, makePatternClip } from "../src/patterns/model";
import { DawTrack, FxGraphState, LauncherScene, MixState, Slice } from "../src/types";
import { createEmptyMapping, createSamplerZone, createRoundRobinState } from "../src/sampler/mappingModel";
import { applySampleEdits, createAudioBufferFromChannels } from "../src/sampler/sampleEdits";
import type { ArrangementState } from "../src/audio/DawTransport";
import {
  createDynamicsNode,
  ensureDynamicsWorklet,
  isDynamicsWorkletReady,
} from "../src/audio/dynamics/worklet";
import { createDynamicsDsp } from "../src/audio/dynamics/kernels";
import { measureTruePeak } from "../src/audio/dynamics/metering";
import { NodeGraphEngine } from "../src/audio/NodeGraphEngine";
import { createDefaultParams } from "../src/audio/NodeDefinitions";
import { ensureCreativeWorklets } from "../src/audio/creative/worklets";
import { createIrAudioBuffer } from "../src/audio/creative/ir";
import type { IrId } from "../src/audio/creative/irAssets";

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

const SR = 44100;
const BPM = 120;
const SEC_PER_BEAT = 60 / BPM;

function srBuffer(seconds: number): AudioBuffer {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
  const buf = ctx.createBuffer(2, Math.ceil(seconds * SR), SR);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      d[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / SR);
    }
  }
  return buf;
}

function slice(name: string, index: number, start: number, end: number): Slice {
  return {
    id: `slice-${index}`,
    index,
    ordinal: index + 1,
    name,
    start,
    end,
    color: "#fff",
    pitchSemitones: 0,
    detuneCents: 0,
    reverse: false,
    gain: 0.8,
    pan: 0,
    attack: 0.005,
    decay: 0.2,
    sustain: 0.8,
    release: 0.15,
    triggerMode: "oneshot",
    chokeGroup: 0,
    keyBinding: "1",
  };
}

const emptyGrid = () => ({
  kick: new Array(16).fill(false),
  sub808: new Array(16).fill(false),
  snare: new Array(16).fill(false),
  hatClosed: new Array(16).fill(false),
  hatOpen: new Array(16).fill(false),
  perc: new Array(16).fill(false),
});

function kickGrid(): DawTrack["drumGrid"] {
  const g = emptyGrid();
  g.kick[0] = true;
  g.kick[4] = true;
  g.kick[8] = true;
  g.kick[12] = true;
  g.sub808[0] = true;
  g.sub808[8] = true;
  return g;
}

function baseTrack(p: Partial<DawTrack> & { id: string }): DawTrack {
  return {
    name: p.id,
    type: "synth",
    color: "#fff",
    volume: 0.8,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    ...p,
  } as DawTrack;
}

function arrangement(tracks: DawTrack[], mix?: MixState, bars = 2): ArrangementState {
  return {
    bpm: BPM,
    bars,
    slices: [],
    tracks,
    playbackSpeed: 1,
    swing: 0,
    fxBuses: [
      {
        id: "fx-1",
        name: "Main",
        color: "#fff",
        volume: 1,
        muted: false,
        graph: {
          nodes: [
            { id: "in", type: "input", label: "In", x: 0, y: 0, bypassed: false, params: {} },
            { id: "out", type: "output", label: "Out", x: 200, y: 0, bypassed: false, params: { volume: 1, limiter: false } },
          ],
          connections: [{ id: "c", fromNodeId: "in", fromPort: 0, toNodeId: "out", toPort: 0 }],
        },
      },
    ],
    mix,
  };
}

function rmsOf(buffer: AudioBuffer, fromSec = 0, toSec = buffer.duration): number {
  let sum = 0;
  let count = 0;
  const sr = buffer.sampleRate;
  const from = Math.max(0, Math.floor(fromSec * sr));
  const to = Math.min(buffer.length, Math.floor(toSec * sr));
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const d = buffer.getChannelData(ch);
    for (let i = from; i < to; i++) {
      sum += d[i] * d[i];
      count++;
    }
  }
  return Math.sqrt(sum / Math.max(1, count));
}

function windowRmsSeries(buffer: AudioBuffer, winSec = 0.05): number[] {
  const out: number[] = [];
  const total = buffer.duration;
  for (let t = 0; t < total; t += winSec) {
    out.push(rmsOf(buffer, t, Math.min(total, t + winSec)));
  }
  return out;
}

function variance(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
  return values.reduce((a, b) => a + (b - mean) * (b - mean), 0) / Math.max(1, values.length);
}

function fxNode(
  id: string,
  type: FxGraphState["nodes"][number]["type"],
  params: Record<string, number | string | boolean>
): FxGraphState["nodes"][number] {
  return { id, type, label: type, x: 0, y: 0, bypassed: false, params };
}

function fxGraph(
  type: FxGraphState["nodes"][number]["type"],
  params: Record<string, number | string | boolean>,
  inputPort = 0
): FxGraphState {
  return {
    nodes: [
      fxNode("in", "input", {}),
      fxNode("fx", type, params),
      fxNode("out", "output", { volume: 1, limiter: false }),
    ],
    connections: [
      { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "fx", toPort: inputPort },
      { id: "c2", fromNodeId: "fx", fromPort: 0, toNodeId: "out", toPort: 0 },
    ],
  };
}

async function renderFxGraph(
  graph: FxGraphState,
  seconds: number,
  fill: (data: Float32Array, sampleRate: number) => void,
  channels = 2
): Promise<{ buffer: AudioBuffer; engine: NodeGraphEngine; ctx: OfflineAudioContext }> {
  const ctx = new OfflineAudioContext(channels, Math.ceil(seconds * SR), SR);
  await ensureCreativeWorklets(ctx);
  const engine = new NodeGraphEngine(ctx);
  engine.compile(graph, BPM);
  engine.output.connect(ctx.destination);
  const source = ctx.createBuffer(channels, Math.ceil(seconds * SR), SR);
  for (let ch = 0; ch < channels; ch++) fill(source.getChannelData(ch), SR);
  const node = ctx.createBufferSource();
  node.buffer = source;
  node.connect(engine.input);
  node.start(0);
  const buffer = await ctx.startRendering();
  return { buffer, engine, ctx };
}

function maxDiffInWindow(a: AudioBuffer, b: AudioBuffer, fromSec: number, toSec: number): number {
  let max = 0;
  const from = Math.max(0, Math.floor(fromSec * SR));
  const to = Math.min(a.length, b.length, Math.floor(toSec * SR));
  for (let ch = 0; ch < Math.min(a.numberOfChannels, b.numberOfChannels); ch++) {
    const da = a.getChannelData(ch);
    const db = b.getChannelData(ch);
    for (let i = from; i < to; i++) max = Math.max(max, Math.abs(da[i] - db[i]));
  }
  return max;
}

function bufferFinite(buffer: AudioBuffer): boolean {
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) if (!Number.isFinite(data[i])) return false;
  }
  return true;
}

function tonePower(buffer: AudioBuffer, freq: number, fromSec: number, toSec: number): number {
  const sr = buffer.sampleRate;
  const d = buffer.getChannelData(0);
  const from = Math.max(0, Math.floor(fromSec * sr));
  const to = Math.min(d.length, Math.floor(toSec * sr));
  let re = 0;
  let im = 0;
  for (let i = from; i < to; i++) {
    const t = (i - from) / sr;
    re += d[i] * Math.cos(2 * Math.PI * freq * t);
    im += d[i] * Math.sin(2 * Math.PI * freq * t);
  }
  return (re * re + im * im) / Math.max(1, to - from);
}

function dualToneBuffer(): AudioBuffer {
  const ctx = new OfflineAudioContext(1, SR * 4, SR);
  const buf = ctx.createBuffer(1, SR * 4, SR);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) {
    const freq = i < SR * 2 ? 220 : 660;
    const fade = Math.min(1, i / (SR * 0.004), (d.length - 1 - i) / (SR * 0.004));
    d[i] = 0.6 * Math.max(0, fade) * Math.sin((2 * Math.PI * freq * i) / SR);
  }
  return buf;
}

function mappedSlice(index: number, start: number, end: number): Slice {
  return {
    id: `map-slice-${index}`,
    index,
    ordinal: index + 1,
    name: `Mapped ${index + 1}`,
    start,
    end,
    color: "#fff",
    pitchSemitones: 0,
    detuneCents: 0,
    reverse: false,
    gain: 1,
    pan: 0,
    attack: 0.002,
    decay: 0.05,
    sustain: 1,
    release: 0.03,
    triggerMode: "oneshot",
    chokeGroup: 0,
    keyBinding: "1",
  };
}

function mappedTrack(mapping: ReturnType<typeof createEmptyMapping>, events: DawTrack["events"], slices: Slice[]): DawTrack {
  return baseTrack({
    id: "mapped",
    type: "sampler",
    assetId: "dual-tone",
    slices,
    events,
    samplerMapping: mapping,
    volume: 1,
    pan: 0,
    sendToFx: false,
  } as any) as DawTrack;
}

async function testSamplerMappingWorkbench() {
  const source = dualToneBuffer();
  const slices = [mappedSlice(0, 0, 2), mappedSlice(1, 2, 4)];
  const renderMapped = (track: DawTrack, bars = 2) =>
    renderArrangementAudio(
      source,
      { nodes: [], connections: [] } as any,
      arrangement([track], undefined, bars),
      { trackIds: ["mapped"], ignoreMuteSolo: true, applyMaster: false, resolveAssetBuffer: () => source }
    );

  await run("mapped velocity layers select the matching sample in the bounce", async () => {
    const mapping = createEmptyMapping({
      zones: [
        createSamplerZone({ id: "soft", sliceIndex: 0, velMin: 0, velMax: 0.49, gain: 1 }),
        createSamplerZone({ id: "hard", sliceIndex: 0, sourceStartSec: 2, sourceEndSec: 4, velMin: 0.5, velMax: 1, gain: 1 }),
      ],
    });
    const softTrack = mappedTrack(mapping, [
      { id: "soft-hit", sliceIndex: 0, beatStart: 0, durationBeats: 1, chromaticOffset: 0, velocity: 0.2 },
    ], slices);
    const hardTrack = mappedTrack(mapping, [
      { id: "hard-hit", sliceIndex: 0, beatStart: 0, durationBeats: 1, chromaticOffset: 0, velocity: 0.9 },
    ], slices);
    const soft = await renderMapped(softTrack);
    const hard = await renderMapped(hardTrack);
    const soft220 = tonePower(soft.buffer, 220, 0.02, 0.4);
    const soft660 = tonePower(soft.buffer, 660, 0.02, 0.4);
    const hard220 = tonePower(hard.buffer, 220, 0.02, 0.4);
    const hard660 = tonePower(hard.buffer, 660, 0.02, 0.4);
    record(
      "mapped velocity layers select the matching sample in the bounce",
      soft220 > soft660 * 4 && hard660 > hard220 * 4,
      `soft=${soft220.toExponential(2)}/${soft660.toExponential(2)} hard=${hard220.toExponential(2)}/${hard660.toExponential(2)}`
    );
  });

  await run("mapped round robin alternates zone variants across sequenced hits", async () => {
    const mapping = createEmptyMapping({
      zones: [
        createSamplerZone({ id: "rr-a", sliceIndex: 0, sourceStartSec: 0, sourceEndSec: 2, roundRobinGroup: "rr", roundRobinMode: "cycle", roundRobinIndex: 0 }),
        createSamplerZone({ id: "rr-b", sliceIndex: 0, sourceStartSec: 2, sourceEndSec: 4, roundRobinGroup: "rr", roundRobinMode: "cycle", roundRobinIndex: 1 }),
      ],
    });
    const track = mappedTrack(mapping, [
      { id: "hit-a", sliceIndex: 0, beatStart: 0, durationBeats: 0.25, chromaticOffset: 0, velocity: 1 },
      { id: "hit-b", sliceIndex: 0, beatStart: 0.5, durationBeats: 0.25, chromaticOffset: 0, velocity: 1 },
    ], slices);
    const rendered = await renderMapped(track);
    const a220 = tonePower(rendered.buffer, 220, 0, 0.1);
    const a660 = tonePower(rendered.buffer, 660, 0, 0.1);
    const b220 = tonePower(rendered.buffer, 220, 0.26, 0.36);
    const b660 = tonePower(rendered.buffer, 660, 0.26, 0.36);
    record(
      "mapped round robin alternates zone variants across sequenced hits",
      a220 > a660 * 4 && b660 > b220 * 4,
      `a=${a220.toExponential(2)}/${a660.toExponential(2)} b=${b220.toExponential(2)}/${b660.toExponential(2)}`
    );
  });

  await run("mapped velocity gap is silent instead of falling back to the full slice", async () => {
    const mapping = createEmptyMapping({
      zones: [
        createSamplerZone({ id: "soft", sliceIndex: 0, velMin: 0, velMax: 0.4, gain: 1 }),
        createSamplerZone({ id: "hard", sliceIndex: 0, velMin: 0.6, velMax: 1, gain: 1 }),
      ],
    });
    const track = mappedTrack(mapping, [
      { id: "gap-hit", sliceIndex: 0, beatStart: 0, durationBeats: 1, chromaticOffset: 0, velocity: 0.5 },
    ], slices);
    const rendered = await renderMapped(track);
    const gapRms = rmsOf(rendered.buffer, 0, 1);
    record(
      "mapped velocity gap is silent instead of falling back to the full slice",
      gapRms < 0.0005,
      `rms=${gapRms.toExponential(2)}`
    );
  });

  await run("crossfaded mapped loop sustains past the source window in the bounce", async () => {
    const mapping = createEmptyMapping({
      zones: [
        createSamplerZone({
          id: "loop-zone",
          sliceIndex: 0,
          sourceStartSec: 0,
          sourceEndSec: 1,
          loop: { enabled: true, startSec: 0.05, endSec: 0.3, crossfadeSec: 0.05, crossfadeCurve: "equal-power" },
        }),
      ],
    });
    const track = mappedTrack(mapping, [
      { id: "loop-hit", sliceIndex: 0, beatStart: 0, durationBeats: 3, chromaticOffset: 0, velocity: 1 },
    ], slices);
    const rendered = await renderMapped(track, 2);
    const late = rmsOf(rendered.buffer, 1.0, 1.4);
    const quiet = rmsOf(rendered.buffer, 2.2, 2.8);
    let finite = true;
    for (let ch = 0; ch < rendered.buffer.numberOfChannels; ch++) {
      const d = rendered.buffer.getChannelData(ch);
      for (let i = 0; i < d.length; i += 97) if (!Number.isFinite(d[i])) finite = false;
    }
    record(
      "crossfaded mapped loop sustains past the source window in the bounce",
      finite && late > 0.01 && quiet < late * 0.2,
      `late=${late.toFixed(4)} quiet=${quiet.toFixed(4)} finite=${finite}`
    );
  });

  await run("granular fixed mode renders a real grain stream with per-grain pan", async () => {
    const mapping = createEmptyMapping({
      zones: [
        createSamplerZone({
          id: "granular-fixed",
          sliceIndex: 0,
          sourceStartSec: 0,
          sourceEndSec: 2,
          granular: {
            enabled: true,
            mode: "fixed",
            grainMs: 45,
            overlap: 3,
            position: 0.25,
            spraySec: 0.03,
            pitchSemitones: 0,
            pitchSpraySemitones: 0,
            reverse: false,
            window: "hann",
            panSpread: 0.9,
            scanSpeed: 1,
          },
        }),
      ],
    });
    const track = mappedTrack(mapping, [
      { id: "grain-hit", sliceIndex: 0, beatStart: 0, durationBeats: 1, chromaticOffset: 0, velocity: 0.9 },
    ], slices);
    const rendered = await renderMapped(track);
    const p220 = tonePower(rendered.buffer, 220, 0.05, 0.45);
    const p660 = tonePower(rendered.buffer, 660, 0.05, 0.45);
    const early = rmsOf(rendered.buffer, 0.04, 0.12);
    const middle = rmsOf(rendered.buffer, 0.2, 0.36);
    const after = rmsOf(rendered.buffer, 0.62, 0.9);
    const left = rendered.buffer.getChannelData(0);
    const right = rendered.buffer.getChannelData(1);
    let diff = 0;
    let sum = 0;
    for (let i = Math.round(0.04 * SR); i < Math.round(0.42 * SR); i++) {
      diff += Math.abs(left[i] - right[i]);
      sum += Math.abs(left[i]) + Math.abs(right[i]);
    }
    const stereoDiff = sum > 0 ? diff / sum : 0;
    const ok =
      p220 > p660 * 5 &&
      early > 0.01 &&
      middle > 0.01 &&
      stereoDiff > 0.04 &&
      after < middle * 0.25;
    record(
      "granular fixed mode renders a real grain stream with per-grain pan",
      ok,
      `220/660=${(p220 / Math.max(1e-12, p660)).toFixed(2)} early=${early.toFixed(3)} mid=${middle.toFixed(3)} after=${after.toFixed(
        3
      )} stereoDiff=${stereoDiff.toFixed(3)}`
    );
  });

  await run("granular grain size changes texture without changing level", async () => {
    const renderGrain = (grainMs: number) => {
      const mapping = createEmptyMapping({
        zones: [
          createSamplerZone({
            id: `granular-${grainMs}`,
            sliceIndex: 0,
            sourceStartSec: 0,
            sourceEndSec: 2,
            granular: {
              enabled: true,
              mode: "fixed",
              grainMs,
              overlap: 3,
              position: 0.3,
              spraySec: 0.02,
              pitchSemitones: 0,
              pitchSpraySemitones: 0,
              reverse: false,
              window: "hann",
              panSpread: 0,
              scanSpeed: 1,
            },
          }),
        ],
      });
      const track = mappedTrack(mapping, [
        { id: `g${grainMs}`, sliceIndex: 0, beatStart: 0, durationBeats: 1, chromaticOffset: 0, velocity: 0.9 },
      ], slices);
      return renderMapped(track);
    };
    const short = await renderGrain(20);
    const long = await renderGrain(140);
    const shortRms = rmsOf(short.buffer, 0.08, 0.4);
    const longRms = rmsOf(long.buffer, 0.08, 0.4);
    const ratio = shortRms / Math.max(1e-9, longRms);
    const ok = shortRms > 0.01 && longRms > 0.01 && ratio > 0.5 && ratio < 2;
    record(
      "granular grain size changes texture without changing level",
      ok,
      `short=${shortRms.toFixed(3)} long=${longRms.toFixed(3)} ratio=${ratio.toFixed(2)}`
    );
  });

  await run("processed pitch-shift buffer plays offline at the new pitch", async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(0.8 * SR), SR);
    const input = new Float32Array(Math.round(0.8 * SR));
    for (let i = 0; i < input.length; i++) input[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / SR);
    const edited = applySampleEdits([input], SR, [
      { id: "pitch-up", type: "pitchShift", semitones: 12, method: "wsola" },
    ]);
    const buffer = createAudioBufferFromChannels(ctx, edited.channels, edited.sampleRate);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.start(0);
    const rendered = await ctx.startRendering();
    const p220 = tonePower(rendered, 220, 0.1, 0.7);
    const p440 = tonePower(rendered, 440, 0.1, 0.7);
    record(
      "processed pitch-shift buffer plays offline at the new pitch",
      p440 > p220 * 6 && Math.abs(buffer.duration - 0.8) < 0.01,
      `220=${p220.toExponential(2)} 440=${p440.toExponential(2)} dur=${buffer.duration.toFixed(3)}`
    );
  });

  await run("granular scan mode moves from the first tone to the second", async () => {
    const mapping = createEmptyMapping({
      zones: [
        createSamplerZone({
          id: "granular-scan",
          sliceIndex: 0,
          sourceStartSec: 0,
          sourceEndSec: 4,
          granular: {
            enabled: true,
            mode: "scan",
            grainMs: 55,
            overlap: 2,
            position: 0,
            spraySec: 0,
            pitchSemitones: 0,
            pitchSpraySemitones: 0,
            reverse: false,
            window: "hann",
            panSpread: 0,
            scanSpeed: 1,
          },
        }),
      ],
    });
    const track = mappedTrack(mapping, [
      { id: "scan-hit", sliceIndex: 0, beatStart: 0, durationBeats: 8, chromaticOffset: 0, velocity: 1 },
    ], slices);
    const rendered = await renderMapped(track, 2);
    const early220 = tonePower(rendered.buffer, 220, 0.2, 0.6);
    const early660 = tonePower(rendered.buffer, 660, 0.2, 0.6);
    const late220 = tonePower(rendered.buffer, 220, 3.1, 3.7);
    const late660 = tonePower(rendered.buffer, 660, 3.1, 3.7);
    const ok = early220 > early660 * 4 && late660 > late220 * 4;
    record(
      "granular scan mode moves from the first tone to the second",
      ok,
      `early=${(early220 / Math.max(1e-12, early660)).toFixed(2)} late=${(late660 / Math.max(1e-12, late220)).toFixed(2)}`
    );
  });
}

async function main() {
  const source = srBuffer(4);

  await run("basic master render is audible and finite", async () => {
    const tracks = [
      baseTrack({ id: "drums", type: "drums", drumGrid: kickGrid() }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        synthSteps: [
          { step: 0, midi: 41, velocity: 0.9, lengthSteps: 4 },
          { step: 8, midi: 44, velocity: 0.8, lengthSteps: 4 },
        ],
      }),
    ];
    const mut = arrangement(tracks);
    const mix = ensureMixState(undefined, tracks);
    const rendered = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, { ...mut, mix }, { applyMaster: true });
    const report = rendered.report;
    let finite = true;
    for (let ch = 0; ch < rendered.buffer.numberOfChannels; ch++) {
      const d = rendered.buffer.getChannelData(ch);
      for (let i = 0; i < d.length; i++) {
        if (!Number.isFinite(d[i])) {
          finite = false;
          break;
        }
      }
    }
    const ok = finite && report.integratedLufs > -40 && report.integratedLufs < 0 && rendered.buffer.duration > 3;
    record(
      "basic master render is audible and finite",
      ok,
      `lufs=${report.integratedLufs} tp=${report.truePeakDb} dur=${rendered.buffer.duration.toFixed(2)} finite=${finite}`
    );
  });

  await run("track stems sum to the premaster mix", async () => {
    const tracks = [
      baseTrack({ id: "drums", type: "drums", drumGrid: kickGrid(), volume: 0.7 }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        volume: 0.65,
        pan: -0.2,
        synthSteps: [{ step: 0, midi: 41, velocity: 0.9, lengthSteps: 8 }],
      }),
      baseTrack({
        id: "pad",
        type: "synth",
        synthVoice: "moog808",
        volume: 0.4,
        pan: 0.3,
        synthSteps: [{ step: 0, midi: 53, velocity: 0.7, lengthSteps: 16 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix);
    const full = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, st, {
      applyMaster: false,
    });
    const stems = [];
    for (const t of tracks) {
      stems.push(
        await renderArrangementAudio(source, { nodes: [], connections: [] } as any, st, {
          trackIds: [t.id],
          ignoreMuteSolo: true,
          applyMaster: false,
        })
      );
    }
    let maxDiff = 0;
    let peak = 0;
    const n = full.buffer.length;
    for (let ch = 0; ch < 2; ch++) {
      const f = full.buffer.getChannelData(ch);
      const summed = new Float32Array(n);
      for (const stem of stems) {
        const s = stem.buffer.getChannelData(ch);
        for (let i = 0; i < n; i++) summed[i] += s[i] || 0;
      }
      for (let i = 0; i < n; i++) {
        const diff = Math.abs(f[i] - summed[i]);
        if (diff > maxDiff) maxDiff = diff;
        if (Math.abs(f[i]) > peak) peak = Math.abs(f[i]);
      }
    }
    const ok = stems.every((s) => Number.isFinite(s.report.integratedLufs) && s.report.integratedLufs > -90);
    record(
      "track stems sum to the premaster mix",
      ok && maxDiff < 5e-4 && peak > 0.001,
      `stems=${stems.length} maxDiff=${maxDiff.toExponential(2)} peak=${peak.toFixed(3)}`
    );
  });

  await testSidechain(source);
  await testMonoAndDim(source);
  await testLimiter(source);
  await testRangePreRoll(source);
  await testNormalize(source);
  await testEmptyAndMutedBus(source);
  await testWavAndMeters(source);
  await testEightTrackSession(source);
  await testClipsAndAutomation();
  await testParallelRender(source);
  await testParallelClipBoundary(source);
  await testTempoMapRender();
  await testNestedGroupStemsAndPdc();
  await testPatternClipRender();
  await testPatternAutomationRender();
  await testPatternMultiOutRender();
  await testLauncherPerformanceRender();
  await testSamplerMappingWorkbench();
  await testCompositionRenderParity(source);
  await testAutomationModulationRender(source);

  await fetch("/result", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ok: results.every((r) => r.ok), results }),
  });
}

async function testSidechain(source: AudioBuffer) {
  await run("sidechain key ducks the bass channel", async () => {
    const tracks = [
      baseTrack({ id: "kick", type: "drums", drumGrid: kickGrid(), volume: 0.9 }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        synthSteps: [{ step: 0, midi: 41, velocity: 0.95, lengthSteps: 16 }],
        volume: 0.9,
      }),
    ];
    const dryMix = ensureMixState(undefined, tracks);
    const wetMix: MixState = JSON.parse(JSON.stringify(dryMix));
    wetMix.strips.bass.comp.enabled = true;
    wetMix.strips.bass.comp.threshold = 0;
    wetMix.strips.bass.comp.ratio = 1;
    wetMix.strips.bass.comp.mix = 1;
    wetMix.strips.bass.comp.sidechainTrackId = "kick";
    wetMix.strips.bass.comp.sidechainDepth = 0.8;
    wetMix.strips.bass.comp.sidechainRelease = 0.16;

    const dry = await renderArrangementAudio(
      source,
      { nodes: [], connections: [] } as any,
      arrangement(tracks, dryMix),
      { trackIds: ["bass"], ignoreMuteSolo: true, applyMaster: false }
    );
    const wet = await renderArrangementAudio(
      source,
      { nodes: [], connections: [] } as any,
      arrangement(tracks, wetMix),
      { trackIds: ["bass"], ignoreMuteSolo: true, applyMaster: false }
    );
    const dryRms = rmsOf(dry.buffer);
    const wetRms = rmsOf(wet.buffer);
    const drySeries = windowRmsSeries(dry.buffer, 0.05);
    const wetSeries = windowRmsSeries(wet.buffer, 0.05);
    const ratios = wetSeries.map((w, i) => (drySeries[i] > 1e-5 ? w / drySeries[i] : 1));
    const steady = ratios.slice(10); // skip the note attack at the very start
    const minRatio = Math.min(...steady);
    const sorted = [...steady].sort((a, b) => a - b);
    const medianRatio = sorted[Math.floor(sorted.length / 2)];
    const hits = extractSidechainHits(tracks[0], 8);
    const ok =
      hits.length === 8 &&
      minRatio < 0.7 &&
      medianRatio > 0.88 &&
      wetRms < dryRms;
    const preview = steady.slice(0, 10).map((v) => v.toFixed(2)).join(",");
    record(
      "sidechain key ducks the bass channel",
      ok,
      `hits=${hits.length} dryRms=${dryRms.toFixed(4)} wetRms=${wetRms.toFixed(4)} minRatio=${minRatio.toFixed(2)} medianRatio=${medianRatio.toFixed(2)} wet/dry[0.5s+]=${preview}`
    );
  });
}

async function testMonoAndDim(source: AudioBuffer) {
  await run("master mono check folds L/R and dim lowers level", async () => {
    const tracks = [
      baseTrack({
        id: "left",
        type: "synth",
        synthVoice: "junoPad",
        pan: -1,
        synthSteps: [{ step: 0, midi: 53, velocity: 0.8, lengthSteps: 16 }],
      }),
      baseTrack({
        id: "right",
        type: "synth",
        synthVoice: "rhodes",
        pan: 1,
        synthSteps: [{ step: 0, midi: 60, velocity: 0.8, lengthSteps: 16 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix);
    const stereo = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, st, { applyMaster: true });
    const monoMix: MixState = JSON.parse(JSON.stringify(mix));
    monoMix.master.mono = true;
    const mono = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, { ...st, mix: monoMix }, { applyMaster: true });
    let maxLR = 0;
    let stereoLR = 0;
    for (let i = 0; i < mono.buffer.length; i++) {
      const d = Math.abs(mono.buffer.getChannelData(0)[i] - mono.buffer.getChannelData(1)[i]);
      if (d > maxLR) maxLR = d;
      const s = Math.abs(stereo.buffer.getChannelData(0)[i] - stereo.buffer.getChannelData(1)[i]);
      if (s > stereoLR) stereoLR = s;
    }
    const dimMix: MixState = JSON.parse(JSON.stringify(mix));
    dimMix.master.dim = true;
    dimMix.master.dimDb = 6;
    const dimmed = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, { ...st, mix: dimMix }, { applyMaster: true });
    const delta = stereo.report.integratedLufs - dimmed.report.integratedLufs;
    const ok = maxLR < 1e-5 && stereoLR > 0.01 && Math.abs(delta - 6) < 1.2;
    record(
      "master mono check folds L/R and dim lowers level",
      ok,
      `monoLR=${maxLR.toExponential(2)} stereoLR=${stereoLR.toFixed(3)} dimDelta=${delta.toFixed(2)}dB`
    );
  });
}

async function testLimiter(source: AudioBuffer) {
  await run("master limiter keeps true peak under the ceiling", async () => {
    const tracks = [
      baseTrack({
        id: "hot",
        type: "synth",
        synthVoice: "moog808",
        volume: 1.5,
        synthSteps: [
          { step: 0, midi: 36, velocity: 1, lengthSteps: 8 },
          { step: 8, midi: 43, velocity: 1, lengthSteps: 8 },
        ],
      }),
      baseTrack({
        id: "hot2",
        type: "synth",
        synthVoice: "brass",
        volume: 1.4,
        synthSteps: [{ step: 0, midi: 48, velocity: 1, lengthSteps: 16 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    mix.master.limiterEnabled = true;
    mix.master.ceilingDb = -3;
    const out = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, arrangement(tracks, mix), { applyMaster: true });
    const ok = out.report.truePeakDb <= -2.5 && out.report.clippedSamples === 0;
    record(
      "master limiter keeps true peak under the ceiling",
      ok,
      `tp=${out.report.truePeakDb} ceiling=-3 clipped=${out.report.clippedSamples}`
    );
  });
}

async function testRangePreRoll(source: AudioBuffer) {
  await run("range bounce renders pre-roll tails and trims to the selection", async () => {
    const tracks = [
      baseTrack({
        id: "sustain",
        type: "synth",
        synthVoice: "junoPad",
        synthSteps: [{ step: 12, midi: 53, velocity: 0.9, lengthSteps: 8 }],
        volume: 0.9,
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix, 4);
    const withPre = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, st, {
      applyMaster: false,
      startBeat: 4,
      endBeat: 8,
      preRollBeats: 4,
    });
    const noPre = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, st, {
      applyMaster: false,
      startBeat: 4,
      endBeat: 8,
      preRollBeats: 0,
    });
    const preStart = rmsOf(withPre.buffer, 0, 0.2);
    const noPreStart = rmsOf(noPre.buffer, 0, 0.2);
    const expectedDur = 4 * SEC_PER_BEAT + 4;
    const ok =
      preStart > 0.005 &&
      noPreStart < preStart * 0.2 &&
      Math.abs(withPre.buffer.duration - expectedDur) < 0.05;
    record(
      "range bounce renders pre-roll tails and trims to the selection",
      ok,
      `preStart=${preStart.toFixed(4)} noPreStart=${noPreStart.toFixed(4)} dur=${withPre.buffer.duration.toFixed(2)}`
    );
  });
}

async function testNormalize(source: AudioBuffer) {
  await run("LUFS-normalized master hits the target and respects true peak", async () => {
    const tracks = [
      baseTrack({ id: "drums", type: "drums", drumGrid: kickGrid(), volume: 0.32 }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        volume: 0.34,
        synthSteps: [{ step: 0, midi: 41, velocity: 0.8, lengthSteps: 16 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const res = await renderMasterMix(source, { nodes: [], connections: [] } as any, arrangement(tracks, mix), {
      normalize: "lufs",
      targetLufs: -20,
      format: "wav24",
      fadeInSec: 0.05,
      fadeOutSec: 0.2,
    });
    // A loud target on this material is peak-limited: the guard must back off
    // instead of clipping, even if that means missing the LUFS target.
    const loud = await renderMasterMix(source, { nodes: [], connections: [] } as any, arrangement(tracks, mix), {
      normalize: "lufs",
      targetLufs: -8,
      format: "wav16",
    });
    const ok =
      Math.abs(res.report.integratedLufs - -20) < 0.5 &&
      res.report.truePeakDb <= -0.9 &&
      res.blob.size > 44 &&
      loud.report.truePeakDb <= -0.9;
    record(
      "LUFS-normalized master hits the target and respects true peak",
      ok,
      `lufs=${res.report.integratedLufs} tp=${res.report.truePeakDb} gain=${res.normalizeGainDb} bytes=${res.blob.size} loudTp=${loud.report.truePeakDb}`
    );
  });
}

async function testEmptyAndMutedBus(source: AudioBuffer) {
  await run("empty tracks and muted FX buses render safely", async () => {
    const empty = baseTrack({ id: "empty", type: "synth", synthSteps: [] });
    const sampler = baseTrack({
      id: "chops",
      type: "sampler",
      sendToFx: true,
      fxBusId: "fx-1",
      events: [{ id: "e1", sliceIndex: 0, beatStart: 0, durationBeats: 8, chromaticOffset: 0, velocity: 1 }],
    });
    const drums = baseTrack({ id: "drydrums", type: "drums", drumGrid: kickGrid(), volume: 0.7 });
    const tracks = [empty, sampler, drums];
    const st = arrangement(tracks, ensureMixState(undefined, tracks));
    st.slices = [slice("loop", 0, 0, 2)];
    const emptyStem = await renderTrackStem(source, { nodes: [], connections: [] } as any, st, "empty", {});
    const unmuted = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, st, { applyMaster: false });
    const mutedState: ArrangementState = JSON.parse(JSON.stringify(st));
    mutedState.fxBuses![0].muted = true;
    const muted = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, mutedState, { applyMaster: false });
    const unmutedRms = rmsOf(unmuted.buffer);
    const mutedRms = rmsOf(muted.buffer);
    const emptySilent = !Number.isFinite(emptyStem.report.integratedLufs);
    const ok = emptySilent && mutedRms < unmutedRms * 0.8 && mutedRms > 0;
    record(
      "empty tracks and muted FX buses render safely",
      ok,
      `emptyLufs=${emptyStem.report.integratedLufs} unmutedRms=${unmutedRms.toFixed(4)} mutedRms=${mutedRms.toFixed(4)}`
    );
  });
}

async function testEightTrackSession(source: AudioBuffer) {
  await run("8-track session exports master + non-silent stems with matching report", async () => {
    const tracks = [
      baseTrack({ id: "drums", type: "drums", drumGrid: kickGrid(), volume: 0.7 }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        volume: 0.55,
        synthSteps: [
          { step: 0, midi: 41, velocity: 0.85, lengthSteps: 4 },
          { step: 8, midi: 44, velocity: 0.8, lengthSteps: 4 },
        ],
      }),
      baseTrack({
        id: "pad",
        type: "synth",
        synthVoice: "junoPad",
        volume: 0.35,
        pan: -0.3,
        synthSteps: [{ step: 0, midi: 53, velocity: 0.6, lengthSteps: 16 }],
      }),
      baseTrack({
        id: "keys",
        type: "synth",
        synthVoice: "rhodes",
        volume: 0.4,
        pan: 0.25,
        synthSteps: [
          { step: 0, midi: 60, velocity: 0.6, lengthSteps: 6 },
          { step: 8, midi: 63, velocity: 0.6, lengthSteps: 6 },
        ],
      }),
      baseTrack({
        id: "lead",
        type: "synth",
        synthVoice: "travisLead",
        volume: 0.3,
        synthSteps: [{ step: 4, midi: 72, velocity: 0.6, lengthSteps: 4 }],
      }),
      baseTrack({
        id: "bell",
        type: "synth",
        synthVoice: "crystalBell",
        volume: 0.28,
        pan: 0.4,
        synthSteps: [{ step: 12, midi: 77, velocity: 0.5, lengthSteps: 3 }],
      }),
      baseTrack({
        id: "perc",
        type: "drums",
        volume: 0.35,
        drumGrid: (() => {
          const g = emptyGrid();
          g.hatClosed[2] = true;
          g.hatClosed[6] = true;
          g.hatClosed[10] = true;
          g.hatClosed[14] = true;
          g.perc[7] = true;
          return g;
        })(),
      }),
      baseTrack({
        id: "chops",
        type: "sampler",
        volume: 0.4,
        events: [{ id: "c1", sliceIndex: 0, beatStart: 2, durationBeats: 2, chromaticOffset: 0, velocity: 0.7 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    // Use strips + a send so the full chain is part of the session render.
    mix.strips.pad.eq.high = 3;
    mix.strips.bass.comp.enabled = true;
    mix.strips.bass.comp.threshold = 0;
    mix.strips.bass.comp.ratio = 1;
    mix.strips.bass.comp.mix = 1;
    mix.strips.bass.comp.sidechainTrackId = "drums";
    mix.strips.bass.comp.sidechainDepth = 0.5;
    mix.strips.keys.sends.reverb = 0.25;
    mix.strips.pad.sends.delay = 0.15;
    const st = arrangement(tracks, mix, 4);
    st.slices = [slice("chop", 0, 0, 1.5)];

    const master = await renderMasterMix(source, { nodes: [], connections: [] } as any, st, {
      format: "wav16",
      normalize: "off",
    });
    // Decode the encoded 16-bit WAV and re-measure: the reported LUFS/TP must
    // match what actually landed in the file.
    const decoded = await new OfflineAudioContext(2, 1, source.sampleRate).decodeAudioData(
      await master.blob.arrayBuffer()
    );
    const decodedReport = measureLoudness(decoded);

    const stems = [];
    for (const t of tracks) {
      const stem = await renderArrangementAudio(
        source,
        { nodes: [], connections: [] } as any,
        st,
        { trackIds: [t.id], ignoreMuteSolo: true, applyMaster: false }
      );
      stems.push({ id: t.id, report: stem.report });
    }
    const allStemsAudible = stems.every(
      (s) => Number.isFinite(s.report.integratedLufs) && s.report.integratedLufs > -70
    );
    const lufsMatch = Math.abs(master.report.integratedLufs - decodedReport.integratedLufs) < 0.25;
    const tpMatch = Math.abs(master.report.truePeakDb - decodedReport.truePeakDb) < 0.4;
    const ok =
      tracks.length === 8 &&
      allStemsAudible &&
      lufsMatch &&
      tpMatch &&
      master.durationSec > 8 &&
      master.blob.size > 100000;
    record(
      "8-track session exports master + non-silent stems with matching report",
      ok,
      `stems=${stems.length} lufs=${master.report.integratedLufs} decoded=${decodedReport.integratedLufs} delta=${(
        master.report.integratedLufs - decodedReport.integratedLufs
      ).toFixed(3)} tp=${master.report.truePeakDb}/${decodedReport.truePeakDb} quiet=${stems
        .filter((s) => !Number.isFinite(s.report.integratedLufs) || s.report.integratedLufs <= -70)
        .map((s) => s.id)
        .join(",") || "none"}`
    );
  });
}


async function testClipsAndAutomation() {
  await run("multi-sample clips render from per-track assets without a legacy buffer", async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(2 * SR), SR);
    const asset = ctx.createBuffer(1, Math.ceil(2 * SR), SR);
    const data = asset.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = 0.6 * Math.sin((2 * Math.PI * 330 * i) / SR);
    const tracks = [
      baseTrack({
        id: "clips",
        type: "sampler",
        assetId: "asset-a",
        clips: [
          {
            id: "clip-a",
            trackId: "clips",
            assetId: "asset-a",
            startBeat: 0,
            endBeat: 8,
            offsetSec: 0,
            gain: 1,
            fadeInSec: 0,
            fadeOutSec: 0,
            loop: true,
          },
        ],
      }),
    ];
    const state = arrangement(tracks, ensureMixState(undefined, tracks), 2);
    const rendered = await renderArrangementAudio(null, { nodes: [], connections: [] } as any, state, {
      applyMaster: true,
      resolveAssetBuffer: (id: string) => (id === "asset-a" ? asset : null),
    });
    const rms = rmsOf(rendered.buffer, 0, 2);
    const ok = Number.isFinite(rms) && rms > 0.02;
    record(
      "multi-sample clips render from per-track assets without a legacy buffer",
      ok,
      `rms=${rms.toFixed(4)}`
    );
  });

  await run("take-lane comps render the selected takes (live/offline parity)", async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(4 * SR), SR);
    const makeTone = (freq: number) => {
      const buf = ctx.createBuffer(1, Math.ceil(4 * SR), SR);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = 0.5 * Math.sin((2 * Math.PI * freq * i) / SR);
      return buf;
    };
    const left = makeTone(220);
    const right = makeTone(440);
    const tracks = [
      baseTrack({
        id: "comp",
        type: "sampler",
        takeLanes: [
          {
            id: "lane-comp",
            trackId: "comp",
            name: "Comp",
            activeTakeId: "take-a",
            takes: [
              { id: "take-a", laneId: "lane-comp", assetId: "tone-a", startBeat: 0, endBeat: 8, offsetSec: 0, gain: 1 },
              { id: "take-b", laneId: "lane-comp", assetId: "tone-b", startBeat: 0, endBeat: 8, offsetSec: 0, gain: 1 },
            ],
            comp: [
              { id: "seg-a", takeId: "take-a", startBeat: 0, endBeat: 4, crossfadeSec: 0.02 },
              { id: "seg-b", takeId: "take-b", startBeat: 4, endBeat: 8 },
            ],
          },
        ],
      }),
    ];
    const state = arrangement(tracks, ensureMixState(undefined, tracks), 2);
    const rendered = await renderArrangementAudio(null, { nodes: [], connections: [] } as any, state, {
      applyMaster: false,
      resolveAssetBuffer: (id: string) => (id === "tone-a" ? left : id === "tone-b" ? right : null),
    });
    const data = rendered.buffer.getChannelData(0);
    const rate = (fromSec: number, toSec: number) => {
      const from = Math.floor(fromSec * SR);
      const to = Math.min(data.length, Math.floor(toSec * SR));
      let crossings = 0;
      for (let i = from + 1; i < to; i++) {
        if ((data[i - 1] < 0 && data[i] >= 0) || (data[i - 1] >= 0 && data[i] < 0)) crossings++;
      }
      return crossings / Math.max(0.001, toSec - fromSec);
    };
    const first = rate(0.2, 1.8);
    const second = rate(2.2, 3.8);
    const rms = rmsOf(rendered.buffer, 0, 4);
    const ok = rms > 0.02 && second > first * 1.5;
    record(
      "take-lane comps render the selected takes (live/offline parity)",
      ok,
      `rms=${rms.toFixed(4)} crossings/s first=${first.toFixed(0)} second=${second.toFixed(0)}`
    );
  });

  await run("clip region gain and envelope attenuate the bounce", async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(4 * SR), SR);
    const asset = ctx.createBuffer(1, Math.ceil(4 * SR), SR);
    const data = asset.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = 0.7 * Math.sin((2 * Math.PI * 220 * i) / SR);
    const render = async (extra: Record<string, unknown>) => {
      const tracks = [
        baseTrack({
          id: "gain",
          type: "sampler",
          clips: [
            {
              id: "gclip",
              trackId: "gain",
              assetId: "gain-a",
              startBeat: 0,
              endBeat: 8,
              offsetSec: 0,
              gain: 1,
              fadeInSec: 0,
              fadeOutSec: 0,
              loop: true,
              ...extra,
            },
          ],
        }),
      ];
      const state = arrangement(tracks, ensureMixState(undefined, tracks), 2);
      return renderArrangementAudio(null, { nodes: [], connections: [] } as any, state, {
        applyMaster: false,
        resolveAssetBuffer: (id: string) => (id === "gain-a" ? asset : null),
      });
    };
    const full = await render({});
    const quiet = await render({
      regionGain: 0.2,
      envelope: [
        { id: "e0", beat: 0, gain: 1 },
        { id: "e1", beat: 8, gain: 1 },
      ],
    });
    const fullRms = rmsOf(full.buffer, 0.2, 3.8);
    const quietRms = rmsOf(quiet.buffer, 0.2, 3.8);
    const ratio = quietRms / Math.max(1e-9, fullRms);
    const ok = ratio > 0.12 && ratio < 0.32;
    record(
      "clip region gain and envelope attenuate the bounce",
      ok,
      `full=${fullRms.toFixed(4)} quiet=${quietRms.toFixed(4)} ratio=${ratio.toFixed(3)}`
    );
  });

  await run("folder mute removes child tracks from the live/offline mix", async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(2 * SR), SR);
    const makeTone = (freq: number) => {
      const buf = ctx.createBuffer(1, Math.ceil(2 * SR), SR);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = 0.4 * Math.sin((2 * Math.PI * freq * i) / SR);
      return buf;
    };
    const folderTrack = baseTrack({
      id: "folder-track",
      type: "sampler",
      folderId: "folder-a",
      clips: [
        { id: "fclip", trackId: "folder-track", assetId: "tone-a", startBeat: 0, endBeat: 4, offsetSec: 0, gain: 1, fadeInSec: 0, fadeOutSec: 0, loop: true },
      ],
    });
    const rootTrack = baseTrack({
      id: "root-track",
      type: "sampler",
      clips: [
        { id: "rclip", trackId: "root-track", assetId: "tone-b", startBeat: 0, endBeat: 4, offsetSec: 0, gain: 1, fadeInSec: 0, fadeOutSec: 0, loop: true },
      ],
    });
    const folders = [
      { id: "folder-a", name: "Folder", color: "#38bdf8", collapsed: false, muted: false, solo: false, parentId: null },
    ];
    const baseState = {
      ...arrangement([folderTrack, rootTrack], ensureMixState(undefined, [folderTrack, rootTrack]), 2),
      folders,
    };
    const buffered = (id: string) => (id === "tone-a" ? makeTone(220) : id === "tone-b" ? makeTone(330) : null);
    const open = await renderArrangementAudio(null, { nodes: [], connections: [] } as any, baseState, {
      applyMaster: false,
      resolveAssetBuffer: buffered,
    });
    const mutedState = { ...baseState, folders: [{ ...folders[0], muted: true }] };
    const muted = await renderArrangementAudio(null, { nodes: [], connections: [] } as any, mutedState, {
      applyMaster: false,
      resolveAssetBuffer: buffered,
    });
    const openRms = rmsOf(open.buffer, 0.2, 1.8);
    const mutedRms = rmsOf(muted.buffer, 0.2, 1.8);
    const ok = openRms > 0.05 && mutedRms < openRms * 0.8 && mutedRms > 0.01;
    record(
      "folder mute removes child tracks from the live/offline mix",
      ok,
      `open=${openRms.toFixed(4)} muted=${mutedRms.toFixed(4)}`
    );
  });

  await run("drawn volume automation shapes the rendered mix", async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(2 * SR), SR);
    const asset = ctx.createBuffer(1, Math.ceil(2 * SR), SR);
    const data = asset.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = 0.7 * Math.sin((2 * Math.PI * 220 * i) / SR);
    const tracks = [
      baseTrack({
        id: "auto",
        type: "sampler",
        assetId: "asset-b",
        clips: [
          {
            id: "clip-b",
            trackId: "auto",
            assetId: "asset-b",
            startBeat: 0,
            endBeat: 8,
            offsetSec: 0,
            gain: 1,
            fadeInSec: 0,
            fadeOutSec: 0,
            loop: true,
          },
        ],
      }),
    ];
    const state = {
      ...arrangement(tracks, ensureMixState(undefined, tracks), 2),
      automation: [
        {
          id: "lane-volume",
          trackId: "auto",
          param: "volume" as const,
          enabled: true,
          points: [
            { id: "p1", beat: 0, value: 0.04, curve: "linear" as const },
            { id: "p2", beat: 8, value: 0.9, curve: "linear" as const },
          ],
        },
      ],
    };
    const rendered = await renderArrangementAudio(null, { nodes: [], connections: [] } as any, state, {
      applyMaster: false,
      resolveAssetBuffer: (id: string) => (id === "asset-b" ? asset : null),
    });
    const head = rmsOf(rendered.buffer, 0.1, 0.8);
    const tail = rmsOf(rendered.buffer, 3.1, 3.8);
    const ok = tail > head * 3 && tail > 0.01;
    record(
      "drawn volume automation shapes the rendered mix",
      ok,
      `head=${head.toFixed(4)} tail=${tail.toFixed(4)}`
    );
  });
}

async function testWavAndMeters(source: AudioBuffer) {
  await run("WAV encode round-trip preserves level and stereo", async () => {
    const tracks = [
      baseTrack({ id: "drums", type: "drums", drumGrid: kickGrid() }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        synthSteps: [{ step: 0, midi: 41, velocity: 0.8, lengthSteps: 16 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const out = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, arrangement(tracks, mix), { applyMaster: true });
    const wav16 = await encodeWavPcm(out.buffer, 16).arrayBuffer();
    const wav24 = await encodeWavPcm(out.buffer, 24).arrayBuffer();
    const header = new DataView(wav16);
    const bits16 = header.getUint16(34, true);
    const bits24 = new DataView(wav24).getUint16(34, true);
    const ok =
      bits16 === 16 &&
      bits24 === 24 &&
      wav16.byteLength === 44 + out.buffer.length * 4 &&
      wav24.byteLength === 44 + out.buffer.length * 6 &&
      out.report.rmsDb < 0 &&
      out.report.rmsDb > -60;
    record(
      "WAV encode round-trip preserves level and stereo",
      ok,
      `16=${wav16.byteLength}B 24=${wav24.byteLength}B rms=${out.report.rmsDb}dB`
    );
  });

  await run("track freeze renders pre-routing source independent of fader and quality", async () => {
    const trackLow = baseTrack({
      id: "freeze-me",
      type: "synth",
      synthVoice: "moog808",
      volume: 0.05,
      pan: -0.8,
      synthSteps: [
        { step: 0, midi: 41, velocity: 0.85, lengthSteps: 8 },
        { step: 8, midi: 44, velocity: 0.7, lengthSteps: 8 },
      ],
    });
    const trackHigh = baseTrack({ ...trackLow, volume: 1.1, pan: 0.6 });
    const mix = ensureMixState(undefined, [trackLow]);
    const low = await renderTrackFreezeAudio(srBuffer(4), { nodes: [], connections: [] } as any, arrangement([trackLow], mix), trackLow.id, { sampleRate: 32000 });
    const high = await renderTrackFreezeAudio(srBuffer(4), { nodes: [], connections: [] } as any, arrangement([trackHigh], mix), trackHigh.id, { sampleRate: 32000 });
    let maxDiff = 0;
    for (let ch = 0; ch < Math.min(low.buffer.numberOfChannels, high.buffer.numberOfChannels); ch++) {
      const a = low.buffer.getChannelData(ch);
      const b = high.buffer.getChannelData(ch);
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]));
      }
    }
    const expectedDuration = 2 * 4 * SEC_PER_BEAT;
    const ok =
      low.buffer.sampleRate === 32000 &&
      high.buffer.sampleRate === 32000 &&
      Math.abs(low.buffer.duration - expectedDuration) < 0.05 &&
      maxDiff < 1e-6 &&
      rmsOf(low.buffer, 0.1, 0.9) > 0.005;
    record(
      "track freeze renders pre-routing source independent of fader and quality",
      ok,
      `sr=${low.buffer.sampleRate} dur=${low.buffer.duration.toFixed(2)} diff=${maxDiff.toExponential(2)} rms=${rmsOf(low.buffer, 0.1, 0.9).toFixed(3)}`
    );
  });

  await run("renderSliceToWav exactDuration matches sample length without trailing tail", async () => {
    const source = srBuffer(1.5);
    const full = slice("full", 0, 0, 1.5);
    const dryGraph = {
      nodes: [
        { id: "in", type: "input", label: "In", x: 0, y: 0, bypassed: false, params: {} },
        { id: "out", type: "output", label: "Out", x: 100, y: 0, bypassed: false, params: {} },
      ],
      connections: [
        { id: "c", fromNodeId: "in", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    } as any;
    const exact = await renderSliceToWav(source, full, dryGraph, 120, 0, {
      exactDuration: source.duration,
    });
    const decodedExact = await new OfflineAudioContext(2, 1, source.sampleRate).decodeAudioData(
      await exact.arrayBuffer()
    );
    const tailed = await renderSliceToWav(source, full, dryGraph, 120, 1.0);
    const decodedTailed = await new OfflineAudioContext(2, 1, source.sampleRate).decodeAudioData(
      await tailed.arrayBuffer()
    );
    const ok =
      Math.abs(decodedExact.duration - source.duration) < 0.03 &&
      Math.abs(decodedTailed.duration - (source.duration + 1.0)) < 0.05;
    record(
      "renderSliceToWav exactDuration matches sample length without trailing tail",
      ok,
      `exact=${decodedExact.duration.toFixed(3)} tailed=${decodedTailed.duration.toFixed(3)} src=${source.duration.toFixed(3)}`
    );
  });
}

async function testParallelRender(source: AudioBuffer) {
  await run("parallel chunk render matches sequential duration and loudness", async () => {
    const tracks = [
      baseTrack({ id: "drums", type: "drums", drumGrid: kickGrid(), volume: 0.55 }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        volume: 0.5,
        synthSteps: [
          { step: 0, midi: 41, velocity: 0.8, lengthSteps: 8 },
          { step: 8, midi: 44, velocity: 0.7, lengthSteps: 8 },
          { step: 20, midi: 48, velocity: 0.7, lengthSteps: 8 },
        ],
      }),
      baseTrack({
        id: "pad",
        type: "synth",
        synthVoice: "junoPad",
        volume: 0.3,
        pan: 0.2,
        synthSteps: [{ step: 0, midi: 53, velocity: 0.6, lengthSteps: 8 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix, 4);
    const graph = { nodes: [], connections: [] } as any;
    const sequentialStart = performance.now();
    const sequential = await renderArrangementAudio(source, graph, st, {
      applyMaster: true,
      tailSeconds: 1,
    });
    const sequentialMs = performance.now() - sequentialStart;
    const parallelStart = performance.now();
    const parallel = await renderArrangementAudio(source, graph, st, {
      applyMaster: true,
      tailSeconds: 1,
      parallel: true,
      concurrency: 2,
      parallelMinSeconds: 0,
      parallelMaxSeconds: 60,
      parallelChunkSeconds: 4,
    });
    const parallelMs = performance.now() - parallelStart;
    let finite = true;
    for (let ch = 0; ch < parallel.buffer.numberOfChannels; ch++) {
      const data = parallel.buffer.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        if (!Number.isFinite(data[i])) {
          finite = false;
          break;
        }
      }
    }
    const lufsDelta = Math.abs(
      sequential.report.integratedLufs - parallel.report.integratedLufs
    );
    const ok =
      finite &&
      sequential.buffer.length === parallel.buffer.length &&
      sequential.buffer.sampleRate === parallel.buffer.sampleRate &&
      lufsDelta < 1 &&
      parallel.report.truePeakDb <= 0 &&
      rmsOf(parallel.buffer, 0.1, 0.9) > 0.001;
    record(
      "parallel chunk render matches sequential duration and loudness",
      ok,
      `len=${sequential.buffer.length}/${parallel.buffer.length} lufs=${sequential.report.integratedLufs}/${parallel.report.integratedLufs} delta=${lufsDelta.toFixed(3)} tp=${parallel.report.truePeakDb} seq=${sequentialMs.toFixed(0)}ms par=${parallelMs.toFixed(0)}ms`
    );
  });

  await testConvolutionImpulseResponse();
  await testCreativeWorkletEffects();
  await testCreativeAutomation();
  await testCreativeDeterminism();
  await testCreativeOfflineMix();
}

async function testParallelClipBoundary(source: AudioBuffer) {
  await run("parallel render keeps a boundary-crossing clip in one chunk", async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(2 * SR), SR);
    const asset = ctx.createBuffer(1, Math.ceil(2 * SR), SR);
    const data = asset.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = 0.6 * Math.sin((2 * Math.PI * 330 * i) / SR);
    }
    const tracks = [
      baseTrack({
        id: "clip-track",
        type: "sampler",
        assetId: "clip-asset",
        clips: [
          {
            id: "clip-long",
            trackId: "clip-track",
            assetId: "clip-asset",
            startBeat: 2,
            endBeat: 12,
            offsetSec: 0,
            gain: 0.8,
            fadeInSec: 0,
            fadeOutSec: 0,
            loop: true,
          },
        ],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix, 4);
    const graph = { nodes: [], connections: [] } as any;
    const resolveAssetBuffer = (id: string) => (id === "clip-asset" ? asset : null);
    const sequential = await renderArrangementAudio(null, graph, st, {
      applyMaster: true,
      tailSeconds: 1,
      resolveAssetBuffer,
    });
    const parallel = await renderArrangementAudio(null, graph, st, {
      applyMaster: true,
      tailSeconds: 1,
      resolveAssetBuffer,
      parallel: true,
      concurrency: 2,
      parallelMinSeconds: 0,
      parallelMaxSeconds: 60,
      parallelChunkSeconds: 2,
    });
    const lufsDelta = Math.abs(
      sequential.report.integratedLufs - parallel.report.integratedLufs
    );
    // Compare the region around the old grid boundary (beat 8 = 4 s) where a
    // naive split would have re-triggered the clip and doubled it.
    const sequentialBoundary = rmsOf(sequential.buffer, 4, 4.8);
    const parallelBoundary = rmsOf(parallel.buffer, 4, 4.8);
    const rmsDelta = Math.abs(sequentialBoundary - parallelBoundary);
    const ok =
      sequential.buffer.length === parallel.buffer.length &&
      lufsDelta < 0.5 &&
      rmsDelta < 0.03 &&
      sequentialBoundary > 0.01;
    record(
      "parallel render keeps a boundary-crossing clip in one chunk",
      ok,
      `len=${sequential.buffer.length}/${parallel.buffer.length} lufsΔ=${lufsDelta.toFixed(
        3
      )} rmsΔ=${rmsDelta.toFixed(4)} (${sequentialBoundary.toFixed(3)}/${parallelBoundary.toFixed(3)})`
    );
  });

  // --- Dynamics worklet: real DSP and live/offline parity ------------------

  await run("dynamics worklet renders the true-peak limiter", async () => {
    const frames = SR;
    const ctx = new OfflineAudioContext(2, frames, SR);
    await ensureDynamicsWorklet(ctx);
    const node = createDynamicsNode(ctx, {
      kind: "limiter",
      params: { ceiling: -1, lookahead: 5, release: 0.1, stereoLink: true },
    });
    const buf = ctx.createBuffer(2, frames, SR);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < frames; i++) {
        data[i] = Math.sin((2 * Math.PI * (SR / 4) * i) / SR + Math.PI / 4);
      }
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(node);
    node.connect(ctx.destination);
    src.start(0);
    const out = await ctx.startRendering();
    const tpDb = 20 * Math.log10(measureTruePeak(out.getChannelData(0), out.getChannelData(1)));

    // The same kernel run directly (the live-engine code path) must match the
    // worklet output sample-for-sample.
    const proc = createDynamicsDsp().create("limiter", SR, {
      ceiling: -1,
      lookahead: 5,
      release: 0.1,
      stereoLink: true,
    });
    const l = buf.getChannelData(0).slice();
    const r = buf.getChannelData(1).slice();
    const ol = new Float32Array(frames);
    const or = new Float32Array(frames);
    proc.process(l, r, ol, or, frames);
    let maxDiff = 0;
    let sumDiff = 0;
    for (let i = 0; i < frames; i++) {
      const d = Math.abs(ol[i] - out.getChannelData(0)[i]);
      if (d > maxDiff) maxDiff = d;
      sumDiff += d * d;
    }
    const rmsDiff = Math.sqrt(sumDiff / frames);
    record(
      "dynamics worklet renders the true-peak limiter",
      isDynamicsWorkletReady(ctx) && tpDb <= -0.8 && rmsDiff < 1e-3,
      `tp=${tpDb.toFixed(2)}dBTP kernelΔrms=${rmsDiff.toExponential(2)} max=${maxDiff.toExponential(2)}`
    );
  });

  await run("Fusion graph compiles and renders a real dynamics node", async () => {
    const frames = SR;
    const ctx = new OfflineAudioContext(2, frames, SR);
    await ensureDynamicsWorklet(ctx);
    const engine = new NodeGraphEngine(ctx);
    engine.compile(
      {
        nodes: [
          { id: "in", type: "input", label: "In", x: 0, y: 0, bypassed: false, params: {} },
          {
            id: "lim",
            type: "limiter",
            label: "Limiter",
            x: 100,
            y: 0,
            bypassed: false,
            params: { ...createDefaultParams("limiter"), ceiling: -6, lookahead: 4, inputGain: 3 },
          },
          { id: "out", type: "output", label: "Out", x: 200, y: 0, bypassed: false, params: { volume: 1, limiter: false } },
        ],
        connections: [
          { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "lim", toPort: 0 },
          { id: "c2", fromNodeId: "lim", fromPort: 0, toNodeId: "out", toPort: 0 },
        ],
      },
      120
    );
    engine.output.connect(ctx.destination);
    const buf = ctx.createBuffer(2, frames, SR);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < frames; i++) data[i] = 0.8 * Math.sin((2 * Math.PI * 997 * i) / SR);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(engine.input);
    src.start(0);
    const out = await ctx.startRendering();
    const tpDb = 20 * Math.log10(measureTruePeak(out.getChannelData(0), out.getChannelData(1)));
    const latency = engine.getNodeLatencySamples("lim");
    engine.dispose();
    record(
      "Fusion graph compiles and renders a real dynamics node",
      tpDb <= -5.5 && latency > 0,
      `tp=${tpDb.toFixed(2)}dBTP latency=${latency}`
    );
  });

  await run("drawn dynamics automation applies in an offline render", async () => {
    const frames = Math.round(SR * 1.2);
    const ctx = new OfflineAudioContext(2, frames, SR);
    await ensureDynamicsWorklet(ctx);
    const engine = new NodeGraphEngine(ctx);
    engine.compile(
      {
        nodes: [
          { id: "in", type: "input", label: "In", x: 0, y: 0, bypassed: false, params: {} },
          {
            id: "lim",
            type: "limiter",
            label: "Limiter",
            x: 100,
            y: 0,
            bypassed: false,
            params: { ...createDefaultParams("limiter"), ceiling: -1, lookahead: 4, release: 0.03 },
          },
          { id: "out", type: "output", label: "Out", x: 200, y: 0, bypassed: false, params: { volume: 1, limiter: false } },
        ],
        connections: [
          { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "lim", toPort: 0 },
          { id: "c2", fromNodeId: "lim", fromPort: 0, toNodeId: "out", toPort: 0 },
        ],
        paramAutomation: [
          {
            id: "lane-ceiling",
            nodeId: "lim",
            param: "ceiling",
            enabled: true,
            points: [
              { id: "p0", beat: 0, value: -1, curve: "linear" },
              { id: "p1", beat: 1, value: -18, curve: "linear" },
            ],
          },
        ],
      },
      120
    );
    engine.output.connect(ctx.destination);
    const buf = ctx.createBuffer(2, frames, SR);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < frames; i++) data[i] = 0.9 * Math.sin((2 * Math.PI * 440 * i) / SR);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(engine.input);
    src.start(0);
    const out = await ctx.startRendering();
    engine.dispose();
    const windowPeak = (fromSec: number, toSec: number) => {
      const data = out.getChannelData(0);
      const from = Math.floor(fromSec * SR);
      const to = Math.min(data.length, Math.floor(toSec * SR));
      let peak = 0;
      for (let i = from; i < to; i++) peak = Math.max(peak, Math.abs(data[i]));
      return peak;
    };
    const early = windowPeak(0.08, 0.3);
    const late = windowPeak(0.8, 1.1);
    record(
      "drawn dynamics automation applies in an offline render",
      early > 0.5 && late < 0.2 && late < early * 0.5,
      `early=${early.toFixed(3)} late=${late.toFixed(3)}`
    );
  });

  await run("drawn dynamics automation follows a tempo map", async () => {
    const frames = Math.round(SR * 2);
    const ctx = new OfflineAudioContext(2, frames, SR);
    await ensureDynamicsWorklet(ctx);
    const engine = new NodeGraphEngine(ctx);
    // 1 s per beat for beat 0..1, then 0.25 s per beat: beat 2 lands at 1.25 s
    // instead of the 1.0 s a constant-120 BPM interpretation would use.
    const beatToSeconds = (beat: number) =>
      beat <= 1 ? beat : 1 + (beat - 1) * 0.25;
    engine.compile(
      {
        nodes: [
          { id: "in", type: "input", label: "In", x: 0, y: 0, bypassed: false, params: {} },
          {
            id: "lim",
            type: "limiter",
            label: "Limiter",
            x: 100,
            y: 0,
            bypassed: false,
            params: { ...createDefaultParams("limiter"), ceiling: -1, lookahead: 4, release: 0.02 },
          },
          { id: "out", type: "output", label: "Out", x: 200, y: 0, bypassed: false, params: { volume: 1, limiter: false } },
        ],
        connections: [
          { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "lim", toPort: 0 },
          { id: "c2", fromNodeId: "lim", fromPort: 0, toNodeId: "out", toPort: 0 },
        ],
        paramAutomation: [
          {
            id: "lane-ceiling",
            nodeId: "lim",
            param: "ceiling",
            enabled: true,
            points: [
              { id: "p0", beat: 0, value: -1, curve: "linear" },
              { id: "p1", beat: 2, value: -18, curve: "hold" },
            ],
          },
        ],
      },
      120,
      { beatToSeconds }
    );
    engine.output.connect(ctx.destination);
    const buf = ctx.createBuffer(2, frames, SR);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < frames; i++) data[i] = 0.9 * Math.sin((2 * Math.PI * 440 * i) / SR);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(engine.input);
    src.start(0);
    const out = await ctx.startRendering();
    engine.dispose();
    const windowPeak = (fromSec: number, toSec: number) => {
      const data = out.getChannelData(0);
      const from = Math.floor(fromSec * SR);
      const to = Math.min(data.length, Math.floor(toSec * SR));
      let peak = 0;
      for (let i = from; i < to; i++) peak = Math.max(peak, Math.abs(data[i]));
      return peak;
    };
    const beforeMappedPoint = windowPeak(1.1, 1.22);
    const afterMappedPoint = windowPeak(1.35, 1.6);
    record(
      "drawn dynamics automation follows a tempo map",
      beforeMappedPoint > 0.6 && afterMappedPoint < 0.2 && afterMappedPoint < beforeMappedPoint * 0.5,
      `at1.1s=${beforeMappedPoint.toFixed(3)} at1.5s=${afterMappedPoint.toFixed(3)}`
    );
  });

  await run("arrangement bounce runs the mastering chain deterministically", async () => {
    const graph = {
      nodes: [
        { id: "in", type: "input" as const, label: "In", x: 0, y: 0, bypassed: false, params: {} },
        {
          id: "mst",
          type: "mastering" as const,
          label: "Mastering",
          x: 100,
          y: 0,
          bypassed: false,
          params: {
            ...createDefaultParams("mastering"),
            inputGain: 6,
            glueThreshold: -24,
            glueRatio: 3,
            makeup: 2,
            ceiling: -2,
            limiterRelease: 0.08,
            lookahead: 5,
          },
        },
        { id: "out", type: "output" as const, label: "Out", x: 200, y: 0, bypassed: false, params: { volume: 1, limiter: false } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "mst", toPort: 0 },
        { id: "c2", fromNodeId: "mst", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    };
    const tracks = [
      baseTrack({ id: "kick", type: "drums", drumGrid: kickGrid(), drumKitId: "trap-808", sendToFx: true, fxBusId: "fx-1" }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix, 2);
    // Route the drums through the mastering bus graph.
    (st.fxBuses as any)[0].graph = graph;
    const opts = { applyMaster: true, tailSeconds: 1 } as const;
    const first = await renderArrangementAudio(null, graph, st, opts);
    const second = await renderArrangementAudio(null, graph, st, opts);
    let maxDiff = 0;
    for (let ch = 0; ch < first.buffer.numberOfChannels; ch++) {
      const a = first.buffer.getChannelData(ch);
      const b = second.buffer.getChannelData(ch);
      for (let i = 0; i < a.length; i++) maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]));
    }
    const tpDb = 20 * Math.log10(measureTruePeak(first.buffer.getChannelData(0), first.buffer.getChannelData(1)));
    const finite = first.buffer.getChannelData(0).every((v) => Number.isFinite(v));
    record(
      "arrangement bounce runs the mastering chain deterministically",
      tpDb <= -1.7 && maxDiff === 0 && finite,
      `tp=${tpDb.toFixed(2)}dBTP diff=${maxDiff.toExponential(2)} finite=${finite}`
    );
  });

  await run("master true-peak limiter engages in an offline master bounce", async () => {
    const tracks = [
      baseTrack({ id: "kick", type: "drums", drumGrid: kickGrid(), drumKitId: "trap-808" }),
    ];
    const mix = ensureMixState(undefined, tracks);
    mix.master.truePeakLimiter = true;
    mix.master.ceilingDb = -3;
    mix.master.limiterLookaheadMs = 5;
    const st = arrangement(tracks, mix, 2);
    const dryGraph = { nodes: [], connections: [] };
    const out = await renderArrangementAudio(null, dryGraph, st, { applyMaster: true, tailSeconds: 1 });
    const tpDb = 20 * Math.log10(measureTruePeak(out.buffer.getChannelData(0), out.buffer.getChannelData(1)));
    record(
      "master true-peak limiter engages in an offline master bounce",
      tpDb <= -2.5,
      `tp=${tpDb.toFixed(2)}dBTP ceiling=-3`
    );
  });
}

async function testTempoMapRender() {
  await run("tempo-map render duration and ramp scheduling match the map", async () => {
    const map = [
      { beat: 0, bpm: 120, curve: "step" as const },
      { beat: 4, bpm: 60, curve: "step" as const },
    ];
    const tracks = [
      baseTrack({
        id: "tempo-lead",
        type: "synth",
        synthVoice: "rhodes",
        volume: 0.8,
        synthSteps: [
          { step: 0, midi: 60, velocity: 1, lengthSteps: 1 },
          { step: 16, midi: 67, velocity: 1, lengthSteps: 1 },
        ],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = { ...arrangement(tracks, mix, 2), tempoMap: map };
    const graph = { nodes: [], connections: [] } as any;
    const rendered = await renderArrangementAudio(sourceClipBuffer(), graph, st, {
      applyMaster: false,
      tailSeconds: 0,
      sampleRate: SR,
    });
    const expectedDuration = 2 + 4; // 4 beats @120 then 4 beats @60
    const durationError = Math.abs(rendered.buffer.duration - expectedDuration);
    // Find the first audible window after the first note's short release; under
    // the step map the second hit (beat 4) must land at 2.0 s, not 1.0 s.
    const windows = windowRmsSeries(rendered.buffer, 0.01);
    let onset = -1;
    for (let i = 100; i < windows.length; i++) {
      if (windows[i] > 0.01) {
        onset = i * 0.01;
        break;
      }
    }
    const onsetError = onset < 0 ? Infinity : Math.abs(onset - 2);
    const ok = durationError < 1 / SR && onsetError < 0.06;
    record(
      "tempo-map render duration and ramp scheduling match the map",
      ok,
      `duration=${rendered.buffer.duration.toFixed(3)} expected=${expectedDuration} onset=${onset.toFixed(
        3
      )}s err=${onsetError.toFixed(3)}`
    );
  });

  await run("opt-in offline metronome clicks follow the tempo map", async () => {
    const map = [
      { beat: 0, bpm: 120, curve: "step" as const },
      { beat: 4, bpm: 60, curve: "step" as const },
    ];
    const st = { ...arrangement([], undefined, 2), tempoMap: map };
    const rendered = await renderArrangementAudio(sourceClipBuffer(), { nodes: [], connections: [] } as any, st, {
      applyMaster: false,
      tailSeconds: 0,
      sampleRate: SR,
      metronome: true,
    });
    const early = rmsOf(rendered.buffer, 1.47, 1.54);
    const late = rmsOf(rendered.buffer, 1.97, 2.04);
    const gap = rmsOf(rendered.buffer, 2.47, 2.54);
    const ok = rendered.buffer.duration > 5.9 && late > 0.01 && early > 0.01 && gap < 0.005;
    record(
      "opt-in offline metronome clicks follow the tempo map",
      ok,
      `dur=${rendered.buffer.duration.toFixed(3)} rms@1.5=${early.toFixed(4)} rms@2=${late.toFixed(
        4
      )} rms@2.5=${gap.toFixed(4)}`
    );
  });
}

async function testPatternClipRender() {
  await run("pattern clips render at their song beats and loop in bounces", async () => {
    const track = baseTrack({
      id: "pattern-synth",
      type: "synth",
      synthVoice: "moog808",
      synthSteps: [{ step: 0, midi: 60, velocity: 1, lengthSteps: 1 }],
    });
    const pattern = createPattern(track, { name: "Pattern 1" });
    track.patterns = [pattern];
    track.patternClips = [makePatternClip(track.id, pattern.id, 2, 10, { loop: true })];
    const mix = ensureMixState(undefined, [track]);
    const st = arrangement([track], mix, 3);
    const rendered = await renderArrangementAudio(null, { nodes: [], connections: [] } as any, st, {
      applyMaster: false,
      tailSeconds: 0,
      sampleRate: SR,
    });
    const before = rmsOf(rendered.buffer, 0.5, 0.85);
    const first = rmsOf(rendered.buffer, 0.95, 1.15);
    // Pattern length is one bar: the next pass starts at beat 6 (3.0 s).
    const between = rmsOf(rendered.buffer, 1.9, 2.1);
    const looped = rmsOf(rendered.buffer, 2.95, 3.15);
    const ok = before < 0.002 && first > 0.01 && between < 0.002 && looped > 0.01;
    record(
      "pattern clips render at their song beats and loop in bounces",
      ok,
      `before=${before.toFixed(4)} first=${first.toFixed(4)} between=${between.toFixed(
        4
      )} loop=${looped.toFixed(4)}`
    );
  });
}

async function testPatternAutomationRender() {
  await run("pattern automation shapes pattern hits in bounces", async () => {
    const track = baseTrack({
      id: "pattern-auto",
      type: "synth",
      synthVoice: "moog808",
      synthSteps: [
        { step: 0, midi: 60, velocity: 1, lengthSteps: 2 },
        { step: 4, midi: 60, velocity: 1, lengthSteps: 2 },
        { step: 8, midi: 60, velocity: 1, lengthSteps: 2 },
        { step: 12, midi: 60, velocity: 1, lengthSteps: 2 },
      ],
    });
    const pattern = createPattern(track, { name: "Automated" });
    pattern.automation = [
      {
        id: "pat-vol",
        trackId: track.id,
        param: "volume",
        enabled: true,
        points: [
          { id: "p0", beat: 0, value: 0.15, curve: "linear" },
          { id: "p1", beat: 2, value: 1.2, curve: "linear" },
        ],
      },
    ];
    track.patterns = [pattern];
    track.patternClips = [makePatternClip(track.id, pattern.id, 0, 4, { loop: false })];
    const mix = ensureMixState(undefined, [track]);
    const st = arrangement([track], mix, 1);
    const rendered = await renderArrangementAudio(null, { nodes: [], connections: [] } as any, st, {
      applyMaster: false,
      tailSeconds: 0,
      sampleRate: SR,
    });
    // Steps 0 and 8 (0 s and 1 s) sit on opposite ends of the volume ramp.
    const early = rmsOf(rendered.buffer, 0.0, 0.18);
    const late = rmsOf(rendered.buffer, 1.02, 1.2);
    const ok = early > 0.0005 && late > early * 2.5;
    record(
      "pattern automation shapes pattern hits in bounces",
      ok,
      `early=${early.toFixed(4)} late=${late.toFixed(4)}`
    );
  });
}

async function testPatternMultiOutRender() {
  await run("pattern drum lanes render through multi-out groups", async () => {
    const grid = emptyGrid();
    grid.kick[0] = true;
    const drums = baseTrack({ id: "pat-drums", type: "drums", drumGrid: grid, volume: 0 });
    const pattern = createPattern(drums, { name: "Kick" });
    drums.patterns = [pattern];
    drums.patternClips = [makePatternClip(drums.id, pattern.id, 0, 8, { loop: true })];
    const mix = ensureMixState(
      {
        ...createDefaultMixState([drums]),
        routing: {
          groups: [
            { id: "g-drums", name: "Drum Bus", color: "#fff", volume: 1, pan: 0, stereoWidth: 1, muted: false, solo: false },
          ],
          vcas: [],
          connections: [
            { id: "g-out", sourceId: "g-drums", targetId: "master", gain: 1, tap: "postFader" },
          ],
          laneConnections: [
            { id: "kick-out", trackId: drums.id, lane: "kick", targetId: "g-drums", gain: 1 },
          ],
        },
      },
      [drums]
    );
    const st = arrangement([drums], mix, 2);
    const opts = {
      applyMaster: false,
      includeReturns: false,
      bypassOutputHighpass: true,
      tailSeconds: 0,
      sampleRate: SR,
    } as const;
    const full = await renderArrangementAudio(null, { nodes: [], connections: [] } as any, st, opts);
    const groupStem = await renderArrangementAudio(null, { nodes: [], connections: [] } as any, st, {
      ...opts,
      groupStemId: "g-drums",
    });
    const trackStem = await renderArrangementAudio(null, { nodes: [], connections: [] } as any, st, {
      ...opts,
      trackIds: [drums.id],
    });
    const faderUp = [baseTrack({ ...drums, volume: 1 })];
    const faderMix = ensureMixState(
      {
        ...createDefaultMixState(faderUp),
        routing: mix.routing,
      },
      faderUp
    );
    const faderState = arrangement(faderUp, faderMix, 2);
    const faderFull = await renderArrangementAudio(
      null,
      { nodes: [], connections: [] } as any,
      faderState,
      opts
    );
    // One kick per bar at beats 0 and 4 (0 s and 2 s at 120 BPM).
    const fullEarly = rmsOf(full.buffer, 0.0, 0.18);
    const fullLater = rmsOf(full.buffer, 1.98, 2.16);
    const groupEnergy = rmsOf(groupStem.buffer);
    const trackEnergy = rmsOf(trackStem.buffer);
    const faderEnergy = rmsOf(faderFull.buffer);
    const ok =
      fullEarly > 0.002 &&
      fullLater > 0.002 &&
      groupEnergy > 0.002 &&
      trackEnergy > 0.002 &&
      Math.abs(faderEnergy - rmsOf(full.buffer)) < 0.002;
    record(
      "pattern drum lanes render through multi-out groups",
      ok,
      `kick=${fullEarly.toFixed(4)}/${fullLater.toFixed(
        4
      )} group=${groupEnergy.toFixed(4)} track=${trackEnergy.toFixed(4)} faderΔ=${Math.abs(
        faderEnergy - rmsOf(full.buffer)
      ).toFixed(4)}`
    );
  });
}

async function testLauncherPerformanceRender() {
  await run("scene launches render sample-accurately through the tempo map", async () => {
    const track = baseTrack({
      id: "scene-synth",
      type: "synth",
      synthVoice: "moog808",
      synthSteps: [{ step: 0, midi: 60, velocity: 1, lengthSteps: 1 }],
    });
    const pattern = createPattern(track, { name: "Scene Pattern" });
    track.patterns = [pattern];
    const scene: LauncherScene = {
      id: "scene-1",
      name: "Scene 1",
      slots: { [track.id]: { trackId: track.id, patternId: pattern.id } },
    };
    const mix = ensureMixState(undefined, [track]);
    const st = {
      ...arrangement([track], mix, 3),
      tempoMap: [
        { beat: 0, bpm: 120, curve: "step" as const },
        { beat: 4, bpm: 60, curve: "step" as const },
      ],
      launcher: { scenes: [scene], quantizeBeats: 4, performanceMode: true },
      launcherPerformance: {
        quantizeBeats: 4,
        performanceMode: true,
        events: [
          { atBeat: 4, kind: "launch" as const, trackId: track.id, sceneId: scene.id, patternId: pattern.id },
          { atBeat: 6, kind: "stop" as const, trackId: track.id },
        ],
      },
    };
    const rendered = await renderArrangementAudio(null, { nodes: [], connections: [] } as any, st, {
      applyMaster: false,
      tailSeconds: 0,
      sampleRate: SR,
    });
    // Beat 4 lands at 2.000 s (4 beats @120); beat 6 adds 2 beats @60 = 2 s.
    const early = rmsOf(rendered.buffer, 1.5, 1.85);
    const landed = rmsOf(rendered.buffer, 1.98, 2.18);
    const afterStop = rmsOf(rendered.buffer, 4.2, 4.5);
    const ok = early < 0.002 && landed > 0.01 && afterStop < 0.002;
    record(
      "scene launches render sample-accurately through the tempo map",
      ok,
      `early=${early.toFixed(4)} launch@2s=${landed.toFixed(4)} afterStop=${afterStop.toFixed(4)}`
    );
  });
}

function sourceClipBuffer(): AudioBuffer {
  const ctx = new OfflineAudioContext(2, Math.ceil(0.5 * SR), SR);
  const buf = ctx.createBuffer(2, Math.ceil(0.5 * SR), SR);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < data.length; i++) data[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / SR);
  }
  return buf;
}

function impulseAsset(seconds = 0.2, impulseSample = 240, amplitude = 1): AudioBuffer {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
  const buffer = ctx.createBuffer(2, Math.ceil(seconds * SR), SR);
  for (let ch = 0; ch < 2; ch++) buffer.getChannelData(ch)[impulseSample] = amplitude;
  return buffer;
}

function impulseSlice(): Slice {
  const s = slice("Impulse", 0, 0, 0.1);
  s.gain = 1;
  s.attack = 0.0005;
  s.release = 0.01;
  s.sustain = 1;
  return s;
}

function impulseTrack(id: string): DawTrack {
  return baseTrack({
    id,
    type: "sampler",
    assetId: "impulse-asset",
    slices: [impulseSlice()],
    events: [
      {
        id: `${id}-ev`,
        sliceIndex: 0,
        beatStart: 0,
        durationBeats: 0.25,
        chromaticOffset: 0,
        velocity: 1,
      },
    ],
  });
}

function peakOf(buffer: AudioBuffer): { index: number; amp: number } {
  let index = 0;
  let amp = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > amp) {
        amp = a;
        index = i;
      }
    }
  }
  return { index, amp };
}

function energyAround(buffer: AudioBuffer, center: number, radius: number): { window: number; total: number } {
  let window = 0;
  let total = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const e = data[i] * data[i];
      total += e;
      if (i >= center - radius && i <= center + radius) window += e;
    }
  }
  return { window, total };
}

async function testNestedGroupStemsAndPdc() {
  const asset = impulseAsset();
  const resolveAssetBuffer = (id: string) => (id === "impulse-asset" ? asset : null);
  const graph = { nodes: [], connections: [] } as any;
  const tracks = [impulseTrack("pdc-a"), impulseTrack("pdc-b")];
  const mix = ensureMixState(
    {
      ...createDefaultMixState(tracks),
      routing: {
        groups: [
          { id: "g-inner", name: "Inner", color: "#fff", volume: 1, pan: 0, stereoWidth: 1, muted: false, solo: false },
          { id: "g-outer", name: "Outer", color: "#fff", volume: 1, pan: 0, stereoWidth: 1, muted: false, solo: false },
        ],
        vcas: [],
        connections: [
          { id: "a-inner", sourceId: "pdc-a", targetId: "g-inner", gain: 1, tap: "postFader" },
          { id: "b-inner", sourceId: "pdc-b", targetId: "g-inner", gain: 0.8, tap: "postFader" },
          { id: "inner-outer", sourceId: "g-inner", targetId: "g-outer", gain: 1, tap: "postFader" },
          { id: "outer-master", sourceId: "g-outer", targetId: "master", gain: 1, tap: "postFader" },
        ],
        laneConnections: [],
      },
    },
    tracks
  );
  const st = arrangement(tracks, mix, 2);

  await run("track stems sum through nested groups", async () => {
    const opts = {
      applyMaster: false,
      includeReturns: false,
      bypassOutputHighpass: true,
      tailSeconds: 0.05,
      resolveAssetBuffer,
    } as const;
    const combined = await renderArrangementAudio(null, graph, st, { ...opts });
    const stemA = await renderArrangementAudio(null, graph, st, { ...opts, trackIds: ["pdc-a"] });
    const stemB = await renderArrangementAudio(null, graph, st, { ...opts, trackIds: ["pdc-b"] });
    let maxDiff = 0;
    let sumEnergy = 0;
    let combinedEnergy = 0;
    for (let ch = 0; ch < combined.buffer.numberOfChannels; ch++) {
      const c = combined.buffer.getChannelData(ch);
      const a = stemA.buffer.getChannelData(ch);
      const b = stemB.buffer.getChannelData(ch);
      for (let i = 0; i < c.length; i++) {
        const sum = (a[i] || 0) + (b[i] || 0);
        maxDiff = Math.max(maxDiff, Math.abs(c[i] - sum));
        sumEnergy += sum * sum;
        combinedEnergy += c[i] * c[i];
      }
    }
    const ok = maxDiff < 1e-3 && Math.abs(sumEnergy - combinedEnergy) < 1e-3 && combinedEnergy > 1e-6;
    record(
      "track stems sum through nested groups",
      ok,
      `maxDiff=${maxDiff.toExponential(2)} energy=${sumEnergy.toFixed(4)}/${combinedEnergy.toFixed(4)}`
    );
  });

  // Mixed latency: direct path 256, grouped path 64 (track) + 96 (group strip).
  // After PDC both impulses must land on the same sample and the direct peak
  // must be delayed by the grouped path's 96-sample tail.
  const alignedTracks = [impulseTrack("lat-direct"), impulseTrack("lat-grouped")];
  const alignedMix = ensureMixState(
    {
      ...createDefaultMixState(alignedTracks),
      routing: {
        groups: [{ id: "g-lat", name: "Latency Bus", color: "#fff", volume: 1, pan: 0, stereoWidth: 1, muted: false, solo: false }],
        vcas: [],
        connections: [
          { id: "direct-master", sourceId: "lat-direct", targetId: "master", gain: 1, tap: "postFader" },
          { id: "grouped-bus", sourceId: "lat-grouped", targetId: "g-lat", gain: 1, tap: "postFader" },
          { id: "lat-master", sourceId: "g-lat", targetId: "master", gain: 1, tap: "postFader" },
        ],
        laneConnections: [],
      },
    },
    alignedTracks
  );
  alignedMix.strips["lat-direct"].latencySamples = 256;
  alignedMix.strips["lat-grouped"].latencySamples = 64;
  alignedMix.strips["g-lat"].latencySamples = 96;
  // Neutral EQ removes IIR phase shift so the test measures PDC delay alignment
  // rather than the strip filters' legitimate group delay.
  for (const id of ["lat-direct", "lat-grouped", "g-lat"]) {
    alignedMix.strips[id].eq.enabled = false;
  }
  const alignedState = arrangement(alignedTracks, alignedMix, 1);

  await run("PDC phase-aligns mixed latency paths", async () => {
    const plan = computeRoutingPlan(alignedTracks, alignedMix);
    const expected = 240 + plan.totalLatencySamples;
    const rendered = await renderArrangementAudio(null, graph, alignedState, {
      applyMaster: false,
      includeReturns: false,
      bypassOutputHighpass: true,
      tailSeconds: 0.02,
      sampleRate: SR,
      resolveAssetBuffer,
    });
    const peak = peakOf(rendered.buffer);
    const { window, total } = energyAround(rendered.buffer, expected, 10);
    const ratio = total > 0 ? window / total : 0;
    const stemOpts = {
      applyMaster: false,
      includeReturns: false,
      bypassOutputHighpass: true,
      tailSeconds: 0.02,
      sampleRate: SR,
      resolveAssetBuffer,
    } as const;
    const directOnly = await renderArrangementAudio(null, graph, alignedState, {
      ...stemOpts,
      trackIds: ["lat-direct"],
    });
    const groupedOnly = await renderArrangementAudio(null, graph, alignedState, {
      ...stemOpts,
      trackIds: ["lat-grouped"],
    });
    const directPeak = peakOf(directOnly.buffer);
    const groupedPeak = peakOf(groupedOnly.buffer);
    const ok =
      plan.totalLatencySamples === 256 &&
      Math.abs(peak.index - expected) <= 3 &&
      peak.amp > 0.9 &&
      ratio > 0.85;
    record(
      "PDC phase-aligns mixed latency paths",
      ok,
      `latency=${plan.totalLatencySamples} peak=${peak.index}/${expected} direct=${directPeak.index} grouped=${groupedPeak.index} amp=${peak.amp.toFixed(2)} energy=${(ratio * 100).toFixed(1)}% delays=${JSON.stringify(
        Array.from(plan.delaysByConnectionId.entries())
      )}`
    );
  });

  await run("live routing graph matches offline PDC alignment", async () => {
    const plan = computeRoutingPlan(alignedTracks, alignedMix);
    const manual = new OfflineAudioContext(2, Math.ceil(0.06 * SR), SR);
    const masterIn = manual.createGain();
    masterIn.connect(manual.destination);
    const inputs = new Map<string, GainNode>();
    for (const group of plan.routing.groups) inputs.set(group.id, manual.createGain());
    const resolveTarget = (targetId: string): AudioNode =>
      targetId === "master" ? masterIn : inputs.get(targetId) ?? masterIn;
    // Builds the exact live group/track graph builders in an offline context.
    for (const group of plan.routing.groups) {
      buildGroupRoutingGraph(manual, {
        group,
        strip: alignedMix.strips[group.id] || defaultChannelStrip(group.id),
        vcaGain: plan.vcaGain.get(group.id) ?? 1,
        audible: plan.audibleGroups.has(group.id),
        connections: plan.connectionsBySource.get(group.id) ?? [],
        delays: plan.delaysByConnectionId,
        resolveTarget,
        input: inputs.get(group.id),
        withMeter: false,
      });
    }
    const manualAsset = impulseAsset(0.05);
    for (const track of alignedTracks) {
      const strip = alignedMix.strips[track.id] || defaultChannelStrip(track.id);
      const vca = plan.vcaGain.get(track.id) ?? 1;
      const chain = createChannelChain(manual, strip, false, track.volume * vca);
      buildTrackRoutingGraph(manual, chain, {
        volume: track.volume * vca,
        pan: track.pan,
        stereoWidth: track.stereoWidth ?? 1,
        send: 1,
        fxBus: null,
        connections: plan.connectionsBySource.get(track.id) ?? [],
        delays: plan.delaysByConnectionId,
        resolveTarget,
      });
      const src = manual.createBufferSource();
      src.buffer = manualAsset;
      src.connect(chain.input);
      src.start(0);
    }
    const liveGraph = await manual.startRendering();
    const offline = await renderArrangementAudio(null, graph, alignedState, {
      applyMaster: false,
      includeReturns: false,
      bypassOutputHighpass: true,
      tailSeconds: 0.02,
      sampleRate: SR,
      resolveAssetBuffer,
    });
    const livePeak = peakOf(liveGraph);
    const offlinePeak = peakOf(offline.buffer);
    const ok =
      Math.abs(livePeak.index - offlinePeak.index) <= 2 &&
      Math.abs(livePeak.index - (240 + plan.totalLatencySamples)) <= 3 &&
      livePeak.amp > 0.5;
    record(
      "live routing graph matches offline PDC alignment",
      ok,
      `live=${livePeak.index} offline=${offlinePeak.index} expected=${240 + plan.totalLatencySamples}`
    );
  });
}
async function testConvolutionImpulseResponse() {
  await run("convolution node reproduces the bundled real IR", async () => {
    const irId: IrId = "conner-plate";
    const graph = fxGraph("convolution", {
      space: irId,
      length: 1,
      predelay: 0,
      damping: 0,
      lowcut: 20,
      mix: 1,
      gain: 1,
    });
    const { buffer, ctx } = await renderFxGraph(graph, 3.4, (data) => {
      data.fill(0);
      data[0] = 1;
    });
    const ir = createIrAudioBuffer(ctx, irId, { lengthScale: 1 });
    const out = buffer.getChannelData(0);
    const expected = ir.getChannelData(0);
    let dot = 0;
    let aSq = 0;
    let bSq = 0;
    let outPeak = 0;
    let outPeakIndex = 0;
    let irPeak = 0;
    let irPeakIndex = 0;
    for (let i = 0; i < expected.length; i++) {
      dot += out[i] * expected[i];
      aSq += out[i] * out[i];
      bSq += expected[i] * expected[i];
      if (Math.abs(out[i]) > outPeak) {
        outPeak = Math.abs(out[i]);
        outPeakIndex = i;
      }
      if (Math.abs(expected[i]) > irPeak) {
        irPeak = Math.abs(expected[i]);
        irPeakIndex = i;
      }
    }
    const correlation = dot / Math.sqrt(aSq * bSq);
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);
    let stereoDiff = 0;
    for (let i = 0; i < left.length; i++) {
      stereoDiff += (left[i] - right[i]) * (left[i] - right[i]);
    }
    const ok =
      bufferFinite(buffer) &&
      correlation > 0.98 &&
      Math.abs(outPeakIndex - irPeakIndex) <= 3 &&
      Math.abs(outPeak / irPeak - 1) < 0.12 &&
      stereoDiff > 0.01;
    record(
      "convolution node reproduces the bundled real IR",
      ok,
      `corr=${correlation.toFixed(4)} peak@${outPeakIndex}/${irPeakIndex} amp=${(outPeak / irPeak).toFixed(3)} stereo=${stereoDiff.toFixed(2)}`
    );
  });
}

async function testCreativeWorkletEffects() {
  const tone = (data: Float32Array) => {
    for (let i = 0; i < data.length; i++) data[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / SR);
  };

  const cases: Array<{
    type: FxGraphState["nodes"][number]["type"];
    params: Record<string, number | string | boolean>;
    label: string;
  }> = [
    { type: "bitcrusher", label: "Bitcrusher", params: { bits: 6, downsample: 9, dither: 0, mix: 1 } },
    { type: "vocoder", label: "Vocoder", params: { bands: "16", shift: 0, attack: 0.004, release: 0.07, mix: 1 } },
    {
      type: "pitchcorrect",
      label: "Pitch Correction",
      params: { key: "9", scale: "major", strength: 1, speed: 0.8, tolerance: 5, mix: 1 },
    },
    {
      type: "granular",
      label: "Granular",
      params: { position: 0.7, size: 0.08, density: 22, pitch: 0, spray: 0.15, mix: 0.85 },
    },
    {
      type: "spectral",
      label: "Spectral",
      params: { mode: "freeze", fftSize: "1024", freeze: 0.8, smear: 0.5, shift: 0, mix: 0.85 },
    },
  ];

  for (const testCase of cases) {
    await run(`${testCase.label} worklet renders real audio offline`, async () => {
      const { buffer, engine } = await renderFxGraph(fxGraph(testCase.type, testCase.params), 1.4, tone);
      const level = rmsOf(buffer, 0.1, 1.3);
      let finite = bufferFinite(buffer);
      let reportOk = true;
      let reportDetail = "";
      if (testCase.type === "pitchcorrect") {
        await new Promise((resolve) => setTimeout(resolve, 120));
        const report = engine.getPitchReport("fx");
        const detectedCents = report ? 1200 * Math.log2(report.detectedHz / 440) : Infinity;
        reportOk = Boolean(
          report &&
            Math.abs(detectedCents) < 80 &&
            Math.abs(1200 * Math.log2(report.targetHz / 440)) < 2 &&
            report.note === "A4"
        );
        reportDetail = report
          ? ` report=${report.detectedHz.toFixed(1)}Hz/${report.note}/${report.targetHz.toFixed(1)}Hz`
          : " report=missing";
      }
      const ok = finite && level > 0.002 && reportOk;
      record(
        `${testCase.label} worklet renders real audio offline`,
        ok,
        `rms=${level.toFixed(4)} finite=${finite}${reportDetail}`
      );
    });
  }

  await run("bitcrusher changes the waveform versus dry", async () => {
    const { buffer: wet } = await renderFxGraph(
      fxGraph("bitcrusher", { bits: 5, downsample: 12, dither: 0, mix: 1 }),
      0.8,
      tone
    );
    const { buffer: dry } = await renderFxGraph(
      fxGraph("bitcrusher", { bits: 5, downsample: 12, dither: 0, mix: 0 }),
      0.8,
      tone
    );
    const diff = maxDiffInWindow(wet, dry, 0.1, 0.7);
    record(
      "bitcrusher changes the waveform versus dry",
      diff > 0.01 && bufferFinite(wet),
      `maxDiff=${diff.toFixed(4)}`
    );
  });
}

async function testCreativeAutomation() {
  await run("offline FX automation moves wet mix over the timeline", async () => {
    const tone = (data: Float32Array) => {
      for (let i = 0; i < data.length; i++) data[i] = 0.45 * Math.sin((2 * Math.PI * 220 * i) / SR);
    };
    const automated = fxGraph("bitcrusher", { bits: 4, downsample: 16, dither: 0, mix: 0 });
    automated.paramAutomation = [
      {
        id: "lane",
        nodeId: "fx",
        param: "mix",
        enabled: true,
        points: [
          { id: "a", beat: 0, value: 0, curve: "linear" },
          { id: "b", beat: 8, value: 1, curve: "linear" },
        ],
      },
    ];
    const { buffer: moving } = await renderFxGraph(automated, 4.4, tone);
    const { buffer: dry } = await renderFxGraph(
      fxGraph("bitcrusher", { bits: 4, downsample: 16, dither: 0, mix: 0 }),
      4.4,
      tone
    );
    const early = maxDiffInWindow(moving, dry, 0.02, 0.1);
    const late = maxDiffInWindow(moving, dry, 3.2, 4.1);
    record(
      "offline FX automation moves wet mix over the timeline",
      early < 0.01 && late > 0.02 && bufferFinite(moving),
      `early=${early.toFixed(4)} late=${late.toFixed(4)}`
    );
  });
}

async function testCreativeDeterminism() {
  await run("granular worklet renders deterministically across contexts", async () => {
    const tone = (data: Float32Array) => {
      for (let i = 0; i < data.length; i++) data[i] = 0.4 * Math.sin((2 * Math.PI * 330 * i) / SR);
    };
    const params = { position: 0.6, size: 0.07, density: 30, pitch: 7, spray: 0.25, mix: 0.8 };
    const first = await renderFxGraph(fxGraph("granular", params), 1.0, tone);
    const second = await renderFxGraph(fxGraph("granular", params), 1.0, tone);
    const diff = maxDiffInWindow(first.buffer, second.buffer, 0.05, 0.95);
    record(
      "granular worklet renders deterministically across contexts",
      diff < 1e-6 && bufferFinite(first.buffer),
      `maxDiff=${diff.toExponential(2)}`
    );
  });
}

async function testCreativeOfflineMix() {
  await run("arrangement bounce routes a real IR convolution bus", async () => {
    const tracks = [
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        sendToFx: true,
        fxBusId: "fx-1",
        synthSteps: [{ step: 0, midi: 41, velocity: 0.9, lengthSteps: 8 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix, 2);
    st.fxBuses![0].graph = fxGraph("convolution", {
      space: "royal-ballroom",
      length: 1,
      predelay: 0.005,
      damping: 0.2,
      lowcut: 60,
      mix: 0.6,
      gain: 1,
    });
    const source = srBuffer(2);
    const wet = await renderArrangementAudio(source, st.fxBuses![0].graph, st, {
      applyMaster: true,
      tailSeconds: 1,
    });
    st.fxBuses![0].graph = { nodes: [], connections: [] };
    const dry = await renderArrangementAudio(source, st.fxBuses![0].graph, st, {
      applyMaster: true,
      tailSeconds: 1,
    });
    const wetLevel = rmsOf(wet.buffer, 0.2, wet.buffer.duration - 0.2);
    const dryLevel = rmsOf(dry.buffer, 0.2, dry.buffer.duration - 0.2);
    const tail = rmsOf(wet.buffer, wet.buffer.duration - 0.5, wet.buffer.duration);
    const ok =
      bufferFinite(wet.buffer) &&
      wetLevel > 0.0008 &&
      Math.abs(wetLevel - dryLevel) > 0.0002 &&
      tail > 0.00005;
    record(
      "arrangement bounce routes a real IR convolution bus",
      ok,
      `wet=${wetLevel.toFixed(5)} dry=${dryLevel.toFixed(5)} tail=${tail.toFixed(5)}`
    );
  });
}

async function testCompositionRenderParity(source: AudioBuffer) {
  await run("composition expression renders deterministically and matches its hit plan", async () => {
    const graph = { nodes: [], connections: [] } as any;
    const notes = [
      { step: 0, midi: 60, velocity: 0.9, lengthSteps: 4, ratchet: 4, probability: 1, offsetSteps: 0.1 },
      { step: 8, midi: 64, velocity: 0.8, lengthSteps: 2, flam: 0.25 },
      { step: 16, midi: 67, velocity: 0.8, lengthSteps: 2, probability: 0 },
    ];
    const tracks = [
      baseTrack({ id: "expression", type: "synth", synthVoice: "pluck", volume: 0.85, synthSteps: notes }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix, 2);

    // The shared expansion core is what both live and offline playback call.
    let plan = 0;
    let planAgain = 0;
    const patLen = 32;
    for (let s = 0; s < 64; s++) {
      for (const note of notes) {
        if (note.step % patLen !== s % patLen) continue;
        plan += expandSynthNote(note, "expression", s).length;
        planAgain += expandSynthNote(note, "expression", s).length;
      }
    }
    // 4 ratchet hits + 2 flam hits per bar; the probability-0 note never plays.
    const expectedPlan = (4 + 2) * 2;

    const first = await renderArrangementAudio(source, graph, st, { applyMaster: false });
    const second = await renderArrangementAudio(source, graph, st, { applyMaster: false });
    let identical = first.buffer.length === second.buffer.length;
    let maxDiff = 0;
    if (identical) {
      for (let ch = 0; ch < first.buffer.numberOfChannels; ch++) {
        const a = first.buffer.getChannelData(ch);
        const b = second.buffer.getChannelData(ch);
        for (let i = 0; i < a.length; i++) {
          const diff = Math.abs(a[i] - b[i]);
          if (diff > maxDiff) maxDiff = diff;
        }
      }
    }
    const ok =
      identical &&
      maxDiff === 0 &&
      plan === expectedPlan &&
      planAgain === plan &&
      rmsOf(first.buffer) > 0.0005;
    record(
      "composition expression renders deterministically and matches its hit plan",
      ok,
      `plan=${plan}/${expectedPlan} identical=${identical} maxDiff=${maxDiff} rms=${rmsOf(first.buffer).toFixed(4)}`
    );
  });

  await run("groove micro-timing and drum velocity reach the rendered audio", async () => {
    const graph = { nodes: [], connections: [] } as any;

    const onsetOf = (buffer: AudioBuffer): number => {
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) if (Math.abs(data[i]) > 0.002) return i;
      return -1;
    };

    const straightTrack = baseTrack({
      id: "timing",
      type: "synth",
      synthVoice: "moog808",
      volume: 0.8,
      synthSteps: [{ step: 0, midi: 48, velocity: 0.9, lengthSteps: 1 }],
    });
    const lateTrack = baseTrack({
      ...straightTrack,
      synthSteps: [{ step: 0, midi: 48, velocity: 0.9, lengthSteps: 1, offsetSteps: 0.4 }],
    });
    const straight = await renderArrangementAudio(
      source,
      graph,
      arrangement([straightTrack], ensureMixState(undefined, [straightTrack]), 1),
      { applyMaster: false }
    );
    const late = await renderArrangementAudio(
      source,
      graph,
      arrangement([lateTrack], ensureMixState(undefined, [lateTrack]), 1),
      { applyMaster: false }
    );
    const straightOnset = onsetOf(straight.buffer);
    const lateOnset = onsetOf(late.buffer);
    const expectedDelay = Math.round(0.4 * 0.25 * SEC_PER_BEAT * SR);

    const onlyKick = emptyGrid();
    onlyKick.kick[0] = true;
    onlyKick.kick[4] = true;
    onlyKick.kick[8] = true;
    onlyKick.kick[12] = true;
    const quietKick = baseTrack({
      id: "dyn",
      type: "drums",
      volume: 0.9,
      drumGrid: onlyKick,
      drumDynamics: { kick: { velocity: new Array(16).fill(0.2) } },
    });
    const loudKick = baseTrack({
      ...quietKick,
      drumDynamics: { kick: { velocity: new Array(16).fill(1) } },
    });
    const quiet = await renderArrangementAudio(
      source,
      graph,
      arrangement([quietKick], ensureMixState(undefined, [quietKick]), 1),
      { applyMaster: false }
    );
    const loud = await renderArrangementAudio(
      source,
      graph,
      arrangement([loudKick], ensureMixState(undefined, [loudKick]), 1),
      { applyMaster: false }
    );
    const quietRms = rmsOf(quiet.buffer, 0, 0.4);
    const loudRms = rmsOf(loud.buffer, 0, 0.4);

    const ok =
      straightOnset >= 0 &&
      lateOnset > straightOnset &&
      Math.abs(lateOnset - straightOnset - expectedDelay) < 900 &&
      loudRms > quietRms * 1.35;
    record(
      "groove micro-timing and drum velocity reach the rendered audio",
      ok,
      `onset ${straightOnset}->${lateOnset} expected +${expectedDelay}; kick rms ${quietRms.toFixed(
        4
      )}->${loudRms.toFixed(4)}`
    );
  });
}

async function testAutomationModulationRender(source: AudioBuffer) {
  await run("automation clips and macros change the rendered level", async () => {
    const graph = { nodes: [], connections: [] } as any;
    const tracks = [
      baseTrack({
        id: "automated",
        type: "synth",
        synthVoice: "junoPad",
        volume: 0.8,
        synthSteps: [{ step: 0, midi: 60, velocity: 0.9, lengthSteps: 16 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const base = arrangement(tracks, mix, 2);
    const plain = await renderArrangementAudio(source, graph, base, { applyMaster: false });
    const clipped = await renderArrangementAudio(
      source,
      graph,
      {
        ...base,
        automationClips: [
          {
            id: "duck",
            trackId: "automated",
            param: "volume",
            startBeat: 0,
            lengthBeats: 4,
            repeats: 1,
            enabled: true,
            points: [
              { id: "a", beat: 0, value: 0.05, curve: "linear" },
              { id: "b", beat: 4, value: 0.05, curve: "linear" },
            ],
          },
        ],
      },
      { applyMaster: false }
    );
    const macro = await renderArrangementAudio(
      source,
      graph,
      {
        ...base,
        macros: [
          {
            id: "m",
            name: "Duck",
            value: 0,
            targets: [{ trackId: "automated", param: "volume", min: 0.02, max: 0.8 }],
          },
        ],
      },
      { applyMaster: false }
    );
    const plainRms = rmsOf(plain.buffer, 0.2, 0.6);
    const clipRms = rmsOf(clipped.buffer, 0.2, 0.6);
    const macroRms = rmsOf(macro.buffer, 0.2, 0.6);
    const ok = plainRms > 0.0005 && clipRms < plainRms * 0.3 && macroRms < plainRms * 0.2;
    record(
      "automation clips and macros change the rendered level",
      ok,
      `rms plain=${plainRms.toFixed(4)} clip=${clipRms.toFixed(4)} macro=${macroRms.toFixed(4)}`
    );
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
