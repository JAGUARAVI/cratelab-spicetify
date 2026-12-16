import test from "node:test";
import assert from "node:assert/strict";
import { bounceArrangementToWav } from "../../src/audio/DawTransport";
import { Slice, DawTrack } from "../../src/types";

/**
 * Minimal Web Audio mock: enough to execute the real offline bounce path
 * (master chain, per-track routing, sampler voice scheduling and WAV encode)
 * without a browser. It does not synthesise audio; it proves the graph is built,
 * nodes are connected, voices are scheduled and a valid WAV is produced.
 */
class FakeParam {
  value = 0;
  setValueAtTime(value: number) {
    this.value = value;
    return this;
  }
  linearRampToValueAtTime(value: number) {
    this.value = value;
    return this;
  }
  setTargetAtTime(value: number) {
    this.value = value;
    return this;
  }
  cancelScheduledValues() {
    return this;
  }
}

class FakeNode {
  type = "";
  gain = new FakeParam();
  frequency = new FakeParam();
  Q = new FakeParam();
  pan = new FakeParam();
  threshold = new FakeParam();
  knee = new FakeParam();
  ratio = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
  playbackRate = new FakeParam();
  buffer: any = null;
  loop = false;
  connections: any[] = [];
  started: number[] = [];
  stopped: number[] = [];
  constructor(public kind: string) {}
  connect(target: any) {
    this.connections.push(target);
    return target;
  }
  disconnect() {
    this.connections = [];
  }
  start(time: number) {
    this.started.push(time);
  }
  stop(time: number) {
    this.stopped.push(time);
  }
}

class FakeBuffer {
  duration: number;
  private data: Float32Array[];
  constructor(public numberOfChannels: number, public length: number, public sampleRate: number) {
    this.duration = length / sampleRate;
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(ch: number) {
    return this.data[ch];
  }
}

class FakeOfflineAudioContext {
  destination = new FakeNode("destination");
  currentTime = 0;
  sampleRate: number;
  length: number;
  created: FakeNode[] = [];
  rendered: FakeBuffer;
  constructor(public numberOfChannels: number, length: number, sampleRate: number) {
    this.length = length;
    this.sampleRate = sampleRate;
    this.rendered = new FakeBuffer(numberOfChannels, length, sampleRate);
    (globalThis as any).__lastFakeOffline = this;
  }
  private node(kind: string) {
    const n = new FakeNode(kind);
    this.created.push(n);
    return n;
  }
  createGain() {
    return this.node("gain");
  }
  createBiquadFilter() {
    return this.node("biquad");
  }
  createDynamicsCompressor() {
    return this.node("compressor");
  }
  createStereoPanner() {
    return this.node("panner");
  }
  createChannelSplitter() {
    return this.node("splitter");
  }
  createChannelMerger() {
    return this.node("merger");
  }
  createBufferSource() {
    return this.node("source");
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    return new FakeBuffer(channels, length, sampleRate);
  }
  async startRendering() {
    return this.rendered as any;
  }
}

function fakeSourceBuffer(seconds = 2): any {
  const sr = 48000;
  return new FakeBuffer(1, Math.floor(sr * seconds), sr);
}

function slice(): Slice {
  return {
    id: "s1",
    index: 0,
    ordinal: 1,
    name: "Chop",
    start: 0,
    end: 2,
    color: "#fff",
    pitchSemitones: 0,
    detuneCents: 0,
    reverse: false,
    gain: 1,
    pan: 0,
    attack: 0.004,
    decay: 0.1,
    sustain: 1,
    release: 0.06,
    triggerMode: "oneshot",
    chokeGroup: 0,
    keyBinding: "1",
  };
}

function samplerTrack(): DawTrack {
  return {
    id: "trk-sampler",
    name: "Chops",
    type: "sampler",
    color: "#fff",
    volume: 1,
    pan: 0,
    stereoWidth: 1,
    muted: false,
    solo: false,
    sendToFx: false,
    mutedBars: [],
    events: [
      { id: "e1", sliceIndex: 0, beatStart: 0, durationBeats: 0.5, chromaticOffset: 0, velocity: 1 },
      { id: "e2", sliceIndex: 0, beatStart: 2, durationBeats: 0.5, chromaticOffset: 0, velocity: 1 },
    ],
  };
}

const minimalGraph = {
  nodes: [
    { id: "in", type: "input" as const, label: "In", x: 0, y: 0, bypassed: false, params: {} },
    { id: "out", type: "output" as const, label: "Out", x: 100, y: 0, bypassed: false, params: {} },
  ],
  connections: [{ id: "c", fromNodeId: "in", fromPort: 0, toNodeId: "out", toPort: 0 }],
};

test("offline bounce builds the master chain, schedules sampler voices and returns a valid WAV", async () => {
  const original = (globalThis as any).OfflineAudioContext;
  const originalAudioContext = (globalThis as any).AudioContext;
  (globalThis as any).OfflineAudioContext = FakeOfflineAudioContext;
  // NodeGraphEngine.smooth() checks `instanceof AudioContext`; the offline mock
  // is intentionally not an AudioContext, so provide a separate global class.
  (globalThis as any).AudioContext = class RealTimeAudioContext {};
  try {
    const buffer = fakeSourceBuffer(2);
    const blob = await bounceArrangementToWav(buffer, minimalGraph, {
      bpm: 120,
      bars: 1,
      slices: [slice()],
      tracks: [samplerTrack()],
      swing: 0,
    });
    assert.equal(blob.type, "audio/wav");
    const ab = await blob.arrayBuffer();
    const view = new DataView(ab);
    const ascii = (o: number, n: number) =>
      String.fromCharCode(...Array.from({ length: n }, (_, i) => view.getUint8(o + i)));
    assert.equal(ascii(0, 4), "RIFF");
    assert.equal(ascii(8, 4), "WAVE");
    assert.equal(view.getUint16(22, true), 2); // stereo master
    assert.equal(view.getUint32(24, true), 48000);
    // 1 bar @120 = 2 s + 4 s FX tail.
    assert.equal(view.getUint32(40, true), 6 * 48000 * 2 * 2);
  } finally {
    (globalThis as any).OfflineAudioContext = original;
    (globalThis as any).AudioContext = originalAudioContext;
  }
});

test("offline bounce is a no-op-safe silence render for an empty arrangement", async () => {
  const original = (globalThis as any).OfflineAudioContext;
  const originalAudioContext = (globalThis as any).AudioContext;
  (globalThis as any).OfflineAudioContext = FakeOfflineAudioContext;
  (globalThis as any).AudioContext = class RealTimeAudioContext {};
  try {
    const blob = await bounceArrangementToWav(null, minimalGraph, {
      bpm: 96,
      bars: 2,
      slices: [],
      tracks: [
        {
          ...samplerTrack(),
          events: [],
        },
      ],
    });
    const ab = await blob.arrayBuffer();
    assert.ok(ab.byteLength > 44);
    // Silence must encode as zero PCM (not NaN/noise).
    const view = new DataView(ab);
    assert.equal(view.getInt16(44, true), 0);
  } finally {
    (globalThis as any).OfflineAudioContext = original;
    (globalThis as any).AudioContext = originalAudioContext;
  }
});


test("offline bounce plays per-track slice banks from each track's own sample", async () => {
  const original = (globalThis as any).OfflineAudioContext;
  const originalAudioContext = (globalThis as any).AudioContext;
  (globalThis as any).OfflineAudioContext = FakeOfflineAudioContext;
  (globalThis as any).AudioContext = class RealTimeAudioContext {};
  try {
    const bufA: any = fakeSourceBuffer(2);
    const bufB: any = fakeSourceBuffer(2);
    // Constant marker values so we can prove which sample each chop rendered.
    bufA.getChannelData(0).fill(0.25);
    bufB.getChannelData(0).fill(-0.75);
    const sliceA = { ...slice(), id: "sa", start: 0, end: 0.5 };
    const sliceB = { ...slice(), id: "sb", start: 1.0, end: 1.25 };
    const globalSlice = { ...slice(), id: "sg", start: 1.5, end: 2.0 };
    const makeTrack = (id: string, assetId: string, slices: Slice[]): DawTrack => ({
      ...samplerTrack(),
      id,
      assetId,
      slices,
      events: [
        { id: `${id}-e`, sliceIndex: 0, beatStart: 0, durationBeats: 0.25, chromaticOffset: 0, velocity: 1 },
      ],
    });
    await bounceArrangementToWav(
      null,
      minimalGraph,
      {
        bpm: 120,
        bars: 1,
        slices: [globalSlice],
        tracks: [makeTrack("t-a", "asset-a", [sliceA]), makeTrack("t-b", "asset-b", [sliceB])],
        swing: 0,
      },
      {
        resolveAssetBuffer: (id: string) => (id === "asset-a" ? bufA : id === "asset-b" ? bufB : null),
      }
    );
    const offline: any = (globalThis as any).__lastFakeOffline;
    const sourceNodes = offline.created.filter((n: any) => n.kind === "source" && n.buffer);
    assert.equal(sourceNodes.length, 2, "one sampler voice per track");
    const byMarker = new Map<number, any>();
    for (const node of sourceNodes) {
      const marker = node.buffer.getChannelData(0)[0];
      byMarker.set(Math.round(marker * 100), node.buffer);
    }
    assert.ok(byMarker.has(25), "track A rendered its own buffer (0.25)");
    assert.ok(byMarker.has(-75), "track B rendered its own buffer (-0.75)");
    assert.equal(byMarker.get(25).length, Math.floor(0.5 * 48000), "track A used its own slice bounds");
    assert.equal(byMarker.get(-75).length, Math.floor(0.25 * 48000), "track B used its own slice bounds");
  } finally {
    delete (globalThis as any).__lastFakeOffline;
    (globalThis as any).OfflineAudioContext = original;
    (globalThis as any).AudioContext = originalAudioContext;
  }
});
