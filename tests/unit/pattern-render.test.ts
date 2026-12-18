/**
 * Offline pattern rendering tests: the shared scheduler must place hits at the
 * exact context times that live playback uses, including swing and clip loops.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { schedulePatternSourcesOffline } from "../../src/audio/patternRender";
import { makePatternClip, createPattern } from "../../src/patterns/model";
import { patternSourcesForTrack } from "../../src/patterns/schedule";
import { DawTrack } from "../../src/types";
import { createTempoSchedule } from "../../src/arrangement/tempoScheduling";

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
  exponentialRampToValueAtTime(value: number) {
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
  gain = new FakeParam();
  frequency = new FakeParam();
  Q = new FakeParam();
  pan = new FakeParam();
  playbackRate = new FakeParam();
  type = "";
  buffer: any = null;
  loop = false;
  started: number[] = [];
  stopped: number[] = [];
  onended: (() => void) | null = null;
  connect(target: any) {
    return target;
  }
  disconnect() {}
  start(when: number) {
    this.started.push(when);
  }
  stop(when: number) {
    this.stopped.push(when);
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
}

class FakeContext {
  sampleRate = 48000;
  currentTime = 0;
  destination = new FakeNode();
  nodes: FakeNode[] = [];
  createOscillator() {
    const node = new FakeNode();
    this.nodes.push(node);
    return node;
  }
  createGain() {
    const node = new FakeNode();
    this.nodes.push(node);
    return node;
  }
  createBiquadFilter() {
    const node = new FakeNode();
    this.nodes.push(node);
    return node;
  }
  createBufferSource() {
    const node = new FakeNode();
    this.nodes.push(node);
    return node;
  }
  createStereoPanner() {
    const node = new FakeNode();
    this.nodes.push(node);
    return node;
  }
  createChannelSplitter() {
    return this.createGain();
  }
  createChannelMerger() {
    return this.createGain();
  }
  createDynamicsCompressor() {
    return this.createGain();
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    return new FakeBuffer(channels, length, sampleRate);
  }
}

function drumTrack(): DawTrack {
  return {
    id: "trk-drums",
    name: "Drums",
    type: "drums",
    color: "#38bdf8",
    volume: 1,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    drumGrid: {
      kick: Array(16).fill(false).map((_, index) => index === 0 || index === 4 || index === 8),
      sub808: Array(16).fill(false),
      snare: Array(16).fill(false),
      hatClosed: Array(16).fill(false),
      hatOpen: Array(16).fill(false),
      perc: Array(16).fill(false),
    },
  };
}

function params() {
  return {
    volume: 1,
    pan: 0,
    filterCutoffMult: 1,
    send: 1,
    volumeAutomated: false,
    panAutomated: false,
  };
}

test("offline pattern rendering schedules drum hits at exact context seconds", () => {
  const track = drumTrack();
  const pattern = createPattern(track, { name: "Pattern 1" });
  track.patterns = [pattern];
  track.patternClips = [makePatternClip(track.id, pattern.id, 4, 12, { loop: true })];
  const sources = patternSourcesForTrack(track);
  const ctx = new FakeContext();
  const scheduled = schedulePatternSourcesOffline(
    ctx as any,
    track,
    sources,
    4,
    12,
    {
      schedule: createTempoSchedule(null, 120, 16),
      playbackSpeed: 1,
      swing: 0,
      timeSignature: { numerator: 4, denominator: 4 },
      slices: [],
      trackBuffer: null,
      resolveAsset: () => null,
      paramsAtBeat: params,
      mutedBars: new Set(),
      perBar: 4,
      destination: ctx.destination as any,
      voicePrefix: "test",
    }
  );
  assert.equal(scheduled, 6, "two pattern passes × three kick hits");
  const starts = ctx.nodes.flatMap((node) => node.started).sort((a, b) => a - b);
  // Pattern loops every 4 beats: song beats 4,5,6 then 8,9,10.
  assert.deepEqual(starts.slice(0, 6), [0, 0.5, 1, 2, 2.5, 3]);
});

test("offline pattern rendering applies swing to odd 16ths exactly like live", () => {
  const track = drumTrack();
  track.drumGrid!.kick = Array(16).fill(false).map((_, index) => index === 0 || index === 5 || index === 8);
  const pattern = createPattern(track, { name: "Pattern 1" });
  track.patterns = [pattern];
  track.patternClips = [makePatternClip(track.id, pattern.id, 0, 4, { loop: false })];
  const sources = patternSourcesForTrack(track);
  const ctx = new FakeContext();
  schedulePatternSourcesOffline(ctx as any, track, sources, 0, 4, {
    schedule: createTempoSchedule(null, 120, 16),
    playbackSpeed: 1,
    swing: 0.4,
    timeSignature: { numerator: 4, denominator: 4 },
    slices: [],
    trackBuffer: null,
    resolveAsset: () => null,
    paramsAtBeat: params,
    mutedBars: new Set(),
    perBar: 4,
    destination: ctx.destination as any,
    voicePrefix: "test",
  });
  const starts = ctx.nodes.flatMap((node) => node.started).sort((a, b) => a - b);
  // beat 0 -> 0s, beat 1.25 -> 0.625 + swing 0.4*0.125*0.5 = 0.025 => 0.65s
  assert.equal(starts[0], 0);
  assert.ok(Math.abs(starts[1] - 0.65) < 1e-9, `got ${starts[1]}`);
});
