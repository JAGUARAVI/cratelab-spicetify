/**
 * Persistent render-cache store.
 *
 * Files live beside the persistent sessions:
 *   <session dir>/render-cache/<id>.wav   float32 WAV of the rendered buffer
 *   <session dir>/render-cache/<id>.json  metadata + section fingerprint
 *
 * The id is already derived from (kind, fingerprint, beat range, sample rate,
 * label, track/bus). A stale cache entry therefore never matches the id computed
 * for the current project state. Writes are atomic, a disk byte budget is
 * enforced with LRU eviction, and corrupt files are ignored rather than trusted.
 */

import fs from "node:fs";
import path from "node:path";

const DEFAULT_MAX_BYTES = 1024 * 1024 * 1024; // 1 GiB disk cache
const MAX_ENTRY_BYTES = 512 * 1024 * 1024;
const ID_RE = /^[A-Za-z0-9._-]{8,160}$/;
const FORMAT_VERSION = 1;

function atomicWriteFileSync(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, filePath);
}

function finite(value, fallback = 0) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeKind(value) {
  return value === "track" || value === "section" ? value : "performance";
}

function validateId(raw) {
  const id = String(raw || "").trim();
  if (!ID_RE.test(id) || id.includes("..")) throw new Error("Invalid render-cache entry id.");
  return id;
}

function sanitizeMeta(raw, id) {
  if (!raw || typeof raw !== "object") throw new Error("Render-cache metadata must be an object.");
  const fingerprint = typeof raw.fingerprint === "string" ? raw.fingerprint.trim() : "";
  if (!fingerprint) throw new Error("Render-cache metadata requires a fingerprint.");
  const kind = normalizeKind(raw.kind);
  const startBeat = Math.max(0, finite(raw.startBeat, 0));
  const endBeat = Math.max(startBeat, finite(raw.endBeat, startBeat));
  const bpm = finite(raw.bpm, 0);
  const sampleRate = finite(raw.sampleRate, 0);
  if (!(sampleRate > 0)) throw new Error("Render-cache metadata requires a positive sampleRate.");
  if (!(bpm > 0)) throw new Error("Render-cache metadata requires a positive bpm.");
  const channels = Math.max(1, Math.floor(finite(raw.channels, 1)));
  const durationSec = Math.max(0, finite(raw.durationSec, 0));
  const bytes = Math.max(0, Math.floor(finite(raw.bytes, 0)));
  const rawLabel = typeof raw.label === "string" ? raw.label.slice(0, 240) : undefined;
  const rawTrackId = typeof raw.trackId === "string" ? raw.trackId.slice(0, 240) : undefined;
  const rawBusId = typeof raw.busId === "string" ? raw.busId.slice(0, 240) : undefined;
  return {
    version: FORMAT_VERSION,
    id,
    kind,
    fingerprint,
    startBeat,
    endBeat,
    bpm,
    sampleRate,
    channels,
    durationSec,
    bytes,
    ...(rawLabel ? { label: rawLabel } : {}),
    ...(rawTrackId ? { trackId: rawTrackId } : {}),
    ...(rawBusId ? { busId: rawBusId } : {}),
    createdAt: finite(raw.createdAt, Date.now()),
    lastUsedAt: finite(raw.lastUsedAt, finite(raw.createdAt, Date.now())),
  };
}

function wavLooksValid(buf) {
  if (!buf || buf.length < 44) return false;
  if (buf.toString("ascii", 0, 4) !== "RIFF") return false;
  if (buf.toString("ascii", 8, 12) !== "WAVE") return false;
  const riffSize = buf.readUInt32LE(4) + 8;
  return riffSize <= buf.length + 8;
}

export function createRenderCacheStore(options = {}) {
  const dirPromise =
    typeof options.getDir === "function" ? options.getDir : () => process.cwd();
  const envMax = Number(process.env.CRATELAB_RENDER_CACHE_BYTES || 0);
  const maxBytes =
    Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : Number.isFinite(envMax) && envMax > 1000
        ? Math.floor(envMax)
        : DEFAULT_MAX_BYTES;

  const baseDir = () => path.join(String(dirPromise()), "render-cache");
  const metaPath = (id) => path.join(baseDir(), `${id}.json`);
  const audioPath = (id) => path.join(baseDir(), `${id}.wav`);

  function ensureDir() {
    fs.mkdirSync(baseDir(), { recursive: true });
  }

  function readMetaFile(id) {
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath(id), "utf8"));
      const meta = sanitizeMeta(parsed, id);
      if (parsed?.audioBytes !== undefined) {
        meta.audioBytes = Math.max(0, Math.floor(finite(parsed.audioBytes, 0)));
      }
      return meta;
    } catch {
      return null;
    }
  }

  function listRawEntries() {
    ensureDir();
    const out = [];
    let names = [];
    try {
      names = fs.readdirSync(baseDir()).filter((n) => n.endsWith(".json"));
    } catch {
      return out;
    }
    for (const name of names) {
      const id = name.slice(0, -5);
      if (!ID_RE.test(id)) continue;
      const meta = readMetaFile(id);
      if (!meta) continue;
      let stat = null;
      try {
        stat = fs.statSync(audioPath(id));
      } catch {}
      if (!stat || stat.size <= 44) continue;
      out.push({ ...meta, audioBytes: stat.size });
    }
    out.sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0) || (b.createdAt || 0) - (a.createdAt || 0));
    return out;
  }

  function totalBytesOf(entries) {
    return entries.reduce((sum, entry) => sum + Math.max(0, finite(entry.audioBytes, 0)), 0);
  }

  function deleteEntry(id) {
    const clean = validateId(id);
    let removed = false;
    for (const p of [metaPath(clean), audioPath(clean)]) {
      try {
        fs.unlinkSync(p);
        removed = true;
      } catch {}
    }
    return { ok: true, id: clean, removed };
  }

  function prune(keepId = "") {
    const entries = listRawEntries();
    let bytes = totalBytesOf(entries);
    if (bytes <= maxBytes) return { removed: 0, bytes };
    let removed = 0;
    // Oldest used first; never evict the entry just written in this operation.
    for (const entry of [...entries].reverse()) {
      if (bytes <= maxBytes) break;
      if (entry.id === keepId) continue;
      try {
        fs.unlinkSync(audioPath(entry.id));
        fs.unlinkSync(metaPath(entry.id));
        bytes -= Math.max(0, finite(entry.audioBytes, 0));
        removed++;
      } catch {}
    }
    return { removed, bytes };
  }

  function putEntry(id, rawMeta, wavBuffer) {
    const clean = validateId(id);
    if (!Buffer.isBuffer(wavBuffer)) throw new Error("Render-cache audio must be a Buffer.");
    if (wavBuffer.length <= 44) throw new Error("Render-cache WAV is empty.");
    if (wavBuffer.length > MAX_ENTRY_BYTES) {
      throw new Error(`Render-cache entry exceeds limit (${MAX_ENTRY_BYTES} bytes).`);
    }
    if (!wavLooksValid(wavBuffer)) throw new Error("Render-cache payload is not a RIFF/WAVE file.");
    const meta = sanitizeMeta(rawMeta, clean);
    const now = Date.now();
    const stored = {
      ...meta,
      audioBytes: wavBuffer.length,
      createdAt: finite(meta.createdAt, now),
      lastUsedAt: now,
    };
    ensureDir();
    atomicWriteFileSync(audioPath(clean), wavBuffer);
    atomicWriteFileSync(metaPath(clean), Buffer.from(JSON.stringify(stored), "utf8"));
    const pruned = prune(clean);
    return { ok: true, entry: stored, ...pruned };
  }

  function getEntry(id) {
    const clean = validateId(id);
    const meta = readMetaFile(clean);
    if (!meta) return null;
    try {
      const stat = fs.statSync(audioPath(clean));
      return { ...meta, audioBytes: stat.size };
    } catch {
      return null;
    }
  }

  function getAudio(id) {
    const clean = validateId(id);
    const meta = readMetaFile(clean);
    if (!meta) return null;
    let buf;
    try {
      buf = fs.readFileSync(audioPath(clean));
    } catch {
      return null;
    }
    if (!wavLooksValid(buf)) return null;
    // Touch LRU occasionally without a write on every hydration read.
    const now = Date.now();
    if (now - finite(meta.lastUsedAt, 0) > 5 * 60 * 1000) {
      try {
        atomicWriteFileSync(
          metaPath(clean),
          Buffer.from(JSON.stringify({ ...meta, lastUsedAt: now }), "utf8")
        );
      } catch {}
    }
    return { meta: { ...meta, lastUsedAt: now }, audio: buf };
  }

  function listEntries() {
    return listRawEntries().map((entry) => {
      const meta = { ...entry };
      return meta;
    });
  }

  function clear() {
    ensureDir();
    let removed = 0;
    try {
      for (const name of fs.readdirSync(baseDir())) {
        if (!name.endsWith(".json") && !name.endsWith(".wav")) continue;
        try {
          fs.unlinkSync(path.join(baseDir(), name));
          removed++;
        } catch {}
      }
    } catch {}
    return { ok: true, removed };
  }

  function getInfo() {
    const entries = listRawEntries();
    return {
      ok: true,
      dir: baseDir(),
      entries: entries.length,
      bytes: totalBytesOf(entries),
      maxBytes,
      count: entries.length,
    };
  }

  return {
    get dir() {
      return baseDir();
    },
    maxBytes,
    ensureDir,
    putEntry,
    getEntry,
    getAudio,
    listEntries,
    deleteEntry,
    clear,
    prune: () => prune(""),
    getInfo,
  };
}
