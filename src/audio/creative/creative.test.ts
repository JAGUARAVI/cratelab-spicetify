import test from "node:test";
import assert from "node:assert/strict";
import {
  bitcrushBuffer,
  convolveDirect,
  convolveFFT,
  detectPitchYin,
  granularBuffer,
  harmonicDistortion,
  hzToMidi,
  pitchCorrectBuffer,
  rms,
  saturateBuffer,
  spectralBuffer,
  toneMagnitude,
  vocoderBuffer,
} from "./dsp";
import {
  CONVOLUTION_SPACES,
  IR_ASSETS,
  IR_LIST,
  isIrId,
} from "./irAssets";
import { analyzeIr, loadIrPcm } from "./ir";
import { decodeDataUrl, decodeWav, resampleChannels } from "./wav";
import { NODE_DEFINITIONS, NODE_PRESETS } from "../NodeDefinitions";
import type { NodeType } from "../../types";
import {
  automatableParams,
  effectiveNodeParamsAtBeat,
  evalFxAutomationLane,
  fxParamTargetId,
  listFxAutomationTargets,
  makeFxParamLane,
  moveFxParamPoint,
  removeFxParamPoint,
  addFxParamPoint,
  paramValueToNorm,
  normToParamValue,
} from "./fxAutomation";
import { CREATIVE_WORKLET_SOURCE } from "./creativeWorkletSource";
import { graphNeedsCreativeWorklets, nodeTypeNeedsCreativeWorklet } from "./worklets";

const SR = 48000;

function sine(hz: number, seconds: number, amplitude = 0.5, detuneCents = 0, sr = SR): Float32Array {
  const length = Math.round(seconds * sr);
  const freq = hz * Math.pow(2, detuneCents / 1200);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * freq * i) / sr);
  return out;
}

function seededNoise(length: number, seed = 12345): Float32Array {
  let rng = seed >>> 0;
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    out[i] = (rng / 4294967296) * 2 - 1;
  }
  return out;
}

function dominantHz(samples: Float32Array, candidates: number[], sr = SR, start = 4096): number {
  let best = candidates[0];
  let bestMag = -1;
  for (const hz of candidates) {
    const mag = toneMagnitude(samples, sr, hz, start, 8192);
    if (mag > bestMag) {
      bestMag = mag;
      best = hz;
    }
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* Real IR assets                                                      */
/* ------------------------------------------------------------------ */

test("five real, licensed impulse responses ship with complete provenance", () => {
  assert.equal(IR_LIST.length, 5);
  for (const ir of IR_LIST) {
    assert.ok(isIrId(ir.id));
    assert.ok(ir.name.length > 3, ir.id);
    assert.ok(ir.dataUrl.startsWith("data:audio/"), `${ir.id} is an inlined WAV`);
    assert.ok(["MIT", "CC0-1.0"].includes(ir.license), `${ir.id} license`);
    assert.ok(ir.author.length > 3, `${ir.id} author`);
    assert.ok(ir.sourceUrl.startsWith("https://"), `${ir.id} source URL`);
    assert.ok(ir.gain > 0.5 && ir.gain < 3, `${ir.id} gain`);
  }
  assert.equal(CONVOLUTION_SPACES.length, 4);
});

test("IR WAVs decode to real stereo/mono captures with actual energy", () => {
  for (const ir of IR_LIST) {
    const bytes = decodeDataUrl(ir.dataUrl);
    const decoded = decodeWav(bytes);
    assert.equal(decoded.sampleRate, 48000, ir.id);
    assert.equal(decoded.channels.length, ir.channels, ir.id);
    assert.ok(decoded.channels[0].length > 1000, ir.id);
    const analysis = analyzeIr(ir.id);
    assert.ok(analysis.peak > 0.2, `${ir.id} peak ${analysis.peak}`);
    assert.ok(analysis.rms > 0.0005, `${ir.id} rms ${analysis.rms}`);
    assert.ok(analysis.durationSec > 1, `${ir.id} duration`);
    assert.ok(analysis.rt60Sec > 0.05, `${ir.id} tail`);
    assert.ok(analysis.hasDirectSound, `${ir.id} direct sound`);
  }
});

test("impulse response is reproduced exactly by FFT convolution", () => {
  for (const ir of IR_LIST.filter((asset) => asset.kind !== "cabinet")) {
    const pcm = loadIrPcm(ir.id);
    const impulse = new Float32Array(4096);
    impulse[0] = 1;
    const convolved = convolveFFT([impulse, impulse], pcm.channels);
    const expected = pcm.channels[0];
    let dot = 0;
    let aSq = 0;
    let bSq = 0;
    for (let i = 0; i < expected.length; i++) {
      dot += convolved[0][i] * expected[i];
      aSq += convolved[0][i] * convolved[0][i];
      bSq += expected[i] * expected[i];
    }
    const correlation = dot / Math.sqrt(aSq * bSq);
    assert.ok(correlation > 0.9999, `${ir.id} correlation ${correlation}`);
  }
});

test("FFT convolution matches direct convolution for short kernels", () => {
  const input = seededNoise(2048);
  const kernel = new Float32Array(127);
  for (let i = 0; i < kernel.length; i++) kernel[i] = Math.exp(-i / 25) * Math.sin(i * 0.31) * 0.1;
  const direct = convolveDirect(input, kernel);
  const fast = convolveFFT([input], [kernel])[0];
  assert.equal(fast.length, direct.length);
  let maxError = 0;
  for (let i = 0; i < direct.length; i++) {
    maxError = Math.max(maxError, Math.abs(fast[i] - direct[i]));
  }
  assert.ok(maxError < 1e-4, `max error ${maxError}`);
});

/* ------------------------------------------------------------------ */
/* WAV / resampling                                                    */
/* ------------------------------------------------------------------ */

test("windowed-sinc resampling preserves pitch, length and level", () => {
  const input = sine(440, 0.5, 0.6);
  const [resampled] = resampleChannels([input], 48000, 44100);
  assert.equal(resampled.length, Math.round(input.length * (44100 / 48000)));
  const mag440 = toneMagnitude(resampled, 44100, 440, 4096, 8192);
  const mag900 = toneMagnitude(resampled, 44100, 900, 4096, 8192);
  assert.ok(mag440 > mag900 * 8, `440 Hz survived resampling (${mag440} vs ${mag900})`);
  const level = rms(resampled) / rms(input);
  assert.ok(level > 0.92 && level < 1.08, `resampling level ratio ${level}`);
});

test("WAV decoder reads PCM16, PCM24 and float32", () => {
  const makeWav = (bits: number, format: number, values: number[]) => {
    const bytesPerSample = bits / 8;
    const data = new Uint8Array(values.length * bytesPerSample);
    const view = new DataView(data.buffer);
    values.forEach((value, index) => {
      if (format === 3) view.setFloat32(index * 4, value, true);
      else if (bits === 16) view.setInt16(index * 2, Math.round(value * 32767), true);
      else if (bits === 24) {
        const v = Math.round(value * 8388607);
        const p = index * 3;
        data[p] = v & 0xff;
        data[p + 1] = (v >> 8) & 0xff;
        data[p + 2] = (v >> 16) & 0xff;
      }
    });
    const header = new Uint8Array(44);
    const hv = new DataView(header.buffer);
    const write = (offset: number, text: string) => {
      for (let i = 0; i < text.length; i++) header[offset + i] = text.charCodeAt(i);
    };
    write(0, "RIFF");
    hv.setUint32(4, 36 + data.length, true);
    write(8, "WAVE");
    write(12, "fmt ");
    hv.setUint32(16, 16, true);
    hv.setUint16(20, format, true);
    hv.setUint16(22, 1, true);
    hv.setUint32(24, 48000, true);
    hv.setUint32(28, 48000 * bytesPerSample, true);
    hv.setUint16(32, bytesPerSample, true);
    hv.setUint16(34, bits, true);
    write(36, "data");
    hv.setUint32(40, data.length, true);
    const all = new Uint8Array(header.length + data.length);
    all.set(header);
    all.set(data, header.length);
    return all;
  };

  for (const [bits, format] of [
    [16, 1],
    [24, 1],
    [32, 3],
  ] as const) {
    const wav = decodeWav(makeWav(bits, format, [0.5, -0.25, 0.125]));
    assert.equal(wav.sampleRate, 48000);
    assert.equal(wav.channels.length, 1);
    assert.ok(Math.abs(wav.channels[0][0] - 0.5) < 0.01, `${bits}-bit first sample`);
    assert.ok(Math.abs(wav.channels[0][1] + 0.25) < 0.01, `${bits}-bit second sample`);
  }
});

/* ------------------------------------------------------------------ */
/* Pitch detection / correction                                        */
/* ------------------------------------------------------------------ */

test("YIN detects monophonic pitch across the musical range", () => {
  for (const hz of [82.41, 110, 220, 440, 880]) {
    const signal = sine(hz, 0.25, 0.6);
    const result = detectPitchYin(signal, SR, { minHz: 60, maxHz: 1200 });
    assert.ok(result.hz > 0, `${hz} Hz was detected`);
    const cents = 1200 * Math.log2(result.hz / hz);
    assert.ok(Math.abs(cents) < 15, `${hz} Hz error ${cents.toFixed(1)} cents`);
    assert.ok(result.confidence > 0.6, `${hz} Hz confidence ${result.confidence}`);
  }
});

test("pitch correction reports detected and target pitch and shifts the output", () => {
  const detuned = sine(440, 0.8, 0.5, 35);
  const result = pitchCorrectBuffer(detuned, SR, {
    key: 9, // A
    scale: "major",
    strength: 1,
    speed: 0.8,
    tolerance: 5,
    mix: 1,
    hopSize: 512,
    windowSize: 1024,
  });
  assert.ok(result.frames.length > 4, "produced a pitch report timeline");
  const last = result.frames[result.frames.length - 1];
  assert.ok(Math.abs(1200 * Math.log2(last.detectedHz / 440)) < 45, `detected ${last.detectedHz}`);
  assert.ok(Math.abs(1200 * Math.log2(last.targetHz / 440)) < 1, `target ${last.targetHz}`);
  assert.ok(Math.abs(last.correctionCents + 35) < 25, `correction ${last.correctionCents}`);
  assert.equal(last.note, "A4");
  const outputPitch = dominantHz(result.output, [425, 430, 435, 440, 445, 450, 455], SR, 8192);
  assert.ok(Math.abs(1200 * Math.log2(outputPitch / 440)) < 30, `output ${outputPitch} Hz`);
});

/* ------------------------------------------------------------------ */
/* Bitcrusher / saturation                                             */
/* ------------------------------------------------------------------ */

test("bitcrusher quantises to the requested bit depth and holds samples", () => {
  const input = sine(1000, 0.1, 0.9);
  const crushed = bitcrushBuffer(input, { bits: 4, downsample: 8, mix: 1, dither: 0 });
  const step = 1 / Math.pow(2, 4 - 1);
  for (let i = 0; i < 2000; i++) {
    const remainder = Math.abs(crushed[i] / step - Math.round(crushed[i] / step));
    assert.ok(remainder < 1e-3, `sample ${i} is quantised`);
  }
  // 8x sample-and-hold means blocks of eight output samples are identical.
  for (let block = 1; block < 100; block++) {
    for (let i = 1; i < 8; i++) {
      assert.ok(
        Math.abs(crushed[block * 8 + i] - crushed[block * 8]) < 1e-9,
        `block ${block} holds`
      );
    }
  }
  const dry = bitcrushBuffer(input, { bits: 4, downsample: 8, mix: 0 });
  for (let i = 0; i < 500; i++) assert.ok(Math.abs(dry[i] - input[i]) < 1e-7);
});

test("tape and console saturation add measurable harmonics", () => {
  const input = sine(440, 0.5, 0.6);
  const tape = saturateBuffer(input, SR, "tape", { drive: 0.8, toneHz: 16000, mix: 1 });
  const console = saturateBuffer(input, SR, "console", { drive: 0.8, toneHz: 16000, mix: 1 });
  const tapeThd = harmonicDistortion(tape, SR, 440, 7, 4096, 8192);
  const consoleThd = harmonicDistortion(console, SR, 440, 7, 4096, 8192);
  assert.ok(tapeThd > 0.02, `tape THD ${tapeThd}`);
  assert.ok(consoleThd > 0.02, `console THD ${consoleThd}`);
  const dry2 = toneMagnitude(input, SR, 880, 4096, 8192);
  const tape2 = toneMagnitude(tape, SR, 880, 4096, 8192);
  assert.ok(tape2 > dry2 * 5, "saturation generated a second harmonic");
  assert.ok(rms(tape) > 0.02);
});

/* ------------------------------------------------------------------ */
/* Granular / vocoder / spectral                                       */
/* ------------------------------------------------------------------ */

test("granular cloud is non-silent and octave-up grains shift the pitch", () => {
  const input = sine(440, 0.8, 0.5);
  const cloud = granularBuffer(input, SR, {
    position: 0.7,
    grainSeconds: 0.08,
    density: 24,
    pitch: 0,
    spray: 0.2,
    mix: 0.8,
    seed: 7,
  });
  assert.ok(rms(cloud) > 0.03, `cloud rms ${rms(cloud)}`);
  let finite = true;
  for (let i = 0; i < cloud.length; i++) if (!Number.isFinite(cloud[i])) finite = false;
  assert.ok(finite, "granular output is finite");
  const shifted = granularBuffer(input, SR, {
    position: 0.7,
    grainSeconds: 0.08,
    density: 24,
    pitch: 12,
    spray: 0.1,
    mix: 1,
    seed: 7,
  });
  const mag880 = toneMagnitude(shifted, SR, 880, 8192, 8192);
  const mag440 = toneMagnitude(shifted, SR, 440, 8192, 8192);
  assert.ok(mag880 > mag440, `octave grain energy (${mag880} vs ${mag440})`);
});

test("channel vocoder imposes the modulator spectrum on a noise carrier", () => {
  const modulator = sine(440, 0.6, 0.9);
  const carrier = seededNoise(Math.round(0.6 * SR), 99);
  const out = vocoderBuffer(modulator, carrier, SR, {
    bands: 16,
    attack: 0.003,
    release: 0.06,
    shift: 0,
    mix: 1,
  });
  assert.ok(rms(out) > 0.01, `vocoder rms ${rms(out)}`);
  const band440 = toneMagnitude(out, SR, 440, 4096, 8192);
  const band1500 = toneMagnitude(out, SR, 1500, 4096, 8192);
  assert.ok(band440 > band1500 * 2, `vocoder band energy (${band440} vs ${band1500})`);
});

test("spectral shift moves a tone by an octave and the other modes stay finite", () => {
  const input = sine(440, 0.6, 0.5);
  const shifted = spectralBuffer(input, {
    fftSize: 1024,
    hopSize: 256,
    mode: "shift",
    shiftSemitones: 12,
    mix: 1,
  });
  const up = toneMagnitude(shifted, SR, 880, 4096, 8192);
  const original = toneMagnitude(shifted, SR, 440, 4096, 8192);
  assert.ok(up > original, `spectral octave (${up} vs ${original})`);

  for (const mode of ["freeze", "smear", "robot"] as const) {
    const out = spectralBuffer(input, { fftSize: 512, hopSize: 128, mode, freeze: 0.8, smear: 0.7, mix: 1 });
    assert.ok(rms(out) > 0.01, `${mode} output energy`);
    for (let i = 0; i < out.length; i++) {
      assert.ok(Number.isFinite(out[i]), `${mode} finite at ${i}`);
    }
  }
});

/* ------------------------------------------------------------------ */
/* Node definitions / presets / automation                             */
/* ------------------------------------------------------------------ */

const NEW_NODE_TYPES: NodeType[] = [
  "convolution",
  "tape",
  "console",
  "amp",
  "bitcrusher",
  "vocoder",
  "pitchcorrect",
  "granular",
  "spectral",
];

test("every creative node has ranges, valid defaults and presets", () => {
  for (const type of NEW_NODE_TYPES) {
    const def = NODE_DEFINITIONS[type];
    assert.ok(def, `${type} exists`);
    assert.ok(def.deletable, `${type} is addable`);
    assert.ok(def.params.length >= 4, `${type} has parameters`);
    for (const spec of def.params) {
      if (spec.type === "range") {
        assert.ok(typeof spec.defaultValue === "number", `${type}.${spec.key} numeric default`);
        assert.ok(spec.min !== undefined && spec.max !== undefined);
        assert.ok(
          Number(spec.defaultValue) >= spec.min! && Number(spec.defaultValue) <= spec.max!,
          `${type}.${spec.key} default in range`
        );
      } else if (spec.type === "select") {
        const values = (spec.options || []).map((option) => option.value);
        assert.ok(values.includes(String(spec.defaultValue)), `${type}.${spec.key} default option`);
      }
    }
    const presets = NODE_PRESETS[type];
    assert.ok(presets && presets.length >= 2, `${type} has factory presets`);
    for (const preset of presets) {
      const validKeys = new Set(def.params.map((p) => p.key));
      for (const key of Object.keys(preset.params)) {
        assert.ok(validKeys.has(key), `${type} preset ${preset.id} param ${key}`);
      }
    }
    if (!["convolution", "tape", "console", "amp"].includes(type)) {
      assert.ok(nodeTypeNeedsCreativeWorklet(type), `${type} uses a worklet`);
    }
  }
});

test("worklet source registers every creative processor", () => {
  for (const name of [
    "cl-bitcrusher",
    "cl-vocoder",
    "cl-pitchcorrect",
    "cl-granular",
    "cl-spectral",
  ]) {
    assert.ok(CREATIVE_WORKLET_SOURCE.includes(`registerProcessor('${name}'`), name);
  }
  assert.ok(!/TODO|placeholder|no-?op/i.test(CREATIVE_WORKLET_SOURCE));
});

test("graphs containing creative nodes request the worklet module", () => {
  assert.equal(
    graphNeedsCreativeWorklets({
      nodes: [
        { id: "a", type: "granular", label: "g", x: 0, y: 0, bypassed: false, params: {} },
      ],
      connections: [],
    }),
    true
  );
  assert.equal(
    graphNeedsCreativeWorklets({
      nodes: [{ id: "a", type: "tape", label: "t", x: 0, y: 0, bypassed: false, params: {} }],
      connections: [],
    }),
    false
  );
});

test("FX parameter automation evaluates, overrides and edits lanes", () => {
  const node = {
    id: "gran1",
    type: "granular" as NodeType,
    label: "Cloud",
    x: 0,
    y: 0,
    bypassed: false,
    params: { position: 0.75, size: 0.08, density: 18, pitch: 0, spray: 0.15, mix: 0.7 },
  };
  const graph = { nodes: [node], connections: [], paramAutomation: [] };
  const targets = listFxAutomationTargets(graph);
  assert.ok(targets.some((target) => target.id === fxParamTargetId("gran1", "mix")));
  assert.ok(targets.some((target) => target.id === fxParamTargetId("gran1", "density")));
  assert.ok(!targets.some((target) => target.param === "mode"));

  let lane = makeFxParamLane(node, "mix", 0.2);
  lane = { ...lane, points: [
    { id: "a", beat: 0, value: 0.2, curve: "linear" },
    { id: "b", beat: 4, value: 1, curve: "linear" },
  ] };
  assert.equal(evalFxAutomationLane(lane, 0), 0.2);
  assert.ok(Math.abs((evalFxAutomationLane(lane, 2) ?? 0) - 0.6) < 1e-6);
  assert.equal(evalFxAutomationLane(lane, 8), 1);
  const graphWithLane = { ...graph, paramAutomation: [lane] };
  const params = effectiveNodeParamsAtBeat(node, graphWithLane, 2);
  assert.ok(Math.abs(Number(params.mix) - 0.6) < 1e-6);

  lane = addFxParamPoint(lane, 6, 0.3);
  assert.equal(lane.points.length, 3);
  const moved = moveFxParamPoint(lane, "b", 5, 0.9);
  const movedPoint = moved.points.find((point) => point.id === "b")!;
  assert.equal(movedPoint.beat, 5);
  assert.equal(movedPoint.value, 0.9);
  const removed = removeFxParamPoint(lane, "a");
  assert.equal(removed.points.length, 2);
  const disabled = { ...lane, enabled: false };
  assert.equal(evalFxAutomationLane(disabled, 2), null);
});

test("automation value <-> normalised mapping round-trips (linear and log)", () => {
  const density = NODE_DEFINITIONS.granular.params.find((p) => p.key === "density")!;
  for (const value of [1, 18, 80]) {
    const norm = paramValueToNorm(density, value);
    assert.ok(Math.abs(normToParamValue(density, norm) - value) < 1e-6);
  }
  const tone = NODE_DEFINITIONS.tape.params.find((p) => p.key === "tone")!;
  for (const value of [2000, 9000, 18000]) {
    const norm = paramValueToNorm(tone, value);
    assert.ok(Math.abs(normToParamValue(tone, norm) - value) < 1e-3);
  }
});

test("every new node has at least wet/dry or an equivalent mix parameter", () => {
  for (const type of NEW_NODE_TYPES) {
    const mix = NODE_DEFINITIONS[type].params.find((param) => param.key === "mix");
    assert.ok(mix, `${type} has a wet/dry mix`);
    assert.equal(mix!.type, "range");
  }
});

test("midi helpers agree with A4 reference", () => {
  assert.ok(Math.abs(hzToMidi(440) - 69) < 1e-6);
  assert.ok(Math.abs(hzToMidi(880) - 81) < 1e-6);
});
