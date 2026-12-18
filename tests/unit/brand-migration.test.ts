import test from "node:test";
import assert from "node:assert/strict";
import {
  migrateLegacyIndexedDatabases,
  migrateLegacyLocalStorageBrandKeys,
} from "../../src/store/brandMigration";

class MemoryStorage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

test("legacy DAWgify localStorage keys are copied without overwriting new values", () => {
  const storage = new MemoryStorage();
  storage.setItem("cratelab_autosave_mirror_v1", "legacy-mirror");
  storage.setItem("cratelab.ui.prefs.v1", "legacy-prefs");
  storage.setItem("dawgify.ui.prefs.v1", "current-prefs");
  storage.setItem("unrelated", "keep");
  const previous = (globalThis as any).localStorage;
  (globalThis as any).localStorage = storage;
  try {
    const migrated = migrateLegacyLocalStorageBrandKeys();
    assert.equal(migrated, 1);
    assert.equal(storage.getItem("dawgify_autosave_mirror_v1"), "legacy-mirror");
    assert.equal(storage.getItem("dawgify.ui.prefs.v1"), "current-prefs");
    assert.equal(storage.getItem("unrelated"), "keep");
    // The old record stays as a cold backup; a second run is a no-op.
    assert.equal(storage.getItem("cratelab_autosave_mirror_v1"), "legacy-mirror");
    assert.equal(migrateLegacyLocalStorageBrandKeys(), 0);
  } finally {
    (globalThis as any).localStorage = previous;
  }
});

test("IndexedDB brand migration no-ops when the databases API is unavailable", async () => {
  const previous = (globalThis as any).indexedDB;
  (globalThis as any).indexedDB = { open: () => { throw new Error("must not open"); } };
  try {
    assert.equal(await migrateLegacyIndexedDatabases(), 0);
  } finally {
    (globalThis as any).indexedDB = previous;
  }
});
