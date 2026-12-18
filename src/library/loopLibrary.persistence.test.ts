import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  deleteLoop,
  getLoopBlob,
  importLoopFiles,
  listLoops,
  updateLoop,
} from "./loopLibrary";

/**
 * Minimal in-memory IndexedDB used to prove the local loop library really
 * persists metadata + audio, updates tags, skips duplicate content and deletes
 * both records. It implements only the API surface loopLibrary.ts uses.
 */

class Request<T = any> {
  result: T | null = null;
  error: any = null;
  onsuccess: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onupgradeneeded: (() => void) | null = null;
}

class Store {
  map = new Map<string, any>();
  constructor(public keyPath: string) {}
  put(value: any) {
    this.map.set(value[this.keyPath], structuredClone(value));
  }
  get(key: string) {
    return this.map.has(key) ? structuredClone(this.map.get(key)) : undefined;
  }
  getAll() {
    return Array.from(this.map.values()).map((value) => structuredClone(value));
  }
  getAllKeys() {
    return Array.from(this.map.keys());
  }
  delete(key: string) {
    this.map.delete(key);
  }
}

class ObjectStore {
  constructor(private store: Store) {}
  put(value: any) {
    const req = new Request();
    this.store.put(value);
    req.result = value;
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
  get(key: string) {
    const req = new Request();
    req.result = this.store.get(key) ?? null;
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
  getAll() {
    const req = new Request();
    req.result = this.store.getAll();
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
  getAllKeys() {
    const req = new Request();
    req.result = this.store.getAllKeys();
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
  delete(key: string) {
    const req = new Request();
    this.store.delete(key);
    queueMicrotask(() => req.onsuccess?.());
    return req;
  }
}

class Transaction {
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor(private stores: Map<string, Store>, private names: string[]) {
    // Complete after the synchronous request queue (and any awaited get/put
    // continuations) has drained, like a real IDB transaction.
    setTimeout(() => this.oncomplete?.(), 0);
  }
  objectStore(name: string) {
    const store = this.stores.get(name);
    if (!store) throw new Error(`No object store '${name}'`);
    return new ObjectStore(store);
  }
}

class Database {
  stores = new Map<string, Store>();
  objectStoreNames = { contains: (name: string) => this.stores.has(name) };
  onversionchange: (() => void) | null = null;
  createObjectStore(name: string, options: { keyPath: string }) {
    if (!this.stores.has(name)) this.stores.set(name, new Store(options.keyPath));
    return this.stores.get(name);
  }
  transaction(names: string | string[]) {
    const list = Array.isArray(names) ? names : [names];
    for (const name of list) {
      if (!this.stores.has(name)) throw new Error(`No object store '${name}'`);
    }
    return new Transaction(this.stores, list);
  }
  close() {}
}

class MemoryIndexedDB {
  dbs = new Map<string, Database>();
  open(name: string) {
    const req = new Request<Database>();
    queueMicrotask(() => {
      let db = this.dbs.get(name);
      const upgrade = !db;
      if (!db) {
        db = new Database();
        this.dbs.set(name, db);
      }
      req.result = db;
      if (upgrade) req.onupgradeneeded?.();
      req.onsuccess?.();
    });
    return req;
  }
}

let originalIndexedDB: unknown;

before(() => {
  originalIndexedDB = (globalThis as any).indexedDB;
  (globalThis as any).indexedDB = new MemoryIndexedDB();
});

after(() => {
  (globalThis as any).indexedDB = originalIndexedDB;
});

function audioFile(name: string, bytes: number[]): File {
  return new File([new Uint8Array(bytes)], name, { type: "audio/wav" });
}

const decodeInfo = async () => ({ durationSec: 4, sampleRate: 48000, channels: 2 });

describe("local loop library persistence", () => {
  it("imports real files, persists audio and skips duplicate content", async () => {
    const first = audioFile("drum-loop-boombap-90bpm_Dmin.wav", [1, 2, 3, 4]);
    const second = audioFile("bass-loop-acid-gmin-124.wav", [5, 6, 7, 8]);
    const result = await importLoopFiles([first, second], decodeInfo);
    assert.equal(result.imported.length, 2);
    assert.equal(result.skipped.length, 0);

    const rows = await listLoops();
    assert.equal(rows.length, 2);
    const drums = rows.find((row) => row.fileName === first.name);
    assert.ok(drums);
    assert.equal(drums!.bpm, 90);
    assert.equal(drums!.key, "D minor");
    assert.ok(drums!.sha256.length === 64);

    const blob = await getLoopBlob(drums!.id);
    assert.ok(blob instanceof Blob);
    assert.deepEqual(Array.from(new Uint8Array(await blob!.arrayBuffer())), [1, 2, 3, 4]);

    const duplicate = await importLoopFiles([audioFile("copy.wav", [1, 2, 3, 4])], decodeInfo);
    assert.equal(duplicate.imported.length, 0);
    assert.match(duplicate.skipped[0].reason, /duplicate/);
    assert.equal((await listLoops()).length, 2);
  });

  it("updates metadata/tags and deletes the record + audio", async () => {
    const rows = await listLoops();
    const bass = rows.find((row) => row.fileName.includes("acid"))!;
    const updated = await updateLoop(bass.id, {
      name: "Acid Bass (edited)",
      bpm: 126,
      key: "G minor",
      favorite: true,
      tags: "loop, bass, acid, favorite",
    });
    assert.ok(updated);
    assert.equal(updated!.name, "Acid Bass (edited)");
    assert.equal(updated!.bpm, 126);
    assert.equal(updated!.favorite, true);
    assert.ok(updated!.tags.includes("favorite"));

    const listed = (await listLoops()).find((row) => row.id === bass.id)!;
    assert.equal(listed.name, "Acid Bass (edited)");
    assert.equal(listed.favorite, true);

    await deleteLoop(bass.id);
    assert.equal((await listLoops()).some((row) => row.id === bass.id), false);
    assert.equal(await getLoopBlob(bass.id), null);
  });

  it("records skipped files without failing the whole import", async () => {
    const before = (await listLoops()).length;
    const result = await importLoopFiles(
      [
        new File([new Uint8Array([9])], "notes.txt", { type: "text/plain" }),
        audioFile("broken-loop.wav", [9, 9, 9, 9]),
      ],
      async () => {
        throw new Error("decode failed");
      }
    );
    assert.equal(result.imported.length, 0);
    assert.equal(result.skipped.length, 2);
    assert.match(result.skipped[0].reason, /not an audio file/);
    assert.match(result.skipped[1].reason, /decode failed/);
    assert.equal((await listLoops()).length, before);
  });
});
