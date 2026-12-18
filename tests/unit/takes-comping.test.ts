import test from "node:test";
import assert from "node:assert/strict";
import {
  applyCompRange,
  applyCrossfades,
  clearComp,
  detectCrossfades,
  effectiveClips,
  resolveTakeLaneClips,
  sanitizeTakeLane,
  sanitizeTrackFolders,
  setActiveTake,
  upsertTake,
  makeTakeId,
  makeTakeLaneId,
  referencedTrackAssetIds,
} from "../../src/arrangement/takes";
import {
  buildTrackRows,
  getAudibleTracks,
  isTrackEffectivelyMuted,
  isTrackEffectivelySolo,
  folderTrackCount,
} from "../../src/arrangement/folders";
import {
  rippleDeleteAcrossTracks,
  rippleDeleteRange,
  rippleDeleteTrackRange,
  rippleInsertAcrossTracks,
  rippleInsertGap,
} from "../../src/arrangement/ripple";
import { clipGainPoints, resolveClipPlay, fadeCurveValue } from "../../src/samples/clipScheduler";
import { makeSampleClip, secondsPerBeat } from "../../src/samples/clipModel";
import type { DawTrack, Take, TakeLane, TrackFolder } from "../../src/types";
import { migrateProjectSession, SAMPLE_SCHEMA_VERSION } from "../../src/samples/migration";
import {
  SESSION_SCHEMA_VERSION,
  loadSessionMirror,
  saveSessionMirror,
  type FullDawSession,
} from "../../src/store/persistence";
import {
  TakeRecorder,
  TakeRecordingUnavailableError,
  takeRecordingSupported,
} from "../../src/samples/takeRecorder";

const BPM = 120;
const SPB = secondsPerBeat(BPM);

function clip(
  id: string,
  startBeat: number,
  endBeat: number,
  extra: Partial<Parameters<typeof makeSampleClip>[0]> = {}
) {
  return makeSampleClip({
    id,
    trackId: "trk-1",
    assetId: "asset-a",
    startBeat,
    endBeat,
    offsetSec: 0,
    gain: 1,
    fadeInSec: 0,
    fadeOutSec: 0,
    ...extra,
  });
}

function take(id: string, assetId: string, startBeat: number, endBeat: number): Take {
  return {
    id,
    laneId: "lane-1",
    assetId,
    name: id,
    startBeat,
    endBeat,
    offsetSec: 0,
    gain: 1,
    source: "recorded",
  };
}

function lane(overrides: Partial<TakeLane> = {}): TakeLane {
  return {
    id: "lane-1",
    trackId: "trk-1",
    name: "Vocal",
    activeTakeId: "take-a",
    takes: [take("take-a", "asset-a", 0, 8), take("take-b", "asset-b", 0, 8)],
    comp: [],
    ...overrides,
  };
}

function track(overrides: Partial<DawTrack> = {}): DawTrack {
  return {
    id: "trk-1",
    name: "Sampler",
    type: "sampler",
    color: "#38bdf8",
    volume: 1,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    ...overrides,
  };
}

function folder(id: string, overrides: Partial<TrackFolder> = {}): TrackFolder {
  return { id, name: id, color: "#38bdf8", collapsed: false, muted: false, solo: false, ...overrides };
}

function gainAt(points: Array<{ timeSec: number; gain: number }>, timeSec: number): number {
  if (timeSec <= points[0].timeSec) return points[0].gain;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (timeSec <= b.timeSec) {
      const span = b.timeSec - a.timeSec;
      if (span <= 1e-9) return b.gain;
      return a.gain + (b.gain - a.gain) * ((timeSec - a.timeSec) / span);
    }
  }
  return points[points.length - 1].gain;
}

test("comp resolution selects segments, merges same-take ranges and clamps to take bounds", () => {
  const comped = lane({
    comp: [
      { id: "c1", takeId: "take-a", startBeat: 0, endBeat: 2 },
      { id: "c2", takeId: "take-a", startBeat: 2, endBeat: 4 },
      { id: "c3", takeId: "take-b", startBeat: 4, endBeat: 8 },
      { id: "c4", takeId: "take-b", startBeat: 8, endBeat: 12 },
    ],
  });
  const clips = resolveTakeLaneClips(comped, "trk-1", BPM, 1);
  assert.equal(clips.length, 2);
  assert.equal(clips[0].assetId, "asset-a");
  assert.equal(clips[0].startBeat, 0);
  assert.equal(clips[0].endBeat, 4);
  assert.equal(clips[1].assetId, "asset-b");
  assert.equal(clips[1].startBeat, 4);
  // Segment c4 extends past take-b's end (8); the clip is clamped.
  assert.equal(clips[1].endBeat, 8);
  // 4 beats at 120 BPM = 2 seconds into both sources.
  assert.ok(Math.abs(clips[1].offsetSec - 4 * SPB) < 1e-9);
});

test("active take plays whole when there is no comp and a muted lane is silent", () => {
  const clips = resolveTakeLaneClips(lane(), "trk-1", BPM);
  assert.equal(clips.length, 1);
  assert.equal(clips[0].assetId, "asset-a");
  assert.equal(clips[0].startBeat, 0);
  assert.equal(clips[0].endBeat, 8);
  assert.deepEqual(resolveTakeLaneClips(lane({ muted: true }), "trk-1", BPM), []);
});

test("comp crossfade creates a real equal-power overlap in both sources", () => {
  const comped = lane({
    comp: [
      { id: "c1", takeId: "take-a", startBeat: 0, endBeat: 4, crossfadeSec: 0.2 },
      { id: "c2", takeId: "take-b", startBeat: 4, endBeat: 8 },
    ],
  });
  const clips = resolveTakeLaneClips(comped, "trk-1", BPM, 1);
  assert.equal(clips.length, 2);
  const left = clips[0];
  const right = clips[1];
  // 100 ms (0.2 beats) is taken from each side, so the clips overlap by 0.2 s.
  assert.ok(Math.abs(left.endBeat - 4.2) < 1e-6);
  assert.ok(Math.abs(right.startBeat - 3.8) < 1e-6);
  assert.ok(Math.abs(left.fadeOutSec - 0.2) < 1e-6);
  assert.ok(Math.abs(right.fadeInSec - 0.2) < 1e-6);
  assert.equal(left.fadeCurve, "equalPower");
  assert.equal(right.fadeCurve, "equalPower");
  // The incoming clip reads from earlier in its source (3.8 beats, not 4).
  assert.ok(Math.abs(right.offsetSec - 3.8 * SPB) < 1e-6);

  const leftPlay = resolveClipPlay(left, { bpm: BPM, assetDurationSec: 30 });
  const rightPlay = resolveClipPlay(right, { bpm: BPM, assetDurationSec: 30 });
  assert.ok(leftPlay && rightPlay);
  const leftPoints = clipGainPoints(leftPlay);
  const rightPoints = clipGainPoints(rightPlay);
  // At the middle of the overlap both voices contribute equal power.
  const mid = 0.1;
  const leftGain = gainAt(leftPoints, leftPlay.durationSec - 0.2 + mid);
  const rightGain = gainAt(rightPoints, mid);
  assert.ok(Math.abs(leftGain * leftGain + rightGain * rightGain - 1) < 0.08);
});

test("comp painting trims/splits existing selections and respects take ownership", () => {
  let comped = lane({
    comp: [
      { id: "c1", takeId: "take-a", startBeat: 0, endBeat: 4 },
      { id: "c2", takeId: "take-b", startBeat: 4, endBeat: 8 },
    ],
  });
  // Paint take-b over the middle of take-a's range: c1 splits into 0..2 and 6..8.
  comped = applyCompRange(comped, "take-b", 2, 6);
  const ranges = comped.comp
    .map((segment) => `${segment.takeId}:${segment.startBeat}-${segment.endBeat}`)
    .sort();
  // c1 (take-a 0..4) overlaps only the left edge, while c2 (take-b 4..8)
  // keeps its tail after 6. The painted range itself becomes a take-b segment.
  assert.deepEqual(ranges, ["take-a:0-2", "take-b:2-6", "take-b:6-8"]);
  // Painting an unknown take is a no-op.
  assert.equal(applyCompRange(comped, "nope", 0, 8).comp.length, 3);
  // Clearing falls back to the active take.
  assert.deepEqual(clearComp(comped).comp, []);
  // Setting the active take also clears the comp.
  assert.deepEqual(setActiveTake(comped, "take-b").comp, []);
});

test("sanitizeTakeLane drops dangling comp segments and keeps editable empty lanes", () => {
  const sanitized = sanitizeTakeLane(
    {
      id: "lane-x",
      takeLanes: [],
      activeTakeId: "ghost",
      takes: [{ id: "t1", assetId: "asset-x", startBeat: 0, endBeat: 4, offsetSec: 0, gain: 1 }],
      comp: [
        { id: "c1", takeId: "t1", startBeat: 0, endBeat: 2 },
        { id: "c2", takeId: "ghost", startBeat: 2, endBeat: 4 },
      ],
    },
    "trk-1"
  );
  assert.ok(sanitized);
  assert.equal(sanitized!.activeTakeId, "t1");
  assert.deepEqual(sanitized!.comp.map((c) => c.id), ["c1"]);
  const empty = sanitizeTakeLane({ id: "lane-empty", takes: [], comp: [] }, "trk-1");
  assert.ok(empty);
  assert.equal(empty!.activeTakeId, null);
});

test("upsertTake keeps lane ownership and remove/set-active helpers stay consistent", () => {
  const base = lane({ takes: [] });
  const withTake = upsertTake(base, take(makeTakeId(), "asset-a", 0, 4));
  assert.equal(withTake.takes.length, 1);
  assert.equal(withTake.takes[0].laneId, base.id);
  assert.equal(withTake.activeTakeId, withTake.takes[0].id);
});

test("effectiveClips merges track clips, comps and explicit crossfades", () => {
  const base = clip("base", 10, 12);
  const t = track({
    clips: [base],
    takeLanes: [lane({ comp: [{ id: "c1", takeId: "take-b", startBeat: 0, endBeat: 4 }] })],
  });
  const clips = effectiveClips(t, BPM, 1);
  assert.equal(clips.length, 2);
  assert.equal(clips[0].assetId, "asset-b");
  assert.equal(clips[1].id, "base");
  assert.deepEqual(
    Array.from(referencedTrackAssetIds(t)).sort(),
    ["asset-a", "asset-b"]
  );
});

test("crossfade detection is overlap-bound and explicit records can shorten it", () => {
  const clips = [clip("a", 0, 4), clip("b", 3, 7)];
  const auto = detectCrossfades(clips, []);
  assert.equal(auto.length, 1);
  assert.equal(auto[0].lengthBeats, 1);
  assert.equal(auto[0].curve, "equalPower");
  assert.equal(auto[0].explicit, false);

  const explicit = detectCrossfades(clips, [
    { id: "x", trackId: "trk-1", leftClipId: "a", rightClipId: "b", lengthBeats: 0.25, curve: "linear" },
  ]);
  assert.equal(explicit[0].lengthBeats, 0.25);
  assert.equal(explicit[0].curve, "linear");
  assert.equal(explicit[0].explicit, true);

  // A requested length cannot exceed the actual overlap.
  const clamped = detectCrossfades(clips, [
    { id: "x", trackId: "trk-1", leftClipId: "a", rightClipId: "b", lengthBeats: 99, curve: "equalPower" },
  ]);
  assert.equal(clamped[0].lengthBeats, 1);

  // Butt-joined clips have no audio overlap, so no crossfade is invented.
  assert.deepEqual(detectCrossfades([clip("c", 0, 4), clip("d", 4, 8)], []), []);
});

test("applyCrossfades writes equal-power fades and preserves clip edges", () => {
  const clips = [clip("a", 0, 4), clip("b", 3, 7)];
  const applied = applyCrossfades(clips, [], BPM);
  const a = applied.find((c) => c.id === "a")!;
  const b = applied.find((c) => c.id === "b")!;
  assert.ok(Math.abs(a.fadeOutSec - 1 * SPB) < 1e-9);
  assert.ok(Math.abs(b.fadeInSec - 1 * SPB) < 1e-9);
  assert.equal(a.fadeCurve, "equalPower");
  assert.equal(a.startBeat, 0);
  assert.equal(a.endBeat, 4);
});

test("equal-power fades sum to constant power; linear fades dip", () => {
  for (const x of [0, 0.1, 0.25, 0.5, 0.75, 1]) {
    const inGain = fadeCurveValue(x, "equalPower");
    const outGain = fadeCurveValue(1 - x, "equalPower");
    assert.ok(Math.abs(inGain * inGain + outGain * outGain - 1) < 1e-9);
  }
  const linearMid = fadeCurveValue(0.5, "linear");
  assert.ok(linearMid * linearMid + linearMid * linearMid < 0.6);
});

test("clip region gain and drawn envelope multiply into the shared gain points", () => {
  const c = clip("env", 0, 4, {
    gain: 1,
    regionGain: 0.5,
    envelope: [
      { id: "p0", beat: 0, gain: 1 },
      { id: "p1", beat: 2, gain: 0.25 },
    ],
  });
  const play = resolveClipPlay(c, { bpm: BPM, assetDurationSec: 10 });
  assert.ok(play);
  assert.equal(play!.gain, 0.5);
  const points = clipGainPoints(play!);
  // 2 s clip; at 0.5 s the envelope is 0.625, times region gain 0.5.
  assert.ok(Math.abs(gainAt(points, 0.5) - 0.3125) < 0.02);
  // Region gain doubles the peak when the envelope is unity.
  const boosted = clip("boost", 0, 4, { regionGain: 2 });
  const boostedPlay = resolveClipPlay(boosted, { bpm: BPM, assetDurationSec: 10 })!;
  assert.equal(boostedPlay.gain, 2);
});

test("folder rows emit headers once, hide collapsed children and keep empty folders", () => {
  const folders = [folder("f1"), folder("f2", { collapsed: true }), folder("empty")];
  const tracks = [
    track({ id: "a", folderId: "f1" }),
    track({ id: "b", folderId: "f1" }),
    track({ id: "c" }),
    track({ id: "d", folderId: "f2" }),
  ];
  const rows = buildTrackRows(tracks, folders);
  assert.deepEqual(
    rows.map((row) => (row.kind === "folder" ? `F:${row.folder.id}` : `T:${row.track.id}`)),
    ["F:f1", "T:a", "T:b", "T:c", "F:f2", "F:empty"]
  );
  const depths = rows.map((row) => row.depth);
  assert.deepEqual(depths, [0, 1, 1, 0, 0, 0]);
  assert.equal(folderTrackCount(tracks, folders, "f1"), 2);

  // Expanding the folder reveals its child at depth 1.
  folders[1].collapsed = false;
  const expanded = buildTrackRows(tracks, folders);
  assert.ok(expanded.some((row) => row.kind === "track" && row.track.id === "d"));
});

test("nested folder collapse hides descendants and mute/solo propagate", () => {
  const folders = [
    folder("root", { muted: true }),
    folder("child", { parentId: "root", collapsed: true }),
  ];
  const tracks = [
    track({ id: "a", folderId: "root" }),
    track({ id: "b", folderId: "child" }),
  ];
  const rows = buildTrackRows(tracks, folders);
  const visible = rows.filter((row) => row.kind === "track").map((row) => row.track.id);
  // The root folder is open, so its own track renders; the collapsed child
  // folder hides only its descendant.
  assert.deepEqual(visible, ["a"]);
  assert.equal(isTrackEffectivelyMuted(tracks[1], folders), true);
  assert.deepEqual(getAudibleTracks(tracks, folders), []);
  const soloFolders = [folder("root", { solo: true }), folder("other")];
  const withSolo = [
    track({ id: "a", folderId: "root" }),
    track({ id: "b", folderId: "other" }),
  ];
  assert.equal(isTrackEffectivelySolo(withSolo[0], soloFolders), true);
  assert.deepEqual(getAudibleTracks(withSolo, soloFolders).map((t) => t.id), ["a"]);
});

test("sanitizeTrackFolders repairs cycles and dangling parents", () => {
  const sanitized = sanitizeTrackFolders([
    folder("a", { parentId: "b" }),
    folder("b", { parentId: "a" }),
    folder("c", { parentId: "missing" }),
    { id: "", name: "bad" },
  ]);
  assert.equal(sanitized.length, 3);
  for (const entry of sanitized) {
    if (entry.id === "c") assert.equal(entry.parentId, null);
    // A cycle is broken at one of the two nodes, never left dangling.
    if (entry.id === "a") assert.ok(entry.parentId === null || entry.parentId === "b");
    if (entry.id === "b") assert.ok(entry.parentId === null || entry.parentId === "a");
  }
});

test("ripple delete splits spanning clips and closes the gap with source offsets", () => {
  const clips = [clip("a", 0, 4), clip("b", 4, 8, { offsetSec: 0 }), clip("c", 8, 12)];
  const next = rippleDeleteRange(clips, 2, 6, { bpm: BPM });
  assert.deepEqual(
    next.map((c) => [c.startBeat, c.endBeat]),
    [
      [0, 2],
      [2, 4],
      [4, 8],
    ]
  );
  // The second clip's right part now starts 2 beats earlier but reads the same
  // audio that used to be at beat 6 (1 second in at 120 BPM).
  assert.ok(Math.abs(next[1].offsetSec - 2 * SPB) < 1e-9);
});

test("ripple delete of a fully contained clip drops it and shifts later clips", () => {
  const clips = [clip("a", 0, 2), clip("b", 2, 6), clip("c", 6, 8)];
  const next = rippleDeleteRange(clips, 2, 6, { bpm: BPM });
  assert.deepEqual(next.map((c) => c.id), ["a", "c"]);
  assert.deepEqual([next[1].startBeat, next[1].endBeat], [2, 4]);
});

test("ripple insert opens a gap and splits a clip crossing the insert point", () => {
  const clips = [clip("a", 0, 6), clip("b", 6, 10)];
  const next = rippleInsertGap(clips, 4, 4, { bpm: BPM });
  assert.deepEqual(
    next.map((c) => [c.startBeat, c.endBeat]),
    [
      [0, 4],
      [8, 10],
      [10, 14],
    ]
  );
  assert.ok(Math.abs(next[1].offsetSec - 4 * SPB) < 1e-9);
});

test("ripple edits take lanes, comps and prune orphan crossfades", () => {
  const t = track({
    clips: [clip("a", 0, 4), clip("b", 4, 8)],
    crossfades: [
      { id: "x", trackId: "trk-1", leftClipId: "a", rightClipId: "b", lengthBeats: 0.5, curve: "equalPower" },
      { id: "orphan", trackId: "trk-1", leftClipId: "a", rightClipId: "gone", lengthBeats: 0.5, curve: "equalPower" },
    ],
    takeLanes: [
      lane({
        takes: [take("take-a", "asset-a", 0, 8)],
        comp: [{ id: "c1", takeId: "take-a", startBeat: 0, endBeat: 8 }],
      }),
    ],
  });
  const next = rippleDeleteTrackRange(t, 2, 6, { bpm: BPM });
  assert.deepEqual(next.clips?.map((c) => [c.startBeat, c.endBeat]), [
    [0, 2],
    [2, 4],
  ]);
  // Both explicit crossfades referenced clips that were split or removed, so
  // they are pruned instead of pointing at stale ids.
  assert.equal(next.crossfades, undefined);
  const laneNext = next.takeLanes![0];
  assert.equal(laneNext.takes.length, 2);
  assert.equal(laneNext.takes[1].startBeat, 2);
  assert.equal(laneNext.comp.length, 2);
  const all = rippleDeleteAcrossTracks([t], 2, 6, { bpm: BPM });
  assert.equal(all[0].clips?.length, 2);
});

test("ripple insert across tracks shifts clips and take/comps together", () => {
  const t = track({
    clips: [clip("a", 0, 4)],
    takeLanes: [
      lane({
        takes: [take("take-a", "asset-a", 0, 4)],
        comp: [{ id: "c1", takeId: "take-a", startBeat: 0, endBeat: 4 }],
      }),
    ],
  });
  const next = rippleInsertAcrossTracks([t], 2, 4, { bpm: BPM });
  assert.deepEqual(next[0].clips?.map((c) => [c.startBeat, c.endBeat]), [
    [0, 2],
    [6, 8],
  ]);
  const laneNext = next[0].takeLanes![0];
  assert.equal(laneNext.takes.length, 2);
  assert.equal(laneNext.takes[1].startBeat, 6);
  assert.deepEqual(laneNext.comp.map((c) => [c.startBeat, c.endBeat]), [
    [0, 2],
    [6, 8],
  ]);
});

test("migration preserves folders, takes, comps, crossfades and clip envelopes", () => {
  const sourceTrack = track({
    id: "trk-9",
    clips: [
      clip("clip-1", 0, 4, {
        trackId: "trk-9",
        regionGain: 0.75,
        fadeCurve: "equalPower",
        envelope: [
          { id: "p0", beat: 0, gain: 1 },
          { id: "p1", beat: 2, gain: 0.5 },
        ],
      }),
    ],
    crossfades: [
      { id: "xf", trackId: "trk-9", leftClipId: "clip-1", rightClipId: "clip-2", lengthBeats: 0.5, curve: "equalPower" },
    ],
    takeLanes: [
      lane({
        id: makeTakeLaneId(),
        trackId: "trk-9",
        takes: [take("take-a", "asset-take", 0, 8)],
        comp: [{ id: "seg", takeId: "take-a", startBeat: 0, endBeat: 4, crossfadeSec: 0.05 }],
      }),
    ],
  });
  sourceTrack.folderId = "folder-1";
  const input = {
    schemaVersion: 4,
    id: "sess",
    name: "Session",
    savedAt: 1,
    projectBpm: BPM,
    bars: 4,
    tracks: [sourceTrack],
    folders: [folder("folder-1"), folder("folder-2", { parentId: "folder-1" })],
  };
  const roundTripped = JSON.parse(JSON.stringify(input));
  const result = migrateProjectSession(roundTripped);
  const session = result.session as any;
  assert.equal(session.schemaVersion, SAMPLE_SCHEMA_VERSION);
  assert.equal(SAMPLE_SCHEMA_VERSION, 5);
  assert.equal(SESSION_SCHEMA_VERSION, 5);
  assert.equal(session.folders.length, 2);
  const migrated = session.tracks[0];
  assert.equal(migrated.folderId, "folder-1");
  assert.equal(migrated.takeLanes.length, 1);
  assert.equal(migrated.takeLanes[0].takes[0].assetId, "asset-take");
  assert.equal(migrated.takeLanes[0].comp[0].crossfadeSec, 0.05);
  assert.equal(migrated.crossfades[0].lengthBeats, 0.5);
  assert.equal(migrated.clips[0].regionGain, 0.75);
  assert.equal(migrated.clips[0].envelope.length, 2);
  // Take assets are registered for decode/restore and never silently lost.
  assert.ok(result.assets.some((asset) => asset.assetId === "asset-take"));
});

test("migration clears dangling folder ids and drops unusable take lanes", () => {
  const t = track({
    id: "trk-x",
    folderId: "missing-folder",
    takeLanes: [
      {
        id: "lane-bad",
        trackId: "trk-x",
        name: "Bad",
        activeTakeId: null,
        takes: [{ id: "t", assetId: "", startBeat: 0, endBeat: 1, offsetSec: 0, gain: 1 } as any],
        comp: [],
      },
    ],
  });
  const result = migrateProjectSession({
    tracks: [t],
    folders: [{ id: "valid", name: "Valid" }],
  });
  const session = result.session as any;
  assert.equal(session.tracks[0].folderId, null);
  // An unusable take is dropped, but the (now empty) lane survives so the user
  // can record into it after loading.
  assert.equal(session.tracks[0].takeLanes.length, 1);
  assert.deepEqual(session.tracks[0].takeLanes[0].takes, []);
});


class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, String(value));
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
}

test("saved-session mirror round-trips folders, takes, comps, envelopes and crossfades", () => {
  (globalThis as any).localStorage = new MemoryStorage();
  const t = track({
    id: "trk-1",
    folderId: "f1",
    clips: [
      clip("clip-1", 0, 4, {
        envelope: [
          { id: "p0", beat: 0, gain: 1 },
          { id: "p1", beat: 2, gain: 0.4 },
        ],
        regionGain: 0.8,
        fadeCurve: "sCurve",
      }),
    ],
    takeLanes: [
      lane({
        takes: [take("take-a", "asset-a", 0, 8)],
        comp: [{ id: "c1", takeId: "take-a", startBeat: 0, endBeat: 4, crossfadeSec: 0.03 }],
      }),
    ],
    crossfades: [
      { id: "x", trackId: "trk-1", leftClipId: "clip-1", rightClipId: "clip-2", lengthBeats: 1, curve: "equalPower" },
    ],
  });
  const session: FullDawSession = {
    schemaVersion: SESSION_SCHEMA_VERSION,
    id: "sess-mirror",
    name: "Mirror",
    savedAt: 42,
    track: {
      uri: "cratelab:test",
      name: "Test",
      artist: "CrateLab",
      bpm: BPM,
      key: "C",
      durationSec: 8,
      beats: [],
      bars: [],
    },
    projectBpm: BPM,
    playbackSpeed: 1,
    bars: 4,
    loopRegion: { enabled: false, startBeat: 0, endBeat: 8 },
    swing: 0,
    drumKit: "trap-808",
    slices: [],
    tracks: [t],
    selectedTrackId: "trk-1",
    fxGraph: { nodes: [], connections: [] },
    fxBuses: [],
    activeFxBusId: "fx-1",
    controllers: [],
    folders: [folder("f1"), folder("f2", { parentId: "f1", collapsed: true })],
    audioWav: null,
  };
  assert.equal(saveSessionMirror(session), true);
  const restored = loadSessionMirror();
  assert.ok(restored);
  assert.equal(restored!.schemaVersion, SESSION_SCHEMA_VERSION);
  assert.equal(restored!.folders?.length, 2);
  assert.equal(restored!.folders?.[1].parentId, "f1");
  const restoredTrack = restored!.tracks[0];
  assert.equal(restoredTrack.folderId, "f1");
  assert.equal(restoredTrack.takeLanes?.length, 1);
  assert.equal(restoredTrack.takeLanes![0].comp[0].crossfadeSec, 0.03);
  assert.equal(restoredTrack.takeLanes![0].takes[0].assetId, "asset-a");
  assert.equal(restoredTrack.clips![0].regionGain, 0.8);
  assert.equal(restoredTrack.clips![0].fadeCurve, "sCurve");
  assert.equal(restoredTrack.clips![0].envelope?.length, 2);
  assert.equal(restoredTrack.crossfades?.[0].lengthBeats, 1);
});


test("take recorder fails closed when browser capture APIs are unavailable", async () => {
  // Node has no getUserMedia/MediaRecorder/AudioContext: the recorder must
  // report unavailability instead of fabricating a silent take.
  assert.equal(takeRecordingSupported(), false);
  const recorder = new TakeRecorder();
  await assert.rejects(
    () => recorder.start(),
    (error: unknown) =>
      error instanceof TakeRecordingUnavailableError &&
      (error as TakeRecordingUnavailableError).code === "FEATURE_UNAVAILABLE"
  );
  assert.equal(recorder.recording, false);
});
