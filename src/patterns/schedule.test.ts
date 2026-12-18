import test from "node:test";
import assert from "node:assert/strict";
import { AutomationLane, DawTrack, LauncherPerformance, TrackPattern } from "../types";
import { evalAutomationLane } from "../automation/automation";
import { makePatternClip, createPattern } from "./model";
import {
  buildEffectiveAutomation,
  getPatternHitPlan,
  hitGain,
  hitTranspose,
  hitVelocity,
  liveSourcesForTrack,
  patternAutomationValueAt,
  patternHitsInRange,
  patternHitsInWindow,
  patternSourcesForTrack,
  simulateLauncherSources,
  sourceLocalBeat,
} from "./schedule";

function drumGrid(): TrackPattern["content"]["drumGrid"] {
  return {
    kick: Array(16).fill(false).map((_, i) => i === 0 || i === 8),
    sub808: Array(16).fill(false),
    snare: Array(16).fill(false).map((_, i) => i === 4 || i === 12),
    hatClosed: Array(16).fill(false),
    hatOpen: Array(16).fill(false),
    perc: Array(16).fill(false),
  };
}

function drumTrack(): DawTrack {
  return {
    id: "trk-drums",
    name: "Drums",
    type: "drums",
    color: "#38bdf8",
    volume: 0.8,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    drumGrid: drumGrid(),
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
    muted: false,
    solo: false,
    sendToFx: false,
    events: [
      { id: "e1", sliceIndex: 0, beatStart: 0.5, durationBeats: 0.5, chromaticOffset: 0, velocity: 0.9 },
      { id: "e2", sliceIndex: 1, beatStart: 2, durationBeats: 0.5, chromaticOffset: 0, velocity: 0.8 },
    ],
  };
}

function drumPattern(): TrackPattern {
  const track = drumTrack();
  const pattern = createPattern(track, { name: "Pattern 1" });
  return pattern;
}

function samplerPattern(): TrackPattern {
  const track = samplerTrack();
  return createPattern(track, { name: "Pattern 1", lengthBeats: 4 });
}

test("hit plan derives 16th drum hits and sampler events", () => {
  const drums = getPatternHitPlan(drumPattern());
  assert.deepEqual(
    drums.hits.filter((hit) => hit.kind === "drums").map((hit) => hit.localBeat),
    [0, 1, 2, 3]
  );
  const sampler = getPatternHitPlan(samplerPattern());
  assert.deepEqual(
    sampler.hits.filter((hit) => hit.kind === "slice").map((hit) => hit.localBeat),
    [0.5, 2]
  );
});

test("window scheduling is loop-wrap aware and sample-accurate", () => {
  const track = drumTrack();
  const pattern = drumPattern();
  track.patterns = [pattern];
  track.patternClips = [makePatternClip(track.id, pattern.id, 0, 8, { loop: true })];
  const source = patternSourcesForTrack(track)[0];

  const hit = patternHitsInWindow(source, 3.9, 4.1, 0.2, 0, 8);
  assert.equal(hit.length, 1);
  assert.equal(hit[0].atBeat, 4);
  assert.ok(Math.abs(hit[0].deltaBeats - 0.1) < 1e-9);

  // Window wrapped across the loop brace: the downbeat fires 0.1 beats after
  // the wrap. Later hits in the new pass are outside this short lookahead.
  const wrapped = patternHitsInWindow(source, 7.9, 0.1, 0.3, 0, 8);
  assert.deepEqual(wrapped.map((entry) => entry.atBeat), [0]);
  assert.ok(Math.abs(wrapped[0].deltaBeats - 0.1) < 1e-9);
});

test("clip overrides scale velocity/gain and transpose sampler hits", () => {
  const pattern = samplerPattern();
  const track = {
    ...samplerTrack(),
    patterns: [pattern],
  };
  const clip = makePatternClip(track.id, pattern.id, 0, 4, {
    gain: 0.5,
    velocityScale: 0.5,
    transposeSemitones: 12,
  });
  track.patternClips = [clip];
  const source = patternSourcesForTrack(track)[0];
  assert.equal(hitGain(source, 2), 1);
  assert.equal(hitVelocity(source, 1), 0.5);
  assert.equal(hitTranspose(source), 12);
  const hits = patternHitsInRange(source, 0, 4);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].hit.kind, "slice");
});

test("non-looping pattern clips truncate instead of repeating", () => {
  const pattern = samplerPattern();
  const track = { ...samplerTrack(), patterns: [pattern] };
  track.patternClips = [makePatternClip(track.id, pattern.id, 0, 1, { loop: false })];
  const source = patternSourcesForTrack(track)[0];
  const hits = patternHitsInRange(source, 0, 8);
  assert.equal(hits.length, 1, "only the 0.5-beat event is inside the 1-beat clip");
  assert.equal(hits[0].atBeat, 0.5);
});

test("loop repeats pattern hits across the clip window", () => {
  const pattern = drumPattern();
  const track = { ...drumTrack(), patterns: [pattern] };
  track.patternClips = [makePatternClip(track.id, pattern.id, 0, 8, { loop: true })];
  const source = patternSourcesForTrack(track)[0];
  const hits = patternHitsInRange(source, 0, 8);
  // 4 drum step-hits per 4-beat cycle => 8 entries across 8 beats.
  assert.equal(hits.length, 8);
  assert.deepEqual(hits.map((hit) => hit.atBeat), [0, 1, 2, 3, 4, 5, 6, 7]);
});

test("pattern automation is merged only inside its clip and restored after", () => {
  const track = drumTrack();
  const pattern = drumPattern();
  const volumeLane: AutomationLane = {
    id: "pat-lane",
    trackId: track.id,
    param: "volume",
    enabled: true,
    points: [
      { id: "a", beat: 0, value: 0.1, curve: "linear" },
      { id: "b", beat: 4, value: 0.9, curve: "linear" },
    ],
  };
  pattern.automation = [volumeLane];
  track.patterns = [pattern];
  track.patternClips = [makePatternClip(track.id, pattern.id, 4, 8, { loop: false })];
  const base: AutomationLane[] = [
    {
      id: "base",
      trackId: track.id,
      param: "volume",
      enabled: true,
      points: [
        { id: "base-a", beat: 0, value: 0.5, curve: "linear" },
        { id: "base-b", beat: 16, value: 0.5, curve: "linear" },
      ],
    },
  ];
  const sources = patternSourcesForTrack(track);
  const lanes = buildEffectiveAutomation(base, [track], new Map([[track.id, sources]]), 16);
  const volume = lanes.find((lane) => lane.trackId === track.id && lane.param === "volume")!;
  const at = (beat: number) => evalAutomationLane(volume, beat)!;
  assert.ok(Math.abs(at(2) - 0.5) < 1e-9, "before the clip the base automation is untouched");
  assert.ok(Math.abs(at(4.0001) - 0.1) < 1e-3, "pattern takes over at clip start");
  assert.ok(Math.abs(at(6) - 0.5) < 1e-3, "pattern automation interpolates inside the clip");
  assert.ok(Math.abs(at(8.01) - 0.5) < 1e-9, "base value restored after the clip");
  assert.equal(patternAutomationValueAt(sources[0], "volume", 6), 0.5);
  assert.equal(patternAutomationValueAt(sources[0], "volume", 2), null);
});

test("launcher performance timeline replays exact launches and stops", () => {
  const track = drumTrack();
  const first = drumPattern();
  const second = { ...drumPattern(), id: "pat-second" };
  track.patterns = [first, second];
  const performance: LauncherPerformance = {
    quantizeBeats: 4,
    performanceMode: true,
    events: [
      { atBeat: 4, kind: "launch", trackId: track.id, sceneId: "s1", patternId: first.id },
      { atBeat: 12, kind: "launch", trackId: track.id, sceneId: "s2", patternId: second.id },
      { atBeat: 20, kind: "stop", trackId: track.id },
    ],
  };
  const sources = simulateLauncherSources(performance, [track], 32).get(track.id)!;
  assert.deepEqual(
    sources.map((source) => [source.startBeat, source.endBeat, source.pattern.id]),
    [
      [4, 12, first.id],
      [12, 20, second.id],
    ]
  );
  const hits = patternHitsInRange(sources[0], 0, 32);
  assert.ok(hits.length > 0);
  assert.ok(hits.every((hit) => hit.atBeat >= 4 && hit.atBeat < 12));
});

test("launcher slots stay continuous when the arrangement loop wraps", () => {
  const track = drumTrack();
  const pattern = drumPattern();
  track.patterns = [pattern];
  const active = { trackId: track.id, sceneId: "s1", patternId: pattern.id, startBeat: 5 };
  const source = liveSourcesForTrack(track, { activeSlot: active })[0];
  assert.equal(source.startBeat, -3, "phase anchored to the launch beat");
  // After the loop wraps to 0 the slot is still in its first cycle; the kick at
  // song beat 0 must fire 0.1 beats after the wrap.
  const wrapped = patternHitsInWindow(source, 7.9, 0.1, 0.3, 0, 8);
  assert.ok(wrapped.some((hit) => hit.atBeat === 0), JSON.stringify(wrapped));
});

test("live source resolution prefers an active launcher slot and supports performance mode", () => {
  const track = drumTrack();
  const pattern = drumPattern();
  track.patterns = [pattern];
  track.patternClips = [makePatternClip(track.id, pattern.id, 0, 16)];
  assert.equal(liveSourcesForTrack(track)[0].origin, "clip");
  const active = { trackId: track.id, sceneId: "s1", patternId: pattern.id, startBeat: 4 };
  const live = liveSourcesForTrack(track, { activeSlot: active });
  assert.equal(live[0].origin, "launcher");
  assert.equal(live[0].startBeat, 0, "4-beat pattern launched at beat 4 starts its first cycle at 0");
  assert.equal(sourceLocalBeat(live[0], 4), 0);
  assert.equal(liveSourcesForTrack(track, { performanceMode: true }).length, 0);
  assert.equal(
    liveSourcesForTrack(track, { performanceMode: true, activeSlot: active })[0].origin,
    "launcher"
  );
});
