import test from "node:test";
import assert from "node:assert/strict";
import { encodeWavPcm } from "../../src/audio/WavExporter";
import { dropReversedBuffer, getSliceBuffer } from "../../src/audio/bufferUtils";
import { AudioAssetRegistry } from "../../src/samples/assetRegistry";
import { createChannelChain, measureLoudness } from "../../src/audio/MixerEngine";
import { NodeGraphEngine } from "../../src/audio/NodeGraphEngine";
import { FxGraphState } from "../../src/types";

function fakeAudioBuffer(channels: Float32Array[], sampleRate = 48000): AudioBuffer {
  return {
    numberOfChannels: channels.length,
    sampleRate,
    length: channels[0]?.length ?? 0,
    duration: (channels[0]?.length ?? 0) / sampleRate,
    getChannelData: (ch: number) => channels[ch],
  } as unknown as AudioBuffer;
}

// Reference encoder matching the original per-sample DataView implementation.
function referenceWavPcm(buffer: AudioBuffer, bitDepth: 16 | 24): Uint8Array {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = bitDepth === 24 ? 3 : 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);
  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) channels.push(buffer.getChannelData(ch));
  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i]));
      if (bitDepth === 24) {
        const v = Math.round(sample < 0 ? sample * 0x800000 : sample * 0x7fffff);
        view.setUint8(offset, v & 0xff);
        view.setUint8(offset + 1, (v >> 8) & 0xff);
        view.setUint8(offset + 2, (v >> 16) & 0xff);
        offset += 3;
      } else {
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += 2;
      }
    }
  }
  return new Uint8Array(arrayBuffer);
}

test("optimized WAV encoder is byte-identical to the DataView reference", async () => {
  const values = new Float32Array([
    0, 0.5, -0.5, 1, -1, 1.5, -1.5, 0.00001, -0.00001, 0.999999, -0.999999,
    Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0,
  ]);
  const left = values;
  const right = values.map((v, i) => -v * (i % 2 === 0 ? 0.37 : 1));
  for (const [channels, sr] of [
    [[left], 48000],
    [[left, right], 44100],
    [[new Float32Array(0)], 8000],
  ] as Array<[Float32Array[], number]>) {
    const buffer = fakeAudioBuffer(channels, sr);
    for (const bits of [16, 24] as const) {
      const ours = new Uint8Array(await encodeWavPcm(buffer, bits).arrayBuffer());
      assert.deepEqual(Array.from(ours), Array.from(referenceWavPcm(buffer, bits)), `bits=${bits} sr=${sr}`);
    }
  }
});

test("slice buffer cache reuses prepared forward/reverse buffers and copies correctly", () => {
  const created: any[] = [];
  const ctx = {
    createBuffer(channels: number, length: number, sampleRate: number) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      const buf = {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: (ch: number) => data[ch],
      };
      created.push(buf);
      return buf;
    },
  } as unknown as BaseAudioContext;
  const source = fakeAudioBuffer([Float32Array.from({ length: 100 }, (_, i) => i)], 1000);
  const forward = getSliceBuffer(ctx, source, 10, 30, false);
  assert.equal(forward.length, 20);
  assert.equal(forward.getChannelData(0)[0], 10);
  assert.equal(forward.getChannelData(0)[19], 29);
  assert.equal(getSliceBuffer(ctx, source, 10, 30, false), forward);
  assert.equal(created.length, 1);

  const reverse = getSliceBuffer(ctx, source, 10, 30, true);
  assert.notEqual(reverse, forward);
  assert.equal(reverse.getChannelData(0)[0], 29);
  assert.equal(reverse.getChannelData(0)[19], 10);
  assert.equal(getSliceBuffer(ctx, source, 10, 30, true), reverse);
  assert.equal(created.length, 2);

  const other = getSliceBuffer(ctx, source, 30, 40, false);
  assert.notEqual(other, forward);
  assert.equal(other.getChannelData(0)[0], 30);
  dropReversedBuffer(source);
  assert.notEqual(getSliceBuffer(ctx, source, 10, 30, false), forward);
});

test("asset registry caches peaks per requested bucket width", () => {
  const data = Float32Array.from({ length: 1024 }, (_, i) => (i % 97) / 97);
  const buffer = fakeAudioBuffer([data], 48000);
  const registry = new AudioAssetRegistry();
  registry.registerBuffer({ assetId: "p", name: "Peaks" }, buffer);
  const p8 = registry.getPeaks("p", 8);
  const p16 = registry.getPeaks("p", 16);
  assert.equal(p8.length, 8);
  assert.equal(p16.length, 16);
  assert.equal(registry.getPeaks("p", 8), p8);
  assert.equal(registry.getPeaks("p", 16), p16);
  assert.ok(p8.every((v) => v >= 0 && v <= 1));
});

test("streaming loudness measurement matches the original block algorithm", () => {
  const sr = 48000;
  const frames = Math.round(2.3 * sr);
  const l = new Float32Array(frames);
  const r = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    l[i] = Math.sin((2 * Math.PI * 997 * i) / sr) * 0.1;
    r[i] = Math.sin((2 * Math.PI * 997 * i) / sr) * 0.08;
  }
  const buffer = fakeAudioBuffer([l, r], sr);
  const report = measureLoudness(buffer);
  assert.ok(Math.abs(report.integratedLufs - -20.6) < 1.2, `lufs ${report.integratedLufs}`);
  assert.ok(Math.abs(report.rmsDb - -23.87) < 0.3, `rms ${report.rmsDb}`);
  assert.ok(Number.isFinite(report.truePeakDb));
  assert.equal(report.clippedSamples, 0);

  const short = fakeAudioBuffer([new Float32Array(1200).fill(0.2)], sr);
  const shortReport = measureLoudness(short);
  assert.ok(Number.isFinite(shortReport.integratedLufs));
  assert.ok(shortReport.integratedLufs < 0);
});

class FakeParam {
  value = 0;
  writes: Array<{ method: string; value: number; time: number }> = [];
  constructor(label: string) {
    this.label = label;
  }
  label: string;
  setValueAtTime(value: number, time: number) {
    this.value = value;
    this.writes.push({ method: "setValueAtTime", value, time });
    return this;
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.value = value;
    this.writes.push({ method: "linearRamp", value, time });
    return this;
  }
  exponentialRampToValueAtTime(value: number, time: number) {
    this.value = value;
    this.writes.push({ method: "expRamp", value, time });
    return this;
  }
  setTargetAtTime(value: number, time: number) {
    this.value = value;
    this.writes.push({ method: "setTarget", value, time });
    return this;
  }
  cancelScheduledValues() {
    return this;
  }
}

class FakeNode {
  kind: string;
  gain = new FakeParam("gain");
  frequency = new FakeParam("frequency");
  Q = new FakeParam("Q");
  pan = new FakeParam("pan");
  threshold = new FakeParam("threshold");
  knee = new FakeParam("knee");
  ratio = new FakeParam("ratio");
  attack = new FakeParam("attack");
  release = new FakeParam("release");
  playbackRate = new FakeParam("playbackRate");
  delayTime = new FakeParam("delayTime");
  detune = new FakeParam("detune");
  type = "";
  buffer: any = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  fftSize = 2048;
  smoothingTimeConstant = 0;
  analysisValue = 0;
  oversample = "none";
  curve: any = null;
  edges = new Set<FakeNode>();
  started: number[] = [];
  constructor(kind: string) {
    this.kind = kind;
  }
  connect(target: FakeNode) {
    this.edges.add(target);
    return target;
  }
  disconnect(target?: FakeNode) {
    if (target) this.edges.delete(target);
    else this.edges.clear();
  }
  start(t = 0) {
    this.started.push(t);
  }
  stop() {}
  getFloatTimeDomainData(arr: Float32Array) {
    arr.fill(this.analysisValue);
  }
}

class FakeAudioContext {
  destination = new FakeNode("destination");
  currentTime = 0;
  sampleRate = 48000;
  created: FakeNode[] = [];
  create(kind: string) {
    const n = new FakeNode(kind);
    this.created.push(n);
    return n;
  }
  createGain() {
    return this.create("gain");
  }
  createBiquadFilter() {
    return this.create("biquad");
  }
  createDynamicsCompressor() {
    return this.create("compressor");
  }
  createStereoPanner() {
    return this.create("panner");
  }
  createAnalyser() {
    return this.create("analyser");
  }
  createWaveShaper() {
    return this.create("waveshaper");
  }
  createOscillator() {
    return this.create("oscillator");
  }
  createDelay() {
    return this.create("delay");
  }
  createBufferSource() {
    return this.create("bufferSource");
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: (ch: number) => data[ch],
    };
  }
}

test("channel chain skips compressor DSP when bypassed and reuses params on repeated updates", () => {
  const g = globalThis as any;
  const prev = g.AudioContext;
  g.AudioContext = FakeAudioContext;
  try {
    const ctx = new FakeAudioContext() as any;
    const strip = {
      trackId: "t",
      inputTrimDb: 0,
      outputTrimDb: 0,
      eq: { enabled: true, low: 0, mid: 0, high: 0, midFreq: 800 },
      comp: {
        enabled: false,
        threshold: -18,
        ratio: 3,
        attack: 0.01,
        release: 0.12,
        makeupDb: 0,
        mix: 1,
        sidechainTrackId: null,
        sidechainDepth: 0,
        sidechainRelease: 0.18,
      },
      sends: { reverb: 0, delay: 0 },
    };
    const chain = createChannelChain(ctx, strip, false, 1);
    // duck (index 4) and comp (index 5) must not be wired while bypassed.
    const duck = ctx.created[4] as FakeNode;
    const comp = ctx.created[5] as FakeNode;
    assert.equal(duck.edges.has(comp), false);
    const writesBefore = duck.gain.writes.length;
    chain.update(strip, 1);
    assert.equal(duck.gain.writes.length, writesBefore, "unchanged update must not reschedule AudioParams");

    const enabled = { ...strip, comp: { ...strip.comp, enabled: true, threshold: -12 } };
    chain.update(enabled, 1);
    assert.equal(duck.edges.has(comp), true);
    assert.equal(comp.edges.size > 0, true);
    chain.update(strip, 1);
    assert.equal(duck.edges.has(comp), false);
    chain.dispose();
  } finally {
    g.AudioContext = prev;
  }
});

test("NodeGraphEngine compile updates params in place when topology is unchanged", () => {
  const g = globalThis as any;
  const prev = g.AudioContext;
  g.AudioContext = FakeAudioContext;
  try {
    const ctx = new FakeAudioContext() as any;
    const engine = new NodeGraphEngine(ctx);
    const makeGraph = (gainValue: number): FxGraphState => ({
      nodes: [
        { id: "in", type: "input", label: "In", x: 0, y: 0, bypassed: false, params: {} },
        { id: "g", type: "gain", label: "Gain", x: 0, y: 0, bypassed: false, params: { gain: gainValue, pan: 0 } },
        { id: "out", type: "output", label: "Out", x: 0, y: 0, bypassed: false, params: { volume: 1, limiter: false } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "g", toPort: 0 },
        { id: "c2", fromNodeId: "g", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    });
    engine.compile(makeGraph(0.5), 120);
    const created = ctx.created.length;
    const nodes = engine.getNodeCount();
    assert.equal(nodes, 3);
    engine.compile(makeGraph(0.9), 120);
    assert.equal(ctx.created.length, created, "param-only edit must not rebuild native nodes");
    assert.equal(engine.getNodeCount(), nodes);
    engine.compile(makeGraph(0.9), 120);
    assert.equal(ctx.created.length, created);
    // Topology change (bypass) does rebuild cleanly.
    const bypassed = makeGraph(0.9);
    bypassed.nodes[1] = { ...bypassed.nodes[1], bypassed: true };
    engine.compile(bypassed, 120);
    assert.equal(ctx.created.length > created, true);
    assert.equal(engine.getNodeCount(), 3);
    engine.dispose();
    assert.equal(engine.getNodeCount(), 0);
  } finally {
    g.AudioContext = prev;
  }
});


function lofiGraph(): FxGraphState {
  const lofi = {
    id: "lofi",
    type: "lofi" as const,
    label: "SP-404 Vinyl",
    x: 0,
    y: 0,
    bypassed: false,
    params: { bits: 8, tone: 3100, crackle: 0.14, wow: 0.0032 },
  };
  return {
    nodes: [
      { id: "in", type: "input", label: "In", x: 0, y: 0, bypassed: false, params: {} },
      lofi,
      { id: "out", type: "output", label: "Out", x: 0, y: 0, bypassed: false, params: { volume: 1, limiter: false } },
    ],
    connections: [
      { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "lofi", toPort: 0 },
      { id: "c2", fromNodeId: "lofi", fromPort: 0, toNodeId: "out", toPort: 0 },
    ],
  };
}

function findLofiCrackleGate(ctx: FakeAudioContext): FakeNode {
  const noiseSrc = ctx.created.find((n) => n.kind === "bufferSource" && n.buffer);
  assert.ok(noiseSrc, "vinyl noise buffer source exists");
  const crackleGain = Array.from(noiseSrc!.edges)[0];
  assert.ok(crackleGain, "crackle gain connected to noise source");
  const gate = Array.from(crackleGain.edges)[0];
  assert.ok(gate, "activity gate connected after crackle gain");
  return gate;
}

test("lofi live crackle gate opens only while input signal is present", () => {
  const g = globalThis as any;
  const prevAudio = g.AudioContext;
  const prevWindow = g.window;
  const timers = new Map<number, () => void>();
  let nextId = 1;
  const runNextTimer = () => {
    const entries = Array.from(timers.entries());
    timers.clear();
    for (const [, fn] of entries) fn();
  };
  g.AudioContext = FakeAudioContext;
  g.window = {
    setTimeout: (fn: () => void) => {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id: number) => {
      timers.delete(id);
    },
  };
  try {
    const ctx = new FakeAudioContext();
    const engine = new NodeGraphEngine(ctx as any);
    engine.compile(lofiGraph(), 120);
    const gate = findLofiCrackleGate(ctx);
    // Live graphs start with the noise gate closed so paused playback is silent.
    assert.equal(gate.gain.value, 0);
    assert.equal(gate.gain.writes.length, 0);

    const analyser = ctx.created.find((n) => n.kind === "analyser");
    assert.ok(analyser, "live lofi node attaches an input activity analyser");
    assert.equal(timers.size, 1);

    analyser!.analysisValue = 0.5;
    runNextTimer();
    assert.equal(gate.gain.writes.at(-1)?.value, 1);

    // Silence: the gate closes after the short keep-open window.
    analyser!.analysisValue = 0;
    ctx.currentTime = 1;
    runNextTimer();
    assert.equal(gate.gain.writes.at(-1)?.value, 0);

    engine.dispose();
    assert.equal(timers.size, 0, "dispose clears the activity timer");
  } finally {
    g.AudioContext = prevAudio;
    g.window = prevWindow;
  }
});

test("lofi offline render gate stays open and creates no timers", () => {
  const g = globalThis as any;
  const prevAudio = g.AudioContext;
  class OfflineOnlyContext {}
  g.AudioContext = OfflineOnlyContext;
  try {
    const ctx = new FakeAudioContext();
    const engine = new NodeGraphEngine(ctx as any);
    engine.compile(lofiGraph(), 120);
    const gate = findLofiCrackleGate(ctx);
    assert.equal(gate.gain.value, 1);
    assert.equal(ctx.created.some((n) => n.kind === "analyser"), false);
    engine.dispose();
  } finally {
    g.AudioContext = prevAudio;
  }
});
