import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDetuneCurve,
  pitchModFromStep,
  resetSynthGlideState,
  triggerProSynthVoice,
} from "../../src/audio/ProSynthEngine";
import { sanitizeLoadedArrangement, sanitizeSynthStep } from "../../src/arrangement/sanitize";
import { validateProjectState } from "../../src/agent/validation";
import { DawTrack } from "../../src/types";

class MockParam {
  value = 0;
  events: Array<{ method: string; value: number; time: number }> = [];
  setValueAtTime(value: number, time: number) {
    this.value = value;
    this.events.push({ method: "setValueAtTime", value, time });
    return this;
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.value = value;
    this.events.push({ method: "linearRamp", value, time });
    return this;
  }
  exponentialRampToValueAtTime(value: number, time: number) {
    this.value = value;
    this.events.push({ method: "expRamp", value, time });
    return this;
  }
  setTargetAtTime(value: number, time: number) {
    this.value = value;
    this.events.push({ method: "setTarget", value, time });
    return this;
  }
}

class MockNode {
  type = "";
  gain = new MockParam();
  frequency = new MockParam();
  detune = new MockParam();
  Q = new MockParam();
  pan = new MockParam();
  delayTime = new MockParam();
  curve: any = null;
  oversample = "none";
  buffer: any = null;
  loop = false;
  onended: (() => void) | null = null;
  constructor(public kind: string) {}
  connect(target: any) {
    return target;
  }
  disconnect() {}
  start() {}
  stop() {}
}

class MockAudioContext {
  sampleRate = 48000;
  currentTime = 0;
  oscs: MockNode[] = [];
  destination = new MockNode("destination");
  createGain() {
    return new MockNode("gain");
  }
  createBiquadFilter() {
    return new MockNode("biquad");
  }
  createWaveShaper() {
    return new MockNode("shaper");
  }
  createStereoPanner() {
    return new MockNode("panner");
  }
  createDelay() {
    return new MockNode("delay");
  }
  createOscillator() {
    const osc = new MockNode("osc");
    this.oscs.push(osc);
    return osc;
  }
  createBuffer(channels: number, length: number, sampleRate: number) {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      getChannelData: (c: number) => data[c],
    };
  }
  createBufferSource() {
    return new MockNode("source");
  }
}

test("buildDetuneCurve returns null for flat notes and computes curve shapes accurately", () => {
  assert.equal(buildDetuneCurve(60, 1.0, undefined), null);
  assert.equal(buildDetuneCurve(60, 1.0, { slideToMidi: 60 }), null);
  assert.equal(buildDetuneCurve(60, 1.0, { pitchCurve: [0, 0, 0] }), null);

  const lin = buildDetuneCurve(36, 1.0, { slideToMidi: 48, slideCurve: "linear" })!;
  assert.equal(lin.length, 2);
  assert.deepEqual(lin[0], { timeOffset: 0, cents: 0 });
  assert.deepEqual(lin[1], { timeOffset: 1.0, cents: 1200 });

  const expDefault = buildDetuneCurve(36, 1.0, { slideToMidi: 48 })!;
  assert.equal(expDefault[0].cents, 0);
  assert.equal(expDefault[expDefault.length - 1].cents, 1200);
  const midExp = expDefault[Math.floor(expDefault.length / 2)];
  assert.ok(midExp.cents > 0 && midExp.cents < 600, `exp midpoint ${midExp.cents} should lag linear`);

  const ease = buildDetuneCurve(36, 1.0, { slideToMidi: 48, slideCurve: "ease" })!;
  const midEase = ease[Math.floor(ease.length / 2)];
  assert.ok(Math.abs(midEase.cents - 600) < 1e-6);

  const late = buildDetuneCurve(48, 2.0, { slideToMidi: 36, slideCurve: "late" })!;
  assert.equal(late[0].timeOffset, 0);
  assert.equal(late[0].cents, 0);
  assert.ok(Math.abs(late[1].timeOffset - 1.1) < 1e-9);
  assert.equal(late[1].cents, 0);
  assert.equal(late[late.length - 1].timeOffset, 2.0);
  assert.equal(late[late.length - 1].cents, -1200);

  const custom = buildDetuneCurve(60, 1.2, { pitchCurve: [0, 0, 2, 7] })!;
  assert.equal(custom.length, 4);
  assert.ok(Math.abs(custom[0].timeOffset - 0) < 1e-9);
  assert.ok(Math.abs(custom[1].timeOffset - 0.4) < 1e-9);
  assert.ok(Math.abs(custom[2].timeOffset - 0.8) < 1e-9);
  assert.ok(Math.abs(custom[3].timeOffset - 1.2) < 1e-9);
  assert.deepEqual(
    custom.map((p) => p.cents),
    [0, 0, 200, 700]
  );
});

test("triggerProSynthVoice applies detune pitch curve across all pitched oscillators (OscA unison, OscB, FM, Sub, Shimmer) while keeping LFO unaffected", () => {
  resetSynthGlideState();
  const ctx = new MockAudioContext();
  // Enable all oscillator layers: 3 unison OscA, OscB, FM modOsc, Sub, Shimmer, and LFO
  triggerProSynthVoice(
    ctx as any,
    ctx.destination as any,
    48,
    "junoPad",
    1.0,
    0.5,
    0.8,
    {
      unisonVoices: 3,
      unisonDetune: 20,
      oscADetune: 5,
      oscALevel: 0.8,
      oscBLevel: 0.5,
      oscBDetune: -7,
      fmAmount: 40,
      subLevel: 0.6,
      shimmerMix: 0.4,
      lfoDepth: 0.3,
      lfoRate: 2.0,
      lfoTarget: "filter",
    },
    "test-track",
    { pitchCurve: [0, 3, 12] }
  );

  // Expected oscillators: 1 LFO + 1 FM mod + 3 OscA + 1 OscB + 1 Sub + 1 Shimmer = 8
  assert.equal(ctx.oscs.length, 8);
  const [lfoOsc, ...pitchedOscs] = ctx.oscs;

  // LFO frequency is 2 Hz and must not receive note detune ramps
  assert.equal(lfoOsc.frequency.events[0].value, 2.0);
  assert.equal(lfoOsc.detune.events.length, 0);

  // Every pitched oscillator must ramp +1200 cents on top of its own base detune
  const expectedBaseDetunes = [
    0, // FM modOsc
    5 - 20, // OscA voice 0
    5, // OscA voice 1
    5 + 20, // OscA voice 2
    -7, // OscB
    0, // Sub
    0, // Shimmer
  ];
  pitchedOscs.forEach((osc, idx) => {
    const base = expectedBaseDetunes[idx];
    assert.equal(osc.detune.events.length, 3, `osc ${idx} should have 3 detune points`);
    assert.equal(osc.detune.events[0].method, "setValueAtTime");
    assert.equal(osc.detune.events[0].value, base + 0);
    assert.equal(osc.detune.events[0].time, 0.5);
    assert.equal(osc.detune.events[1].method, "linearRamp");
    assert.equal(osc.detune.events[1].value, base + 300);
    assert.equal(osc.detune.events[1].time, 1.0);
    assert.equal(osc.detune.events[2].method, "linearRamp");
    assert.equal(osc.detune.events[2].value, base + 1200);
    assert.equal(osc.detune.events[2].time, 1.5);
  });
});

test("sanitizeSynthStep, sanitizeLoadedArrangement, and validateProjectState handle pitch-bend fields cleanly", () => {
  const plain = sanitizeSynthStep({ step: 0, midi: 48, velocity: 0.9, lengthSteps: 4 });
  assert.deepEqual(plain, { step: 0, midi: 48, velocity: 0.9, lengthSteps: 4 });
  assert.equal("slideToMidi" in plain, false);
  assert.equal("slideCurve" in plain, false);
  assert.equal("pitchCurve" in plain, false);
  assert.equal(pitchModFromStep(plain), undefined);

  const sliding = sanitizeSynthStep({
    step: 4,
    midi: 36,
    velocity: 0.85,
    lengthSteps: 8,
    slideToMidi: 48,
    slideCurve: "late",
    pitchCurve: [0, 0, 2, 7],
  });
  assert.equal(sliding.slideToMidi, 48);
  assert.equal(sliding.slideCurve, "late");
  assert.deepEqual(sliding.pitchCurve, [0, 0, 2, 7]);
  assert.deepEqual(pitchModFromStep(sliding), {
    slideToMidi: 48,
    slideCurve: "late",
    pitchCurve: [0, 0, 2, 7],
  });

  const synthTrack: DawTrack = {
    id: "synth-1",
    name: "808",
    type: "synth",
    color: "#fff",
    volume: 1,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    synthVoice: "moog808",
    synthSteps: [plain, sliding],
  };

  const sanitized = sanitizeLoadedArrangement({
    bpm: 120,
    bars: 4,
    tracks: [synthTrack],
    fxBuses: [{ id: "fx-1" }],
  });
  assert.equal(sanitized.tracks[0].synthSteps?.length, 2);
  assert.equal(sanitized.tracks[0].synthSteps?.[1].slideToMidi, 48);
  assert.equal(sanitized.tracks[0].synthSteps?.[1].slideCurve, "late");

  const valid = validateProjectState({
    bpm: 120,
    bars: 4,
    slices: [],
    tracks: sanitized.tracks,
    fxBuses: [{ id: "fx-1", name: "Main", color: "#fff", volume: 1, muted: false, graph: { nodes: [], connections: [] } }],
    controllers: [],
  });
  assert.equal(valid.errors.length, 0);
  assert.equal(valid.warnings.length, 0);
});
