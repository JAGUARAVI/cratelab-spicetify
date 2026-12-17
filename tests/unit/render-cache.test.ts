import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RENDER_CACHE_BYTES,
  RenderCache,
  RenderCacheInput,
  adaptRenderAheadWindow,
  coalesceMissingRenderRanges,
  hashString,
  planRenderSections,
  selectAdaptiveRenderSection,
  renderCacheEntryId,
  renderFingerprint,
  stableSerialize,
} from "../../src/audio/RenderCache";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

function fakeBuffer(length = 50, numberOfChannels = 2, sampleRate = 48000, duration?: number): AudioBuffer {
  const resolvedDuration = duration === undefined ? length / sampleRate : duration;
  return {
    length,
    numberOfChannels,
    sampleRate,
    duration: resolvedDuration,
    getChannelData: () => new Float32Array(0),
    copyFromChannel: () => undefined,
    copyToChannel: () => undefined,
  } as unknown as AudioBuffer;
}

function input(overrides: Partial<RenderCacheInput> = {}): RenderCacheInput {
  return {
    kind: "performance",
    fingerprint: "fp-default",
    startBeat: 0,
    endBeat: 4,
    bpm: 120,
    sampleRate: 48000,
    buffer: fakeBuffer(),
    ...overrides,
  };
}

function ids(cache: RenderCache) {
  return cache
    .list()
    .map((entry) => entry.id)
    .sort();
}

function assertSortedNonOverlapping(sections: Array<{ startBeat: number; endBeat: number }>) {
  let previousEnd = -Infinity;
  for (const section of sections) {
    assert.ok(Number.isFinite(section.startBeat) && Number.isFinite(section.endBeat));
    assert.ok(section.endBeat > section.startBeat, `empty section ${JSON.stringify(section)}`);
    assert.ok(section.startBeat >= previousEnd, `overlap at ${JSON.stringify(section)}`);
    previousEnd = section.endBeat;
  }
}

/* -------------------------------------------------------------------------- */
/* Serialization / fingerprints                                                */
/* -------------------------------------------------------------------------- */

test("stableSerialize is independent of object key order but keeps array order", () => {
  assert.equal(stableSerialize({ b: 2, a: 1 }), stableSerialize({ a: 1, b: 2 }));
  assert.equal(
    stableSerialize({ nested: { z: true, a: [1, 2] }, top: "x" }),
    stableSerialize({ top: "x", nested: { a: [1, 2], z: true } })
  );
  assert.notEqual(stableSerialize([1, 2, 3]), stableSerialize([3, 2, 1]));
  assert.notEqual(stableSerialize({ list: [1, 2] }), stableSerialize({ list: [2, 1] }));
});

test("stableSerialize handles Date, Map, Set, undefined, NaN and cycles deterministically", () => {
  assert.equal(stableSerialize(undefined), "undefined");
  assert.equal(stableSerialize(null), "null");
  assert.notEqual(stableSerialize(undefined), stableSerialize(null));
  assert.notEqual(stableSerialize({ a: undefined }), stableSerialize({}));

  assert.equal(stableSerialize(Number.NaN), stableSerialize(Number.NaN));
  assert.notEqual(stableSerialize(Number.NaN), stableSerialize(null));
  assert.notEqual(stableSerialize(Number.NaN), stableSerialize(0));
  assert.notEqual(stableSerialize(Infinity), stableSerialize(-Infinity));

  const dateA = new Date("2026-01-02T03:04:05.000Z");
  const dateB = new Date("2026-01-02T03:04:05.000Z");
  const dateC = new Date("2027-01-02T03:04:05.000Z");
  assert.equal(stableSerialize(dateA), stableSerialize(dateB));
  assert.notEqual(stableSerialize(dateA), stableSerialize(dateC));

  const mapA = new Map<unknown, unknown>([
    ["a", 1],
    ["b", 2],
  ]);
  const mapB = new Map<unknown, unknown>([
    ["b", 2],
    ["a", 1],
  ]);
  assert.equal(stableSerialize(mapA), stableSerialize(mapB));
  assert.notEqual(stableSerialize(mapA), stableSerialize(new Map([["a", 2]])));

  const setA = new Set([3, 1, 2]);
  const setB = new Set([2, 3, 1]);
  assert.equal(stableSerialize(setA), stableSerialize(setB));
  assert.notEqual(stableSerialize(setA), stableSerialize(new Set([1, 2])));

  const cyclic: Record<string, unknown> = { value: 1 };
  cyclic.self = cyclic;
  assert.doesNotThrow(() => stableSerialize(cyclic));
  assert.equal(stableSerialize(cyclic), stableSerialize(cyclic));
  assert.match(stableSerialize(cyclic), /circular:0/);
});

test("hashString and renderFingerprint are deterministic and value-sensitive", () => {
  assert.equal(hashString("cratelab"), hashString("cratelab"));
  assert.notEqual(hashString("cratelab"), hashString("CrateLab"));
  assert.match(hashString("cratelab"), /^[0-9a-f]{16}$/);

  const left = { bpm: 120, track: { id: "t1", gain: 0.5 } };
  const right = { track: { gain: 0.5, id: "t1" }, bpm: 120 };
  assert.equal(renderFingerprint(left), renderFingerprint(right));
  assert.notEqual(renderFingerprint(left), renderFingerprint({ ...left, bpm: 121 }));
  assert.notEqual(renderFingerprint([1, 2]), renderFingerprint([2, 1]));
});

/* -------------------------------------------------------------------------- */
/* Stable ids                                                                  */
/* -------------------------------------------------------------------------- */

test("renderCacheEntryId is deterministic per scope and range", () => {
  const base = {
    kind: "performance" as const,
    fingerprint: "fp-1",
    startBeat: 4,
    endBeat: 8,
    trackId: "track-a",
    busId: "bus-1",
    sampleRate: 48000,
    label: "0",
  };

  assert.equal(renderCacheEntryId(base), renderCacheEntryId({ ...base }));
  // Field insertion order must not matter.
  assert.equal(
    renderCacheEntryId(base),
    renderCacheEntryId({
      label: "0",
      sampleRate: 48000,
      busId: "bus-1",
      trackId: "track-a",
      endBeat: 8,
      startBeat: 4,
      fingerprint: "fp-1",
      kind: "performance",
    })
  );

  const variants = [
    { ...base, kind: "track" as const },
    { ...base, fingerprint: "fp-2" },
    { ...base, startBeat: 8, endBeat: 12 },
    { ...base, endBeat: 9 },
    { ...base, trackId: "track-b" },
    { ...base, busId: "bus-2" },
    { ...base, sampleRate: 44100 },
    { ...base, label: "1" },
  ];
  const unique = new Set([renderCacheEntryId(base), ...variants.map((variant) => renderCacheEntryId(variant))]);
  assert.equal(unique.size, variants.length + 1);
});

test("put/get use the deterministic id and preserve entry fields", () => {
  const cache = new RenderCache();
  const source = input({
    kind: "section",
    startBeat: 8,
    endBeat: 16,
    bpm: 128,
    sampleRate: 44100,
    label: "bar-3",
    trackId: "t-3",
    busId: "drum-bus",
    buffer: fakeBuffer(4410, 2, 44100, 0.1),
    createdAt: 1_700_000_000_000,
  });

  const stored = cache.put(source);
  const expectedId = renderCacheEntryId(source);
  assert.equal(stored.id, expectedId);
  assert.equal(cache.size, 1);
  assert.equal(cache.memoryBytes, 4410 * 2 * 4);
  assert.equal(stored.channels, 2);
  assert.equal(stored.durationSec, 0.1);
  assert.equal(stored.bytes, 4410 * 2 * 4);
  assert.equal(stored.createdAt, 1_700_000_000_000);
  assert.equal(stored.kind, "section");
  assert.equal(stored.trackId, "t-3");
  assert.equal(stored.busId, "drum-bus");
  assert.equal(stored.label, "bar-3");

  const fetched = cache.get(expectedId);
  assert.ok(fetched);
  assert.equal(fetched.id, expectedId);
  assert.equal(fetched.startBeat, 8);
  assert.equal(fetched.endBeat, 16);
  assert.equal(fetched.bpm, 128);
  assert.deepEqual(cache.get("missing-id"), null);
});

test("put replaces an identical id without double counting and refreshes lastUsedAt", () => {
  const cache = new RenderCache();
  const first = cache.put(input({ fingerprint: "fp-replace", buffer: fakeBuffer(50, 2), createdAt: 1000 }));
  assert.equal(first.createdAt, 1000);
  assert.equal(cache.memoryBytes, 400);

  const second = cache.put(input({ fingerprint: "fp-replace", buffer: fakeBuffer(100, 2) }));
  assert.equal(second.id, first.id);
  assert.equal(cache.size, 1);
  assert.equal(cache.memoryBytes, 800);
  assert.equal(second.bytes, 800);
  // Omitted createdAt keeps the entry's original identity timestamp.
  assert.equal(second.createdAt, 1000);
  assert.ok(second.lastUsedAt > first.lastUsedAt);
});

test("entry copies are returned so callers cannot corrupt cache accounting", () => {
  const cache = new RenderCache();
  const stored = cache.put(input({ fingerprint: "fp-copy", buffer: fakeBuffer(50, 2) }));

  stored.label = "mutated";
  stored.bytes = 999_999;

  const fetched = cache.get(stored.id);
  assert.ok(fetched);
  assert.notEqual(fetched.label, "mutated");
  assert.equal(fetched.bytes, 400);
  assert.equal(cache.memoryBytes, 400);

  const listed = cache.list();
  listed[0].label = "also-mutated";
  assert.notEqual(cache.get(stored.id)?.label, "also-mutated");
});

/* -------------------------------------------------------------------------- */
/* Bytes, LRU and pinning                                                      */
/* -------------------------------------------------------------------------- */

test("byte accounting uses length * max(1, channels) * 4", () => {
  const cache = new RenderCache();
  const mono = cache.put(input({ fingerprint: "mono", label: "mono", buffer: fakeBuffer(25, 1) }));
  const stereo = cache.put(input({ fingerprint: "stereo", label: "stereo", buffer: fakeBuffer(25, 2) }));
  const zeroChannels = cache.put(
    input({ fingerprint: "zero", label: "zero", buffer: fakeBuffer(25, 0) })
  );

  assert.equal(mono.bytes, 25 * 1 * 4);
  assert.equal(stereo.bytes, 25 * 2 * 4);
  assert.equal(zeroChannels.bytes, 25 * 1 * 4);
  assert.equal(zeroChannels.channels, 1);
  assert.equal(cache.memoryBytes, mono.bytes + stereo.bytes + zeroChannels.bytes);
});

test("LRU eviction drops the least recently used unpinned entry", () => {
  const cache = new RenderCache(800);
  const a = cache.put(input({ fingerprint: "a", label: "a", startBeat: 0, endBeat: 4 }));
  const b = cache.put(input({ fingerprint: "b", label: "b", startBeat: 4, endBeat: 8 }));
  assert.equal(cache.size, 2);
  assert.equal(cache.memoryBytes, 800);

  // Touch A so B becomes the least recently used entry.
  cache.get(a.id);
  const c = cache.put(input({ fingerprint: "c", label: "c", startBeat: 8, endBeat: 12 }));

  assert.equal(cache.size, 2);
  assert.equal(cache.memoryBytes, 800);
  assert.deepEqual(ids(cache), [a.id, c.id].sort());
  assert.equal(cache.get(b.id), null);
  assert.ok(cache.get(a.id));
  assert.ok(cache.get(c.id));
});

test("pinned entries survive LRU eviction even when they are the oldest", () => {
  const cache = new RenderCache(800);
  const a = cache.put(input({ fingerprint: "pin-a", label: "a", startBeat: 0, endBeat: 4 }));
  cache.setPinned([a.id]);
  assert.equal(cache.isPinned(a.id), true);

  cache.put(input({ fingerprint: "pin-b", label: "b", startBeat: 4, endBeat: 8 }));
  cache.put(input({ fingerprint: "pin-c", label: "c", startBeat: 8, endBeat: 12 }));

  assert.equal(cache.size, 2);
  assert.equal(cache.memoryBytes, 800);
  assert.ok(cache.get(a.id));
  assert.deepEqual(
    ids(cache),
    [a.id, renderCacheEntryId(input({ fingerprint: "pin-c", label: "c", startBeat: 8, endBeat: 12 }))].sort()
  );
});

test("pinned entries may exceed the budget and the just-created entry is retained", () => {
  const cache = new RenderCache(100);
  const a = cache.put(input({ fingerprint: "over-a", label: "a", buffer: fakeBuffer(50, 2) }));
  assert.equal(cache.size, 1);
  assert.equal(cache.memoryBytes, 400);
  assert.ok(cache.memoryBytes > cache.maxBytes);

  cache.setPinned([a.id]);
  const b = cache.put(input({ fingerprint: "over-b", label: "b", buffer: fakeBuffer(50, 2) }));

  // Pinned A and freshly created B both stay, even though the budget is 100.
  assert.equal(cache.size, 2);
  assert.equal(cache.memoryBytes, 800);
  assert.ok(cache.get(a.id));
  assert.ok(cache.get(b.id));
});

test("setPinned replaces the pin set and can pin ids before they exist", () => {
  const cache = new RenderCache();
  const a = cache.put(input({ fingerprint: "pin-set-a" }));
  const bInput = input({ fingerprint: "pin-set-b" });
  const bId = renderCacheEntryId(bInput);

  cache.setPinned([a.id, bId]);
  assert.equal(cache.isPinned(a.id), true);
  assert.equal(cache.isPinned(bId), true);

  const b = cache.put(bInput);
  assert.equal(b.id, bId);
  assert.equal(cache.isPinned(b.id), true);

  cache.setPinned([b.id]);
  assert.equal(cache.isPinned(a.id), false);
  assert.equal(cache.isPinned(b.id), true);

  cache.setPinned([]);
  assert.equal(cache.isPinned(a.id), false);
  assert.equal(cache.isPinned(b.id), false);
});

/* -------------------------------------------------------------------------- */
/* Querying and invalidation                                                   */
/* -------------------------------------------------------------------------- */

test("list, find and latest filter without mutating the cache", () => {
  const cache = new RenderCache();
  const performance = cache.put(input({ kind: "performance", fingerprint: "perf-1", label: "p1" }));
  const track = cache.put(input({ kind: "track", fingerprint: "track-1", label: "t1", trackId: "t-1" }));
  const section = cache.put(input({ kind: "section", fingerprint: "track-1", label: "s1" }));

  assert.deepEqual(new Set(ids(cache)), new Set([performance.id, track.id, section.id]));
  assert.deepEqual(
    cache.list("track").map((entry) => entry.id),
    [track.id]
  );
  assert.equal(cache.list("section").length, 1);
  assert.equal(cache.list().length, 3);

  assert.deepEqual(
    cache.find((entry) => entry.trackId === "t-1").map((entry) => entry.id),
    [track.id]
  );
  assert.deepEqual(
    cache.find((entry) => entry.fingerprint === "track-1").map((entry) => entry.id).sort(),
    [track.id, section.id].sort()
  );

  assert.equal(cache.latest("performance")?.id, performance.id);
  assert.equal(cache.latest("performance", "perf-1")?.id, performance.id);
  assert.equal(cache.latest("performance", "nope"), null);
  assert.equal(cache.latest("track")?.id, track.id);

  // Touching an older entry makes it the latest.
  cache.touch(performance.id);
  cache.get(performance.id);
  assert.equal(cache.latest("performance")?.id, performance.id);
});

test("invalidate removes by kind, fingerprint and track with accurate counts", () => {
  const cache = new RenderCache();
  cache.put(input({ kind: "performance", fingerprint: "fp-a", trackId: "t-1", label: "p1" }));
  cache.put(input({ kind: "performance", fingerprint: "fp-b", trackId: "t-1", label: "p2" }));
  cache.put(input({ kind: "track", fingerprint: "fp-a", trackId: "t-2", label: "t1" }));
  cache.put(input({ kind: "section", fingerprint: "fp-a", trackId: "t-2", label: "s1" }));

  const kindRemoved = cache.invalidate((entry) => entry.kind === "section");
  assert.equal(kindRemoved, 1);
  assert.equal(cache.size, 3);

  const fingerprintRemoved = cache.invalidate((entry) => entry.fingerprint === "fp-a");
  assert.equal(fingerprintRemoved, 2);
  assert.equal(cache.size, 1);
  assert.deepEqual(
    cache.list().map((entry) => entry.id),
    [renderCacheEntryId(input({ kind: "performance", fingerprint: "fp-b", trackId: "t-1", label: "p2" }))]
  );

  cache.put(input({ kind: "track", fingerprint: "fp-track", trackId: "t-9", label: "t9" }));
  const trackRemoved = cache.invalidate((entry) => entry.trackId === "t-1");
  assert.equal(trackRemoved, 1);
  assert.equal(cache.size, 1);

  assert.equal(cache.invalidate(() => false), 0);
});

test("remove, clear and touch update size, bytes and pin state", () => {
  const cache = new RenderCache();
  const a = cache.put(input({ fingerprint: "remove-a", label: "a" }));
  const b = cache.put(input({ fingerprint: "remove-b", label: "b" }));
  assert.equal(cache.memoryBytes, 800);

  assert.equal(cache.remove(a.id), true);
  assert.equal(cache.remove(a.id), false);
  assert.equal(cache.size, 1);
  assert.equal(cache.memoryBytes, 400);
  assert.equal(cache.get(a.id), null);

  cache.setPinned([b.id]);
  assert.equal(cache.remove(b.id), true);
  assert.equal(cache.size, 0);
  assert.equal(cache.memoryBytes, 0);

  cache.put(input({ fingerprint: "clear-a", label: "a" }));
  cache.setPinned([renderCacheEntryId(input({ fingerprint: "clear-a", label: "a" }))]);
  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.memoryBytes, 0);
  assert.equal(cache.list().length, 0);
  assert.equal(cache.isPinned(renderCacheEntryId(input({ fingerprint: "clear-a", label: "a" }))), false);

  // touch on a missing id is a safe no-op.
  assert.doesNotThrow(() => cache.touch("missing"));
});

/* -------------------------------------------------------------------------- */
/* Section planning                                                            */
/* -------------------------------------------------------------------------- */

test("planRenderSections splits a normal song into chunk-aligned sections", () => {
  assert.deepEqual(planRenderSections(16, 4, 2), [
    { startBeat: 0, endBeat: 8 },
    { startBeat: 8, endBeat: 16 },
  ]);
  assert.deepEqual(planRenderSections(16, 4, 1), [
    { startBeat: 0, endBeat: 4 },
    { startBeat: 4, endBeat: 8 },
    { startBeat: 8, endBeat: 12 },
    { startBeat: 12, endBeat: 16 },
  ]);
  // Last chunk is clipped to the song end.
  assert.deepEqual(planRenderSections(10, 4, 1), [
    { startBeat: 0, endBeat: 4 },
    { startBeat: 4, endBeat: 8 },
    { startBeat: 8, endBeat: 10 },
  ]);
  // A single chunk covering the whole song.
  assert.deepEqual(planRenderSections(8, 4, 8), [{ startBeat: 0, endBeat: 8 }]);
});

test("planRenderSections clamps loop regions to intersecting chunks", () => {
  assert.deepEqual(planRenderSections(16, 4, 1, { enabled: true, startBeat: 6, endBeat: 10 }), [
    { startBeat: 6, endBeat: 8 },
    { startBeat: 8, endBeat: 10 },
  ]);
  // Loop edges already on chunk boundaries stay exact.
  assert.deepEqual(planRenderSections(16, 4, 1, { enabled: true, startBeat: 4, endBeat: 8 }), [
    { startBeat: 4, endBeat: 8 },
  ]);
  // Loop extending past the song is clamped to the song end.
  assert.deepEqual(planRenderSections(16, 4, 1, { enabled: true, startBeat: 8, endBeat: 100 }), [
    { startBeat: 8, endBeat: 12 },
    { startBeat: 12, endBeat: 16 },
  ]);
  // Negative loop start clamps to the song start.
  assert.deepEqual(planRenderSections(16, 4, 1, { enabled: true, startBeat: -5, endBeat: 3 }), [
    { startBeat: 0, endBeat: 3 },
  ]);
  // A loop entirely outside the song renders nothing.
  assert.deepEqual(planRenderSections(16, 4, 1, { enabled: true, startBeat: 40, endBeat: 50 }), []);
  // Fully covering loop is equivalent to the whole song.
  assert.deepEqual(
    planRenderSections(16, 4, 2, { enabled: true, startBeat: 0, endBeat: 16 }),
    planRenderSections(16, 4, 2)
  );
});

test("planRenderSections ignores disabled or invalid loops and invalid sizes", () => {
  const whole = planRenderSections(16, 4, 1);
  assert.deepEqual(planRenderSections(16, 4, 1, { enabled: false, startBeat: 4, endBeat: 8 }), whole);
  assert.deepEqual(planRenderSections(16, 4, 1, { enabled: true, startBeat: 8, endBeat: 8 }), whole);
  assert.deepEqual(planRenderSections(16, 4, 1, { enabled: true, startBeat: 10, endBeat: 4 }), whole);
  assert.deepEqual(
    planRenderSections(16, 4, 1, { enabled: true, startBeat: Number.NaN, endBeat: Number.NaN }),
    whole
  );

  assert.deepEqual(planRenderSections(0, 4, 1), []);
  assert.deepEqual(planRenderSections(-8, 4, 1), []);
  assert.deepEqual(planRenderSections(Number.NaN, 4, 1), []);
  assert.deepEqual(planRenderSections(Number.POSITIVE_INFINITY, 4, 1), []);

  // Invalid bar/chunk sizing falls back to 4/4 and one bar per chunk.
  assert.deepEqual(planRenderSections(16, Number.NaN, 0), whole);
  assert.deepEqual(planRenderSections(16, 0, -1), whole);
  assert.deepEqual(planRenderSections(8, 4, Number.NaN), planRenderSections(8, 4, 1));
});

test("planRenderSections always returns sorted, unique, non-overlapping ranges", () => {
  const cases: Array<{
    total: number;
    bar: number;
    chunk: number;
    loop?: { enabled: boolean; startBeat: number; endBeat: number };
  }> = [
    { total: 32, bar: 4, chunk: 2 },
    { total: 27.5, bar: 4, chunk: 3 },
    { total: 16, bar: 3, chunk: 1 },
    { total: 16, bar: 4, chunk: 1, loop: { enabled: true, startBeat: 2.5, endBeat: 13.25 } },
    { total: 9, bar: 4, chunk: 4, loop: { enabled: true, startBeat: 0.5, endBeat: 8.5 } },
    { total: 12, bar: 4, chunk: 0.5, loop: { enabled: true, startBeat: 1, endBeat: 11 } },
  ];

  for (const item of cases) {
    const sections = planRenderSections(item.total, item.bar, item.chunk, item.loop);
    assertSortedNonOverlapping(sections);
    const starts = new Set(sections.map((section) => section.startBeat));
    assert.equal(starts.size, sections.length, `duplicate section start in ${JSON.stringify(item)}`);
    for (const section of sections) {
      assert.ok(section.startBeat >= 0);
      assert.ok(section.endBeat <= Math.max(0, item.total));
    }
  }
});

/* -------------------------------------------------------------------------- */
/* Fake AudioBuffer metadata                                                   */
/* -------------------------------------------------------------------------- */

test("duration is read from the buffer or derived from length/sampleRate", () => {
  const cache = new RenderCache();

  const explicit = cache.put(
    input({ fingerprint: "duration-explicit", label: "explicit", buffer: fakeBuffer(1000, 2, 48000, 2.5) })
  );
  assert.equal(explicit.durationSec, 2.5);
  assert.equal(explicit.bytes, 1000 * 2 * 4);

  const derived = cache.put(
    input({
      fingerprint: "duration-derived",
      label: "derived",
      sampleRate: 44100,
      buffer: fakeBuffer(2205, 1, 44100, Number.NaN),
    })
  );
  assert.equal(derived.durationSec, 2205 / 44100);
  assert.equal(derived.channels, 1);

  const zeroLength = cache.put(
    input({ fingerprint: "duration-zero", label: "zero", buffer: fakeBuffer(0, 2, 48000) })
  );
  assert.equal(zeroLength.durationSec, 0);
  assert.equal(zeroLength.bytes, 0);

  // Defaults are exposed for engine callers that need the same constants.
  assert.equal(DEFAULT_RENDER_CACHE_BYTES, 256 * 1024 * 1024);
});

/* -------------------------------------------------------------------------- */
/* Missing-range coalescing                                                    */
/* -------------------------------------------------------------------------- */

test("coalesceMissingRenderRanges merges contiguous uncached sections up to the span cap", () => {
  const planned = planRenderSections(80 * 4, 4, 4); // 20 x 4-bar sections at 80 bars
  // 120 BPM => 0.5s/beat. 120s cap = 240 beats = 15 four-bar (16-beat) sections.
  const ranges = coalesceMissingRenderRanges(planned, () => false, { bpm: 120, maxSpanSec: 120 });
  assert.equal(ranges.length, 2);
  assert.deepEqual(ranges[0], { startBeat: 0, endBeat: 15 * 16 });
  assert.deepEqual(ranges[1], { startBeat: 15 * 16, endBeat: 320 });

  // Raising the cap lets the entire arrangement render in one offline pass.
  const whole = coalesceMissingRenderRanges(planned, () => false, { bpm: 120, maxSpanSec: 300 });
  assert.deepEqual(whole, [{ startBeat: 0, endBeat: 320 }]);

  // Lowering the cap splits at section boundaries without overlapping.
  const small = coalesceMissingRenderRanges(planned, () => false, { bpm: 120, maxSpanSec: 20 });
  assert.ok(small.length > 5);
  let previousEnd = -Infinity;
  for (const range of small) {
    assert.ok(range.startBeat >= previousEnd);
    assert.ok(range.endBeat > range.startBeat);
    assert.ok((range.endBeat - range.startBeat) * 0.5 <= 20 + 1e-6);
    previousEnd = range.endBeat;
  }
});

test("coalesceMissingRenderRanges preserves cached sections and renders only missing gaps", () => {
  const planned = planRenderSections(16, 4, 1); // 0-4, 4-8, 8-12, 12-16
  const cached = new Set(["4-8", "8-12"]);
  const ranges = coalesceMissingRenderRanges(
    planned,
    (section) => cached.has(`${section.startBeat}-${section.endBeat}`),
    { bpm: 120, maxSpanSec: 120 }
  );
  assert.deepEqual(ranges, [
    { startBeat: 0, endBeat: 4 },
    { startBeat: 12, endBeat: 16 },
  ]);

  // Everything covered => nothing to render.
  assert.deepEqual(
    coalesceMissingRenderRanges(planned, () => true, { bpm: 120, maxSpanSec: 120 }),
    []
  );

  // A covered middle section breaks an otherwise mergeable run.
  const oneCovered = coalesceMissingRenderRanges(
    planned,
    (section) => section.startBeat === 4 && section.endBeat === 8,
    { bpm: 120, maxSpanSec: 120 }
  );
  assert.deepEqual(oneCovered, [
    { startBeat: 0, endBeat: 4 },
    { startBeat: 8, endBeat: 16 },
  ]);
});

test("coalesceMissingRenderRanges tolerates invalid input and gaps", () => {
  assert.deepEqual(coalesceMissingRenderRanges([], () => false), []);
  assert.deepEqual(
    coalesceMissingRenderRanges(
      [
        { startBeat: Number.NaN, endBeat: 4 },
        { startBeat: 8, endBeat: 8 },
        { startBeat: 12, endBeat: 8 },
      ],
      () => false
    ),
    []
  );
  // Non-contiguous sections stay separate rather than rendering a hole.
  assert.deepEqual(
    coalesceMissingRenderRanges(
      [
        { startBeat: 8, endBeat: 12 },
        { startBeat: 0, endBeat: 4 },
        { startBeat: 12, endBeat: 16 },
      ],
      () => false,
      { bpm: 120, maxSpanSec: 120 }
    ),
    [
      { startBeat: 0, endBeat: 4 },
      { startBeat: 8, endBeat: 16 },
    ]
  );
});

/* -------------------------------------------------------------------------- */
/* Adaptive render-ahead (TCP-like feedback)                                   */
/* -------------------------------------------------------------------------- */

test("adaptRenderAheadWindow doubles while faster than playback and halves when behind", () => {
  // 1 -> 2 -> 4 -> 8 when a chunk renders well under its playback duration.
  let w = 1;
  w = adaptRenderAheadWindow(w, 100, 1000);
  assert.equal(w, 2);
  w = adaptRenderAheadWindow(w, 100, 1000);
  assert.equal(w, 4);
  w = adaptRenderAheadWindow(w, 100, 1000);
  assert.equal(w, 8);

  // Never exceed the available section count.
  assert.equal(adaptRenderAheadWindow(8, 100, 1000, { max: 10 }), 10);
  assert.equal(adaptRenderAheadWindow(10, 100, 1000, { max: 10 }), 10);

  // Falling behind playback backs off multiplicatively to 1.
  assert.equal(adaptRenderAheadWindow(8, 1200, 1000), 4);
  assert.equal(adaptRenderAheadWindow(4, 1200, 1000), 2);
  assert.equal(adaptRenderAheadWindow(2, 1200, 1000), 1);
  assert.equal(adaptRenderAheadWindow(1, 1200, 1000), 1);

  // Marginal (between 90% and 100%) holds steady instead of oscillating.
  assert.equal(adaptRenderAheadWindow(4, 950, 1000), 4);
  assert.equal(adaptRenderAheadWindow(1, 950, 1000), 1);
});

test("adaptRenderAheadWindow tolerates invalid timings and custom thresholds", () => {
  assert.equal(adaptRenderAheadWindow(4, Number.NaN, 1000), 4);
  assert.equal(adaptRenderAheadWindow(4, -1, 1000), 4);
  assert.equal(adaptRenderAheadWindow(4, 100, 0), 4);
  assert.equal(adaptRenderAheadWindow(4, 100, Number.NaN), 4);
  assert.equal(adaptRenderAheadWindow(Number.NaN, 100, 1000, { min: 2 }), 4);
  assert.equal(adaptRenderAheadWindow(4, 500, 1000, { fasterThreshold: 0.6 }), 8);
  assert.equal(adaptRenderAheadWindow(4, 500, 1000, { fasterThreshold: 0.4 }), 4);
});

test("selectAdaptiveRenderSection renders the current chunk plus only the lookahead window", () => {
  const sections = planRenderSections(16, 4, 1); // 4 one-bar chunks
  const coveredSet = (...ranges: Array<[number, number]>) =>
    (section: { startBeat: number; endBeat: number }) =>
      ranges.some(([a, b]) => section.startBeat === a && section.endBeat === b);

  // Empty cache at beat 0, paused lookahead 0 => only the current chunk.
  assert.deepEqual(
    selectAdaptiveRenderSection(sections, () => false, 0, 0),
    { index: 0, section: { startBeat: 0, endBeat: 4 } }
  );
  // Current chunk covered + lookahead 1 => first missing chunk ahead.
  assert.deepEqual(
    selectAdaptiveRenderSection(sections, coveredSet([0, 4]), 1, 1),
    { index: 1, section: { startBeat: 4, endBeat: 8 } }
  );
  // Window 2 skips cached chunks and returns the next missing within window.
  assert.deepEqual(
    selectAdaptiveRenderSection(sections, coveredSet([0, 4], [4, 8]), 1, 2),
    { index: 2, section: { startBeat: 8, endBeat: 12 } }
  );
  // Lookahead window covered => no work (does not jump outside the window).
  assert.equal(
    selectAdaptiveRenderSection(sections, coveredSet([0, 4], [4, 8], [8, 12]), 1, 2),
    null
  );
  // Playhead in chunk 2 with window 1 only looks at chunks 2..3.
  assert.deepEqual(
    selectAdaptiveRenderSection(sections, () => false, 9, 1),
    { index: 2, section: { startBeat: 8, endBeat: 12 } }
  );
  // End of song: no work without wrap, ring back to 0 with wrap.
  assert.equal(selectAdaptiveRenderSection(sections, () => false, 16, 1), null);
  assert.deepEqual(
    selectAdaptiveRenderSection(sections, () => false, 16, 1, { wrap: true }),
    { index: 0, section: { startBeat: 0, endBeat: 4 } }
  );
  // Loop wrap scans from chunk 3 into chunk 0.
  assert.deepEqual(
    selectAdaptiveRenderSection(sections, coveredSet([12, 16]), 13, 1, { wrap: true }),
    { index: 0, section: { startBeat: 0, endBeat: 4 } }
  );
  assert.equal(selectAdaptiveRenderSection([], () => false, 0, 1), null);
});
