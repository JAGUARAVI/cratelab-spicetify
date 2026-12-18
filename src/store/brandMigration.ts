/**
 * One-time migration from the pre-DAWgify brand storage keys.
 *
 * Renaming the product must not strand the producer's work: localStorage keeps
 * preferences and the autosave mirror, and IndexedDB keeps library analysis,
 * imported loops, video blobs and the legacy session database. The current
 * names win; old records are copied once and left untouched as a cold backup.
 */

const LEGACY_DB_MAP: Array<{ target: string; legacy: string }> = [
  { target: "dawgify_library_v1", legacy: "cratelab_library_v1" },
  { target: "dawgify_loops_v1", legacy: "cratelab_loops_v1" },
  { target: "dawgify_video_v1", legacy: "cratelab_video_v1" },
  { target: "dawgify_studio_db_v1", legacy: "cratelab_studio_db_v1" },
];

export const LEGACY_SESSION_DB_NAME = "cratelab_studio_db_v1";

/** Copies old brand-prefixed localStorage entries into the DAWgify namespace. */
export function migrateLegacyLocalStorageBrandKeys(): number {
  if (typeof localStorage === "undefined") return 0;
  let migrated = 0;
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key) keys.push(key);
    }
    for (const key of keys) {
      if (!key.startsWith("cratelab_") && !key.startsWith("cratelab.")) continue;
      const target = key.replace(/^cratelab(?=[_.])/, "dawgify");
      if (target === key) continue;
      try {
        if (localStorage.getItem(target) !== null) continue;
        const value = localStorage.getItem(key);
        if (value !== null) {
          localStorage.setItem(target, value);
          migrated++;
        }
      } catch {}
    }
  } catch {}
  return migrated;
}

function openExistingDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error(`IndexedDB ${name} is blocked by another tab.`));
  });
}

interface StoreSchema {
  name: string;
  keyPath: string | string[] | null;
  autoIncrement: boolean;
  indexes: Array<{ name: string; keyPath: string | string[]; unique: boolean; multiEntry: boolean }>;
}

function readSchema(db: IDBDatabase): StoreSchema[] {
  const stores: StoreSchema[] = [];
  for (const name of Array.from(db.objectStoreNames)) {
    const tx = db.transaction(name, "readonly");
    const store = tx.objectStore(name);
    const indexes: StoreSchema["indexes"] = [];
    for (const indexName of Array.from(store.indexNames)) {
      const index = store.index(indexName);
      indexes.push({
        name: index.name,
        keyPath: index.keyPath,
        unique: index.unique,
        multiEntry: index.multiEntry,
      });
    }
    stores.push({
      name,
      keyPath: store.keyPath,
      autoIncrement: store.autoIncrement,
      indexes,
    });
  }
  return stores;
}

function openTargetDb(name: string, version: number, schema: StoreSchema[]): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, Math.max(1, version));
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const entry of schema) {
        if (!db.objectStoreNames.contains(entry.name)) {
          const store = db.createObjectStore(entry.name, {
            keyPath: entry.keyPath,
            autoIncrement: entry.autoIncrement,
          });
          for (const index of entry.indexes) {
            store.createIndex(index.name, index.keyPath, {
              unique: index.unique,
              multiEntry: index.multiEntry,
            });
          }
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error(`IndexedDB ${name} is blocked by another tab.`));
  });
}

function readStoreRecords(
  source: IDBDatabase,
  storeName: string
): Promise<{ values: unknown[]; keys: IDBValidKey[] }> {
  return new Promise((resolve, reject) => {
    const tx = source.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    const valuesReq = store.getAll();
    const keysReq = store.getAllKeys();
    let values: unknown[] = [];
    let keys: IDBValidKey[] = [];
    tx.oncomplete = () => resolve({ values, keys });
    tx.onerror = () => reject(tx.error);
    valuesReq.onsuccess = () => {
      values = valuesReq.result;
    };
    keysReq.onsuccess = () => {
      keys = keysReq.result;
    };
  });
}

async function writeStoreRecords(
  target: IDBDatabase,
  storeName: string,
  values: unknown[],
  keys: IDBValidKey[],
  inlineKey: boolean
): Promise<void> {
  const BATCH = 100;
  for (let offset = 0; offset < values.length; offset += BATCH) {
    await new Promise<void>((resolve, reject) => {
      const tx = target.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      for (let i = offset; i < Math.min(values.length, offset + BATCH); i++) {
        if (inlineKey) store.put(values[i]);
        else store.put(values[i], keys[i]);
      }
    });
  }
}

async function copyDatabase(legacyName: string, targetName: string): Promise<void> {
  const source = await openExistingDb(legacyName);
  try {
    const schema = readSchema(source);
    if (schema.length === 0) return;
    const target = await openTargetDb(targetName, source.version, schema);
    try {
      for (const store of schema) {
        const { values, keys } = await readStoreRecords(source, store.name);
        await writeStoreRecords(target, store.name, values, keys, store.keyPath !== null);
      }
    } finally {
      target.close();
    }
  } finally {
    source.close();
  }
}

/**
 * Copies the old IndexedDB databases into the DAWgify names. Existing target
 * databases are never overwritten, and unsupported browsers skip quietly.
 */
export async function migrateLegacyIndexedDatabases(): Promise<number> {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") return 0;
  let databases: IDBDatabaseInfo[] = [];
  try {
    databases = await indexedDB.databases();
  } catch {
    return 0;
  }
  const names = new Set(databases.map((db) => db.name).filter((name): name is string => Boolean(name)));
  let migrated = 0;
  for (const entry of LEGACY_DB_MAP) {
    if (!names.has(entry.legacy) || names.has(entry.target)) continue;
    try {
      await copyDatabase(entry.legacy, entry.target);
      migrated++;
    } catch (err) {
      console.warn(`[DAWgify Storage] Could not migrate ${entry.legacy}: ${String(err)}`);
    }
  }
  return migrated;
}
