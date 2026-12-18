import assert from "node:assert/strict";
import { test } from "node:test";
import {
  amplitudeToDb,
  analyzeStereoBuffer,
  bandLevelsFromSpectrum,
  computeSpectrumDb,
  DEFAULT_BANDS,
  DynamicRangeMeter,
  fftRadix2,
  LiveMasterMeter,
  measureTruePeak,
  MidSideMeter,
  PhaseCorrelationMeter,
  SpectrumSmoother,
} from "./metering";

const SR = 48000;

function sine(frames: number, freq: number, amp: number, phase = 0): Float32Array {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR + phase);
  return out;
}

function noise(frames: number, amp: number, seed = 12345): Float32Array {
  const out = new Float32Array(frames);
  let state = seed;
  for (let i = 0; i < frames; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    out[i] = ((state / 0xffffffff) * 2 - 1) * amp;
  }
  return out;
}

test("radix-2 FFT matches a naive DFT for a mixed signal", () => {
  const n = 64;
  const input = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    input[i] = 0.7 * Math.sin((2 * Math.PI * 5 * i) / n) + 0.3 * Math.cos((2 * Math.PI * 11 * i) / n);
  }
  const re = input.slice();
  const im = new Float32Array(n);
  fftRadix2(re, im);
  for (let k = 0; k < n / 2; k++) {
    let dr = 0;
    let di = 0;
    for (let i = 0; i < n; i++) {
      // e^{-i 2pi k i / n}
      const ang = (-2 * Math.PI * k * i) / n;
      dr += input[i] * Math.cos(ang);
      di += input[i] * Math.sin(ang);
    }
    assert.ok(Math.abs(re[k] - dr) < 1e-5, `real bin ${k}`);
    assert.ok(Math.abs(im[k] - di) < 1e-5, `imag bin ${k}`);
  }
});

test("spectrum finds the fundamental and calibrates full scale", () => {
  const input = sine(8192, 1000, 1);
  const spectrum = computeSpectrumDb(input, SR, { fftSize: 8192, maxFrames: 1 });
  let best = 0;
  for (let i = 1; i < spectrum.db.length; i++) if (spectrum.db[i] > spectrum.db[best]) best = i;
  assert.ok(Math.abs(spectrum.frequencies[best] - 1000) < 10, `peak ${spectrum.frequencies[best]} Hz`);
  assert.ok(Math.abs(spectrum.db[best]) < 1.5, `peak ${spectrum.db[best]} dBFS`);

  const half = computeSpectrumDb(sine(8192, 1000, 0.5), SR, { fftSize: 8192, maxFrames: 1 });
  let halfBest = 0;
  for (let i = 1; i < half.db.length; i++) if (half.db[i] > half.db[halfBest]) halfBest = i;
  assert.ok(Math.abs(half.db[halfBest] - -6.02) < 1.5, `half-scale peak ${half.db[halfBest]} dBFS`);
});

test("band levels place tones in the expected octave bands", () => {
  const low = computeSpectrumDb(sine(8192, 50, 1), SR, { fftSize: 8192, maxFrames: 1 });
  const lowBands = bandLevelsFromSpectrum(low);
  const lowSub = lowBands.find((b) => b.name === "SUB")!;
  assert.ok(lowSub.levelDb > -3, `sub band ${lowSub.levelDb}`);

  const air = computeSpectrumDb(sine(8192, 12000, 1), SR, { fftSize: 8192, maxFrames: 1 });
  const airBands = bandLevelsFromSpectrum(air);
  const airAir = airBands.find((b) => b.name === "AIR")!;
  assert.ok(airAir.levelDb > -3, `air band ${airAir.levelDb}`);
  assert.equal(airBands.length, DEFAULT_BANDS.length);
});

test("phase correlation identifies mono, anti-phase and uncorrelated signals", () => {
  const mono = sine(4096, 220, 0.5);
  const meter = new PhaseCorrelationMeter();
  const cMono = meter.correlation(mono, mono.slice());
  assert.ok(cMono > 0.98, `mono correlation ${cMono}`);

  const inverted = mono.map((v) => -v);
  const meter2 = new PhaseCorrelationMeter();
  const cAnti = meter2.correlation(mono, inverted);
  assert.ok(cAnti < -0.98, `anti-phase correlation ${cAnti}`);

  const meter3 = new PhaseCorrelationMeter();
  const cNoise = meter3.correlation(mono, noise(4096, 0.5, 999));
  assert.ok(Math.abs(cNoise) < 0.15, `uncorrelated correlation ${cNoise}`);
});

test("mid/side meter reports width and collapses mono", () => {
  const mono = sine(4096, 220, 0.5);
  const mid = new MidSideMeter();
  mid.process(mono, mono.slice());
  assert.ok(mid.midDb > -12, `mid ${mid.midDb}`);
  assert.ok(mid.sideDb < -170, `side should collapse (${mid.sideDb})`);

  const wide = new MidSideMeter();
  const inv = mono.map((v) => -v);
  wide.process(mono, inv);
  assert.ok(wide.sideDb > -12, `side ${wide.sideDb}`);
  assert.ok(wide.ratioDb > 10, `side/mid ${wide.ratioDb}`);
});

test("dynamic range detects loud/quiet contrast and ignores steady tones", () => {
  const frames = SR * 2;
  const varied = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    varied[i] = i < SR ? 0.01 * Math.sin((2 * Math.PI * 440 * i) / SR) : 0.5 * Math.sin((2 * Math.PI * 440 * i) / SR);
  }
  const loud = new DynamicRangeMeter(SR);
  loud.process(varied, varied);
  assert.ok(loud.rangeDb() > 25, `varied range ${loud.rangeDb()} dB`);

  const steady = new DynamicRangeMeter(SR);
  const constSig = sine(frames, 440, 0.4);
  steady.process(constSig, constSig);
  assert.ok(steady.rangeDb() < 2, `steady range ${steady.rangeDb()} dB`);
});

test("true peak measures amplitude and catches inter-sample peaks", () => {
  const tone = sine(SR / 4, 997, 0.8);
  const tp = measureTruePeak(tone, tone);
  assert.ok(Math.abs(amplitudeToDb(tp) - amplitudeToDb(0.8)) < 0.6, `tone TP ${amplitudeToDb(tp)} dB`);

  // fs/4 at 45 degrees: sample peak is A/sqrt(2), true peak is A.
  const inter = sine(SR / 4, SR / 4, 1, Math.PI / 4);
  let samplePeak = 0;
  for (const v of inter) samplePeak = Math.max(samplePeak, Math.abs(v));
  const tpInter = measureTruePeak(inter);
  assert.ok(tpInter > samplePeak * 1.3, `TP ${tpInter} vs sample peak ${samplePeak}`);
  assert.ok(amplitudeToDb(tpInter) > -1, `TP ${amplitudeToDb(tpInter)} dB`);
});

test("offline stereo analysis reports a coherent report", () => {
  const frames = SR * 2;
  const left = sine(frames, 440, 0.5);
  const right = sine(frames, 440, 0.25);
  const report = analyzeStereoBuffer(left, right, { sampleRate: SR, fftSize: 2048 });
  assert.ok(Math.abs(report.phaseCorrelation - 1) < 0.02, `phase ${report.phaseCorrelation}`);
  assert.ok(Math.abs(report.peakDb - amplitudeToDb(0.5)) < 0.3, `peak ${report.peakDb}`);
  assert.ok(report.midRmsDb > report.sideRmsDb, "a right channel at half level still has a strong mid");
  assert.ok(report.spectrum.frequencies.length === 1024);
  assert.ok(report.bands.length === DEFAULT_BANDS.length);
  assert.ok(report.truePeakDb >= report.peakDb - 0.2);
  assert.ok(Number.isFinite(report.crestDb) && report.crestDb > 2);
});

test("live master meter agrees with the offline analysis on the same signal", () => {
  const frames = SR;
  const left = sine(frames, 330, 0.4);
  const right = sine(frames, 330, 0.3);
  const offline = analyzeStereoBuffer(left, right, { sampleRate: SR, fftSize: 2048 });
  const live = new LiveMasterMeter(SR, 2048);
  const liveReport = live.process(left, right);
  assert.ok(Math.abs(liveReport.peakDb - offline.peakDb) < 0.5, "peak parity");
  assert.ok(Math.abs(liveReport.rmsDb - offline.rmsDb) < 0.5, "rms parity");
  assert.ok(Math.abs(liveReport.phaseCorrelation - offline.phaseCorrelation) < 0.02, "phase parity");
  assert.ok(Math.abs(liveReport.truePeakDb - offline.truePeakDb) < 0.6, "true peak parity");
  live.reset();
  assert.equal(live.last, null);
});

test("spectrum smoother holds peaks and decays them", () => {
  const smoother = new SpectrumSmoother(8, 0);
  const first = new Float32Array(8).fill(-60);
  first[3] = 0;
  smoother.process(first);
  assert.equal(smoother.peaks[3], 0);
  for (let i = 0; i < 20; i++) smoother.process(new Float32Array(8).fill(-60));
  assert.ok(smoother.peaks[3] < 0, "peak should decay");
  assert.ok(smoother.db[3] < -50, "smoothed value should follow silence");
});
