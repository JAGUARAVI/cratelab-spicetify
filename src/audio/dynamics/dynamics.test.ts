import assert from "node:assert/strict";
import { test } from "node:test";
import { createDynamicsDsp, DYNAMICS_KINDS, type DynamicsProcessor } from "./kernels";
import { amplitudeToDb, computeSpectrumDb, measureTruePeak } from "./metering";

const SR = 48000;
const dsp = createDynamicsDsp();

function sine(frames: number, freq: number, amp: number, phase = 0): Float32Array {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR + phase);
  return out;
}

function stereo(samples: Float32Array): { l: Float32Array; r: Float32Array } {
  return { l: samples, r: samples.slice() };
}

function run(proc: DynamicsProcessor, l: Float32Array, r: Float32Array): { l: Float32Array; r: Float32Array } {
  const outL = new Float32Array(l.length);
  const outR = new Float32Array(r.length);
  proc.process(l, r, outL, outR, l.length);
  return { l: outL, r: outR };
}

function rms(samples: Float32Array, start = 0): number {
  let sum = 0;
  let count = 0;
  for (let i = start; i < samples.length; i++) {
    sum += samples[i] * samples[i];
    count++;
  }
  return Math.sqrt(sum / Math.max(1, count));
}

function peak(samples: Float32Array, start = 0): number {
  let p = 0;
  for (let i = start; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > p) p = a;
  }
  return p;
}

/** Goertzel magnitude at one frequency (for de-esser band checks). */
function toneMagnitude(samples: Float32Array, freq: number): number {
  const k = (2 * Math.PI * freq) / SR;
  const coeff = 2 * Math.cos(k);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < samples.length; i++) {
    s0 = samples[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.sqrt(s1 * s1 + s2 * s2 - coeff * s1 * s2) / Math.max(1, samples.length);
}

test("factory exposes every documented dynamics kind", () => {
  assert.deepEqual(dsp.kinds(), DYNAMICS_KINDS);
  for (const kind of DYNAMICS_KINDS) {
    const proc = dsp.create(kind, SR, {});
    assert.equal(proc.kind, kind);
    assert.ok(proc.bandCount() >= 1);
    assert.ok(proc.meters().gainReductionDb >= 0);
  }
});

test("true-peak limiter holds the ceiling and reports real gain reduction", () => {
  const limiter = dsp.create("limiter", SR, {
    ceiling: -6,
    lookahead: 5,
    release: 0.1,
    inputGain: 0,
  });
  const frames = SR;
  const input = sine(frames, 997, 0.95);
  const st = stereo(input);
  const out = run(limiter, st.l, st.r);
  assert.ok(out.l.length === frames);
  const ceiling = Math.pow(10, -6 / 20);
  const samplePeak = peak(out.l);
  assert.ok(samplePeak <= ceiling + 1e-3, `sample peak ${samplePeak} > ceiling ${ceiling}`);
  const tp = measureTruePeak(out.l, out.r);
  assert.ok(tp <= ceiling * 1.01, `true peak ${amplitudeToDb(tp)} dBTP exceeds ${-6} dBTP`);
  const meters = limiter.meters();
  assert.ok(meters.gainReductionDb > 3, `expected >3 dB GR, got ${meters.gainReductionDb}`);
  assert.ok(meters.truePeakDb <= -5.5, `meter TP ${meters.truePeakDb}`);
  assert.ok(limiter.latencySamples() > 0);
  // Lookahead delay is real: the first samples are silent.
  assert.ok(Math.abs(out.l[0]) < 1e-6, "lookahead delay must fade the first samples in");
});

test("true-peak limiter catches inter-sample peaks a sample-peak meter misses", () => {
  // fs/4 sine at 45 degrees: every sample is +/-A/sqrt(2) but the waveform
  // between samples reaches A.
  const frames = SR / 2;
  const input = sine(frames, SR / 4, 1, Math.PI / 4);
  const samplePeakIn = peak(input);
  const tpIn = measureTruePeak(input);
  assert.ok(amplitudeToDb(tpIn) > amplitudeToDb(samplePeakIn) + 2, "fixture must have >2 dB inter-sample peak");

  const limiter = dsp.create("limiter", SR, { ceiling: -1, lookahead: 4, release: 0.1 });
  const st = stereo(input);
  const out = run(limiter, st.l, st.r);
  const tpOut = measureTruePeak(out.l, out.r);
  assert.ok(
    amplitudeToDb(tpOut) <= -1 + 0.2,
    `output true peak ${amplitudeToDb(tpOut).toFixed(3)} dBTP exceeds -1 dBTP`
  );
  assert.ok(limiter.meters().gainReductionDb > 0.5, "limiter must reduce the inter-sample peak");
});

test("LR4 crossover isolates low, mid and high bands", () => {
  const frames = SR;
  const split = [120, 2500];
  const low = dsp.crossoverIsolation(SR, split[0], split[1], 40, 1, frames);
  const lowRatio = 20 * Math.log10(low[0] / Math.max(1e-9, Math.max(low[1], low[2])));
  assert.ok(lowRatio > 24, `40 Hz should live in the low band (${lowRatio.toFixed(1)} dB isolation)`);

  const mid = dsp.crossoverIsolation(SR, split[0], split[1], 1000, 1, frames);
  const midRatio = 20 * Math.log10(mid[1] / Math.max(1e-9, Math.max(mid[0], mid[2])));
  assert.ok(midRatio > 20, `1 kHz should live in the mid band (${midRatio.toFixed(1)} dB)`);

  const high = dsp.crossoverIsolation(SR, split[0], split[1], 9000, 1, frames);
  const highRatio = 20 * Math.log10(high[2] / Math.max(1e-9, Math.max(high[0], high[1])));
  assert.ok(highRatio > 20, `9 kHz should live in the high band (${highRatio.toFixed(1)} dB)`);

  // Linear crossover: splitting and recombining must preserve broadband level.
  const broadband = dsp.crossoverIsolation(SR, split[0], split[1], 700, 1, frames);
  const sum = Math.sqrt(broadband[0] ** 2 + broadband[1] ** 2 + broadband[2] ** 2);
  assert.ok(Math.abs(20 * Math.log10(sum / (1 / Math.SQRT2))) < 1.5, `crossover sum ${20 * Math.log10(sum)} dB`);
});

test("multiband compressor applies independent per-band gain reduction", () => {
  const comp = dsp.create("multiband", SR, {
    split1: 200,
    split2: 2000,
    lowThresh: 0,
    midThresh: -30,
    highThresh: 0,
    lowRatio: 1,
    midRatio: 4,
    highRatio: 1,
    lowMakeup: 0,
    midMakeup: 0,
    highMakeup: 0,
    mix: 1,
  });
  const frames = SR;
  const input = sine(frames, 1000, 0.5);
  const st = stereo(input);
  const out = run(comp, st.l, st.r);
  const meters = comp.meters();
  assert.equal(meters.bandGainReductionDb.length, 3);
  // 0.5 amplitude at 1 kHz is about -9 dB peak; 21 dB over the -30 threshold,
  // 4:1 gives ~15.75 dB reduction.
  assert.ok(meters.bandGainReductionDb[1] > 10, `mid GR ${meters.bandGainReductionDb[1]}`);
  assert.ok(meters.bandGainReductionDb[0] < 1.5, `low band untouched (${meters.bandGainReductionDb[0]})`);
  assert.ok(rms(out.l) < rms(input) * 0.5, "compressed mid band must drop the output level");
});

test("dynamic EQ cuts only the band above threshold and reports it", () => {
  const eq = dsp.create("dyneq", SR, {
    lowFreq: 100,
    midFreq: 1000,
    highFreq: 6000,
    lowThresh: 0,
    midThresh: -30,
    highThresh: 0,
    lowRatio: 1,
    midRatio: 4,
    highRatio: 1,
    lowRange: 0,
    midRange: 12,
    highRange: 0,
    lowQ: 1,
    midQ: 1,
    highQ: 1,
  });
  const frames = SR;
  const input = sine(frames, 1000, 0.5);
  const st = stereo(input);
  const out = run(eq, st.l, st.r);
  const meters = eq.meters();
  assert.equal(meters.bandGainReductionDb.length, 3);
  assert.ok(meters.bandGainReductionDb[1] > 8, `mid dynamic EQ GR ${meters.bandGainReductionDb[1]}`);
  assert.ok(meters.bandGainReductionDb[1] <= 12.5, "range caps the dynamic EQ");
  assert.ok(meters.bandGainReductionDb[0] < 0.5 && meters.bandGainReductionDb[2] < 0.5);
  // 1 kHz fundamental is reduced.
  assert.ok(toneMagnitude(out.l, 1000) < toneMagnitude(input, 1000) * 0.55);
});

test("transient shaper adds attack and can shorten sustain", () => {
  const frames = Math.round(SR * 0.5);
  const input = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const t = i / SR;
    // Sharp attack decaying into a quiet tail.
    input[i] = t < 0.02 ? 0.8 * Math.sin(2 * Math.PI * 120 * t) : 0.08 * Math.sin(2 * Math.PI * 120 * t);
  }
  const st = stereo(input);

  const attack = dsp.create("transient", SR, {
    attackGain: 1,
    sustainGain: 0,
    sensitivity: 0.8,
    fastMs: 1,
    slowMs: 80,
  });
  const attackOut = run(attack, st.l, st.r);
  const inCrest = peak(input) / rms(input, Math.round(SR * 0.05));
  const outCrest = peak(attackOut.l) / rms(attackOut.l, Math.round(SR * 0.05));
  assert.ok(outCrest > inCrest * 1.2, `attack should raise crest (${inCrest.toFixed(2)} -> ${outCrest.toFixed(2)})`);

  const sustain = dsp.create("transient", SR, {
    attackGain: 0,
    sustainGain: 1,
    sensitivity: 0.8,
    fastMs: 1,
    slowMs: 80,
  });
  const sustainOut = run(sustain, st.l, st.r);
  const tailStart = Math.round(SR * 0.08);
  assert.ok(
    rms(sustainOut.l, tailStart) < rms(input, tailStart) * 0.9,
    "negative sustain should shorten the tail"
  );
});

test("de-esser reduces sibilance while leaving the body intact", () => {
  const frames = SR;
  const body = sine(frames, 220, 0.3);
  const sib = sine(frames, 7000, 0.5);
  const input = new Float32Array(frames);
  for (let i = 0; i < frames; i++) input[i] = body[i] + sib[i];
  const st = stereo(input);
  const deEsser = dsp.create("deesser", SR, {
    freq: 6500,
    q: 1.2,
    threshold: -30,
    ratio: 4,
    attack: 0.001,
    release: 0.08,
    range: 15,
    mode: "split",
  });
  const out = run(deEsser, st.l, st.r);
  const bodyBefore = toneMagnitude(input, 220);
  const bodyAfter = toneMagnitude(out.l, 220);
  const sibBefore = toneMagnitude(input, 7000);
  const sibAfter = toneMagnitude(out.l, 7000);
  assert.ok(bodyAfter > bodyBefore * 0.8, `body should survive (${bodyAfter} vs ${bodyBefore})`);
  assert.ok(sibAfter < sibBefore * 0.55, `sibilance should drop (${sibAfter} vs ${sibBefore})`);
  assert.ok(deEsser.meters().gainReductionDb > 4);
});

test("gate closes below threshold and opens above it", () => {
  const frames = SR;
  const lowInput = sine(frames, 200, 0.002);
  const gate = dsp.create("gate", SR, {
    threshold: -40,
    range: 60,
    attack: 0.001,
    hold: 0.01,
    release: 0.05,
    hysteresis: 3,
    ratio: 2,
    hpf: 40,
  });
  const low = stereo(lowInput);
  const lowOut = run(gate, low.l, low.r);
  assert.ok(
    rms(lowOut.l, Math.round(SR * 0.1)) < rms(lowInput, Math.round(SR * 0.1)) * 0.02,
    "signal 20 dB below threshold should be gated"
  );

  const highInput = sine(frames, 200, 0.3);
  const gate2 = dsp.create("gate", SR, {
    threshold: -40,
    range: 60,
    attack: 0.001,
    hold: 0.01,
    release: 0.05,
    hysteresis: 3,
    ratio: 2,
    hpf: 40,
  });
  const high = stereo(highInput);
  const highOut = run(gate2, high.l, high.r);
  assert.ok(rms(highOut.l) > rms(highInput) * 0.95, "signal above threshold passes");
});

test("mastering chain limits true peak, applies width and reports latency", () => {
  const frames = SR;
  const input = sine(frames, 997, 0.9);
  const st = { l: input, r: input.slice().map((v) => v * 0.8) };
  const master = dsp.create("mastering", SR, {
    inputGain: 3,
    lowShelf: 0,
    highShelf: 0,
    glueThreshold: -18,
    glueRatio: 3,
    glueAttack: 0.01,
    glueRelease: 0.2,
    makeup: 2,
    width: 1.2,
    ceiling: -1,
    limiterRelease: 0.1,
    lookahead: 5,
  });
  const out = run(master, st.l, st.r);
  const tp = measureTruePeak(out.l, out.r);
  assert.ok(amplitudeToDb(tp) <= -0.8, `master true peak ${amplitudeToDb(tp).toFixed(2)} dBTP`);
  const meters = master.meters();
  assert.ok(meters.gainReductionDb > 0.5);
  assert.ok(master.latencySamples() > 0);
  assert.ok(out.l.some((v, i) => Math.abs(v - out.r[i]) > 1e-4), "width processing makes L/R differ");

  const mono = dsp.create("mastering", SR, { width: 0, ceiling: -1 });
  const monoOut = run(mono, st.l, st.r);
  for (let i = 0; i < 2000; i++) {
    assert.ok(Math.abs(monoOut.l[i] - monoOut.r[i]) < 1e-6, "width=0 collapses to dual mono");
  }
});

test("kernels are deterministic across reset and tolerate extreme params", () => {
  const params = { ceiling: -0.1, lookahead: 20, release: 0.005, inputGain: 24 };
  const limiter = dsp.create("limiter", SR, params);
  const input = sine(SR / 4, 3000, 0.8);
  const st = stereo(input);
  const first = run(limiter, st.l, st.r);
  limiter.reset();
  const second = run(limiter, st.l, st.r);
  for (let i = 0; i < first.l.length; i++) {
    assert.equal(first.l[i], second.l[i], `deterministic at sample ${i}`);
  }
  for (const sample of first.l) assert.ok(Number.isFinite(sample), "no NaN/Inf output");
});

test("silence in, silence out for every processor", () => {
  const silence = new Float32Array(1024);
  for (const kind of DYNAMICS_KINDS) {
    const proc = dsp.create(kind, SR, {});
    const out = run(proc, silence, silence.slice());
    let max = 0;
    for (let i = 0; i < out.l.length; i++) max = Math.max(max, Math.abs(out.l[i]), Math.abs(out.r[i]));
    // The transient shaper and gate must not generate DC or noise.
    assert.ok(max < 1e-9, `${kind} generated ${max} from silence`);
  }
});

test("spectrum of a full-scale 1 kHz sine peaks at 0 dBFS and 1 kHz", () => {
  const input = sine(8192, 1000, 1);
  const spectrum = computeSpectrumDb(input, SR, { fftSize: 8192, maxFrames: 1 });
  let bestBin = 0;
  for (let i = 1; i < spectrum.db.length; i++) {
    if (spectrum.db[i] > spectrum.db[bestBin]) bestBin = i;
  }
  const peakHz = spectrum.frequencies[bestBin];
  assert.ok(Math.abs(peakHz - 1000) < 15, `peak at ${peakHz} Hz`);
  assert.ok(spectrum.db[bestBin] > -1.5 && spectrum.db[bestBin] < 1.5, `peak level ${spectrum.db[bestBin]} dBFS`);
});
