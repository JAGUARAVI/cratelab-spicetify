import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { analyzeSample } from "../../src/analysis/analyze";
import { decodeWav, type AudioData } from "../../src/analysis/audio";
import {
  buildFeatureVector,
  deriveTags,
  findDuplicates,
  findSimilar,
  sampleSimilarity,
} from "../../src/analysis/features";
import { AUTO_COLLECTIONS, buildAutoCollections, collectionCounts } from "../../src/analysis/collections";
import { analyzeSample as analyze } from "../../src/analysis/analyze";
import { makeChordFixture, makeGrooveFixture } from "../fixtures/analysisSignals";

const DRUMS_DIR = path.resolve(process.cwd(), "src/library/packs/core/audio/drums");

function readAudio(file: string): AudioData {
  const buffer = fs.readFileSync(file);
  const wav = decodeWav(buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  return { sampleRate: wav.sampleRate, channels: wav.channels };
}

function scaleAudio(audio: AudioData, gain: number): AudioData {
  return {
    sampleRate: audio.sampleRate,
    channels: audio.channels.map((channel) => {
      const out = new Float32Array(channel.length);
      for (let i = 0; i < channel.length; i++) out[i] = channel[i] * gain;
      return out;
    }),
  };
}

test("feature vector: fixed schema with finite values for every block", () => {
  const chord = makeChordFixture([0, 4, 7]);
  const analysis = analyzeSample({ sampleRate: chord.sampleRate, channels: chord.channels });
  const vector = buildFeatureVector(analysis);
  assert.equal(vector.vector.length, vector.names.length);
  assert.equal(vector.names.length, 24);
  for (const value of vector.vector) assert.ok(Number.isFinite(value), "feature values must be finite");
  assert.ok(vector.vector.some((value) => value !== 0), "feature vector must not be all zeros");
});

test("similarity: identical material scores 1, gain-changed material stays near 1", () => {
  const kick = readAudio(path.join(DRUMS_DIR, "909-house-kick.wav"));
  const kickAnalysis = analyzeSample(kick);
  const quietKick = analyzeSample(scaleAudio(kick, 0.5));
  assert.ok(sampleSimilarity(kickAnalysis, kickAnalysis) > 0.999);
  const gainSim = sampleSimilarity(kickAnalysis, quietKick);
  assert.ok(gainSim > 0.97, `gain-scaled similarity ${gainSim.toFixed(3)}`);
});

test("similarity: different drum families are dissimilar; same-key chords are similar", () => {
  const kick = analyzeSample(readAudio(path.join(DRUMS_DIR, "909-house-kick.wav")));
  const snare = analyzeSample(readAudio(path.join(DRUMS_DIR, "909-house-snare.wav")));
  assert.ok(sampleSimilarity(kick, snare) < 0.8, `kick/snare similarity ${sampleSimilarity(kick, snare)}`);

  const cMajor = analyzeSample({
    sampleRate: 44100,
    channels: makeChordFixture([0, 4, 7], { octave: 4 }).channels,
  });
  const aMinor = analyzeSample({
    sampleRate: 44100,
    channels: makeChordFixture([9, 0, 4], { octave: 4 }).channels,
  });
  const fSharpMajor = analyzeSample({
    sampleRate: 44100,
    channels: makeChordFixture([6, 10, 1], { octave: 4 }).channels,
  });
  const related = sampleSimilarity(cMajor, aMinor);
  const distant = sampleSimilarity(cMajor, fSharpMajor);
  assert.ok(related > distant, `related ${related.toFixed(3)} should exceed distant ${distant.toFixed(3)}`);
  assert.ok(related > 0.45, `C major vs A minor similarity ${related.toFixed(3)}`);
});

test("findSimilar ranks the closest candidates first and skips exact content", () => {
  const cMajor = analyzeSample({ sampleRate: 44100, channels: makeChordFixture([0, 4, 7]).channels });
  const aMinor = analyzeSample({ sampleRate: 44100, channels: makeChordFixture([9, 0, 4]).channels });
  const fSharpMajor = analyzeSample({ sampleRate: 44100, channels: makeChordFixture([6, 10, 1]).channels });
  const copies = [
    { id: "dup", analysis: cMajor },
    { id: "aminor", analysis: aMinor },
    { id: "fsharp", analysis: fSharpMajor },
  ];
  const matches = findSimilar(cMajor, copies, { limit: 5, minScore: 0.3 });
  assert.ok(matches.every((match) => match.id !== "dup"), "should skip identical content");
  assert.equal(matches[0].id, "aminor", `expected aminor first, got ${matches.map((m) => m.id).join(",")}`);
  assert.ok(matches[0].score >= matches[matches.length - 1].score);
});

test("duplicate detection: exact hash matches and near duplicates are grouped", () => {
  const snare = readAudio(path.join(DRUMS_DIR, "808-trap-snare.wav"));
  const original = analyzeSample(snare);
  const sameContent = analyzeSample(snare);
  const quieter = analyzeSample(scaleAudio(snare, 0.6));
  const kick = analyzeSample(readAudio(path.join(DRUMS_DIR, "808-trap-kick.wav")));

  const groups = findDuplicates([
    { id: "snare-a", analysis: original },
    { id: "snare-b", analysis: sameContent },
    { id: "snare-quiet", analysis: quieter },
    { id: "kick", analysis: kick },
  ]);
  const snareGroup = groups.find((group) => group.exact.includes("snare-b") || group.exact.includes("snare-a"));
  assert.ok(snareGroup, "duplicate group exists");
  const groupIds = new Set([...(snareGroup?.exact ?? []), ...(snareGroup?.near.map((n) => n.id) ?? [])]);
  assert.ok(groupIds.has("snare-quiet"), "gain-scaled copy is a near duplicate");
  assert.ok(!groupIds.has("kick"), "a kick is not a duplicate of a snare");
  // A clean set with no duplicates yields no groups.
  assert.deepEqual(findDuplicates([{ id: "kick", analysis: kick }]), []);
});

test("auto-tagging: tags are derived from measured content", () => {
  const kick = analyzeSample(readAudio(path.join(DRUMS_DIR, "808-trap-kick.wav")));
  assert.equal(kick.role, "kick");
  assert.ok(kick.tags.includes("kick"));
  assert.ok(kick.tags.includes("percussive"));
  assert.ok(kick.tags.includes("one-shot"));
  assert.ok(kick.tags.includes("mono"));
  assert.ok(kick.tags.includes("bass-heavy"));

  const loop = analyzeSample(
    { sampleRate: 44100, channels: makeGrooveFixture({ bpm: 100, bars: 4, seed: 55 }).channels },
    { bpmHint: 100 }
  );
  assert.ok(loop.tags.includes("loop"));
  assert.ok(loop.tags.includes("4/4"));
  assert.ok(loop.tags.includes("rhythmic"));
  assert.ok(loop.tags.includes("percussive"));

  const chord = analyzeSample({ sampleRate: 44100, channels: makeChordFixture([5, 8, 0]).channels });
  assert.ok(chord.tags.includes("minor"));
  assert.ok(chord.tags.includes("f-minor"));
  assert.ok(chord.tags.includes("tonal"));
  assert.ok(chord.tags.includes("chords"));
  // Re-deriving from the stored analysis must be deterministic.
  assert.deepEqual(deriveTags(chord), chord.tags);
});

test("auto-collections: items land in the collections their analysis supports", () => {
  const kick = analyzeSample(readAudio(path.join(DRUMS_DIR, "808-trap-kick.wav")));
  const snare = analyzeSample(readAudio(path.join(DRUMS_DIR, "808-trap-snare.wav")));
  const loop = analyzeSample(
    { sampleRate: 44100, channels: makeGrooveFixture({ bpm: 124, bars: 4, seed: 88 }).channels },
    { bpmHint: 124 }
  );
  const minorChord = analyzeSample({ sampleRate: 44100, channels: makeChordFixture([5, 8, 0]).channels });

  const items = [
    { id: "kick", analysis: kick },
    { id: "snare", analysis: snare },
    { id: "loop", analysis: loop },
    { id: "chord", analysis: minorChord },
  ];
  const collections = buildAutoCollections(items);
  const byId = new Map(collections.map((match) => [match.collection.id, match.items.map((i) => i.id)]));
  assert.ok(byId.get("auto.drums.kick")?.includes("kick"), "kick collection contains the kick");
  assert.ok(!byId.get("auto.drums.kick")?.includes("snare"), "snare is not in the kick collection");
  assert.ok(byId.get("auto.drums.snare")?.includes("snare"));
  assert.ok(byId.get("auto.loops")?.includes("loop"));
  assert.ok(byId.get("auto.key.minor")?.includes("chord"));
  assert.ok(byId.get("auto.tempo.120-140")?.includes("loop"));
  assert.ok(byId.get("auto.mix.mono")?.includes("kick"));

  const counts = collectionCounts(items);
  for (const collection of AUTO_COLLECTIONS) {
    assert.ok(collection.id.startsWith("auto."));
    assert.ok(collection.name.length > 0 && collection.description.length > 0);
    if (counts[collection.id] !== undefined) assert.ok(counts[collection.id] > 0);
  }
  // Every collection must be deterministic and sorted by priority.
  const ids = collections.map((match) => match.collection.order);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b));
});
