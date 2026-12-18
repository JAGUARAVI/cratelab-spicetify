import test from "node:test";
import assert from "node:assert/strict";
import { DawTrack, DrumStepGrid } from "../types";
import {
  captureSceneAtBeat,
  createPattern,
  createScene,
  duplicatePattern,
  findPattern,
  makePatternClip,
  normalizePatternClips,
  patternLengthBeats,
  removePattern,
  renamePattern,
  sanitizePatternClip,
  sanitizeScenes,
  sanitizeTrackPatternClips,
  sanitizeTrackPatterns,
} from "./model";

function drumGrid(steps: number[]): DrumStepGrid {
  const grid: DrumStepGrid = {
    kick: Array(16).fill(false),
    sub808: Array(16).fill(false),
    snare: Array(16).fill(false),
    hatClosed: Array(16).fill(false),
    hatOpen: Array(16).fill(false),
    perc: Array(16).fill(false),
  };
  for (const step of steps) grid.kick[step] = true;
  return grid;
}

function drumTrack(overrides: Partial<DawTrack> = {}): DawTrack {
  return {
    id: "trk-drums",
    name: "Drums",
    type: "drums",
    color: "#38bdf8",
    volume: 0.8,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    drumGrid: drumGrid([0, 4, 8, 12]),
    ...overrides,
  };
}

test("creates a named pattern snapshot with a whole-bar loop length", () => {
  const track = drumTrack();
  const pattern = createPattern(track, { name: "Verse" });
  assert.equal(pattern.name, "Verse");
  assert.equal(pattern.trackId, track.id);
  assert.equal(pattern.lengthBeats, 4);
  assert.equal(pattern.content.drumGrid?.kick[0], true);
  assert.ok(pattern.id.startsWith("pat-"));
  assert.equal(patternLengthBeats(pattern), 4);
});

test("duplicating a pattern deep-clones content and automation with fresh ids", () => {
  const track = drumTrack();
  const pattern = createPattern(track, { name: "Verse" });
  pattern.automation = [
    {
      id: "lane-1",
      trackId: track.id,
      param: "volume",
      enabled: true,
      points: [{ id: "p1", beat: 0, value: 0.4, curve: "linear" }],
    },
  ];
  const copy = duplicatePattern(pattern, [pattern]);
  assert.notEqual(copy.id, pattern.id);
  assert.notEqual(copy.name, pattern.name);
  assert.notEqual(copy.content.drumGrid, pattern.content.drumGrid);
  assert.notEqual(copy.automation[0], pattern.automation[0]);
  copy.content.drumGrid!.kick[0] = false;
  assert.equal(pattern.content.drumGrid!.kick[0], true, "original grid stays intact");
  copy.automation[0].points[0].value = 1;
  assert.equal(pattern.automation[0].points[0].value, 0.4, "automation points are cloned");
});

test("rename trims and refuses an empty name", () => {
  const pattern = createPattern(drumTrack(), { name: "Verse" });
  assert.equal(renamePattern(pattern, "  Chorus  ").name, "Chorus");
  assert.equal(renamePattern(pattern, "   ").name, "Verse");
});

test("deleting a pattern also removes its arrangement clips", () => {
  const track = drumTrack();
  const pattern = createPattern(track, { name: "Verse" });
  const other = createPattern(track, { name: "Chorus", fromTrack: false });
  const clips = [
    makePatternClip(track.id, pattern.id, 0, 8),
    makePatternClip(track.id, other.id, 8, 16),
  ];
  const result = removePattern([pattern, other], clips, pattern.id);
  assert.equal(result.patterns.length, 1);
  assert.equal(result.patterns[0].id, other.id);
  assert.equal(result.patternClips.length, 1);
  assert.equal(result.removedClipIds.length, 1);
  assert.equal(findPattern({ ...track, patterns: result.patterns }, pattern.id), null);
});

test("sanitizes corrupt patterns and clips instead of throwing", () => {
  const track = drumTrack();
  const patterns = sanitizeTrackPatterns(
    [
      { name: "Good", content: { drumGrid: { kick: [1, 0, 0, 0] } }, lengthBeats: 4 },
      null,
      { id: "dupe", name: "A" },
      { id: "dupe", name: "B" },
    ],
    track.id
  );
  assert.equal(patterns.length, 2, "null and duplicate ids are dropped");
  assert.equal(patterns[0].content.drumGrid?.kick[0], true);

  const clips = sanitizeTrackPatternClips(
    [
      { patternId: patterns[0].id, startBeat: 0, endBeat: 4 },
      { patternId: "missing", startBeat: 0, endBeat: 4 },
      { patternId: patterns[0].id, startBeat: -2, endBeat: -1 },
    ],
    track.id,
    patterns
  );
  assert.equal(clips.length, 2, "missing pattern reference dropped; negative range clamped");
  assert.equal(clips[1].startBeat, 0);
  assert.ok(clips[1].endBeat > clips[1].startBeat);
  const invalid = sanitizePatternClip({ patternId: "" }, track.id, new Set());
  assert.equal(invalid, null);
});

test("normalizes overlapping/invalid clip windows deterministically", () => {
  const clips = normalizePatternClips([
    makePatternClip("t", "p1", 8, 12),
    { ...makePatternClip("t", "p2", 0, 1), endBeat: 0 },
    makePatternClip("t", "p3", 4, 8),
  ] as any);
  assert.deepEqual(
    clips.map((clip) => [clip.startBeat, clip.endBeat]),
    [
      [0, 0.25],
      [4, 8],
      [8, 12],
    ]
  );
});

test("scene capture picks the pattern audible at the playhead", () => {
  const drums = drumTrack({
    patterns: [],
    patternClips: [],
  });
  const verse = createPattern(drums, { name: "Verse" });
  const chorus = createPattern(drums, { name: "Chorus", fromTrack: false });
  const clip = makePatternClip(drums.id, chorus.id, 8, 16);
  drums.patterns = [verse, chorus];
  drums.patternClips = [clip];
  const scene = createScene("Empty", [drums], 0);
  const captured = captureSceneAtBeat([drums], [scene], 10);
  assert.equal(captured.slots[drums.id].patternId, chorus.id);
  const capturedIntro = captureSceneAtBeat([drums], [scene], 2);
  assert.equal(capturedIntro.slots[drums.id].patternId, null);
});

test("scene sanitization clears slots that reference removed patterns", () => {
  const track = drumTrack();
  const pattern = createPattern(track, { name: "Verse" });
  track.patterns = [pattern];
  const scenes = sanitizeScenes(
    [
      {
        id: "s1",
        name: "Scene 1",
        slots: { [track.id]: { patternId: pattern.id, follow: { action: "next", afterBars: 2 } } },
      },
      { id: "s2", name: "Scene 2", slots: { [track.id]: { patternId: "gone" } } },
    ],
    [track],
    new Map([[track.id, new Set([pattern.id])]])
  );
  assert.equal(scenes.length, 2);
  assert.equal(scenes[0].slots[track.id].patternId, pattern.id);
  assert.equal(scenes[0].slots[track.id].follow?.afterBars, 2);
  assert.equal(scenes[1].slots[track.id].patternId, null);
});
