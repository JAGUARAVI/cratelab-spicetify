import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTOTUNE_LIVE_LIMITS,
  AutotuneProcessor,
  PitchTracker,
  autotuneMinConfidence,
  autotuneYinThreshold,
  createAutotuneAudioNode,
  onePoleCoefficient,
  selectAutotuneTarget,
} from "../../src/autotune/live";
import { detectPitchYin } from "../../src/autotune/pitch";
import { AUTOTUNE_DEFAULT_PARAMS, AutotuneParams } from "../../src/autotune/types";
import { createDspNode } from "../../src/audio/NodeGraphEngine";
import { createDefaultParams, NODE_DEFINITIONS } from "../../src/audio/NodeDefinitions";

const SR = 48000;
const BLOCK = 256;

function params(overrides: Partial<AutotuneParams> = {}): AutotuneParams {
  return {
    mode: "chromatic",
    key: 0,
    scale: "chromatic",
    retuneMs: 0,
    humanize: 0,
    transitionMs: 0,
    vibrato: 0,
    formantSemitones: 0,
    mix: 1,
    transposeSemitones: 0,
    tracking: 0.8,
    rangeSemitones: 12,
    ...overrides,
  };
}

function sine(frequency: number, length: number, amplitude = 0.4): Float32Array {
  const out = new Float32Array(length);
  let phase = 0;
  for (let i = 0; i < length; i++) {
    phase += (2 * Math.PI * frequency) / SR;
    out[i] = amplitude * Math.sin(phase);
  }
  return out;
}

function vibratoSine(length: number, cents = 30, rate = 5.5): Float32Array {
  const out = new Float32Array(length);
  let phase = 0;
  for (let i = 0; i < length; i++) {
    const t = i / SR;
    const current = 220 * Math.pow(2, (cents * Math.sin(2 * Math.PI * rate * t)) / 1200);
    phase += (2 * Math.PI * current) / SR;
    out[i] = 0.4 * Math.sin(phase);
  }
  return out;
}

function renderTone(
  input: Float32Array,
  processorParams: AutotuneParams,
  right?: Float32Array
): { left: Float32Array; right: Float32Array; processor: AutotuneProcessor } {
  const processor = new AutotuneProcessor(SR);
  processor.setParams(processorParams);
  const left = new Float32Array(input.length);
  const rightOut = new Float32Array(input.length);
  for (let offset = 0; offset < input.length; offset += BLOCK) {
    const n = Math.min(BLOCK, input.length - offset);
    const inL = input.subarray(offset, offset + n);
    const inR = right ? right.subarray(offset, offset + n) : inL;
    const outL = left.subarray(offset, offset + n);
    const outR = rightOut.subarray(offset, offset + n);
    processor.processSamples(inL, inR, outL, outR, n);
  }
  return { left, right: rightOut, processor };
}

function estimateAtEnd(signal: Float32Array, window = 8192) {
  return detectPitchYin(signal.subarray(signal.length - window), SR, { windowSize: window });
}

function midiSpread(signal: Float32Array): number {
  const mids: number[] = [];
  for (let start = Math.floor(SR * 0.8); start < signal.length - 2048; start += 128) {
    const estimate = detectPitchYin(signal.subarray(start, start + 2048), SR, {
      windowSize: 2048,
    });
    if (estimate) mids.push(estimate.midi);
  }
  return Math.max(...mids) - Math.min(...mids);
}

test("retune smoothing uses retuneMs as time to 50 percent", () => {
  const coefficient = onePoleCoefficient(50, SR);
  let value = 0;
  const steps = Math.round(0.05 * SR);
  for (let i = 0; i < steps; i++) value += (1 - value) * coefficient;
  assert.ok(Math.abs(value - 0.5) < 0.01, `value after 50 ms was ${value}`);
  assert.equal(onePoleCoefficient(0, SR), 1);
  assert.ok(autotuneMinConfidence(0) > autotuneMinConfidence(1));
  assert.ok(autotuneYinThreshold(0) > autotuneYinThreshold(1));
});

test("target selection uses scale, range, transpose and hysteresis", () => {
  const cMajor = {
    mode: "scale" as const,
    key: 0,
    scale: "major" as const,
    rangeSemitones: 2,
    transposeSemitones: 0,
  };
  assert.equal(selectAutotuneTarget(60.2, cMajor, null, 1), 60);
  // C#4 is a tie between C4 and D4; the shared contract resolves upward.
  assert.equal(selectAutotuneTarget(61, cMajor, null, 1), 62);
  // Hysteresis holds the current target until the new one is clearly closer.
  assert.equal(selectAutotuneTarget(60.49, cMajor, 60, 1), 60);
  assert.equal(selectAutotuneTarget(61.5, cMajor, 60, 1), 62);
  assert.equal(selectAutotuneTarget(66, { ...cMajor, rangeSemitones: 0.5 }, null, 1), null);
  assert.equal(
    selectAutotuneTarget(60.2, { ...cMajor, transposeSemitones: 2 }, null, 1),
    62
  );
  // Transpose is a musical shift, not correction error: a narrow range still
  // allows an octave transpose.
  assert.equal(
    selectAutotuneTarget(
      60.2,
      { ...cMajor, rangeSemitones: 0.5, transposeSemitones: 12 },
      null,
      1
    ),
    72
  );
  assert.equal(selectAutotuneTarget(60.2, cMajor, null, 0), null);
});

test("preallocated YIN tracker follows steady and gliding monophonic pitch", () => {
  const tracker = new PitchTracker(SR);
  let phase = 0;
  let last = 0;
  let analyses = 0;
  for (let i = 0; i < SR; i++) {
    const frequency = i < SR / 2 ? 220 : 330;
    phase += (2 * Math.PI * frequency) / SR;
    if (tracker.push(0.4 * Math.sin(phase))) {
      analyses++;
      if (tracker.voiced) last = tracker.frequency;
    }
  }
  assert.ok(analyses > 100, `expected many analyses, got ${analyses}`);
  assert.ok(Math.abs(last - 330) < 2, `tracked ${last} Hz`);
  assert.ok(tracker.confidence > 0.8);

  const silent = new PitchTracker(SR);
  for (let i = 0; i < SR / 4; i++) silent.push(0);
  assert.equal(silent.voiced, false);
  assert.equal(silent.confidence, 0);
});

test("processor corrects a detuned chromatic note and reports real state", () => {
  const input = sine(445.1, Math.round(SR * 1.5));
  const { left, processor } = renderTone(input, params());
  const estimate = estimateAtEnd(left);
  assert.ok(estimate, "output pitch missing");
  assert.ok(Math.abs(estimate!.frequency - 440) < 1.2, `output was ${estimate!.frequency}`);
  const state = processor.getState();
  assert.equal(state.targetMidi, 69);
  assert.ok(Math.abs(state.detectedFrequency - 445.1) < 1);
  assert.ok(Math.abs(state.ratio - 440 / 445.1) < 0.002);
  assert.ok(state.latencySamples > 0);
  assert.ok(state.latencySamples < AUTOTUNE_LIVE_LIMITS.analysisSeconds * SR);
  assert.equal(state.formantSupported, false);
  assert.equal(state.formantSemitones, 0);
});

test("processor targets the active key/scale and applies transpose", () => {
  const input = sine(277.1826, Math.round(SR * 1.5)); // C#4
  const { left } = renderTone(
    input,
    params({ mode: "scale", key: 0, scale: "major", rangeSemitones: 12 })
  );
  const estimate = estimateAtEnd(left);
  // C#4 in C major is a tie; the contract resolves upward to D4.
  assert.ok(estimate && Math.abs(estimate.frequency - 293.6648) < 1.5, `got ${estimate?.frequency}`);

  const transposed = renderTone(
    input,
    params({
      mode: "scale",
      key: 0,
      scale: "major",
      rangeSemitones: 2,
      transposeSemitones: 2,
    })
  );
  const transposedEstimate = estimateAtEnd(transposed.left);
  assert.ok(
    transposedEstimate && Math.abs(transposedEstimate.frequency - 329.6276) < 1.5,
    `got ${transposedEstimate?.frequency}`
  );
});

test("vibrato amount preserves or flattens measured pitch modulation", () => {
  const input = vibratoSine(SR * 2);
  const flat = renderTone(input, params({ retuneMs: 0, vibrato: 0 }));
  const preserved = renderTone(input, params({ retuneMs: 0, vibrato: 1 }));
  const flatSpread = midiSpread(flat.left);
  const preservedSpread = midiSpread(preserved.left);
  assert.ok(preservedSpread > 0.3, `preserved spread ${preservedSpread}`);
  assert.ok(flatSpread < preservedSpread * 0.55, `${flatSpread} vs ${preservedSpread}`);
});

test("humanize relaxes correction and correction range passes notes through", () => {
  // C#4 in C major is corrected up to D4 (one semitone).
  const input = sine(277.1826, Math.round(SR * 1.2));
  const plain = renderTone(
    input,
    params({ mode: "scale", key: 0, scale: "major", rangeSemitones: 12 })
  );
  const humanized = renderTone(
    input,
    params({
      mode: "scale",
      key: 0,
      scale: "major",
      rangeSemitones: 12,
      humanize: 1,
    })
  );
  const plainCorrection = Math.abs(plain.processor.getState().correctionSemitones);
  const humanizedCorrection = Math.abs(humanized.processor.getState().correctionSemitones);
  assert.ok(humanizedCorrection < plainCorrection, `${humanizedCorrection} vs ${plainCorrection}`);
  assert.ok(humanizedCorrection > plainCorrection * 0.7);

  // F4 + 50 cents sits 1.5 semitones from E4/G4 in C major pentatonic, outside
  // a one-semitone correction range.
  const outOfRangeFrequency = 440 * Math.pow(2, (65.5 - 69) / 12);
  const outOfRangeInput = sine(outOfRangeFrequency, Math.round(SR * 1.2));
  const outOfRange = renderTone(
    outOfRangeInput,
    params({ mode: "scale", key: 0, scale: "pentatonic", rangeSemitones: 1 })
  );
  assert.equal(outOfRange.processor.getState().targetMidi, null);
  const estimate = estimateAtEnd(outOfRange.left);
  assert.ok(
    estimate && Math.abs(estimate.frequency - outOfRangeFrequency) < 2,
    `got ${estimate?.frequency}`
  );
});

test("processor glides to a new target note after a pitch change", () => {
  const first = sine(220, Math.round(SR * 0.5));
  const second = sine(330, Math.round(SR * 0.9));
  const input = new Float32Array(first.length + second.length);
  input.set(first, 0);
  input.set(second, first.length);
  const result = renderTone(input, params({ retuneMs: 10, transitionMs: 30 }));
  const estimate = estimateAtEnd(result.left);
  assert.ok(estimate && Math.abs(estimate.frequency - 330) < 2, `got ${estimate?.frequency}`);
  assert.equal(result.processor.getState().targetMidi, 64); // E4
  let peak = 0;
  for (let i = 0; i < result.left.length; i++) {
    assert.ok(Number.isFinite(result.left[i]));
    peak = Math.max(peak, Math.abs(result.left[i]));
  }
  assert.ok(peak < 1, `peak ${peak}`);
});

test("mix at zero is an exact dry passthrough", () => {
  const length = 1024;
  const input = new Float32Array(length);
  const right = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    input[i] = Math.sin(i * 0.021) * 0.7;
    right[i] = Math.cos(i * 0.033) * 0.3;
  }
  const processor = new AutotuneProcessor(SR);
  processor.setParams(params({ mix: 0 }));
  const outL = new Float32Array(length);
  const outR = new Float32Array(length);
  processor.processSamples(input, right, outL, outR, length);
  for (let i = 0; i < length; i++) {
    assert.equal(outL[i], input[i]);
    assert.equal(outR[i], right[i]);
  }
});

test("silence and unvoiced noise stay finite and do not explode", () => {
  const silence = new Float32Array(BLOCK);
  const outL = new Float32Array(BLOCK);
  const outR = new Float32Array(BLOCK);
  const processor = new AutotuneProcessor(SR);
  processor.setParams(params());
  for (let block = 0; block < 20; block++) {
    processor.processSamples(silence, silence, outL, outR, BLOCK);
    for (let i = 0; i < BLOCK; i++) {
      assert.equal(outL[i], 0);
      assert.equal(outR[i], 0);
    }
  }

  // Deterministic white noise: unvoiced input may pass through but must not
  // produce NaN/Inf or gain.
  let seed = 1234567;
  const noise = new Float32Array(BLOCK);
  const noiseOut = new Float32Array(BLOCK);
  let inputEnergy = 0;
  let outputEnergy = 0;
  for (let block = 0; block < 200; block++) {
    for (let i = 0; i < BLOCK; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      noise[i] = ((seed / 0xffffffff) * 2 - 1) * 0.15;
      inputEnergy += noise[i] * noise[i];
    }
    processor.processSamples(noise, noise, noiseOut, noiseOut, BLOCK);
    for (let i = 0; i < BLOCK; i++) {
      assert.ok(Number.isFinite(noiseOut[i]));
      outputEnergy += noiseOut[i] * noiseOut[i];
    }
  }
  assert.ok(outputEnergy < inputEnergy * 2, `${outputEnergy} vs ${inputEnergy}`);
});

test("stereo correction keeps both channels at the same corrected pitch", () => {
  const left = sine(223.3, Math.round(SR * 1.2));
  const right = new Float32Array(left.length);
  for (let i = 0; i < left.length; i++) {
    right[i] = 0.3 * Math.sin((2 * Math.PI * 223.3 * i) / SR + 0.7);
  }
  const result = renderTone(left, params({ retuneMs: 5 }), right);
  const leftEstimate = estimateAtEnd(result.left);
  const rightEstimate = estimateAtEnd(result.right);
  assert.ok(leftEstimate && rightEstimate);
  assert.ok(Math.abs(leftEstimate!.frequency - 220) < 1.5);
  assert.ok(Math.abs(rightEstimate!.frequency - 220) < 1.5);
  let leftEnergy = 0;
  let rightEnergy = 0;
  for (let i = SR / 2; i < result.left.length; i++) {
    leftEnergy += result.left[i] * result.left[i];
    rightEnergy += result.right[i] * result.right[i];
  }
  assert.ok(leftEnergy > 0 && rightEnergy > 0);
});

test("createDspNode builds a working ScriptProcessor node with shared params", () => {
  class FakeScriptProcessor {
    kind = "script";
    onaudioprocess: ((event: any) => void) | null = null;
    connect() {
      return this;
    }
    disconnect() {}
  }
  class FakeContext {
    sampleRate = SR;
    createScriptProcessor() {
      return new FakeScriptProcessor();
    }
  }
  const ctx = new FakeContext();
  const node = createDspNode(
    ctx as unknown as BaseAudioContext,
    {
      id: "tune",
      type: "autotune",
      label: "Auto-Tune",
      x: 0,
      y: 0,
      bypassed: false,
      params: createDefaultParams("autotune"),
    },
    120
  );
  const script = node.inputs[0] as unknown as FakeScriptProcessor;
  assert.equal(script.kind, "script");
  assert.equal(node.output, node.inputs[0]);
  assert.ok(node.autotune instanceof AutotuneProcessor, "processor is exposed to the tuner");
  assert.ok(script.onaudioprocess, "ScriptProcessor handler is installed");

  const frames = AUTOTUNE_LIVE_LIMITS.blockFrames;
  const inL = sine(445.1, frames);
  const inR = new Float32Array(inL);
  const outL = new Float32Array(frames);
  const outR = new Float32Array(frames);
  script.onaudioprocess!({
    inputBuffer: {
      length: frames,
      numberOfChannels: 2,
      getChannelData: (ch: number) => (ch === 0 ? inL : inR),
    },
    outputBuffer: {
      length: frames,
      numberOfChannels: 2,
      getChannelData: (ch: number) => (ch === 0 ? outL : outR),
    },
  });
  assert.ok(outL.some((value) => value !== 0), "node processes real audio");

  node.updateParams({ ...createDefaultParams("autotune"), mix: 0, retuneMs: 40 });
  assert.ok(NODE_DEFINITIONS.autotune.params.some((spec) => spec.key === "retuneMs"));
  node.dispose();
});

test("autotune node definition exposes the shared parameter contract", () => {
  const def = NODE_DEFINITIONS.autotune;
  const keys = new Set(def.params.map((spec) => spec.key));
  // Live mode intentionally omits formantSemitones; every other shared control
  // is a real node parameter.
  for (const key of [
    "mode",
    "key",
    "scale",
    "retuneMs",
    "transitionMs",
    "humanize",
    "vibrato",
    "rangeSemitones",
    "transposeSemitones",
    "tracking",
    "mix",
  ]) {
    assert.ok(keys.has(key), `missing ${key}`);
  }
  assert.equal(
    def.params.find((spec) => spec.key === "retuneMs")!.defaultValue,
    AUTOTUNE_DEFAULT_PARAMS.retuneMs
  );
});

test("createAutotuneAudioNode rejects contexts without ScriptProcessor support", () => {
  assert.throws(
    () => createAutotuneAudioNode({ sampleRate: SR } as unknown as BaseAudioContext, params()),
    /ScriptProcessorNode/
  );
});
