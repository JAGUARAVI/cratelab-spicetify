import test from "node:test";
import assert from "node:assert/strict";
import aahC3Url from "../../src/library/packs/core/audio/vocals/aah-c3.wav";
import { decodeWav } from "../multisample/wav";
import {
  isNeuralAutotuneEnabled,
  neuralAutotuneAvailability,
  NEURAL_AUTOTUNE_FLAG_KEY,
} from "../../src/autotune/neural/flag";
import { detectPitchYinFrames } from "../../src/autotune/neural/yinFallback";
import { detectPitchWithFallback, NeuralPitchDetector } from "../../src/autotune/neural/service";
import { loadSwiftF0, NeuralModelError } from "../../src/autotune/neural/swiftf0";
import { loadVocoder, VocoderError } from "../../src/autotune/neural/vocoder";
import { PC_NSF_HIFIGAN, SWIFTF0_MODEL } from "../../src/autotune/neural/models";
import { predictNoteTargets, estimateKey, segmentNotes } from "../../src/autotune/neural/notes";
import { NeuralPitchTrack } from "../../src/autotune/neural/types";

function loadAah(): { channels: Float32Array[]; sampleRate: number } {
  const base64 = aahC3Url.split(",")[1] || "";
  const decoded = decodeWav(Uint8Array.from(Buffer.from(base64, "base64")));
  return { channels: decoded.channels, sampleRate: decoded.sampleRate };
}

function trackFromMidi(
  values: Array<{ timeSec: number; midi: number; confidence?: number; voiced?: boolean }>,
  hopSec = 0.016
): NeuralPitchTrack {
  return {
    frames: values.map((value) => ({
      timeSec: value.timeSec,
      frequencyHz: value.voiced === false ? 0 : 440 * Math.pow(2, (value.midi - 69) / 12),
      midi: value.voiced === false ? Number.NaN : value.midi,
      confidence: value.confidence ?? 0.95,
      voiced: value.voiced !== false,
      loudnessDb: -20,
    })),
    hopSec,
    sampleRate: 16000,
    source: "neural",
    modelId: "test-fixture",
    warnings: [],
    analysisMs: 1,
  };
}

test("neural research flag is OFF by default and opt-in everywhere", () => {
  assert.equal(isNeuralAutotuneEnabled({}), false);
  assert.equal(isNeuralAutotuneEnabled({ search: "?cratelabNeuralAutotune=0" }), false);
  assert.equal(isNeuralAutotuneEnabled({ search: "?cratelabNeuralAutotune=1" }), true);
  assert.equal(
    isNeuralAutotuneEnabled({ storage: { getItem: (key) => (key === NEURAL_AUTOTUNE_FLAG_KEY ? "1" : null) } }),
    true
  );
  assert.equal(isNeuralAutotuneEnabled({ global: { __CRATELAB_NEURAL_AUTOTUNE__: true } }), true);
  const availability = neuralAutotuneAvailability({});
  assert.equal(availability.enabled, false);
  assert.match(availability.reason, /OFF/);
});

test("disabled neural detector falls back to real YIN and labels the path", async () => {
  const { channels, sampleRate } = loadAah();
  const track = await detectPitchWithFallback(null, channels, sampleRate, {
    startSec: 0.1,
    endSec: 0.8,
  });
  assert.equal(track.source, "yin-fallback");
  assert.match(track.fallbackReason || "", /OFF|disabled/i);
  assert.ok(track.frames.filter((frame) => frame.voiced).length > 20);
  assert.ok(track.frames.every((frame) => Number.isFinite(frame.timeSec)));
});

test("NeuralPitchDetector refuses to load when the flag is off", async () => {
  const detector = new NeuralPitchDetector({ enabled: false });
  assert.equal(detector.enabled, false);
  await assert.rejects(detector.load(), (error: unknown) => {
    return error instanceof NeuralModelError && error.code === "RUNTIME_MISSING";
  });
});

test("enabled detector without a model reports MODEL_MISSING", async () => {
  const detector = new NeuralPitchDetector({
    enabled: true,
    ort: { Tensor: class {}, InferenceSession: { create: async () => ({ run: async () => ({}) }) } } as never,
  });
  await assert.rejects(detector.load(), (error: unknown) => {
    return error instanceof NeuralModelError && error.code === "MODEL_MISSING";
  });
});

test("SwiftF0 hash verification rejects a modified model", async () => {
  const ort = {
    Tensor: class {},
    InferenceSession: {
      create: async () => {
        throw new Error("must not be reached");
      },
    },
  };
  await assert.rejects(
    loadSwiftF0({ ort: ort as never, model: new Uint8Array([1, 2, 3]), verifyHash: true }),
    (error: unknown) => error instanceof NeuralModelError && error.code === "MODEL_HASH_MISMATCH"
  );
});

test("SwiftF0 session failures are reported with a stable error code", async () => {
  const ort = {
    Tensor: class {},
    InferenceSession: {
      create: async () => {
        throw new Error("simulated ORT failure");
      },
    },
  };
  await assert.rejects(
    loadSwiftF0({ ort: ort as never, model: new Uint8Array([1, 2, 3]), verifyHash: false }),
    (error: unknown) => error instanceof NeuralModelError && error.code === "SESSION_FAILED"
  );
});

test("non-commercial vocoder weights are blocked without an explicit opt-in", async () => {
  const ort = {
    Tensor: class {},
    InferenceSession: { create: async () => ({ run: async () => ({}) }) },
  };
  assert.equal(PC_NSF_HIFIGAN.licence.commercialUse, false);
  await assert.rejects(
    loadVocoder({
      ort: ort as never,
      model: new Uint8Array([1]),
      descriptor: PC_NSF_HIFIGAN,
      verifyHash: false,
    }),
    (error: unknown) => error instanceof VocoderError && error.code === "LICENCE_BLOCKED"
  );
});

test("model metadata pins the audited hashes and licences", () => {
  assert.equal(SWIFTF0_MODEL.licence.spdx, "MIT");
  assert.equal(SWIFTF0_MODEL.licence.commercialUse, true);
  assert.match(SWIFTF0_MODEL.sha256, /^[0-9a-f]{64}$/);
  assert.equal(PC_NSF_HIFIGAN.licence.commercialUse, false);
  assert.equal(PC_NSF_HIFIGAN.requiresNonCommercialOptIn, true);
});

test("note segmentation and target prediction use the measured C3 fixture", () => {
  const { channels, sampleRate } = loadAah();
  const track = detectPitchYinFrames(channels, sampleRate, { startSec: 0.1, endSec: 1.3 });
  const prediction = predictNoteTargets(track, {
    key: 0,
    scale: "major",
    mode: "scale",
    minNoteSec: 0.08,
  });
  assert.ok(prediction.notes.length >= 1);
  const first = prediction.notes[0];
  assert.ok(Math.abs(first.sourceMidi - 48) < 0.25, `C3 source ${first.sourceMidi}`);
  assert.equal(Math.round(first.targetMidi), 48);
  assert.equal(prediction.appliedKey, 0);
  assert.equal(prediction.appliedScale, "major");
  assert.ok(prediction.frames.some((frame) => frame.voiced && Math.abs(frame.targetMidi - 48) < 0.3));
});

test("a 40-cent-sharp note is corrected to the scale centre without flattening its contour", () => {
  const frames = [];
  for (let i = 0; i < 60; i++) {
    const time = i * 0.016;
    const vibrato = 0.3 * Math.sin(2 * Math.PI * 5.5 * time);
    frames.push({ timeSec: time, midi: 57.4 + vibrato, confidence: 0.95 });
  }
  const track = trackFromMidi(frames);
  const prediction = predictNoteTargets(track, {
    key: 9,
    scale: "minor",
    mode: "scale",
    maxCorrectionSemitones: 1,
  });
  assert.equal(prediction.notes.length, 1);
  const note = prediction.notes[0];
  assert.ok(Math.abs(note.sourceMidi - 57.4) < 0.1);
  assert.ok(Math.abs(note.targetMidi - 57) < 0.02, `target ${note.targetMidi}`);

  const sourceResiduals: number[] = [];
  const targetResiduals: number[] = [];
  for (let i = 0; i < frames.length; i++) {
    const target = prediction.frames[i];
    if (!target.voiced) continue;
    sourceResiduals.push(frames[i].midi - note.sourceMidi);
    targetResiduals.push(target.targetMidi - note.targetMidi);
  }
  assert.ok(sourceResiduals.length > 30);
  for (let i = 0; i < sourceResiduals.length; i++) {
    assert.ok(Math.abs(sourceResiduals[i] - targetResiduals[i]) < 1e-6);
  }
  const amplitude = Math.max(...sourceResiduals) - Math.min(...sourceResiduals);
  assert.ok(amplitude > 0.4, `vibrato should survive, range ${amplitude}`);
});

test("context interval prior resolves a 67-cent-flat E4 against an A-C-E arpeggio", () => {
  const notes = [
    { midi: 57.69, seconds: 0.32 },
    { midi: 60.77, seconds: 0.32 },
    { midi: 64.67, seconds: 0.32 },
  ];
  const frames = [];
  let time = 0;
  for (const note of notes) {
    for (let i = 0; i < Math.round(note.seconds / 0.016); i++) {
      frames.push({ timeSec: time, midi: note.midi, confidence: 0.95 });
      time += 0.016;
    }
  }
  const prediction = predictNoteTargets(trackFromMidi(frames), {
    key: 9,
    scale: "minor",
    mode: "scale",
    maxCorrectionSemitones: 2,
  });
  assert.equal(prediction.notes.length, 3);
  assert.deepEqual(
    prediction.notes.map((note) => Math.round(note.targetMidi)),
    [57, 60, 64]
  );
});

test("Krumhansl key estimate identifies a C major triad", () => {
  const notes = [
    { startSec: 0, endSec: 0.5, sourceMidi: 48, targetMidi: 48 },
    { startSec: 0.5, endSec: 1.0, sourceMidi: 52, targetMidi: 52 },
    { startSec: 1.0, endSec: 1.5, sourceMidi: 55, targetMidi: 55 },
  ].map((note) => ({
    ...note,
    confidence: 0.9,
    voicedFrames: 30,
    contourRangeSemitones: 0.1,
    corrected: false,
    firstFrame: 0,
    lastFrame: 30,
  }));
  const key = estimateKey(notes as never);
  assert.equal(key.tonic, 0);
  assert.equal(key.mode, "major");
  assert.ok(key.confidence > 0.2);
});

test("silence produces no fabricated notes", () => {
  const track = trackFromMidi(
    Array.from({ length: 20 }, (_, i) => ({ timeSec: i * 0.016, midi: Number.NaN, voiced: false }))
  );
  const notes = segmentNotes(track);
  assert.equal(notes.length, 0);
  const prediction = predictNoteTargets(track, { key: 0, scale: "major" });
  assert.equal(prediction.notes.length, 0);
  assert.match(prediction.warnings[0], /No stable notes/i);
});
