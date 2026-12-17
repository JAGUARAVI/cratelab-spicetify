import test from "node:test";
import assert from "node:assert/strict";

import {
  analyzeStudioBuffer,
  renderStudioAutotuneChannels,
  renderStudioAutotunedBuffer,
} from "../../src/autotune/studio";
import { AUTOTUNE_DEFAULT_PARAMS, AutotuneParams } from "../../src/autotune/types";
import {
  centsBetween,
  harmonicTone,
  loadVocalFixture,
  makeFakeBuffer,
  makeFakeContext,
  maxAbsDifference,
  measurePitch,
  rms,
  spectralCentroid,
  stepTone,
  vibratoTone,
  vowelTone,
  deterministicNoise,
  VOCAL_SAMPLE_RATE,
} from "../autotune/harness";

const BASE: AutotuneParams = {
  ...AUTOTUNE_DEFAULT_PARAMS,
  mode: "chromatic",
  retuneMs: 0,
  humanize: 0,
  transitionMs: 0,
  vibrato: 0,
  formantSemitones: 0,
  mix: 1,
  transposeSemitones: 0,
  rangeSemitones: 2,
};

test("studio analysis tracks the real vocal fixture and reports detected/target notes", () => {
  const vocal = loadVocalFixture();
  const buffer = makeFakeBuffer(vocal.channels, vocal.sampleRate);
  const analysis = analyzeStudioBuffer(buffer, BASE);

  assert.equal(analysis.channels, 1);
  assert.equal(analysis.sampleRate, VOCAL_SAMPLE_RATE);
  assert.ok(analysis.frames.length > 100);
  assert.ok(analysis.voicedRatio > 0.6, `voiced ratio ${analysis.voicedRatio}`);
  assert.equal(analysis.monophonic, true);
  assert.equal(analysis.correctable, true);
  assert.equal(analysis.detectedNote, "C3");
  assert.equal(analysis.targetNote, "C3");
  assert.equal(analysis.warnings.length, 0);
});

test("chromatic correction transposes a real vocal by +2 semitones with matching duration and level", () => {
  const vocal = loadVocalFixture();
  const before = measurePitch(vocal.channels[0], vocal.sampleRate, 0.2, 1.4);
  assert.ok(Number.isFinite(before));

  const result = renderStudioAutotunedBuffer(makeFakeContext(), makeFakeBuffer(vocal.channels, vocal.sampleRate), {
    ...BASE,
    transposeSemitones: 2,
  });

  const after = measurePitch(result.channels[0], vocal.sampleRate, 0.2, 1.4);
  const expected = before * Math.pow(2, 2 / 12);
  assert.ok(
    Math.abs(centsBetween(after, expected)) < 12,
    `expected ≈${expected.toFixed(2)} Hz, measured ${after.toFixed(2)} Hz`
  );
  assert.equal(result.length, vocal.channels[0].length);
  assert.equal(result.buffer.length, vocal.channels[0].length);
  assert.equal(result.buffer.numberOfChannels, 1);
  assert.equal(result.channels.length, 1);
  assert.equal(result.analysis.detectedNote, "C3");
  assert.equal(result.analysis.targetNote, "D3");

  const levelRatio =
    rms(result.channels[0], vocal.sampleRate, 0.2, 1.4) /
    rms(vocal.channels[0], vocal.sampleRate, 0.2, 1.4);
  assert.ok(levelRatio > 0.8 && levelRatio < 1.25, `level ratio ${levelRatio}`);

  let peak = 0;
  for (const sample of result.channels[0]) peak = Math.max(peak, Math.abs(sample));
  assert.ok(peak <= 1, `peak ${peak}`);
});

test("key/scale targeting snaps a real C3 into C#3 for B major", () => {
  const vocal = loadVocalFixture();
  const params: AutotuneParams = {
    ...BASE,
    mode: "scale",
    key: 11, // B
    scale: "major",
    rangeSemitones: 2,
  };
  const result = renderStudioAutotuneChannels(vocal.channels, vocal.sampleRate, params);

  // C3 has no B-major neighbour closer than one semitone; the shared contract
  // resolves the tie upward to C#3 (138.59 Hz).
  assert.equal(result.analysis.targetNote, "C#3");
  assert.ok(result.analysis.detectedNote === "C3");
  const after = measurePitch(result.channels[0], vocal.sampleRate, 0.2, 1.4);
  assert.ok(
    Math.abs(centsBetween(after, 138.591)) < 15,
    `measured ${after.toFixed(2)} Hz, expected ≈138.59 Hz`
  );
  assert.ok(result.analysis.correctedMidi > result.analysis.detectedMidi + 0.5);
});

test("formants stay put by default and move with deliberate grain resampling", () => {
  const sampleRate = 44100;
  // +35 cents above F#3; chromatic mode corrects the pitch while formants must
  // stay at the source position unless the user asks for a shift.
  const source = vowelTone(185 * Math.pow(2, 35 / 1200), 1.6, sampleRate);
  const sourceCentroid = spectralCentroid(source, sampleRate);
  const sourcePitch = measurePitch(source, sampleRate, 0.4, 0.95, 4096);

  const preserved = renderStudioAutotuneChannels([source], sampleRate, BASE);
  const preservedCentroid = spectralCentroid(preserved.channels[0], sampleRate);
  const preservedPitch = measurePitch(preserved.channels[0], sampleRate, 0.4, 0.95, 4096);

  assert.ok(Math.abs(centsBetween(preservedPitch, 185)) < 12, `pitch ${preservedPitch}`);
  assert.ok(
    Math.abs(preservedCentroid / sourceCentroid - 1) < 0.06,
    `formant centroid moved ${((preservedCentroid / sourceCentroid - 1) * 100).toFixed(1)}%`
  );
  assert.ok(
    Math.abs(centsBetween(preservedPitch, sourcePitch)) > 20,
    "source was not actually corrected"
  );

  const up = renderStudioAutotuneChannels([source], sampleRate, { ...BASE, formantSemitones: 7 });
  const upCentroid = spectralCentroid(up.channels[0], sampleRate);
  assert.ok(upCentroid / sourceCentroid > 1.18, `+7 st centroid ratio ${upCentroid / sourceCentroid}`);
  assert.ok(Math.abs(centsBetween(measurePitch(up.channels[0], sampleRate, 0.4, 0.95, 4096), 185)) < 20);

  const down = renderStudioAutotuneChannels([source], sampleRate, { ...BASE, formantSemitones: -7 });
  const downCentroid = spectralCentroid(down.channels[0], sampleRate);
  assert.ok(downCentroid / sourceCentroid < 0.85, `-7 st centroid ratio ${downCentroid / sourceCentroid}`);
});

test("unpitched noise passes through untouched and is labelled as unsupported", () => {
  const sampleRate = 44100;
  const noise = deterministicNoise(1.0, sampleRate);
  const result = renderStudioAutotuneChannels([noise], sampleRate, BASE);

  assert.equal(result.analysis.monophonic, false);
  assert.equal(result.analysis.correctable, false);
  assert.equal(result.analysis.detectedNote, "—");
  assert.ok(result.warnings.some((warning) => /monophonic/i.test(warning)));
  assert.equal(maxAbsDifference(result.channels[0], noise), 0);
  assert.equal(result.length, noise.length);
});

test("slice-region correction only touches the selected region", () => {
  const vocal = loadVocalFixture();
  const result = renderStudioAutotuneChannels(vocal.channels, vocal.sampleRate, {
    ...BASE,
    transposeSemitones: 2,
  }, { region: { startSec: 0.45, endSec: 1.05 } });

  const outside = Math.round(0.4 * vocal.sampleRate);
  assert.equal(maxAbsDifference(result.channels[0], vocal.channels[0], outside), 0);

  const insideBefore = measurePitch(vocal.channels[0], vocal.sampleRate, 0.5, 1.0);
  const insideAfter = measurePitch(result.channels[0], vocal.sampleRate, 0.5, 1.0);
  const expected = insideBefore * Math.pow(2, 2 / 12);
  assert.ok(
    Math.abs(centsBetween(insideAfter, expected)) < 18,
    `inside expected ≈${expected.toFixed(2)}, measured ${insideAfter.toFixed(2)}`
  );
  assert.equal(result.analysis.region.startSec, 0.45);
  assert.equal(result.analysis.region.endSec, 1.05);
  assert.equal(result.length, vocal.channels[0].length);
});

test("retune speed controls how quickly a new note is reached", () => {
  const sampleRate = 48000;
  const step = stepTone(207.65, 220, 1.0, 2.0, sampleRate);
  const hard = renderStudioAutotuneChannels([step], sampleRate, {
    ...BASE,
    retuneMs: 0,
    rangeSemitones: 2,
  });
  const fastPitch = measurePitch(hard.channels[0], sampleRate, 1.02, 1.15, 2048);
  assert.ok(Math.abs(centsBetween(fastPitch, 220)) < 25, `hard tune ${fastPitch}`);

  const slow = renderStudioAutotuneChannels([step], sampleRate, {
    ...BASE,
    retuneMs: 180,
    rangeSemitones: 2,
  });
  const early = measurePitch(slow.channels[0], sampleRate, 1.02, 1.12, 2048);
  const late = measurePitch(slow.channels[0], sampleRate, 1.35, 1.55, 2048);
  assert.ok(early > 207.65 && early < 218, `slow retune early ${early}`);
  assert.ok(Math.abs(centsBetween(late, 220)) < 30, `slow retune settled ${late}`);

  // Transition is a separate note-to-note glide stage, even with instant retune.
  const glided = renderStudioAutotuneChannels([step], sampleRate, {
    ...BASE,
    retuneMs: 0,
    transitionMs: 200,
    rangeSemitones: 2,
  });
  const glideEarly = measurePitch(glided.channels[0], sampleRate, 1.02, 1.12, 2048);
  const glideLate = measurePitch(glided.channels[0], sampleRate, 1.35, 1.55, 2048);
  assert.ok(glideEarly > 207.65 && glideEarly < 217, `transition early ${glideEarly}`);
  assert.ok(Math.abs(centsBetween(glideLate, 220)) < 30, `transition settled ${glideLate}`);
});

test("humanize relaxes correction on sustained notes", () => {
  const sampleRate = 48000;
  const source = harmonicTone(185 * Math.pow(2, 25 / 1200), 1.8, sampleRate, 6);
  const correctedCents = (humanize: number): number => {
    const result = renderStudioAutotuneChannels([source], sampleRate, { ...BASE, humanize });
    const values: number[] = [];
    for (const frame of result.analysis.frames) {
      if (!frame.voiced || !Number.isFinite(frame.correctedMidi)) continue;
      if (frame.timeSec < 0.4 || frame.timeSec > 1.4) continue;
      values.push((frame.correctedMidi - 54) * 100);
    }
    values.sort((a, b) => a - b);
    return values[values.length >> 1];
  };
  const hard = correctedCents(0);
  const relaxed = correctedCents(1);
  assert.ok(Math.abs(hard) < 2, `hard-tuned residual ${hard} cents`);
  // The source is 25 cents sharp; humanize leaves a musical share of it.
  assert.ok(relaxed > 3 && relaxed < 15, `humanized residual ${relaxed} cents`);
});

test("correction range leaves notes outside the window uncorrected", () => {
  const sampleRate = 48000;
  const source = harmonicTone(185 * Math.pow(2, 60 / 1200), 1.2, sampleRate, 6);
  const narrow = analyzeStudioBuffer(makeFakeBuffer([source], sampleRate), {
    ...BASE,
    rangeSemitones: 0.25,
  });
  assert.ok(Math.abs(narrow.detectedMidi - 54.6) < 0.15);
  assert.ok(Math.abs(narrow.targetMidi - narrow.detectedMidi) < 1e-6);

  const wide = analyzeStudioBuffer(makeFakeBuffer([source], sampleRate), {
    ...BASE,
    rangeSemitones: 2,
  });
  assert.ok(Math.abs(wide.targetMidi - 55) < 1e-6);
  assert.ok(wide.targetMidi > wide.detectedMidi);
});

test("vibrato is removed at 0% and preserved at 100%", () => {
  const sampleRate = 44100;
  // ±40 cents around F#3 stays inside one chromatic target, so the test is
  // measuring vibrato handling rather than semitone-boundary snapping.
  const input = vibratoTone(185, 0.4, 5.5, 1.8, sampleRate);

  const spread = (params: AutotuneParams): number => {
    const result = renderStudioAutotuneChannels([input], sampleRate, params);
    const cents: number[] = [];
    for (const frame of result.analysis.frames) {
      if (!frame.voiced || !Number.isFinite(frame.correctedMidi)) continue;
      if (frame.timeSec < 0.4 || frame.timeSec > 1.4) continue;
      cents.push((frame.correctedMidi - 54) * 100);
    }
    const mean = cents.reduce((a, b) => a + b, 0) / Math.max(1, cents.length);
    return Math.sqrt(cents.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, cents.length));
  };

  const flat = spread({ ...BASE, vibrato: 0 });
  const preserved = spread({ ...BASE, vibrato: 1 });
  assert.ok(flat < 4, `vibrato 0 spread ${flat}`);
  assert.ok(preserved > 20, `vibrato 1 spread ${preserved}`);
  assert.ok(preserved > flat * 4);
});

test("mix 0% is an exact dry passthrough", () => {
  const vocal = loadVocalFixture();
  const result = renderStudioAutotuneChannels(vocal.channels, vocal.sampleRate, {
    ...BASE,
    transposeSemitones: 3,
    mix: 0,
  });
  assert.equal(maxAbsDifference(result.channels[0], vocal.channels[0]), 0);
});

test("stereo sources keep channel count, relative level and shared tuning", () => {
  const sampleRate = 48000;
  const left = harmonicTone(207.65, 1.4, sampleRate, 6, 0.16);
  const right = harmonicTone(207.65, 1.4, sampleRate, 6, 0.08);
  const result = renderStudioAutotuneChannels([left, right], sampleRate, {
    ...BASE,
    transposeSemitones: 2,
  });

  assert.equal(result.channels.length, 2);
  const l = measurePitch(result.channels[0], sampleRate, 0.3, 1.1, 2048);
  const r = measurePitch(result.channels[1], sampleRate, 0.3, 1.1, 2048);
  assert.ok(Math.abs(centsBetween(l, 233.082)) < 25, `left ${l}`);
  assert.ok(Math.abs(centsBetween(r, l)) < 3, `left ${l}, right ${r}`);
  const level = rms(result.channels[1], sampleRate, 0.3, 1.1) / rms(result.channels[0], sampleRate, 0.3, 1.1);
  assert.ok(level > 0.45 && level < 0.55, `right/left ${level}`);
});
