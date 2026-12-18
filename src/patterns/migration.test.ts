import test from "node:test";
import assert from "node:assert/strict";
import { DawTrack } from "../types";
import { migratePatternSession, migrateTrackPatterns } from "./migration";
import { patternLengthBeats } from "./model";

function legacyTracks(): DawTrack[] {
  return [
    {
      id: "trk-sampler",
      name: "Main Chops",
      type: "sampler",
      color: "#fff",
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: true,
      events: [
        { id: "e1", sliceIndex: 0, beatStart: 0.5, durationBeats: 0.5, chromaticOffset: 0, velocity: 1 },
        { id: "e2", sliceIndex: 1, beatStart: 6.25, durationBeats: 0.5, chromaticOffset: 0, velocity: 0.9 },
      ],
    },
    {
      id: "trk-drums",
      name: "Drums",
      type: "drums",
      color: "#38bdf8",
      volume: 0.8,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: false,
      drumGrid: {
        kick: Array(16).fill(false).map((_, i) => i % 4 === 0),
        sub808: Array(16).fill(false),
        snare: Array(16).fill(false).map((_, i) => i === 4 || i === 12),
        hatClosed: Array(16).fill(false).map((_, i) => i % 2 === 0),
        hatOpen: Array(16).fill(false),
        perc: Array(16).fill(false),
      },
    },
    {
      id: "trk-synth",
      name: "Bass",
      type: "synth",
      color: "#a78bfa",
      volume: 0.7,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: false,
      synthVoice: "moog808",
      synthSteps: [
        { step: 0, midi: 41, velocity: 0.9, lengthSteps: 4 },
        { step: 8, midi: 44, velocity: 0.8, lengthSteps: 4 },
      ],
    },
  ];
}

test("migrates legacy sampler events into a full-song non-looping clip", () => {
  const session = { schemaVersion: 4, bars: 4, tracks: legacyTracks() };
  const result = migratePatternSession(session, { createDefaultScene: false });
  const track = result.tracks[0];
  assert.equal(track.patterns?.length, 1);
  assert.equal(track.patternClips?.length, 1);
  assert.equal(track.patterns![0].lengthBeats, 16, "whole song length preserves absolute events");
  assert.equal(track.patternClips![0].loop, false);
  assert.equal(track.patternClips![0].endBeat, 16);
  assert.equal(track.patterns![0].content.events?.length, 2);
  assert.deepEqual(track.events, legacyTracks()[0].events, "legacy fields are untouched");
  assert.equal(result.session.schemaVersion, 5);
});

test("migrates drum and synth patterns as looping whole-bar clips", () => {
  const result = migratePatternSession({ schemaVersion: 4, bars: 4, tracks: legacyTracks() });
  const drums = result.tracks[1];
  const synth = result.tracks[2];
  assert.equal(drums.patterns?.length, 1);
  assert.equal(patternLengthBeats(drums.patterns![0]), 4);
  assert.equal(drums.patternClips![0].loop, true);
  assert.equal(drums.patternClips![0].endBeat, 16);
  assert.equal(synth.patterns?.length, 1);
  assert.equal(patternLengthBeats(synth.patterns![0]), 4);
  assert.equal(synth.patternClips![0].loop, true);
  assert.equal(synth.patterns![0].content.synthSteps?.length, 2);
});

test("creates a starter scene with each migrated pattern", () => {
  const result = migratePatternSession({ schemaVersion: 4, bars: 4, tracks: legacyTracks() });
  assert.equal(result.launcher.scenes.length, 1);
  const scene = result.launcher.scenes[0];
  for (const track of result.tracks) {
    if (!track) continue;
    assert.equal(scene.slots[track.id]?.patternId, track.patterns?.[0].id);
  }
  assert.equal(result.launcher.quantizeBeats, 4);
  assert.equal(result.launcher.performanceMode, false);
});

test("migration is idempotent and preserves an existing library", () => {
  const first = migratePatternSession({ schemaVersion: 4, bars: 4, tracks: legacyTracks() });
  const ids = first.tracks.map((track) => track.patterns![0].id);
  const second = migratePatternSession(first.session as any);
  assert.equal(second.migratedTracks, 0);
  assert.deepEqual(
    second.tracks.map((track) => track.patterns![0].id),
    ids
  );
  assert.equal(second.launcher.scenes[0].id, first.launcher.scenes[0].id);
});

test("an explicitly library-only track keeps playing its legacy timeline", () => {
  const track = legacyTracks()[1];
  track.patterns = [
    {
      id: "pat-existing",
      trackId: track.id,
      name: "Pattern 1",
      color: "#fff",
      lengthBeats: 4,
      content: { drumGrid: track.drumGrid },
      automation: [],
      createdAt: 1,
      updatedAt: 1,
    },
  ];
  const result = migrateTrackPatterns(track, 16, { beatsPerBar: 4, stepsPerBar: 16 });
  assert.equal(result.track.patternClips?.length, 0);
  assert.equal(result.changed, false);
  assert.equal(result.track.drumGrid, track.drumGrid, "legacy content remains authoritative");
});

test("migration never drops a malformed track's data", () => {
  const result = migratePatternSession({
    schemaVersion: 4,
    bars: 4,
    tracks: [legacyTracks()[2], { name: "no id" }, null] as any,
  });
  assert.equal(result.tracks.length, 3);
  assert.equal(result.tracks[2], null);
  assert.ok(result.notes.some((note) => /malformed track/.test(note)));
  assert.equal(result.tracks[0].patterns?.length, 1);
});

test("empty sessions stay empty", () => {
  const result = migratePatternSession({ schemaVersion: 5, bars: 4, tracks: [] });
  assert.equal(result.tracks.length, 0);
  assert.equal(result.launcher.scenes.length, 0);
  assert.equal(result.migrated, false);
});
