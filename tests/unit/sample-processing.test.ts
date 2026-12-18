import test from "node:test";
import assert from "node:assert/strict";
import {
  formantShiftChannels,
  measureChannels,
  phaseVocoderTimeStretch,
  pitchShiftChannels,
  resampleByStep,
  resampleChannels,
  timeStretchChannels,
  wsolaTimeStretch,
} from "../../src/sampler/timeStretch";
import {
  SampleEditStack,
  applySampleEdits,
  createAudioBufferFromChannels,
  describeSampleEdit,
  makeSampleEditId,
} from "../../src/sampler/sampleEdits";
import { quantizeChannels, pcmToInterleavedBytes } from "../../src/sampler/quantize";

const SR = 48000;

function sine(freq: number, seconds: number, amplitude = 0.5, sampleRate = SR): Float32Array {
  const length = Math.round(seconds * sampleRate);
  const data = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    data[i] = amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  return data;
}

function tonePower(data: Float32Array, freq: number, sampleRate = SR, startSec = 0.1): number {
  const from = Math.min(data.length, Math.floor(startSec * sampleRate));
  let re = 0;
  let im = 0;
  for (let i = from; i < data.length; i++) {
    const phase = (2 * Math.PI * freq * (i - from)) / sampleRate;
    re += data[i] * Math.cos(phase);
    im += data[i] * Math.sin(phase);
  }
  return (re * re + im * im) / Math.max(1, data.length - from);
}

function spectralCentroid(
  data: Float32Array,
  sampleRate = SR,
  minHz = 100,
  maxHz = 3500,
  stepHz = 25
): number {
  let weighted = 0;
  let total = 0;
  for (let hz = minHz; hz <= maxHz; hz += stepHz) {
    const power = Math.sqrt(tonePower(data, hz, sampleRate, 0.2));
    weighted += hz * power;
    total += power;
  }
  return total > 0 ? weighted / total : 0;
}

test("WSOLA time stretch changes duration but not pitch", () => {
  const input = sine(220, 1);
  const stretched = wsolaTimeStretch(input, SR, 2);
  assert.ok(Math.abs(stretched.length - 2 * input.length) <= 2);
  const p220 = tonePower(stretched, 220);
  const p440 = tonePower(stretched, 440);
  assert.ok(p220 > p440 * 20, `220 power ${p220} vs 440 ${p440}`);
  const measure = measureChannels([stretched]);
  assert.ok(measure.rms > 0.15 && measure.rms < 0.6);
});

test("phase-vocoder time stretch changes duration and preserves a tone", () => {
  const input = sine(330, 0.8);
  const stretched = phaseVocoderTimeStretch(input, SR, 1.5);
  assert.ok(Math.abs(stretched.length - Math.round(input.length * 1.5)) <= 2);
  const p330 = tonePower(stretched, 330);
  const p660 = tonePower(stretched, 660);
  assert.ok(p330 > p660 * 10, `330 power ${p330} vs 660 ${p660}`);
});

test("timeStretchChannels supports stereo and both methods", () => {
  const left = sine(220, 0.5);
  const right = sine(440, 0.5);
  for (const method of ["wsola", "phase-vocoder"] as const) {
    const out = timeStretchChannels([left, right], SR, 0.5, { method });
    assert.equal(out.length, 2);
    assert.ok(Math.abs(out[0].length - Math.round(left.length * 0.5)) <= 2);
    assert.ok(Math.abs(out[1].length - Math.round(right.length * 0.5)) <= 2);
  }
});

test("pitch shift moves a 220 Hz tone to 440 Hz at the same duration", () => {
  const input = sine(220, 0.8);
  for (const method of ["wsola", "phase-vocoder"] as const) {
    const shifted = pitchShiftChannels([input], SR, 12, { method })[0];
    assert.ok(Math.abs(shifted.length - input.length) <= 4);
    const p220 = tonePower(shifted, 220);
    const p440 = tonePower(shifted, 440);
    assert.ok(p440 > p220 * 8, `${method}: 440 ${p440} vs 220 ${p220}`);
  }
});

test("formant shift raises the spectral envelope without moving the fundamental", () => {
  // Harmonic source with a formant-ish bump around 800 Hz.
  const seconds = 0.8;
  const length = Math.round(seconds * SR);
  const input = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    let sample = 0;
    for (let h = 1; h <= 31; h++) {
      const freq = 100 * h;
      const env = Math.exp(-Math.pow((freq - 800) / 280, 2));
      sample += env * Math.sin((2 * Math.PI * freq * i) / SR + h * 0.03);
    }
    input[i] = sample * 0.12;
  }
  const before = spectralCentroid(input);
  const shifted = formantShiftChannels([input], SR, 12)[0];
  const after = spectralCentroid(shifted);
  assert.ok(after > before * 1.15, `centroid before ${before.toFixed(1)} after ${after.toFixed(1)}`);
  // The 100 Hz fundamental is still present and dominant over a non-harmonic
  // neighbour, proving pitch was not resampled up an octave.
  const fundamental = tonePower(shifted, 100);
  const neighbour = tonePower(shifted, 150);
  assert.ok(fundamental > neighbour * 2);
});

test("resampleByStep shortens and resampleChannels changes the rate", () => {
  const input = sine(100, 0.05);
  const faster = resampleByStep(input, 2);
  assert.ok(Math.abs(faster.length - input.length / 2) <= 2);
  const resampled = resampleChannels([input, input], SR, 24000);
  assert.equal(resampled.sampleRate, 24000);
  assert.ok(Math.abs(resampled.channels[0].length - input.length / 2) <= 1);
});

test("TPDF dither is deterministic, bounded and noisy on silence", () => {
  const silence = [new Float32Array(512)];
  const none = quantizeChannels(silence, { bits: 16, dither: "none" });
  assert.ok(none.data[0].every((value) => value === 0));
  const a = quantizeChannels(silence, { bits: 16, dither: "tpdf", seed: 7 });
  const b = quantizeChannels(silence, { bits: 16, dither: "tpdf", seed: 7 });
  assert.deepEqual(Array.from(a.data[0]), Array.from(b.data[0]));
  let peak = 0;
  for (const value of a.data[0]) peak = Math.max(peak, Math.abs(value));
  assert.ok(peak >= 1 && peak <= 2, `TPDF peak ${peak} should be ~1 LSB`);
  const shaped = quantizeChannels(silence, { bits: 16, dither: "tpdf-shaped", seed: 7 });
  assert.ok(shaped.data[0].some((value) => value !== 0));
  const bytes = pcmToInterleavedBytes(shaped);
  assert.equal(bytes.length, 512 * 2);
});

test("quantize edit applies real bit depth and dither without touching the source", () => {
  const source = [sine(220, 0.1)];
  const pristine = source[0].slice();
  const result = applySampleEdits(source, SR, [
    { id: "q", type: "quantize", bits: 8, dither: "tpdf-shaped", seed: 11 },
  ]);
  assert.deepEqual(Array.from(source[0]), Array.from(pristine));
  assert.equal(result.channels[0].length, pristine.length);
  let peak = 0;
  const step = 1 / 127;
  for (const value of result.channels[0]) {
    peak = Math.max(peak, Math.abs(value));
    // 8-bit quantisation lands on 1/127 grid (dither/shaping can move one LSB).
    const grid = Math.round(value / step) * step;
    assert.ok(Math.abs(value - grid) <= step * 2.1, `off grid: ${value}`);
  }
  assert.ok(peak > 0.1 && peak <= 1);
});

test("non-destructive edit commands never mutate the source", () => {
  const source = [sine(200, 0.2)];
  const original = source[0].slice();
  const edits = [
    { id: makeSampleEditId(), type: "gain" as const, db: -6 },
    { id: makeSampleEditId(), type: "reverse" as const },
    { id: makeSampleEditId(), type: "fade" as const, fadeInSec: 0.01, fadeOutSec: 0.02, curve: "equal-power" as const },
  ];
  const result = applySampleEdits(source, SR, edits);
  assert.deepEqual(Array.from(source[0]), Array.from(original));
  assert.notEqual(result.channels[0], source[0]);
  assert.equal(result.channels[0].length, original.length);
  assert.ok(result.peak < 0.5);
  assert.ok(result.durationSec > 0.19);
});

test("trim, stretch, pitch and resample compose in order", () => {
  const source = [sine(220, 1)];
  const result = applySampleEdits(source, SR, [
    { id: "t", type: "trim", startSec: 0.1, endSec: 0.5 },
    { id: "s", type: "timeStretch", ratio: 2, method: "wsola" },
    { id: "p", type: "pitchShift", semitones: 12, method: "wsola" },
    { id: "r", type: "resample", targetRate: 24000 },
  ]);
  assert.equal(result.sampleRate, 24000);
  // 0.4s * 2 stretch = 0.8s at 48k, then resample to 24k halves the frames.
  assert.ok(Math.abs(result.channels[0].length - Math.round(0.8 * 24000)) < 200);
  assert.ok(result.durationSec > 0.7 && result.durationSec < 0.9);
});

test("edit stack supports undo/redo and descriptions", () => {
  const stack = new SampleEditStack();
  const edit = { id: "e1", type: "reverse" as const };
  stack.push(edit);
  assert.equal(stack.canUndo(), true);
  assert.equal(stack.undo().length, 0);
  assert.equal(stack.canRedo(), true);
  assert.equal(stack.redo().length, 1);
  stack.clear();
  assert.equal(stack.list().length, 0);
  assert.match(describeSampleEdit({ id: "x", type: "pitchShift", semitones: 12, method: "wsola" }), /\+12.00 st/);
});

test("createAudioBufferFromChannels creates a real buffer in a stub context", () => {
  const channels = [sine(100, 0.01), sine(100, 0.01)];
  const fake = {
    createBuffer: (numberOfChannels: number, length: number, sampleRate: number) => {
      const data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
      return {
        numberOfChannels,
        length,
        sampleRate,
        getChannelData: (ch: number) => data[ch],
      };
    },
  };
  const buffer = createAudioBufferFromChannels(
    fake as unknown as BaseAudioContext,
    channels,
    SR
  );
  assert.equal(buffer.numberOfChannels, 2);
  assert.equal(buffer.length, channels[0].length);
  assert.equal(buffer.sampleRate, SR);
});
