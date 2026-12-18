/**
 * End-to-end tempo-map integration tests for the live transport, offline
 * scheduling math, persistence sanitizing, cache fingerprints and MIDI export.
 *
 * Web Audio itself is unavailable in Node, so transport tests stub the audio
 * engine's scheduling surface exactly like the existing render-playback suite.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { audioEngine } from "../../src/audio/AudioEngine";
import { DawTransport, type ArrangementState } from "../../src/audio/DawTransport";
import { ensureMixState, metronomeClickBeats } from "../../src/audio/MixerEngine";
import {
  performanceRenderFingerprint,
  performanceSectionFingerprint,
  type RenderFingerprintState,
} from "../../src/audio/renderFingerprints";
import { normalizeTempoMap, secondsAtBeat, tempoMapDurationSeconds } from "../../src/arrangement/tempoMap";
import {
  NO_LOOP,
  beatAfterElapsedSeconds,
  createTempoSchedule,
  elapsedSecondsForBeatDistance,
  scheduleSecondsAt,
  scheduleSecondsBetween,
  swingOffsetSeconds,
} from "../../src/arrangement/tempoScheduling";
import { sanitizeLoadedArrangement } from "../../src/arrangement/sanitize";
import { migrateProjectSession } from "../../src/samples/migration";
import { buildArrangementSmf } from "../../src/midi/arrangementMidi";
import { parseSmf, writeSmf } from "../../src/midi/smf";
import type { DawTrack, TempoMap, TimeSignature } from "../../src/types";

const FOUR_FOUR: TimeSignature = { numerator: 4, denominator: 4 };

function fakeBuffer(duration = 4, sampleRate = 48000): AudioBuffer {
  return {
    duration,
    sampleRate,
    numberOfChannels: 2,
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
    bars: 2,
    slices: [],
    tracks,
    playbackSpeed: 1,
    loopRegion: { enabled: false, startBeat: 0, endBeat: 8 },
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

function withPatchedTransportEnv() {
  const engine = audioEngine as any;
  const keys = [
    "ensureContext",
    "getContext",
    "getMasterOutput",
    "getFxInput",
    "triggerSampleClip",
    "triggerSlice",
    "stopVoicesByPrefix",
  ] as const;
  const originals = new Map<string, unknown>();
  for (const key of keys) originals.set(key, engine[key]);
  const calls: Array<{
    play: any;
    options: { buffer: AudioBuffer; dest?: AudioNode; when?: number; voiceKey?: string };
  }> = [];
  const ctx = { currentTime: 0 } as unknown as AudioContext;
  const dest = { id: "master-dest" } as unknown as AudioNode;
  const fakeParam = {
    value: 0,
    setValueAtTime() {},
    exponentialRampToValueAtTime() {},
    linearRampToValueAtTime() {},
    setTargetAtTime() {},
  };
  const fakeNode = () => {
    const node: any = {
      gain: fakeParam,
      frequency: fakeParam,
      type: "",
      onended: null,
      connect: () => node,
      disconnect() {},
      start() {},
      stop() {},
    };
    return node;
  };
  (ctx as any).createOscillator = fakeNode;
  (ctx as any).createGain = fakeNode;
  engine.ensureContext = () => ctx;
  engine.getContext = () => ctx;
  engine.getMasterOutput = () => dest;
  engine.getFxInput = () => null;
  engine.triggerSampleClip = (play: any, options: any) => {
    calls.push({ play, options });
    return options?.voiceKey || "voice";
  };
  engine.triggerSlice = () => "slice";
  engine.stopVoicesByPrefix = () => {};
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const previousWindow = (globalThis as any).window;
  (globalThis as any).window = {
    ...(previousWindow && typeof previousWindow === "object" ? previousWindow : {}),
    setInterval: () => 7,
    clearInterval: () => {},
  };
  return {
    calls,
    ctx,
    dest,
    restore() {
      for (const key of keys) engine[key] = originals.get(key);
      if (hadWindow) (globalThis as any).window = previousWindow;
      else delete (globalThis as any).window;
    },
  };
}

function stepMap(): TempoMap {
  return normalizeTempoMap(
    [
      { beat: 0, bpm: 120, curve: "step" },
      { beat: 4, bpm: 60, curve: "step" },
    ],
    120,
    8
  );
}

function rampMap(): TempoMap {
  return normalizeTempoMap(
    [
      { beat: 0, bpm: 60, curve: "step" },
      { beat: 8, bpm: 120, curve: "linear" },
    ],
    60,
    8
  );
}

/* -------------------------------------------------------------------------- */
/* Live transport                                                              */
/* -------------------------------------------------------------------------- */

test("live cached playback converts segment timing through a step map", () => {
  const env = withPatchedTransportEnv();
  try {
    const state = baseState({ bpm: 120, bars: 2, tempoMap: stepMap() });
    const transport = new DawTransport(() => state);
    const duration = tempoMapDurationSeconds(stepMap(), 8, 120);
    assert.equal(duration, 6);
    transport.setPerformancePlayback({
      fingerprint: "fp-step",
      bpm: 120,
      sampleRate: 48000,
      segments: [{ id: "s1", buffer: fakeBuffer(duration), startBeat: 0, endBeat: 8 }],
    });
    transport.start(0);
    assert.equal(env.calls.length, 1);
    assert.equal(env.calls[0].play.readOffsetSec, 0);
    assert.ok(Math.abs(env.calls[0].play.durationSec - 6) < 1e-9);

    env.calls.length = 0;
    transport.seekToBeat(4);
    assert.equal(env.calls.length, 1);
    assert.ok(Math.abs(env.calls[0].play.readOffsetSec - 2) < 1e-9, "4 beats @120 = 2 s");
    assert.ok(Math.abs(env.calls[0].play.durationSec - 4) < 1e-9, "4 beats @60 = 4 s");

    env.calls.length = 0;
    transport.seekToBeat(6);
    assert.equal(env.calls.length, 1);
    assert.ok(Math.abs(env.calls[0].play.readOffsetSec - 4) < 1e-9);
    assert.ok(Math.abs(env.calls[0].play.durationSec - 2) < 1e-9);
    transport.pause();
  } finally {
    env.restore();
  }
});

test("live cached playback converts ramp seconds analytically", () => {
  const env = withPatchedTransportEnv();
  try {
    const map = rampMap();
    const state = baseState({ bpm: 60, bars: 2, tempoMap: map });
    const transport = new DawTransport(() => state);
    const duration = tempoMapDurationSeconds(map, 8, 60);
    assert.ok(Math.abs(duration - 8 * Math.LN2) < 1e-9);
    transport.setPerformancePlayback({
      fingerprint: "fp-ramp",
      bpm: 60,
      sampleRate: 48000,
      segments: [{ id: "s1", buffer: fakeBuffer(duration), startBeat: 0, endBeat: 8 }],
    });
    transport.start(0);
    assert.ok(Math.abs(env.calls[0].play.durationSec - duration) < 1e-6);

    env.calls.length = 0;
    transport.seekToBeat(4);
    const offset = secondsAtBeat(map, 4, 8, 60);
    assert.ok(Math.abs(env.calls[0].play.readOffsetSec - offset) < 1e-6);
    assert.ok(Math.abs(env.calls[0].play.durationSec - (duration - offset)) < 1e-6);
    transport.pause();
  } finally {
    env.restore();
  }
});

test("playhead advances through the tempo map and re-anchors cleanly on edits", () => {
  const env = withPatchedTransportEnv();
  try {
    const state = baseState({ bpm: 120, bars: 2, tempoMap: stepMap() });
    const transport = new DawTransport(() => state);
    const schedule = createTempoSchedule(state.tempoMap, state.bpm, 8);
    transport.start(0);
    env.ctx.currentTime = 0.02 + 2;
    (transport as any).tick();
    const expected = beatAfterElapsedSeconds(schedule, 0, 2, NO_LOOP);
    assert.ok(
      Math.abs(transport.getCurrentBeat() - expected) < 1e-6,
      `${transport.getCurrentBeat()} vs ${expected}`
    );
    const beforeEdit = transport.getCurrentBeat();

    // A tempo edit while running must re-anchor: the playhead keeps moving
    // forward from its current position instead of jumping.
    state.tempoMap = normalizeTempoMap(
      [
        { beat: 0, bpm: 120, curve: "step" },
        { beat: 4, bpm: 90, curve: "linear" },
        { beat: 6, bpm: 60, curve: "step" },
      ],
      120,
      8
    );
    env.ctx.currentTime += 0.1;
    (transport as any).tick();
    assert.ok(
      Math.abs(transport.getCurrentBeat() - beforeEdit) < 1e-6,
      "re-anchor keeps the current position"
    );
    env.ctx.currentTime += 0.05;
    (transport as any).tick();
    const afterEdit = transport.getCurrentBeat();
    assert.ok(afterEdit > beforeEdit, "playhead keeps advancing");
    assert.ok(afterEdit - beforeEdit < 0.6, "no audible/visual jump on re-anchor");
    transport.pause();
  } finally {
    env.restore();
  }
});

test("count-in uses the local tempo at the loop start", () => {
  const env = withPatchedTransportEnv();
  try {
    const state = baseState({
      bpm: 60,
      bars: 4,
      countInBars: 1,
      loopRegion: { enabled: true, startBeat: 4, endBeat: 8 },
      tempoMap: normalizeTempoMap(
        [
          { beat: 0, bpm: 120, curve: "step" },
          { beat: 4, bpm: 60, curve: "step" },
        ],
        120,
        16
      ),
    });
    const transport = new DawTransport(() => state);
    transport.start();
    // One 4/4 bar at the loop-start tempo (60 BPM) = 4 s of count-in.
    assert.ok(Math.abs((transport as any).startCtxTime - 4.02) < 1e-9);
    assert.equal(transport.isCountingIn(), true);
    env.ctx.currentTime = 4.03;
    assert.equal(transport.isCountingIn(), false);
    transport.pause();
  } finally {
    env.restore();
  }
});

/* -------------------------------------------------------------------------- */
/* Live/offline scheduling parity                                              */
/* -------------------------------------------------------------------------- */

test("live window times and offline absolute times agree on step and ramp maps", () => {
  for (const map of [stepMap(), rampMap()]) {
    const schedule = createTempoSchedule(map, 60, 8);
    const startCtx = 12.5;
    for (const beat of [0, 0.25, 1, 2.5, 4, 5.75, 8]) {
      const live = startCtx + elapsedSecondsForBeatDistance(schedule, 0, beat, NO_LOOP);
      const offline = startCtx + scheduleSecondsAt(schedule, beat);
      assert.ok(Math.abs(live - offline) < 1e-9, `beat ${beat}`);
    }
    for (const [from, to] of [
      [0, 1],
      [3, 5],
      [4, 4.25],
      [7, 8],
    ]) {
      const gate = scheduleSecondsBetween(schedule, from, to);
      assert.ok(
        Math.abs(
          gate -
            (scheduleSecondsAt(schedule, to) - scheduleSecondsAt(schedule, from))
        ) < 1e-9
      );
    }
  }
});

test("loop path distance wraps at the brace using the map", () => {
  const schedule = createTempoSchedule(stepMap(), 120, 8);
  const loop = { active: true, loopStart: 4, loopEnd: 8 };
  // From beat 6: 2 beats to loopEnd (1 s @60) then 2 beats from beat 4 (1 s @60).
  const seconds = elapsedSecondsForBeatDistance(schedule, 6, 4, loop);
  assert.ok(Math.abs(seconds - 4) < 1e-9);
  const landed = beatAfterElapsedSeconds(schedule, 6, 4, loop);
  assert.ok(Math.abs(landed - 6) < 1e-9, "2 s after beat 6 wraps to beat 6");
});

test("metronome clicks and swing offsets follow the tempo map", () => {
  const schedule = createTempoSchedule(stepMap(), 120, 8);
  const clicks = metronomeClickBeats(8, FOUR_FOUR);
  assert.deepEqual(
    clicks.map((click) => click.beat),
    [0, 1, 2, 3, 4, 5, 6, 7]
  );
  assert.deepEqual(
    clicks.filter((click) => click.downbeat).map((click) => click.beat),
    [0, 4]
  );
  // Beat 5 is after the 60 BPM jump: 2 s (beats 0-4) + 1 s (beat 4-5).
  assert.ok(Math.abs(scheduleSecondsAt(schedule, 5) - 3) < 1e-9);
  // Swing delays only odd 16ths, scaled by the local seconds-per-beat.
  const swing = 0.5;
  assert.equal(swingOffsetSeconds(schedule, 1, swing), 0);
  const localSpb = (scheduleSecondsAt(schedule, 1.5) - scheduleSecondsAt(schedule, 1)) / 0.5;
  assert.ok(
    Math.abs(swingOffsetSeconds(schedule, 1.25, swing) - swing * 0.125 * localSpb) < 1e-9
  );
  // The same swing amount is longer after the tempo drop.
  assert.ok(
    swingOffsetSeconds(schedule, 5.25, swing) > swingOffsetSeconds(schedule, 1.25, swing)
  );
});

/* -------------------------------------------------------------------------- */
/* Persistence / migration                                                     */
/* -------------------------------------------------------------------------- */

test("sanitizing loads a normalized tempo map clamped to the song length", () => {
  const sanitized = sanitizeLoadedArrangement({
    bpm: 94,
    bars: 4,
    timeSignature: FOUR_FOUR,
    tempoMap: [
      { beat: 8, bpm: 150, curve: "linear" },
      { beat: 2, bpm: 999, curve: "step" },
      { beat: 99, bpm: 120, curve: "step" },
    ],
    tracks: [],
    fxBuses: [],
  });
  assert.equal(sanitized.tempoMap[0].beat, 0);
  assert.equal(sanitized.tempoMap[0].bpm, 94);
  assert.deepEqual(
    sanitized.tempoMap.map((point) => point.beat),
    [0, 2, 8]
  );
  assert.equal(sanitized.tempoMap[1].bpm, 240, "clamped to the supported max");
  assert.equal(
    sanitized.tempoMap.some((point) => point.beat > 16),
    false,
    "points past the arrangement are dropped"
  );
});

test("legacy sessions migrate without a tempo map and newer ones normalize", () => {
  const legacy = migrateProjectSession({ schemaVersion: 3, bars: 4, tracks: [] });
  assert.equal("tempoMap" in legacy.session, false);

  const newer = migrateProjectSession({
    schemaVersion: 4,
    projectBpm: 100,
    bars: 8,
    timeSignature: { numerator: 4, denominator: 4 },
    tracks: [],
    tempoMap: [
      { beat: 0, bpm: 100, curve: "step" },
      { beat: 32, bpm: 140, curve: "linear" },
    ],
  });
  assert.deepEqual(
    (newer.session.tempoMap as TempoMap).map((point) => point.beat),
    [0, 32]
  );
  assert.match(newer.notes.join("\n"), /Normalized tempo map/);
});

/* -------------------------------------------------------------------------- */
/* Cache fingerprints                                                          */
/* -------------------------------------------------------------------------- */

function fingerprintState(tempoMap?: TempoMap): RenderFingerprintState {
  return {
    bpm: 120,
    tempoMap,
    bars: 8,
    timeSignature: FOUR_FOUR,
    swing: 0,
    playbackSpeed: 1,
    slices: [],
    tracks: [],
    fxBuses: [],
    fxGraph: { nodes: [], connections: [] },
    mix: ensureMixState(undefined, []),
    controllers: [],
    automation: [],
    drumKit: "trap-808",
  };
}

test("tempo edits invalidate only sections that can hear them", () => {
  const base = fingerprintState(stepMap());
  const sectionA = { startBeat: 0, endBeat: 8 };
  const sectionB = { startBeat: 8, endBeat: 16 };
  base.bars = 8;
  const aBefore = performanceSectionFingerprint(base, sectionA);
  const bBefore = performanceSectionFingerprint(base, sectionB);

  const later = fingerprintState(
    normalizeTempoMap(
      [
        { beat: 0, bpm: 120, curve: "step" },
        { beat: 4, bpm: 60, curve: "step" },
        { beat: 12, bpm: 90, curve: "linear" },
      ],
      120,
      32
    )
  );
  later.bars = 8;
  assert.equal(
    performanceSectionFingerprint(later, sectionA),
    aBefore,
    "an edit after the section leaves it valid"
  );
  assert.notEqual(
    performanceSectionFingerprint(later, sectionB),
    bBefore,
    "the section containing the edit is invalidated"
  );

  const early = fingerprintState(
    normalizeTempoMap(
      [
        { beat: 0, bpm: 120, curve: "step" },
        { beat: 2, bpm: 100, curve: "step" },
        { beat: 4, bpm: 60, curve: "step" },
      ],
      120,
      32
    )
  );
  early.bars = 8;
  assert.notEqual(performanceSectionFingerprint(early, sectionA), aBefore);
});

test("constant and missing maps keep the legacy full fingerprint", () => {
  const noMap = fingerprintState(undefined);
  const constant = fingerprintState(normalizeTempoMap([], 120));
  assert.equal(performanceRenderFingerprint(constant), performanceRenderFingerprint(noMap));
  const variable = fingerprintState(stepMap());
  assert.notEqual(performanceRenderFingerprint(variable), performanceRenderFingerprint(noMap));
});

/* -------------------------------------------------------------------------- */
/* MIDI                                                                        */
/* -------------------------------------------------------------------------- */

function midiTrack(): DawTrack {
  return {
    id: "lead",
    name: "Lead",
    type: "synth",
    color: "#fff",
    volume: 0.8,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    synthSteps: [{ step: 0, midi: 60, velocity: 1, lengthSteps: 2 }],
  };
}

test("MIDI export writes step tempo points as exact tempo events", () => {
  const { file } = buildArrangementSmf({
    bpm: 90,
    bars: 4,
    slices: [],
    tracks: [midiTrack()],
    timeSignature: FOUR_FOUR,
    tempoMap: [
      { beat: 0, bpm: 90, curve: "step" },
      { beat: 8, bpm: 120, curve: "step" },
    ],
  });
  const parsed = parseSmf(writeSmf(file));
  assert.deepEqual(
    parsed.tracks[0].tempos.map((tempo) => [tempo.tick, tempo.bpm]),
    [
      [0, 90],
      [8 * 480, 120],
    ]
  );
});

test("MIDI export approximates a ramp with intermediate tempo events", () => {
  const { file } = buildArrangementSmf({
    bpm: 60,
    bars: 4,
    slices: [],
    tracks: [midiTrack()],
    timeSignature: FOUR_FOUR,
    tempoMap: [
      { beat: 0, bpm: 60, curve: "step" },
      { beat: 8, bpm: 120, curve: "linear" },
    ],
  });
  const parsed = parseSmf(writeSmf(file));
  const tempos = parsed.tracks[0].tempos;
  assert.ok(tempos.length > 2, `expected sampled ramp, got ${tempos.length}`);
  assert.equal(tempos[0].tick, 0);
  assert.ok(Math.abs(tempos[0].bpm - 60) < 0.01);
  assert.ok(Math.abs(tempos[tempos.length - 1].bpm - 120) < 0.01);
  for (let i = 1; i < tempos.length; i++) {
    assert.ok(tempos[i].tick >= tempos[i - 1].tick);
    assert.ok(tempos[i].bpm >= tempos[i - 1].bpm - 0.01);
  }
});
