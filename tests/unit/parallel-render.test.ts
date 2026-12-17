import test from "node:test";
import assert from "node:assert/strict";
import {
  RenderCancelledError,
  SectionStitcher,
  beatToFrame,
  isParallelRenderSupported,
  isRenderCancelledError,
  normalizeConcurrency,
  planRenderRangeChunks,
  renderSectionsInParallel,
  renderSectionsStreaming,
  resolveRenderConcurrency,
  runBoundedTasks,
  stitchSectionBuffers,
} from "../../src/audio/ParallelRender";
import { renderArrangementAudio } from "../../src/audio/MixerEngine";
import { DawTrack, Slice } from "../../src/types";

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

async function waitFor(predicate: () => boolean, tries = 100): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if (predicate()) return;
    await flush();
  }
  throw new Error("Timed out waiting for predicate");
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fakeAudioBuffer(
  channels: Float32Array[],
  sampleRate = 1000
): AudioBuffer {
  const length = channels[0]?.length ?? 0;
  return {
    numberOfChannels: channels.length,
    sampleRate,
    length,
    duration: length / sampleRate,
    getChannelData: (channel: number) => channels[Math.min(channel, channels.length - 1)],
    copyFromChannel: () => undefined,
    copyToChannel: () => undefined,
  } as unknown as AudioBuffer;
}

function constantBuffer(
  value: number,
  frames: number,
  channels = 2,
  sampleRate = 1000
): AudioBuffer {
  const data = Array.from({ length: channels }, () => {
    const channel = new Float32Array(frames);
    channel.fill(value);
    return channel;
  });
  return fakeAudioBuffer(data, sampleRate);
}

function bufferFactory(channels: number, length: number, sampleRate: number): AudioBuffer {
  return fakeAudioBuffer(
    Array.from({ length: channels }, () => new Float32Array(length)),
    sampleRate
  );
}

/* -------------------------------------------------------------------------- */
/* Concurrency                                                                 */
/* -------------------------------------------------------------------------- */

test("resolveRenderConcurrency reserves a core, caps at 4 and halves during playback", () => {
  assert.equal(resolveRenderConcurrency({ hardwareConcurrency: 8 }), 4);
  assert.equal(resolveRenderConcurrency({ hardwareConcurrency: 2 }), 1);
  assert.equal(resolveRenderConcurrency({ hardwareConcurrency: 1 }), 1);
  assert.equal(resolveRenderConcurrency({ hardwareConcurrency: 16, max: 8 }), 8);
  assert.equal(resolveRenderConcurrency({ hardwareConcurrency: 8, max: 2 }), 2);
  assert.equal(resolveRenderConcurrency({ hardwareConcurrency: 8, playbackActive: true }), 2);
  assert.equal(resolveRenderConcurrency({ hardwareConcurrency: 2, playbackActive: true }), 1);
  assert.equal(resolveRenderConcurrency({ hardwareConcurrency: 8, requested: 10 }), 4);
  assert.equal(resolveRenderConcurrency({ hardwareConcurrency: 8, requested: 2 }), 2);
  assert.equal(
    resolveRenderConcurrency({ hardwareConcurrency: 8, playbackActive: true, requested: 4 }),
    2
  );
  // Invalid / missing hints fall back to the hardware lookup and stay >= 1.
  assert.ok(resolveRenderConcurrency({ hardwareConcurrency: Number.NaN }) >= 1);
  assert.equal(normalizeConcurrency(0, 3), 3);
  assert.equal(normalizeConcurrency(Number.NaN, 2), 2);
  assert.equal(normalizeConcurrency(99), 32);
});

test("isParallelRenderSupported follows the host OfflineAudioContext", () => {
  const original = (globalThis as unknown as { OfflineAudioContext?: unknown }).OfflineAudioContext;
  try {
    delete (globalThis as unknown as { OfflineAudioContext?: unknown }).OfflineAudioContext;
    assert.equal(isParallelRenderSupported(), false);
    (globalThis as unknown as { OfflineAudioContext?: unknown }).OfflineAudioContext =
      class FakeContext {};
    assert.equal(isParallelRenderSupported(), true);
  } finally {
    if (original === undefined) {
      delete (globalThis as unknown as { OfflineAudioContext?: unknown }).OfflineAudioContext;
    } else {
      (globalThis as unknown as { OfflineAudioContext?: unknown }).OfflineAudioContext = original;
    }
  }
});

/* -------------------------------------------------------------------------- */
/* Chunk planning                                                              */
/* -------------------------------------------------------------------------- */

test("planRenderRangeChunks covers the range exactly with bar-aligned chunks", () => {
  const whole = planRenderRangeChunks(
    { startBeat: 0, endBeat: 80 },
    { bpm: 120, beatsPerBar: 4, chunkBars: 8, maxSeconds: 120 }
  );
  assert.deepEqual(whole, [
    { startBeat: 0, endBeat: 32 },
    { startBeat: 32, endBeat: 64 },
    { startBeat: 64, endBeat: 80 },
  ]);

  const partial = planRenderRangeChunks(
    { startBeat: 5, endBeat: 70 },
    { bpm: 120, beatsPerBar: 4, chunkBars: 8, maxSeconds: 120 }
  );
  assert.deepEqual(partial, [
    { startBeat: 5, endBeat: 32 },
    { startBeat: 32, endBeat: 64 },
    { startBeat: 64, endBeat: 70 },
  ]);
});

test("planRenderRangeChunks shrinks chunks to honour the seconds budget", () => {
  // 10 s @ 120 BPM = 20 beats = 5 bars, so eight-bar chunks must shrink.
  const chunks = planRenderRangeChunks(
    { startBeat: 0, endBeat: 50 },
    { bpm: 120, beatsPerBar: 4, chunkBars: 8, maxSeconds: 10 }
  );
  assert.deepEqual(chunks, [
    { startBeat: 0, endBeat: 20 },
    { startBeat: 20, endBeat: 40 },
    { startBeat: 40, endBeat: 50 },
  ]);

  let previousEnd = -Infinity;
  for (const chunk of chunks) {
    assert.ok(chunk.endBeat > chunk.startBeat);
    assert.equal(chunk.startBeat, previousEnd === -Infinity ? 0 : previousEnd);
    previousEnd = chunk.endBeat;
  }
});

test("planRenderRangeChunks keeps boundaries out of clips to avoid doubled tails", () => {
  const chunks = planRenderRangeChunks(
    { startBeat: 0, endBeat: 80 },
    {
      bpm: 120,
      beatsPerBar: 4,
      chunkBars: 8,
      maxSeconds: 120,
      avoidCrossing: [{ startBeat: 20, endBeat: 40 }],
    }
  );
  assert.deepEqual(chunks, [
    { startBeat: 0, endBeat: 20 },
    { startBeat: 20, endBeat: 64 },
    { startBeat: 64, endBeat: 80 },
  ]);
  for (const chunk of chunks) {
    for (const boundary of [chunk.startBeat, chunk.endBeat]) {
      const insideClip = boundary > 20 + 1e-6 && boundary < 40 - 1e-6;
      assert.equal(insideClip, false, `boundary inside clip at ${JSON.stringify(chunk)}`);
    }
  }

  // A clip that began before the render range is moved past its end instead.
  assert.deepEqual(
    planRenderRangeChunks(
      { startBeat: 8, endBeat: 80 },
      {
        bpm: 120,
        beatsPerBar: 4,
        chunkBars: 8,
        maxSeconds: 120,
        avoidCrossing: [{ startBeat: 0, endBeat: 40 }],
      }
    ),
    [
      { startBeat: 8, endBeat: 40 },
      { startBeat: 40, endBeat: 64 },
      { startBeat: 64, endBeat: 80 },
    ]
  );

  // A clip that ends exactly on a grid boundary needs no adjustment.
  assert.deepEqual(
    planRenderRangeChunks(
      { startBeat: 0, endBeat: 80 },
      {
        bpm: 120,
        beatsPerBar: 4,
        chunkBars: 8,
        maxSeconds: 120,
        avoidCrossing: [{ startBeat: 20, endBeat: 32 }],
      }
    ),
    [
      { startBeat: 0, endBeat: 32 },
      { startBeat: 32, endBeat: 64 },
      { startBeat: 64, endBeat: 80 },
    ]
  );
});

test("planRenderRangeChunks handles empty and pathological input", () => {
  assert.deepEqual(planRenderRangeChunks({ startBeat: 4, endBeat: 4 }), []);
  assert.deepEqual(planRenderRangeChunks({ startBeat: 8, endBeat: 2 }), []);
  assert.deepEqual(planRenderRangeChunks({ startBeat: -4, endBeat: 4 }), [
    { startBeat: 0, endBeat: 4 },
  ]);
});

/* -------------------------------------------------------------------------- */
/* Bounded task pool                                                           */
/* -------------------------------------------------------------------------- */

test("runBoundedTasks observes the concurrency limit and keeps input order", async () => {
  const items = Array.from({ length: 9 }, (_, index) => index);
  const gates = items.map(() => deferred<void>());
  let active = 0;
  let maxActive = 0;
  let started = 0;
  const progress: number[] = [];

  const run = runBoundedTasks(
    items,
    async (item) => {
      started++;
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        await gates[item].promise;
        return item * 10;
      } finally {
        active--;
      }
    },
    { concurrency: 3, onProgress: (completed) => progress.push(completed) }
  );

  await waitFor(() => started === 3);
  for (let index = 0; index < items.length; index++) {
    await waitFor(() => started > index || index === items.length - 1);
    gates[index].resolve();
    await flush();
  }

  const results = await run;
  assert.deepEqual(results, items.map((item) => item * 10));
  assert.equal(maxActive, 3);
  assert.equal(progress.length, items.length);
  assert.deepEqual(progress, items.map((_, index) => index + 1));
});

test("runBoundedTasks returns completion-independent ordering", async () => {
  const items = [0, 1, 2, 3, 4];
  const gates = items.map(() => deferred<void>());
  const run = runBoundedTasks(
    items,
    async (item) => {
      await gates[item].promise;
      return `item-${item}`;
    },
    { concurrency: 5 }
  );
  // Complete in exactly reverse order.
  for (let index = items.length - 1; index >= 0; index--) gates[index].resolve();
  assert.deepEqual(await run, ["item-0", "item-1", "item-2", "item-3", "item-4"]);
});

test("runBoundedTasks stops scheduling new work after the first failure", async () => {
  const gate = deferred<void>();
  let started = 0;
  const run = runBoundedTasks(
    [0, 1, 2, 3, 4],
    async (item) => {
      started++;
      if (item === 1) throw new Error("boom");
      await gate.promise;
      return item;
    },
    { concurrency: 2 }
  );
  await flush();
  assert.equal(started, 2, "no third task after the second failed");
  gate.resolve();
  await assert.rejects(run, /boom/);
});

test("runBoundedTasks drains in-flight work and rejects on abort", async () => {
  const controller = new AbortController();
  const gates = [deferred<void>(), deferred<void>()];
  let started = 0;
  let finished = 0;
  const run = runBoundedTasks(
    [0, 1, 2, 3],
    async (item) => {
      started++;
      await gates[item].promise;
      finished++;
      return item;
    },
    { concurrency: 2, signal: controller.signal }
  );
  await waitFor(() => started === 2);
  controller.abort();
  gates[0].resolve();
  gates[1].resolve();
  await assert.rejects(run, (error) => isRenderCancelledError(error));
  assert.equal(started, 2);
  assert.equal(finished, 2, "in-flight tasks were allowed to settle");
});

test("runBoundedTasks rejects immediately when already aborted", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    runBoundedTasks([1, 2], async (item) => item, { signal: controller.signal }),
    (error) => error instanceof RenderCancelledError
  );
});

/* -------------------------------------------------------------------------- */
/* Section scheduling and fallback                                             */
/* -------------------------------------------------------------------------- */

test("renderSectionsInParallel preserves section order regardless of completion", async () => {
  const sections = [0, 1, 2, 3].map((index) => ({
    startBeat: index * 4,
    endBeat: index * 4 + 4,
  }));
  const gates = sections.map(() => deferred<void>());
  const run = renderSectionsInParallel(
    sections,
    async (section, context) => {
      await gates[context.index].promise;
      return section.startBeat;
    },
    { concurrency: 4 }
  );
  for (let index = sections.length - 1; index >= 0; index--) gates[index].resolve();
  assert.deepEqual(await run, [0, 4, 8, 12]);
});

test("renderSectionsInParallel falls back to sequential for unfinished chunks", async () => {
  const sections = [0, 1, 2, 3, 4].map((index) => ({
    startBeat: index * 4,
    endBeat: index * 4 + 4,
  }));
  let active = 0;
  let maxActive = 0;
  let fallbacks = 0;
  const finishes: number[] = [];

  const results = await renderSectionsInParallel(
    sections,
    async (section) => {
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        if (active > 1) throw new Error("offline context allocation failed");
        await flush();
        finishes.push(section.startBeat);
        return section.startBeat;
      } finally {
        active--;
      }
    },
    {
      concurrency: 2,
      onFallback: () => {
        fallbacks++;
      },
    }
  );

  assert.deepEqual(results, [0, 4, 8, 12, 16]);
  assert.equal(fallbacks, 1, "fallback is reported once");
  assert.equal(maxActive, 2, "parallel attempt used the requested limit");
  // The retry path is strictly sequential: the first chunk finished once and
  // every remaining chunk was rendered afterwards.
  assert.deepEqual(finishes, [0, 4, 8, 12, 16]);
});

test("renderSectionsInParallel surfaces errors when fallback is disabled", async () => {
  await assert.rejects(
    renderSectionsInParallel(
      [{ startBeat: 0, endBeat: 4 }],
      async () => {
        throw new Error("hard failure");
      },
      { concurrency: 1, allowSequentialFallback: false }
    ),
    /hard failure/
  );
});

test("renderSectionsInParallel aborts between chunks", async () => {
  const controller = new AbortController();
  const sections = [0, 1, 2, 3].map((index) => ({
    startBeat: index * 4,
    endBeat: index * 4 + 4,
  }));
  const gate = deferred<void>();
  const run = renderSectionsInParallel(
    sections,
    async (section, context) => {
      if (context.index === 0) await gate.promise;
      return section.startBeat;
    },
    { concurrency: 2, signal: controller.signal }
  );
  await flush();
  controller.abort();
  gate.resolve();
  await assert.rejects(run, (error) => isRenderCancelledError(error));
});

test("renderSectionsStreaming hands chunks over without retaining them", async () => {
  const sections = [
    { startBeat: 0, endBeat: 4 },
    { startBeat: 4, endBeat: 8 },
  ];
  const seen: number[] = [];
  const result = await renderSectionsStreaming(
    sections,
    async (section) => ({ marker: section.startBeat }),
    (value, section) => {
      seen.push(value.marker);
      assert.equal(value.marker, section.startBeat);
    },
    { concurrency: 2 }
  );
  assert.equal(result.completed, 2);
  assert.deepEqual(seen.sort((a, b) => a - b), [0, 4]);
});

/* -------------------------------------------------------------------------- */
/* Stitching                                                                   */
/* -------------------------------------------------------------------------- */

test("beatToFrame rounds once from the beat grid", () => {
  assert.equal(beatToFrame(4, 120, 1000), 2000);
  assert.equal(beatToFrame(8, 120, 1000, 4), 2000);
  assert.equal(beatToFrame(4, 94, 48000), Math.round((4 * 60 * 48000) / 94));
  assert.equal(beatToFrame(-1, 120, 1000), 0);
});

test("SectionStitcher copies bodies and adds overlapping tails deterministically", () => {
  const sampleRate = 1000;
  const bpm = 120;
  const totalBeats = 8;
  const tailSeconds = 0.5;
  const first = constantBuffer(1, 2500, 2, sampleRate); // 2000 body + 500 tail
  const second = constantBuffer(10, 2500, 2, sampleRate);

  const build = (reverse: boolean) => {
    const stitcher = new SectionStitcher({
      totalBeats,
      bpm,
      sampleRate,
      tailSeconds,
      createBuffer: bufferFactory,
    });
    const parts = [
      { startBeat: 0, endBeat: 4, buffer: first },
      { startBeat: 4, endBeat: 8, buffer: second },
    ];
    for (const part of reverse ? [...parts].reverse() : parts) {
      stitcher.add(part, part.buffer);
    }
    return stitcher.finish();
  };

  const forward = build(false);
  const backward = build(true);
  assert.equal(forward.length, 4500);
  assert.equal(forward.sampleRate, sampleRate);

  // Main bodies are copied, tails are summed in beat order.
  for (let ch = 0; ch < 2; ch++) {
    const f = forward.getChannelData(ch);
    const b = backward.getChannelData(ch);
    assert.equal(f[0], 1);
    assert.equal(f[1999], 1);
    assert.equal(f[2000], 11, "second chunk body starts under the first chunk tail");
    assert.equal(f[2499], 11);
    assert.equal(f[2500], 10);
    assert.equal(f[3999], 10);
    assert.equal(f[4000], 10, "only the second chunk tail remains");
    assert.equal(f[4499], 10);
    assert.deepEqual(Array.from(f), Array.from(b), "completion order must not matter");
  }
});

test("stitchSectionBuffers sorts unordered input and keeps exact frame offsets", () => {
  const sampleRate = 48000;
  const bpm = 94;
  const sections = [
    { startBeat: 4, endBeat: 8, buffer: constantBuffer(2, beatToFrame(4, bpm, sampleRate), 2, sampleRate) },
    { startBeat: 0, endBeat: 4, buffer: constantBuffer(1, beatToFrame(4, bpm, sampleRate), 2, sampleRate) },
  ];
  const out = stitchSectionBuffers(sections, {
    totalBeats: 8,
    bpm,
    sampleRate,
    tailSeconds: 0,
    createBuffer: bufferFactory,
  });
  const boundary = beatToFrame(4, bpm, sampleRate);
  assert.equal(out.length, boundary * 2);
  assert.equal(out.getChannelData(0)[0], 1);
  assert.equal(out.getChannelData(0)[boundary - 1], 1);
  assert.equal(out.getChannelData(0)[boundary], 2);
  assert.equal(out.getChannelData(0)[out.length - 1], 2);
});

test("SectionStitcher rejects mismatched sample rates", () => {
  const stitcher = new SectionStitcher({
    totalBeats: 4,
    bpm: 120,
    sampleRate: 1000,
    createBuffer: bufferFactory,
  });
  assert.throws(
    () => stitcher.add({ startBeat: 0, endBeat: 4 }, constantBuffer(1, 2000, 2, 2000)),
    /Cannot stitch/
  );
});

/* -------------------------------------------------------------------------- */
/* MixerEngine integration (fake OfflineAudioContext)                          */
/* -------------------------------------------------------------------------- */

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
  buffer: FakeBuffer | null = null;
  loop = false;
  curve: Float32Array | null = null;
  oversample = "none";
  connections: unknown[] = [];
  started: number[] = [];
  stopped: number[] = [];
  constructor(public kind: string) {}
  connect(target: unknown) {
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
  getChannelData(channel: number) {
    return this.data[channel];
  }
  copyToChannel(source: Float32Array, channel: number) {
    this.data[channel].set(source);
  }
  copyFromChannel(destination: Float32Array, channel: number) {
    destination.set(this.data[channel].subarray(0, destination.length));
  }
}

class FakeOfflineAudioContext {
  destination = new FakeNode("destination");
  currentTime = 0;
  sampleRate: number;
  length: number;
  created: FakeNode[] = [];
  rendered: FakeBuffer;
  static instances: FakeOfflineAudioContext[] = [];
  constructor(public numberOfChannels: number, length: number, sampleRate: number) {
    this.length = length;
    this.sampleRate = sampleRate;
    this.rendered = new FakeBuffer(numberOfChannels, length, sampleRate);
    FakeOfflineAudioContext.instances.push(this);
  }
  private node(kind: string) {
    const node = new FakeNode(kind);
    this.created.push(node);
    return node;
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
  createWaveShaper() {
    return this.node("waveshaper");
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
  createAnalyser() {
    return this.node("analyser");
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    return new FakeBuffer(channels, length, sampleRate);
  }
  async startRendering() {
    return this.rendered as unknown as AudioBuffer;
  }
}

function fakeSourceBuffer(seconds = 2): FakeBuffer {
  return new FakeBuffer(1, Math.floor(48000 * seconds), 48000);
}

function samplerSlice(): Slice {
  return {
    id: "s1",
    index: 0,
    ordinal: 1,
    name: "Chop",
    start: 0,
    end: 1.5,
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
      { id: "e2", sliceIndex: 0, beatStart: 4, durationBeats: 0.5, chromaticOffset: 0, velocity: 1 },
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

test("renderArrangementAudio parallel path uses several contexts and matches sequential length", async () => {
  const originalOffline = (globalThis as unknown as { OfflineAudioContext?: unknown })
    .OfflineAudioContext;
  const originalAudio = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
  (globalThis as unknown as { OfflineAudioContext?: unknown }).OfflineAudioContext =
    FakeOfflineAudioContext;
  (globalThis as unknown as { AudioContext?: unknown }).AudioContext = class RealTimeAudioContext {};

  try {
    const state = {
      bpm: 120,
      bars: 2,
      slices: [samplerSlice()],
      tracks: [samplerTrack()],
      swing: 0,
    } as any;
    const buffer = fakeSourceBuffer(2);

    FakeOfflineAudioContext.instances = [];
    const sequential = await renderArrangementAudio(buffer as unknown as AudioBuffer, minimalGraph as any, state, {
      applyMaster: true,
      tailSeconds: 0.5,
      parallel: false,
    });
    const sequentialContexts = FakeOfflineAudioContext.instances.length;
    assert.equal(sequentialContexts, 1);

    FakeOfflineAudioContext.instances = [];
    const parallel = await renderArrangementAudio(buffer as unknown as AudioBuffer, minimalGraph as any, state, {
      applyMaster: true,
      tailSeconds: 0.5,
      parallel: true,
      concurrency: 2,
      parallelMinSeconds: 0,
      parallelMaxSeconds: 60,
      parallelChunkSeconds: 1,
    });
    const parallelContexts = FakeOfflineAudioContext.instances.length;

    // Two chunk contexts + one scratch allocation context + one master pass.
    assert.ok(parallelContexts >= 4, `expected parallel contexts, got ${parallelContexts}`);
    assert.equal(parallel.buffer.length, sequential.buffer.length);
    assert.equal(parallel.buffer.sampleRate, sequential.buffer.sampleRate);
    assert.equal(parallel.startBeat, sequential.startBeat);
    assert.equal(parallel.endBeat, sequential.endBeat);
  } finally {
    (globalThis as unknown as { OfflineAudioContext?: unknown }).OfflineAudioContext =
      originalOffline;
    (globalThis as unknown as { AudioContext?: unknown }).AudioContext = originalAudio;
  }
});

test("renderArrangementAudio does not parallelise pre-master cache chunks", async () => {
  const originalOffline = (globalThis as unknown as { OfflineAudioContext?: unknown })
    .OfflineAudioContext;
  const originalAudio = (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
  (globalThis as unknown as { OfflineAudioContext?: unknown }).OfflineAudioContext =
    FakeOfflineAudioContext;
  (globalThis as unknown as { AudioContext?: unknown }).AudioContext = class RealTimeAudioContext {};
  try {
    const state = {
      bpm: 120,
      bars: 2,
      slices: [samplerSlice()],
      tracks: [samplerTrack()],
      swing: 0,
    } as any;
    FakeOfflineAudioContext.instances = [];
    await renderArrangementAudio(fakeSourceBuffer(2) as unknown as AudioBuffer, minimalGraph as any, state, {
      applyMaster: false,
      bypassOutputHighpass: true,
      tailSeconds: 0.5,
      parallel: true,
      concurrency: 2,
      parallelMinSeconds: 0,
      parallelMaxSeconds: 60,
      parallelChunkSeconds: 1,
    });
    assert.equal(FakeOfflineAudioContext.instances.length, 1);
  } finally {
    (globalThis as unknown as { OfflineAudioContext?: unknown }).OfflineAudioContext =
      originalOffline;
    (globalThis as unknown as { AudioContext?: unknown }).AudioContext = originalAudio;
  }
});
