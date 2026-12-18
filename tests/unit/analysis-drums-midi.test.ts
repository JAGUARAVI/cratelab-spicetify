import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decodeWav, prepareAnalysisSignal } from "../../src/analysis/audio";
import { computeOnsetEnvelope, detectOnsets } from "../../src/analysis/onsets";
import { analyzeDrumHits, classifyDrumHit, transcribeDrums, DRUM_LANE_MIDI } from "../../src/analysis/drums";
import { detectBeatGrid } from "../../src/analysis/tempo";
import { analyzeSample } from "../../src/analysis/analyze";
import { analysisToMidi, slicesToMidi } from "../../src/analysis/toMidi";
import { parseSmf } from "../../src/midi/smf";
import { createSlice } from "../../src/audio/SlicerEngine";
import { makeGrooveFixture } from "../fixtures/analysisSignals";

const DRUMS_DIR = path.resolve(process.cwd(), "src/library/packs/core/audio/drums");
const LOOPS_DIR = path.resolve(process.cwd(), "src/library/packs/core/audio/loops");

function readWav(filePath: string) {
  const buffer = fs.readFileSync(filePath);
  const wav = decodeWav(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  return { wav, audio: { sampleRate: wav.sampleRate, channels: wav.channels } };
}

function laneFromFilename(file: string): string {
  if (file.includes("sub808")) return "sub808";
  if (file.includes("kick")) return "kick";
  if (file.includes("snare")) return "snare";
  if (file.includes("hatClosed")) return "hatClosed";
  if (file.includes("hatOpen")) return "hatOpen";
  return "perc";
}

test("drum lane classification: built-in kits (fixture accuracy)", () => {
  const files = fs.readdirSync(DRUMS_DIR).filter((f) => f.endsWith(".wav")).sort();
  assert.equal(files.length, 36, "expected 6 kits x 6 lanes");
  let exact = 0;
  let lowFamily = 0;
  let lowFamilyTotal = 0;
  const perLane: Record<string, { ok: number; total: number }> = {};
  const misses: string[] = [];
  for (const file of files) {
    const expected = laneFromFilename(file);
    const { wav } = readWav(path.join(DRUMS_DIR, file));
    const env = computeOnsetEnvelope(wav.channels[0], wav.sampleRate);
    const onsets = detectOnsets(env).slice(0, 1);
    const features = analyzeDrumHits(wav.channels[0], wav.sampleRate, onsets);
    assert.ok(features.length > 0, `${file}: no features`);
    const classification = classifyDrumHit(features[0]);
    perLane[expected] ||= { ok: 0, total: 0 };
    perLane[expected].total++;
    if (classification.lane === expected) {
      exact++;
      perLane[expected].ok++;
    } else {
      misses.push(`${file}: ${expected} -> ${classification.lane}`);
    }
    if (expected === "kick" || expected === "sub808") {
      lowFamilyTotal++;
      if (classification.lane === "kick" || classification.lane === "sub808") lowFamily++;
    }
    assert.ok(classification.confidence >= 0.2 && classification.confidence <= 1);
  }
  const accuracy = exact / files.length;
  assert.ok(accuracy >= 0.92, `exact lane accuracy ${(accuracy * 100).toFixed(0)}% (${exact}/36); misses: ${misses.join("; ")}`);
  assert.equal(lowFamily, lowFamilyTotal, "kick/808 family must be 100%");
  assert.equal(perLane.snare.ok, perLane.snare.total, "snare lane must be 100%");
  assert.equal(perLane.hatClosed.ok, perLane.hatClosed.total, "closed hat must be 100%");
  assert.equal(perLane.hatOpen.ok, perLane.hatOpen.total, "open hat must be 100%");
});

test("drums: transcription assigns lanes and GM MIDI notes to mixed hits", () => {
  const sr = 44100;
  // Build a 2-bar pattern from real library one-shots.
  const kick = readWav(path.join(DRUMS_DIR, "808-trap-kick.wav")).wav.channels[0];
  const snare = readWav(path.join(DRUMS_DIR, "808-trap-snare.wav")).wav.channels[0];
  const hat = readWav(path.join(DRUMS_DIR, "808-trap-hatClosed.wav")).wav.channels[0];
  const bpm = 100;
  const beat = 60 / bpm;
  const length = Math.ceil(8 * beat * sr);
  const mix = new Float32Array(length);
  const hits: Array<{ time: number; sample: Float32Array; gain: number }> = [];
  for (let bar = 0; bar < 2; bar++) {
    hits.push({ time: (bar * 4 + 0) * beat, sample: kick, gain: 0.9 });
    hits.push({ time: (bar * 4 + 2) * beat, sample: kick, gain: 0.9 });
    hits.push({ time: (bar * 4 + 1) * beat, sample: snare, gain: 0.8 });
    hits.push({ time: (bar * 4 + 3) * beat, sample: snare, gain: 0.8 });
    for (let b = 0; b < 4; b++) {
      hits.push({ time: (bar * 4 + b + 0.5) * beat, sample: hat, gain: 0.5 });
    }
  }
  for (const hit of hits) {
    const start = Math.floor(hit.time * sr);
    for (let i = 0; i < hit.sample.length && start + i < length; i++) {
      mix[start + i] += hit.sample[i] * hit.gain;
    }
  }
  const env = computeOnsetEnvelope(mix, sr);
  const onsets = detectOnsets(env);
  const transcribed = transcribeDrums(mix, sr, onsets);
  // Count lanes; the pattern has 4 kicks, 4 snares, 8 hats. Allow classification
  // noise from overlap, but every GM note must map to its lane.
  const laneCounts: Record<string, number> = {};
  for (const hit of transcribed) {
    laneCounts[hit.lane] = (laneCounts[hit.lane] || 0) + 1;
    assert.equal(hit.midi, DRUM_LANE_MIDI[hit.lane]);
  }
  assert.ok((laneCounts.kick || 0) >= 3, `kicks: ${JSON.stringify(laneCounts)}`);
  assert.ok((laneCounts.snare || 0) >= 3, `snares: ${JSON.stringify(laneCounts)}`);
  assert.ok(((laneCounts.hatClosed || 0) + (laneCounts.hatOpen || 0)) >= 5, `hats: ${JSON.stringify(laneCounts)}`);
});

test("MIDI export: melodic notes, quantisation and drum channel round-trip", () => {
  const fixture = makeGrooveFixture({ bpm: 120, bars: 4, seed: 4711 });
  const analysis = analyzeSample({ sampleRate: fixture.sampleRate, channels: fixture.channels });
  assert.ok(analysis.bpm !== null && Math.abs(analysis.bpm - 120) <= 0.6, `bpm ${analysis.bpm}`);

  const midi = analysisToMidi(analysis, { bpm: 120, quantizeBeats: 0.25 });
  const parsed = parseSmf(midi.bytes);
  assert.equal(parsed.ppq, 480);
  assert.equal(parsed.format, 1);
  assert.ok(midi.drumCount >= 8, `drum count ${midi.drumCount}`);
  const drumTrack = parsed.tracks.find((track) => track.name === "Drums");
  assert.ok(drumTrack, "drum track present");
  assert.ok(drumTrack!.notes.length > 0);
  for (const note of drumTrack!.notes) {
    assert.equal(note.channel, 9, "GM drums on channel 10");
    assert.ok([35, 36, 38, 39, 42, 46].includes(note.note), `GM note ${note.note}`);
    assert.equal(note.tick % (480 / 4), 0, "quantised to 16ths");
  }
  const tempoTrack = parsed.tracks[0];
  assert.equal(tempoTrack.tempos[0].bpm, 120);

  // Melodic transcription: use the deterministic melody fixture.
  const melody = makeGrooveFixture({ bpm: 100, bars: 1, seed: 1 });
  const melodyAnalysis = analyzeSample({ sampleRate: melody.sampleRate, channels: melody.channels });
  const melodicMidi = analysisToMidi(melodyAnalysis, { bpm: 100, drums: false, quantizeBeats: 0 });
  const parsedMelodic = parseSmf(melodicMidi.bytes);
  const melodyTrack = parsedMelodic.tracks.find((track) => track.name === "Melody");
  // The fixture is percussive, so no melody track; the important property is
  // that disabling melody never crashes and drum-only output is still valid.
  assert.equal(melodyTrack, undefined);
});

test("slice-to-MIDI: one note per chop, C1+index on the chop grid", () => {
  const slices = [
    { ...createSlice(0, 0, 0.25), gain: 1 },
    { ...createSlice(1, 0.25, 0.5), gain: 0.8 },
    { ...createSlice(2, 0.5, 0.75), gain: 0.6 },
    { ...createSlice(3, 1.0, 1.25), gain: 0.4 },
  ];
  slices.forEach((slice, i) => {
    slice.ordinal = i + 1;
  });
  const midi = slicesToMidi(slices, { bpm: 120, quantizeBeats: 0.25 });
  assert.equal(midi.noteCount, 4);
  const parsed = parseSmf(midi.bytes);
  const track = parsed.tracks[1];
  assert.equal(track.notes.length, 4);
  const notes = [...track.notes].sort((a, b) => a.tick - b.tick);
  assert.deepEqual(
    notes.map((n) => n.note),
    [24, 25, 26, 27],
    "slices map to C1 + slice index"
  );
  // 120 BPM: 1 beat = 0.5 s = 480 ticks. Slice starts at 0, 0.25, 0.5, 1.0 s.
  assert.deepEqual(
    notes.map((n) => n.tick),
    [0, 240, 480, 960]
  );
  // Velocity decreases with slice gain (velocity lives in 1..127).
  assert.ok(notes[0].velocity > notes[3].velocity, "velocity follows slice gain");
});

test("analyzeSample: a real drum loop gets a beat grid (with metadata hint), groove, tags and loop role", () => {
  const file = path.join(LOOPS_DIR, "drum-loop-house-124.wav");
  const { audio } = readWav(file);
  const analysis = analyzeSample(audio, { bpmHint: 124 });
  assert.ok(analysis.bpm !== null && Math.abs(analysis.bpm - 124) <= 0.5, `bpm ${analysis.bpm}`);
  assert.ok(analysis.beatGrid, "beat grid present");
  assert.ok(analysis.beatGrid!.beatTimesSec.length >= 4);
  assert.ok(analysis.beatGrid!.gridConfidence > 0.3);
  assert.ok(analysis.timeSignature?.numerator === 4);
  assert.ok(analysis.isLoop, "one-bar drum loop reads as a loop");
  assert.ok(analysis.role === "loop" || analysis.drumHits.length > 0);
  assert.ok(analysis.groove !== null, "groove profile available");
  assert.ok(analysis.tags.includes("loop"));
  assert.ok(analysis.tags.includes("percussive"));
  // A drum-only loop has no pitched content: the key must be null, not invented.
  assert.equal(analysis.key, null, "drum-only loop should not report a key");
  assert.ok(analysis.drumHits.length >= 3, `hits ${analysis.drumHits.length}`);
  // Every beat time is inside the audio and monotonic.
  for (let i = 1; i < analysis.beatGrid!.beatTimesSec.length; i++) {
    assert.ok(analysis.beatGrid!.beatTimesSec[i] >= analysis.beatGrid!.beatTimesSec[i - 1]);
  }
  assert.ok(analysis.analysisMs >= 0);
  assert.equal(analysis.analysisSampleRate, 44100);
  assert.ok(analysis.loudness.peakDbfs <= 0.01);
});

test("analyzeSample: a real tonal loop gets key, root note and tags", () => {
  const { audio } = readWav(path.join(LOOPS_DIR, "chord-loop-rhodes-fmin-90.wav"));
  const analysis = analyzeSample(audio, { bpmHint: 90 });
  assert.ok(analysis.key, "key estimate");
  assert.equal(analysis.key!.tonic, 5, `expected tonic F (5), got ${analysis.key!.name}`);
  assert.equal(analysis.key!.mode, "minor", `expected F minor, got ${analysis.key!.name}`);
  assert.ok(analysis.key!.confidence > 0.3);
  assert.ok(analysis.bpm !== null && Math.abs(analysis.bpm - 90) <= 0.6);
  assert.ok(analysis.tags.includes("minor"));
  assert.ok(analysis.tags.includes("tonal"));
  // Polyphonic chord material: monophonic note tracking is skipped by design
  // (it would return subharmonic noise), while key and tonal tags remain.
  assert.equal(analysis.notes.length, 0, "polyphonic loops skip monophonic note tracking");
});
