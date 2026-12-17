import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LOOP_MARKETPLACE_NOTE,
  LoopEntry,
  allLoopTags,
  createLoopEntry,
  deleteLoop,
  filterLoops,
  formatLoopDuration,
  getLoopBlob,
  importLoopFiles,
  inferLoopMetadata,
  isLoopStorageAvailable,
  listLoops,
  normalizeLoopTags,
  sanitizeLoopEntry,
  updateLoop,
} from "./loopLibrary";

function entry(overrides: Partial<LoopEntry> & { id: string }): LoopEntry {
  return {
    name: overrides.name || overrides.id,
    fileName: `${overrides.id}.wav`,
    mime: "audio/wav",
    sizeBytes: 1000,
    durationSec: 4,
    sampleRate: 48000,
    channels: 2,
    tags: [],
    favorite: false,
    createdAt: 1000,
    updatedAt: 1000,
    sha256: "",
    ...overrides,
  };
}

describe("loop metadata inference", () => {
  it("infers BPM, key and tags from common library filenames", () => {
    const meta = inferLoopMetadata("drum-loop-boombap-90bpm_Dmin.wav");
    assert.equal(meta.bpm, 90);
    assert.equal(meta.key, "D minor");
    assert.ok(meta.tags.includes("loop"));
    assert.ok(meta.tags.includes("drum"));
    assert.ok(meta.tags.includes("90 bpm"));
    assert.ok(meta.tags.includes("D minor"));
    assert.match(meta.name, /boombap/i);

    const bass = inferLoopMetadata("bass-loop-acid-gmin-124.wav");
    assert.equal(bass.bpm, 124);
    assert.equal(bass.key, "G minor");
    const explicit = inferLoopMetadata("pad_texture_C#maj_120_BPM.wav");
    assert.equal(explicit.bpm, 120);
    assert.equal(explicit.key, "C# major");
    const none = inferLoopMetadata("kick-808-one-shot.wav");
    assert.equal(none.bpm, undefined);
    assert.equal(none.key, undefined);
    assert.ok(none.tags.includes("kick"));
    assert.ok(none.tags.includes("one-shot"));
  });

  it("normalizes, dedupes and caps tags", () => {
    assert.deepEqual(normalizeLoopTags([" Loop ", "loop", "ACID", ""]), ["loop", "acid"]);
    assert.deepEqual(normalizeLoopTags("bass, drums\nbass"), ["bass", "drums"]);
    assert.equal(normalizeLoopTags(Array.from({ length: 50 }, (_, i) => `t${i}`)).length, 32);
    assert.deepEqual(normalizeLoopTags(undefined), []);
  });

  it("sanitizes stored metadata", () => {
    const clean = sanitizeLoopEntry({
      id: "loop-1",
      fileName: "acid_124_Fmin.wav",
      durationSec: 8.5,
      sampleRate: 48000,
      channels: 2,
      bpm: 124,
      key: "F minor",
      tags: ["Acid", "loop", "loop"],
      favorite: true,
      createdAt: 5,
    });
    assert.ok(clean);
    assert.equal(clean!.name, "acid");
    assert.equal(clean!.bpm, 124);
    assert.equal(clean!.key, "F minor");
    assert.deepEqual(clean!.tags, ["acid", "loop"]);
    assert.equal(clean!.favorite, true);
    assert.equal(sanitizeLoopEntry({ name: "missing id" }), null);
    assert.equal(sanitizeLoopEntry({ id: "x", bpm: 999 }).bpm, undefined);
  });

  it("creates entries from real file info", () => {
    const file = new File([new Uint8Array(8)], "chord-loop-rhodes-72bpm-Cmin.wav", { type: "audio/wav" });
    const created = createLoopEntry(
      file,
      { durationSec: 6.25, sampleRate: 44100, channels: 2 },
      "abc",
      12345
    );
    assert.equal(created.bpm, 72);
    assert.equal(created.key, "C minor");
    assert.equal(created.sampleRate, 44100);
    assert.equal(created.durationSec, 6.25);
    assert.equal(created.sha256, "abc");
    assert.equal(created.createdAt, 12345);
  });
});

describe("loop filtering", () => {
  const entries = [
    entry({ id: "a", name: "Warm Pad", bpm: 80, key: "C minor", tags: ["pad", "warm"], favorite: true, createdAt: 3 }),
    entry({ id: "b", name: "Acid Bass", bpm: 124, key: "F minor", tags: ["bass", "acid"], createdAt: 2 }),
    entry({ id: "c", name: "Boom Bap Drums", bpm: 90, key: "D minor", tags: ["drums", "boom bap"], createdAt: 1 }),
  ];

  it("filters by text, tag, key, bpm, favorites and sorts", () => {
    assert.deepEqual(filterLoops(entries, { query: "acid" }).map((e) => e.id), ["b"]);
    assert.deepEqual(filterLoops(entries, { query: "minor pad" }).map((e) => e.id), ["a"]);
    assert.deepEqual(filterLoops(entries, { tag: "drums" }).map((e) => e.id), ["c"]);
    assert.deepEqual(filterLoops(entries, { key: "f minor" }).map((e) => e.id), ["b"]);
    assert.deepEqual(filterLoops(entries, { bpmMin: 85, bpmMax: 130 }).map((e) => e.id), ["b", "c"]);
    assert.deepEqual(filterLoops(entries, { favoritesOnly: true }).map((e) => e.id), ["a"]);
    assert.deepEqual(filterLoops(entries, { sort: "bpm" }).map((e) => e.id), ["a", "c", "b"]);
    assert.deepEqual(filterLoops(entries, { sort: "name" }).map((e) => e.id), ["b", "c", "a"]);
    assert.deepEqual(filterLoops(entries, { sort: "recent" }).map((e) => e.id), ["a", "b", "c"]);
    assert.deepEqual(filterLoops(entries, { limit: 1 }).map((e) => e.id), ["a"]);
    assert.deepEqual(
      allLoopTags(entries).slice(0, 2).map((t) => t.tag),
      ["acid", "bass"]
    );
  });

  it("formats duration and states the local-only policy", () => {
    assert.equal(formatLoopDuration(4.234), "4.23s");
    assert.equal(formatLoopDuration(65), "1:05");
    assert.match(LOOP_MARKETPLACE_NOTE, /no cloud marketplace/i);
  });
});

describe("loop storage guard rails", () => {
  it("reports unavailable storage instead of faking persistence", async () => {
    const original = (globalThis as any).indexedDB;
    delete (globalThis as any).indexedDB;
    assert.equal(isLoopStorageAvailable(), false);
    assert.deepEqual(await listLoops(), []);
    await assert.rejects(() => getLoopBlob("x"), /unavailable/i);
    await assert.rejects(() => updateLoop("x", { name: "y" }), /unavailable/i);
    await assert.rejects(() => deleteLoop("x"), /unavailable/i);
    await assert.rejects(
      () =>
        importLoopFiles(
          [new File([new Uint8Array(2)], "x.wav", { type: "audio/wav" })],
          async () => ({ durationSec: 1, sampleRate: 48000, channels: 2 })
        ),
      /unavailable/i
    );
    (globalThis as any).indexedDB = original;
  });
});
