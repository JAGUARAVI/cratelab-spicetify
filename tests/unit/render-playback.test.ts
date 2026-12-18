/**
 * Transport + cache-boundary tests for the performance render system.
 *
 * Covers cached performance playback scheduling (seek/loop/segment offsets),
 * pre-master/pre-routing fingerprint contracts and stale track-freeze
 * detection/invalidation. Real OfflineAudioContext rendering lives in
 * tests/render-harness.ts; this file runs in plain Node against the transport
 * with a stubbed AudioEngine.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { audioEngine } from "../../src/audio/AudioEngine";
import {
  ArrangementState,
  CachedPlaybackDescriptor,
  createDefaultDawTracks,
  DawTransport,
} from "../../src/audio/DawTransport";
import { ensureMixState } from "../../src/audio/MixerEngine";
import { createMixGroup, createMixVca } from "../../src/audio/routing";
import { RenderCache } from "../../src/audio/RenderCache";
import {
  performanceRenderFingerprint,
  performanceSectionFingerprint,
  staleTrackFreezeIds,
  trackFreezeFingerprint,
  type RenderFingerprintState,
} from "../../src/audio/renderFingerprints";
import type { DawTrack, TimeSignature } from "../../src/types";

const FOUR_FOUR: TimeSignature = { numerator: 4, denominator: 4 };

function fakeBuffer(duration = 4, sampleRate = 48000, channels = 2): AudioBuffer {
  return {
    duration,
    sampleRate,
    numberOfChannels: channels,
    length: Math.round(duration * sampleRate),
    getChannelData: () => new Float32Array(0),
    copyFromChannel: () => undefined,
    copyToChannel: () => undefined,
  } as unknown as AudioBuffer;
}

function baseState(overrides: Partial<ArrangementState> = {}): ArrangementState {
  const tracks = overrides.tracks ?? [];
  return {
    bpm: 120,
    bars: 4,
    slices: [],
    tracks,
    playbackSpeed: 1,
    loopRegion: { enabled: false, startBeat: 0, endBeat: 16 },
    swing: 0,
    metronome: false,
    fxBuses: [],
    controllers: [],
    automation: [],
    timeSignature: FOUR_FOUR,
    countInBars: 0,
    mix: ensureMixState(undefined, tracks),
    ...overrides,
  };
}

function baseFingerprintState(
  tracks: DawTrack[] = createDefaultDawTracks()
): RenderFingerprintState {
  const mix = ensureMixState(undefined, tracks);
  return {
    bpm: 120,
    bars: 4,
    timeSignature: FOUR_FOUR,
    swing: 0,
    playbackSpeed: 1,
    slices: [],
    tracks,
    fxBuses: [
      {
        id: "fx-1",
        name: "Main",
        color: "#fff",
        volume: 1,
        muted: false,
        graph: { nodes: [], connections: [] },
      },
    ],
    fxGraph: { nodes: [], connections: [] },
    mix,
    controllers: [],
    automation: [],
    drumKit: "trap-808",
  };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function withPatchedTransportEnv() {
  const engine = audioEngine as any;
  const keys = [
    "ensureContext",
    "getContext",
    "getMasterOutput",
    "triggerSampleClip",
    "stopVoicesByPrefix",
  ] as const;
  const originals = new Map<string, unknown>();
  for (const key of keys) {
    originals.set(key, engine[key]);
  }
  const calls: Array<{
    play: any;
    options: { buffer: AudioBuffer; dest?: AudioNode; when?: number; voiceKey?: string };
  }> = [];
  const stops: Array<{ prefix: string; fade: number }> = [];
  const ctx = { currentTime: 0 } as unknown as AudioContext;
  const dest = { id: "master-dest" } as unknown as AudioNode;

  engine.ensureContext = () => ctx;
  engine.getContext = () => ctx;
  engine.getMasterOutput = () => dest;
  engine.triggerSampleClip = (play: any, options: any) => {
    calls.push({ play, options });
    return options?.voiceKey || "voice";
  };
  engine.stopVoicesByPrefix = (prefix: string, fade: number) => {
    stops.push({ prefix, fade });
  };

  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const previousWindow = (globalThis as any).window;
  const fakeWindow = {
    ...(previousWindow && typeof previousWindow === "object" ? previousWindow : {}),
    setInterval: () => 7,
    clearInterval: () => {},
    setTimeout: (fn: any, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: any) => clearTimeout(id),
  };
  (globalThis as any).window = fakeWindow;

  return {
    calls,
    stops,
    ctx,
    dest,
    restore() {
      for (const key of keys) engine[key] = originals.get(key);
      if (hadWindow) (globalThis as any).window = previousWindow;
      else delete (globalThis as any).window;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Cached performance playback                                                 */
/* -------------------------------------------------------------------------- */

test("DawTransport schedules cached performance segments with beat-accurate timing", () => {
  const env = withPatchedTransportEnv();
  try {
    const state = baseState({ bars: 4 });
    const transport = new DawTransport(() => state);
    const descriptor: CachedPlaybackDescriptor = {
      fingerprint: "fp-perf",
      bpm: 120,
      sampleRate: 48000,
      segments: [
        { id: "chunk-b", buffer: fakeBuffer(4), startBeat: 8, endBeat: 16 },
        { id: "chunk-a", buffer: fakeBuffer(4), startBeat: 0, endBeat: 8 },
      ],
    };

    transport.setPerformancePlayback(descriptor);
    assert.equal(transport.getPerformancePlayback(), descriptor);
    transport.start(0);

    // Sorted by start beat even though the descriptor arrived out of order.
    assert.equal(env.calls.length, 2);
    const [first, second] = env.calls;
    assert.equal(first.options.voiceKey, "cache:fp-perf:chunk-a");
    assert.equal(first.options.dest, env.dest);
    assert.equal(first.options.when, 0.02);
    assert.equal(first.play.readOffsetSec, 0);
    assert.equal(first.play.durationSec, 4);
    assert.equal(second.options.voiceKey, "cache:fp-perf:chunk-b");
    assert.equal(second.options.dest, env.dest);
    assert.ok(Math.abs((second.options.when ?? 0) - (0.02 + 8 * 0.5)) < 1e-9);
    assert.equal(second.play.durationSec, 4);

    // Seeking mid-chunk trims the read offset and playback span to the section.
    env.calls.length = 0;
    env.stops.length = 0;
    transport.seekToBeat(10);
    // 120 BPM => 0.5 s/beat; seek re-anchors at currentTime + 0.015.
    assert.equal(env.calls.length, 1);
    assert.equal(env.calls[0].options.voiceKey, "cache:fp-perf:chunk-b");
    assert.ok(Math.abs(env.calls[0].play.readOffsetSec - 1) < 1e-9);
    assert.ok(Math.abs(env.calls[0].play.durationSec - 3) < 1e-9);
    assert.ok(Math.abs((env.calls[0].options.when ?? 0) - 0.015) < 1e-9);
    assert.ok(env.stops.some((stop) => stop.prefix === "cache:"));

    // Loop mode cuts the segment at the loop brace.
    const loopState = baseState({
      bars: 4,
      loopRegion: { enabled: true, startBeat: 8, endBeat: 12 },
    });
    const loopTransport = new DawTransport(() => loopState);
    loopTransport.setPerformancePlayback(descriptor);
    env.calls.length = 0;
    loopTransport.start(8);
    assert.equal(env.calls.length, 1);
    assert.equal(env.calls[0].options.voiceKey, "cache:fp-perf:chunk-b");
    assert.ok(Math.abs(env.calls[0].play.durationSec - 2) < 1e-9);
    assert.equal(env.calls[0].play.readOffsetSec, 0);

    env.calls.length = 0;
    loopTransport.seekToBeat(10);
    assert.equal(env.calls.length, 1);
    assert.ok(Math.abs(env.calls[0].play.readOffsetSec - 1) < 1e-9);
    assert.ok(Math.abs(env.calls[0].play.durationSec - 1) < 1e-9);

    loopTransport.pause();
    transport.pause();
  } finally {
    env.restore();
  }
});

test("DawTransport switches back to live when cached playback is cleared", () => {
  const env = withPatchedTransportEnv();
  try {
    const state = baseState();
    const transport = new DawTransport(() => state);
    transport.setPerformancePlayback({
      fingerprint: "fp-clear",
      bpm: 120,
      sampleRate: 48000,
      segments: [{ id: "s1", buffer: fakeBuffer(4), startBeat: 0, endBeat: 8 }],
    });
    transport.start(0);
    assert.equal(env.calls.length, 1);

    env.calls.length = 0;
    env.stops.length = 0;
    transport.setPerformancePlayback(null);
    assert.equal(transport.getPerformancePlayback(), null);
    assert.ok(env.stops.some((stop) => stop.prefix === "cache:"));
    assert.equal(env.calls.length, 0);

    // Starting again with no cached descriptor must not trigger cache voices.
    transport.seekToBeat(0);
    assert.equal(env.calls.length, 0);
    transport.pause();
  } finally {
    env.restore();
  }
});

/* -------------------------------------------------------------------------- */
/* Fingerprint contracts                                                       */
/* -------------------------------------------------------------------------- */

test("section fingerprints invalidate only the chunks touched by a change", () => {
  const state = baseFingerprintState();
  state.bars = 8;
  const sampler = state.tracks.find((track) => track.type === "sampler")!;
  sampler.events = [
    { id: "hit-a", sliceIndex: 0, beatStart: 2, durationBeats: 1, chromaticOffset: 0, velocity: 1 },
    { id: "hit-b", sliceIndex: 0, beatStart: 20, durationBeats: 1, chromaticOffset: 0, velocity: 1 },
  ];
  const sectionA = { startBeat: 0, endBeat: 16 };
  const sectionB = { startBeat: 16, endBeat: 32 };
  const aBefore = performanceSectionFingerprint(state, sectionA);
  const bBefore = performanceSectionFingerprint(state, sectionB);

  const edited = clone(state);
  const editedSampler = edited.tracks.find((track) => track.type === "sampler")!;
  editedSampler.events = editedSampler.events!.map((event) =>
    event.id === "hit-b" ? { ...event, velocity: 0.45 } : event
  );
  const aAfter = performanceSectionFingerprint(edited, sectionA);
  const bAfter = performanceSectionFingerprint(edited, sectionB);
  assert.equal(aAfter, aBefore, "the preceding section is untouched");
  assert.notEqual(bAfter, bBefore, "the edited section is invalidated");

  const fxChanged = clone(state);
  fxChanged.fxGraph = {
    ...fxChanged.fxGraph,
    nodes: [
      ...fxChanged.fxGraph.nodes,
      { id: "test-eq", type: "eq3", label: "New EQ", x: 10, y: 10, bypassed: false, params: {} },
    ],
  };
  assert.notEqual(performanceSectionFingerprint(fxChanged, sectionA), aBefore);
  assert.notEqual(performanceSectionFingerprint(fxChanged, sectionB), bBefore);

  const routed = clone(state);
  routed.mix.routing = {
    groups: [createMixGroup("Bus", "g-section")],
    vcas: [],
    connections: [
      { id: "sec-c1", sourceId: routed.tracks.find((t) => t.type === "sampler")!.id, targetId: "g-section", gain: 1, tap: "postFader" },
      { id: "sec-c2", sourceId: "g-section", targetId: "master", gain: 1, tap: "postFader" },
    ],
    laneConnections: [],
  };
  routed.mix = ensureMixState(routed.mix, routed.tracks);
  assert.notEqual(performanceSectionFingerprint(routed, sectionA), aBefore);
  assert.notEqual(performanceSectionFingerprint(routed, sectionB), bBefore);
  const groupEq = clone(routed);
  groupEq.mix.strips["g-section"].eq.low = 3;
  assert.notEqual(
    performanceSectionFingerprint(groupEq, sectionA),
    performanceSectionFingerprint(routed, sectionA),
    "group strip edits invalidate the cached section"
  );
});

test("pattern-only tracks invalidate only the cached sections they occupy", () => {
  const state = baseFingerprintState();
  state.bars = 8;
  const sampler = state.tracks.find((track) => track.type === "sampler")!;
  sampler.events = [];
  sampler.clips = [];
  sampler.patterns = [
    {
      id: "pat-section",
      trackId: sampler.id,
      name: "Section Pattern",
      color: "#fff",
      lengthBeats: 4,
      content: {
        events: [
          { id: "pe", sliceIndex: 0, beatStart: 0, durationBeats: 1, chromaticOffset: 0, velocity: 1 },
        ],
      },
      automation: [],
      createdAt: 1,
      updatedAt: 1,
    },
  ];
  sampler.patternClips = [
    {
      id: "pc-section",
      trackId: sampler.id,
      patternId: "pat-section",
      startBeat: 20,
      endBeat: 24,
      loop: true,
      gain: 1,
      velocityScale: 1,
      transposeSemitones: 0,
    },
  ];
  const sectionA = { startBeat: 0, endBeat: 16 };
  const sectionB = { startBeat: 16, endBeat: 32 };
  const aBefore = performanceSectionFingerprint(state, sectionA);
  const bBefore = performanceSectionFingerprint(state, sectionB);
  assert.notEqual(aBefore, bBefore, "a pattern-only track still contributes to its own section");

  const edited = clone(state);
  const pattern = edited.tracks.find((track) => track.type === "sampler")!.patterns![0];
  pattern.content.events![0].velocity = 0.31;
  assert.equal(performanceSectionFingerprint(edited, sectionA), aBefore);
  assert.notEqual(performanceSectionFingerprint(edited, sectionB), bBefore);
});

test("performance fingerprint is pre-master and ignores freeze metadata", () => {
  const tracks = createDefaultDawTracks();
  const state = baseFingerprintState(tracks);
  const base = performanceRenderFingerprint(state);

  // Master strip changes play through the live master chain and are not baked
  // into the pre-master render.
  const mastered = clone(state);
  mastered.mix.master.mono = !mastered.mix.master.mono;
  mastered.mix.master.ceilingDb = -6;
  mastered.mix.master.dim = true;
  assert.equal(performanceRenderFingerprint(mastered), base);

  // Fader/pan changes are baked into the performance mix and invalidate it.
  const faded = clone(state);
  faded.tracks[1].volume *= 0.5;
  assert.notEqual(performanceRenderFingerprint(faded), base);

  // Channel-strip and return changes are baked into the performance mix.
  const eq = clone(state);
  eq.mix.strips[eq.tracks[1].id].eq.low = 2.5;
  assert.notEqual(performanceRenderFingerprint(eq), base);
  const returns = clone(state);
  returns.mix.returns[0].level = 0.2;
  assert.notEqual(performanceRenderFingerprint(returns), base);

  // Adding freeze metadata does not change the performance render identity.
  const frozen = clone(state);
  frozen.tracks[1].freeze = {
    cacheId: "cache-x",
    fingerprint: "freeze-fp",
    startBeat: 0,
    endBeat: 16,
    sampleRate: 48000,
    quality: "studio",
    createdAt: 1,
  };
  assert.equal(performanceRenderFingerprint(frozen), base);

  // Source edits invalidate.
  const edited = clone(state);
  edited.tracks[2].synthSteps = [
    { step: 0, midi: 50, velocity: 0.9, lengthSteps: 4 },
  ];
  assert.notEqual(performanceRenderFingerprint(edited), base);

  // Group/VCA/matrix state is baked into the pre-master cache: a cached
  // performance buffer cannot be re-routed live, so routing edits invalidate.
  const routed = clone(state);
  routed.mix.routing = {
    groups: [createMixGroup("Drums", "g-drums")],
    vcas: [],
    connections: [
      { id: "c1", sourceId: routed.tracks[1].id, targetId: "g-drums", gain: 1, tap: "postFader" },
      { id: "c2", sourceId: "g-drums", targetId: "master", gain: 1, tap: "postFader" },
    ],
    laneConnections: [],
  };
  assert.notEqual(performanceRenderFingerprint(routed), base);
  const groupFader = clone(routed);
  groupFader.mix.routing!.groups[0].volume = 0.4;
  assert.notEqual(performanceRenderFingerprint(groupFader), performanceRenderFingerprint(routed));
  const vca = clone(routed);
  vca.mix.routing!.vcas = [
    { ...createMixVca("VCA", "v1", { gainDb: -6 }), memberIds: [routed.tracks[1].id] },
  ];
  assert.notEqual(performanceRenderFingerprint(vca), performanceRenderFingerprint(routed));
});

test("track freeze fingerprint keeps routing live and tracks source/strip dependencies", () => {
  const tracks = createDefaultDawTracks();
  const state = baseFingerprintState(tracks);
  const trackId = "trk-synth-1";
  const base = trackFreezeFingerprint(state.tracks.find((t) => t.id === trackId)!, state);

  // Live controls: fader, pan, width, mute/solo, routing/send, labels, freeze metadata.
  const live = clone(state);
  const liveTrack = live.tracks.find((t) => t.id === trackId)!;
  liveTrack.volume = 0.05;
  liveTrack.pan = 0.9;
  liveTrack.stereoWidth = 1.75;
  liveTrack.muted = true;
  liveTrack.solo = true;
  liveTrack.sendToFx = false;
  liveTrack.fxBusId = "dry";
  liveTrack.fxSendLevel = 0.25;
  liveTrack.name = "Renamed";
  liveTrack.color = "#000000";
  liveTrack.freeze = {
    cacheId: "cache-1",
    fingerprint: "ignored",
    startBeat: 0,
    endBeat: 16,
    sampleRate: 48000,
    quality: "studio",
    createdAt: 1,
  };
  live.mix.strips[trackId].sends.reverb = 0.8;
  live.mix.master.ceilingDb = -6;
  live.mix.returns[0].level = 0.1;
  assert.equal(trackFreezeFingerprint(liveTrack, live), base);

  // Strip tone and dynamics are baked into the freeze.
  const eq = clone(state);
  eq.mix.strips[trackId].eq.high = -3;
  assert.notEqual(trackFreezeFingerprint(eq.tracks.find((t) => t.id === trackId)!, eq), base);
  const comp = clone(state);
  comp.mix.strips[trackId].comp.enabled = true;
  comp.mix.strips[trackId].comp.ratio = 6;
  assert.notEqual(trackFreezeFingerprint(comp.tracks.find((t) => t.id === trackId)!, comp), base);

  // Source events and timed project dependencies are baked in.
  const source = clone(state);
  source.tracks.find((t) => t.id === trackId)!.synthSteps = [
    { step: 2, midi: 45, velocity: 0.7, lengthSteps: 2 },
  ];
  assert.notEqual(
    trackFreezeFingerprint(source.tracks.find((t) => t.id === trackId)!, source),
    base
  );
  const tempo = clone(state);
  tempo.bpm = 96;
  assert.notEqual(trackFreezeFingerprint(tempo.tracks.find((t) => t.id === trackId)!, tempo), base);

  // Automation/controllers on the track are baked in; another track's lanes are not.
  const auto = clone(state);
  auto.automation = [
    {
      id: "lane-1",
      trackId,
      param: "volume",
      enabled: true,
      points: [{ beat: 0, value: 0.2, curve: "linear" }],
    },
  ];
  assert.notEqual(trackFreezeFingerprint(auto.tracks.find((t) => t.id === trackId)!, auto), base);
  const otherAuto = clone(state);
  otherAuto.automation = [
    {
      id: "lane-2",
      trackId: "trk-drums-1",
      param: "volume",
      enabled: true,
      points: [{ beat: 0, value: 0.2, curve: "linear" }],
    },
  ];
  assert.equal(trackFreezeFingerprint(otherAuto.tracks.find((t) => t.id === trackId)!, otherAuto), base);
});

/* -------------------------------------------------------------------------- */
/* Track freeze invalidation                                                   */
/* -------------------------------------------------------------------------- */

function freezeSetup() {
  const tracks = createDefaultDawTracks();
  const targetId = "trk-synth-1";
  const mix = ensureMixState(undefined, tracks);
  const state = baseFingerprintState(tracks);
  state.mix = mix;
  const target = tracks.find((t) => t.id === targetId)!;
  const fingerprint = trackFreezeFingerprint(target, state);
  const cache = new RenderCache();
  const entry = cache.put({
    kind: "track",
    fingerprint,
    trackId: targetId,
    startBeat: 0,
    endBeat: 16,
    bpm: 120,
    sampleRate: 48000,
    label: target.name,
    buffer: fakeBuffer(8),
  });
  const frozenTrack: DawTrack = {
    ...target,
    freeze: {
      cacheId: entry.id,
      fingerprint,
      startBeat: 0,
      endBeat: 16,
      sampleRate: 48000,
      quality: "studio",
      createdAt: 1234,
    },
  };
  const frozenTracks = tracks.map((t) => (t.id === targetId ? frozenTrack : t));
  state.tracks = frozenTracks;
  return { targetId, state, cache, entry, frozenTrack };
}

test("staleTrackFreezeIds keeps live edits valid and flags source/strip/cache changes", () => {
  const { targetId, state, cache, entry } = freezeSetup();
  assert.deepEqual(staleTrackFreezeIds(state.tracks, state, cache), []);

  // Live mixer/routing edits remain valid: faders, pan, width, mute/solo and sends stay live.
  const live = clone(state);
  const liveTrack = live.tracks.find((t) => t.id === targetId)!;
  liveTrack.volume = 0.1;
  liveTrack.pan = -0.7;
  liveTrack.stereoWidth = 0.2;
  liveTrack.muted = true;
  liveTrack.sendToFx = false;
  liveTrack.fxSendLevel = 0.1;
  live.mix.strips[targetId].sends.delay = 0.9;
  assert.deepEqual(staleTrackFreezeIds(live.tracks, live, cache), []);

  // Source edit stales the freeze.
  const source = clone(state);
  source.tracks.find((t) => t.id === targetId)!.synthSteps = [
    { step: 1, midi: 42, velocity: 0.8, lengthSteps: 4 },
  ];
  assert.deepEqual(staleTrackFreezeIds(source.tracks, source, cache), [targetId]);

  // Strip EQ/comp edit stales the freeze.
  const strip = clone(state);
  strip.mix.strips[targetId].eq.mid = -2;
  assert.deepEqual(staleTrackFreezeIds(strip.tracks, strip, cache), [targetId]);

  // Tempo and meter are bake dependencies.
  const tempo = clone(state);
  tempo.bpm = 140;
  assert.deepEqual(staleTrackFreezeIds(tempo.tracks, tempo, cache), [targetId]);
  const meter = clone(state);
  meter.timeSignature = { numerator: 3, denominator: 4 };
  assert.deepEqual(staleTrackFreezeIds(meter.tracks, meter, cache), [targetId]);

  // Missing or mismatched cache entries stale the freeze.
  const wrongLookup = {
    get: () => ({ kind: "performance", fingerprint: entry.fingerprint }),
  };
  assert.deepEqual(staleTrackFreezeIds(state.tracks, state, wrongLookup), [targetId]);
  const wrongTrack = {
    get: () => ({ kind: "track", trackId: "other", fingerprint: entry.fingerprint }),
  };
  assert.deepEqual(staleTrackFreezeIds(state.tracks, state, wrongTrack), [targetId]);
  const missing = { get: () => null };
  assert.deepEqual(staleTrackFreezeIds(state.tracks, state, missing), [targetId]);

  cache.remove(entry.id);
  assert.deepEqual(staleTrackFreezeIds(state.tracks, state, cache), [targetId]);
});

test("sidechain key source changes stale a frozen target track", () => {
  const { targetId, state, cache } = freezeSetup();
  // Enable a sidechain on the target with the drums track as the key.
  const keyed = clone(state);
  keyed.mix.strips[targetId].comp.enabled = true;
  keyed.mix.strips[targetId].comp.sidechainTrackId = "trk-drums-1";
  keyed.mix.strips[targetId].comp.sidechainDepth = 0.6;
  const target = keyed.tracks.find((t) => t.id === targetId)!;
  const fingerprint = trackFreezeFingerprint(target, keyed);
  const keyedEntry = cache.put({
    kind: "track",
    fingerprint,
    trackId: targetId,
    startBeat: 0,
    endBeat: 16,
    bpm: 120,
    sampleRate: 48000,
    buffer: fakeBuffer(8),
  });
  keyed.tracks = keyed.tracks.map((t) =>
    t.id === targetId
      ? {
          ...t,
          freeze: {
            cacheId: keyedEntry.id,
            fingerprint,
            startBeat: 0,
            endBeat: 16,
            sampleRate: 48000,
            quality: "studio" as const,
            createdAt: 1,
          },
        }
      : t
  );
  assert.deepEqual(staleTrackFreezeIds(keyed.tracks, keyed, cache), []);

  // Fader changes on the key source stay live and must not stale the target.
  const keyFader = clone(keyed);
  keyFader.tracks.find((t) => t.id === "trk-drums-1")!.volume = 0.2;
  assert.deepEqual(staleTrackFreezeIds(keyFader.tracks, keyFader, cache), []);

  // Source edits on the key source change the extracted key envelope.
  const keySource = clone(keyed);
  keySource.tracks.find((t) => t.id === "trk-drums-1")!.mutedDrums = ["kick"];
  assert.deepEqual(staleTrackFreezeIds(keySource.tracks, keySource, cache), [targetId]);
});

test("invalidating stale freezes leaves unrelated track buffers cached", () => {
  const { targetId, state, cache, entry } = freezeSetup();
  const otherTrack = state.tracks.find((t) => t.id === "trk-drums-1")!;
  const otherFp = trackFreezeFingerprint(otherTrack, state);
  const otherEntry = cache.put({
    kind: "track",
    fingerprint: otherFp,
    trackId: otherTrack.id,
    startBeat: 0,
    endBeat: 16,
    bpm: 120,
    sampleRate: 48000,
    buffer: fakeBuffer(8),
  });

  const edited = clone(state);
  edited.tracks.find((t) => t.id === targetId)!.synthSteps = [
    { step: 4, midi: 48, velocity: 0.6, lengthSteps: 2 },
  ];
  const stale = new Set(staleTrackFreezeIds(edited.tracks, edited, cache));
  assert.deepEqual([...stale], [targetId]);

  const removed = cache.invalidate(
    (candidate) => candidate.kind === "track" && !!candidate.trackId && stale.has(candidate.trackId)
  );
  assert.equal(removed, 1);
  assert.equal(cache.get(entry.id), null);
  assert.ok(cache.get(otherEntry.id));
});
