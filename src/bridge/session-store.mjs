/**
 * Filesystem-backed DAWgify session store.
 *
 * Sessions are stored outside Spotify's browser profile so clearing/reinstalling
 * Spotify (or an IndexedDB eviction) can never delete them. Layout:
 *
 *   <dir>/sessions/<safe-id>.json  canonical session metadata + blob refs
 *   <dir>/blobs/<sha256>.bin       content-addressed audio blobs (deduplicated)
 *
 * All writes are temp-file + atomic rename. Blobs are additive and never
 * garbage-collected automatically, so a failed/cancelled save can never delete
 * audio that an older session still references.
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

const FORMAT_VERSION = 1;
const BLOB_HASH_RE = /^[a-f0-9]{64}$/;

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function atomicWriteFileSync(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, filePath);
}

function safeFileNameForId(id) {
  const encoded = encodeURIComponent(String(id || ""));
  return `${encoded.replace(/[^A-Za-z0-9._%-]/g, "_") || "_"}.json`;
}

function normalizeUserDir(rawDir) {
  let dir = String(rawDir || "").trim();
  if (!dir) throw new Error("Storage directory cannot be empty.");
  if (dir === "~") dir = os.homedir();
  else if (dir.startsWith("~/")) dir = path.join(os.homedir(), dir.slice(2));
  if (!path.isAbsolute(dir)) throw new Error("Storage directory must be an absolute path (or start with ~/).");
  return path.resolve(dir);
}

function configFilePath() {
  if (process.env.DAWGIFY_CONFIG_PATH) return path.resolve(process.env.DAWGIFY_CONFIG_PATH);
  const configRoot = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(configRoot, "dawgify", "session-storage.json");
}

function legacyConfigFilePath() {
  const configRoot = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(configRoot, "cratelab", "session-storage.json");
}

function readConfiguredDir() {
  try {
    const raw = fs.readFileSync(configFilePath(), "utf8");
    const parsed = JSON.parse(raw);
    if (typeof parsed?.sessionDir === "string" && parsed.sessionDir.trim()) {
      return normalizeUserDir(parsed.sessionDir);
    }
  } catch {}
  // A first launch after the DAWgify rename reads the old config only when no
  // explicit override is in play, then copies it into the new config location.
  if (!process.env.DAWGIFY_CONFIG_PATH) {
    try {
      const raw = fs.readFileSync(legacyConfigFilePath(), "utf8");
      const parsed = JSON.parse(raw);
      if (typeof parsed?.sessionDir === "string" && parsed.sessionDir.trim()) {
        const dir = normalizeUserDir(parsed.sessionDir);
        try {
          fs.mkdirSync(path.dirname(configFilePath()), { recursive: true });
          fs.writeFileSync(
            configFilePath(),
            JSON.stringify({ sessionDir: dir, updatedAt: Date.now() }, null, 2)
          );
        } catch {}
        return dir;
      }
    } catch {}
  }
  return "";
}

/**
 * Renames the old default session folder on first launch. A custom config
 * directory is left untouched; only the old default path moves.
 */
function defaultSessionDir() {
  const next = path.join(os.homedir(), "DAWgifySessions");
  const legacy = path.join(os.homedir(), "CrateLabSessions");
  if (fs.existsSync(next) || !fs.existsSync(legacy)) return next;
  try {
    fs.renameSync(legacy, next);
    console.log(`[DAWgify Storage] Migrated sessions ${legacy} -> ${next}`);
    return next;
  } catch (err) {
    console.warn(`[DAWgify Storage] Could not rename ${legacy}; using it in place: ${String(err)}`);
    return legacy;
  }
}

function normalizeRefs(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [assetId, ref] of Object.entries(raw)) {
    if (!assetId || !ref || typeof ref !== "object") continue;
    const sha = typeof ref.sha256 === "string" ? ref.sha256.toLowerCase() : "";
    const bytes = Number(ref.bytes);
    if (!BLOB_HASH_RE.test(sha) || !Number.isInteger(bytes) || bytes < 0) {
      throw new Error(`Invalid blob reference for asset '${assetId}'.`);
    }
    out[assetId] = { sha256: sha, bytes };
  }
  return out;
}

function normalizeSingleRef(raw, label) {
  if (raw == null) return null;
  if (typeof raw !== "object") throw new Error(`Invalid ${label} blob reference.`);
  const sha = typeof raw.sha256 === "string" ? raw.sha256.toLowerCase() : "";
  const bytes = Number(raw.bytes);
  if (!BLOB_HASH_RE.test(sha) || !Number.isInteger(bytes) || bytes < 0) {
    throw new Error(`Invalid ${label} blob reference.`);
  }
  return { sha256: sha, bytes };
}

function sessionMetaFromRecord(record) {
  const meta = record?.meta && typeof record.meta === "object" ? record.meta : {};
  const savedAt = Number.isFinite(record?.savedAt) ? record.savedAt : Number(meta.savedAt) || 0;
  return {
    id: String(record?.id ?? meta.id ?? ""),
    name: typeof meta.name === "string" ? meta.name : "Untitled",
    savedAt,
    trackName: typeof meta.track?.name === "string" && meta.track.name ? meta.track.name : "Untitled",
    bpm:
      typeof meta.projectBpm === "number" && Number.isFinite(meta.projectBpm)
        ? meta.projectBpm
        : typeof meta.track?.bpm === "number" && Number.isFinite(meta.track.bpm)
          ? meta.track.bpm
          : 94,
    bars: typeof meta.bars === "number" && Number.isFinite(meta.bars) && meta.bars > 0 ? meta.bars : 4,
    hasAudio: Boolean(record?.audioWav && Number(record.audioWav.bytes) > 44),
    ...(typeof meta.version === "number" ? { version: meta.version } : {}),
    ...(typeof meta.versionGroup === "string" ? { versionGroup: meta.versionGroup } : {}),
    ...(typeof meta.previousVersionId === "string" ? { previousVersionId: meta.previousVersionId } : {}),
  };
}

/** Exact version-normalization semantics shared with the client persistence module. */
function versionGroup(name) {
  return typeof name === "string" ? name.trim().toLowerCase() : "";
}

function explicitVersion(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : 1;
}

export function normalizeSessionVersionRecords(records) {
  const groups = new Map();
  for (const record of records || []) {
    if (!record || record.id === "__autosave__") continue;
    const group = versionGroup(record.versionGroup || record.name);
    const bucket = groups.get(group);
    if (bucket) bucket.push(record);
    else groups.set(group, [record]);
  }
  const out = [];
  for (const [group, bucket] of groups) {
    const ordered = [...bucket].sort(
      (a, b) =>
        (Number.isFinite(a.savedAt) ? a.savedAt : 0) - (Number.isFinite(b.savedAt) ? b.savedAt : 0) ||
        String(a.id).localeCompare(String(b.id))
    );
    const used = new Set();
    const assigned = new Map();
    for (const record of ordered) {
      const hasExplicit = typeof record.version === "number" && Number.isFinite(record.version);
      const explicit = explicitVersion(record.version);
      if (hasExplicit && !used.has(explicit)) {
        assigned.set(record.id, explicit);
        used.add(explicit);
      }
    }
    let next = 1;
    for (const record of ordered) {
      if (assigned.has(record.id)) continue;
      while (used.has(next)) next++;
      assigned.set(record.id, next);
      used.add(next);
      next++;
    }
    const byVersion = [...ordered].sort(
      (a, b) => (assigned.get(a.id) || 1) - (assigned.get(b.id) || 1) || String(a.id).localeCompare(String(b.id))
    );
    let previous;
    for (const record of byVersion) {
      out.push({
        ...record,
        version: assigned.get(record.id) || 1,
        versionGroup: group,
        ...(previous ? { previousVersionId: previous } : {}),
      });
      previous = record.id;
    }
  }
  return out;
}

export function createSessionStore(options = {}) {
  const envDir = typeof options.envDir === "string" ? options.envDir : process.env.DAWGIFY_SESSION_DIR || "";
  const initialConfig = options.dir ? normalizeUserDir(options.dir) : envDir ? normalizeUserDir(envDir) : readConfiguredDir();
  let dir = initialConfig || defaultSessionDir();

  const sessionsDir = () => path.join(dir, "sessions");
  const blobsDir = () => path.join(dir, "blobs");
  const blobPath = (sha) => path.join(blobsDir(), `${sha}.bin`);
  const sessionPathForId = (id) => path.join(sessionsDir(), safeFileNameForId(id));

  function ensureDirs() {
    fs.mkdirSync(sessionsDir(), { recursive: true });
    fs.mkdirSync(blobsDir(), { recursive: true });
  }
  ensureDirs();

  function readAllRecords() {
    ensureDirs();
    const byId = new Map();
    const entries = fs.readdirSync(sessionsDir(), { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const fullPath = path.join(sessionsDir(), entry.name);
      try {
        const record = JSON.parse(fs.readFileSync(fullPath, "utf8"));
        if (!record || typeof record !== "object" || !record.id) continue;
        const id = String(record.id);
        const prev = byId.get(id);
        if (!prev || Number(record.savedAt) > Number(prev.record.savedAt)) {
          byId.set(id, { path: fullPath, record });
        }
      } catch (err) {
        console.error(`[DAWgify Storage] Ignoring unreadable session file ${entry.name}: ${err?.message || err}`);
      }
    }
    return byId;
  }

  function findRecord(id) {
    const all = readAllRecords();
    return all.get(String(id)) || null;
  }

  function blobExists(ref) {
    if (!ref) return false;
    const p = blobPath(ref.sha256);
    try {
      const st = fs.statSync(p);
      return st.isFile() && st.size === ref.bytes;
    } catch {
      return false;
    }
  }

  function listSessions() {
    const all = readAllRecords();
    return Array.from(all.values()).map((entry) => sessionMetaFromRecord(entry.record));
  }

  function getSessionManifest(id) {
    const found = findRecord(id);
    if (!found) return null;
    const { record } = found;
    const meta = record.meta && typeof record.meta === "object" ? { ...record.meta } : {};
    meta.id = record.id;
    if (Number.isFinite(record.savedAt)) meta.savedAt = record.savedAt;
    return {
      formatVersion: record.formatVersion || FORMAT_VERSION,
      id: record.id,
      savedAt: record.savedAt,
      session: meta,
      assetAudio: record.assetAudio && typeof record.assetAudio === "object" ? record.assetAudio : {},
      audioWav: record.audioWav || null,
    };
  }

  function putBlob(expectedSha, buffer) {
    const sha = String(expectedSha || "").toLowerCase();
    if (!BLOB_HASH_RE.test(sha)) throw new Error("Blob id must be a 64-char sha256 hex digest.");
    const actual = sha256Hex(buffer);
    if (actual !== sha) throw new Error(`Blob hash mismatch (expected ${sha}, got ${actual}).`);
    const outPath = blobPath(sha);
    if (blobExists({ sha256: sha, bytes: buffer.length })) {
      return { ok: true, sha256: sha, bytes: buffer.length, deduped: true };
    }
    atomicWriteFileSync(outPath, buffer);
    return { ok: true, sha256: sha, bytes: buffer.length, deduped: false };
  }

  function getBlob(sha) {
    const clean = String(sha || "").toLowerCase();
    if (!BLOB_HASH_RE.test(clean)) return null;
    try {
      const p = blobPath(clean);
      return fs.statSync(p).isFile() ? fs.readFileSync(p) : null;
    } catch {
      return null;
    }
  }

  function putSession(id, payload) {
    const sessionId = String(id || payload?.id || "").trim();
    if (!sessionId) throw new Error("Session id is required.");
    if (!payload || typeof payload !== "object" || !payload.session || typeof payload.session !== "object") {
      throw new Error("Session manifest is missing its session metadata.");
    }
    const meta = { ...payload.session };
    // Never persist inline ArrayBuffer fields into the metadata JSON.
    delete meta.assetAudio;
    delete meta.audioWav;
    meta.id = sessionId;
    const rawSavedAt = Number(payload.savedAt ?? meta.savedAt);
    const savedAt = Number.isFinite(rawSavedAt) ? rawSavedAt : 0;
    meta.savedAt = savedAt;
    const assetAudio = normalizeRefs(payload.assetAudio);
    const audioWav = normalizeSingleRef(payload.audioWav, "audioWav");

    const missing = [];
    for (const ref of Object.values(assetAudio)) {
      if (!blobExists(ref) && !missing.some((m) => m.sha256 === ref.sha256)) missing.push(ref);
    }
    if (audioWav && !blobExists(audioWav) && !missing.some((m) => m.sha256 === audioWav.sha256)) {
      missing.push(audioWav);
    }
    if (missing.length > 0) {
      const err = new Error(`Missing ${missing.length} audio blob(s); upload them before saving the session.`);
      err.code = "MISSING_BLOBS";
      err.missing = missing;
      throw err;
    }

    const existing = findRecord(sessionId);
    if (existing && Number(existing.record.savedAt) > savedAt) {
      return { ok: true, saved: false, stale: true, id: sessionId, savedAt: existing.record.savedAt };
    }

    const record = {
      formatVersion: FORMAT_VERSION,
      id: sessionId,
      savedAt,
      meta,
      assetAudio,
      audioWav,
    };
    const outPath = existing?.path || sessionPathForId(sessionId);
    atomicWriteFileSync(outPath, JSON.stringify(record));
    return { ok: true, saved: true, id: sessionId, savedAt, path: outPath, assetCount: Object.keys(assetAudio).length };
  }

  function deleteSession(id) {
    const found = findRecord(id);
    if (!found) return { ok: true, deleted: false, id: String(id || "") };
    fs.unlinkSync(found.path);
    return { ok: true, deleted: true, id: String(id || "") };
  }

  /** Persist normalized version metadata fields without touching audio refs. */
  function normalizeVersionMetadata() {
    const raw = listSessions();
    const normalized = normalizeSessionVersionRecords(raw);
    const byId = new Map(normalized.map((s) => [s.id, s]));
    let changed = 0;
    for (const meta of raw) {
      if (meta.id === "__autosave__") continue;
      const next = byId.get(meta.id);
      if (!next) continue;
      if (
        meta.version === next.version &&
        meta.versionGroup === next.versionGroup &&
        meta.previousVersionId === next.previousVersionId
      ) {
        continue;
      }
      const found = findRecord(meta.id);
      if (!found) continue;
      const record = { ...found.record };
      record.meta = {
        ...(record.meta || {}),
        version: next.version,
        versionGroup: next.versionGroup,
      };
      if (next.previousVersionId) record.meta.previousVersionId = next.previousVersionId;
      else delete record.meta.previousVersionId;
      atomicWriteFileSync(found.path, JSON.stringify(record));
      changed++;
    }
    return changed;
  }

  function copyDirectoryFilesIfMissing(sourceDir, targetDir) {
    if (!fs.existsSync(sourceDir)) return 0;
    fs.mkdirSync(targetDir, { recursive: true });
    let copied = 0;
    for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const src = path.join(sourceDir, entry.name);
      const dst = path.join(targetDir, entry.name);
      if (fs.existsSync(dst)) continue;
      atomicWriteFileSync(dst, fs.readFileSync(src));
      copied++;
    }
    return copied;
  }

  function copyBlobsIfMissing(sourceDir, targetDir) {
    if (!fs.existsSync(sourceDir)) return 0;
    fs.mkdirSync(targetDir, { recursive: true });
    let copied = 0;
    for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".bin")) continue;
      const src = path.join(sourceDir, entry.name);
      const dst = path.join(targetDir, entry.name);
      if (fs.existsSync(dst)) continue;
      atomicWriteFileSync(dst, fs.readFileSync(src));
      copied++;
    }
    return copied;
  }

  function getInfo() {
    ensureDirs();
    let sessions = 0;
    let blobs = 0;
    try { sessions = fs.readdirSync(sessionsDir()).filter((f) => f.endsWith(".json")).length; } catch {}
    try { blobs = fs.readdirSync(blobsDir()).filter((f) => f.endsWith(".bin")).length; } catch {}
    return {
      ok: true,
      backend: "filesystem",
      dir,
      defaultDir: defaultSessionDir(),
      envOverride: Boolean(process.env.DAWGIFY_SESSION_DIR),
      configPath: configFilePath(),
      sessions,
      blobs,
    };
  }

  function setDir(rawDir, opts = {}) {
    const nextDir = normalizeUserDir(rawDir);
    const previousDir = dir;
    ensureDirs();
    let copiedSessions = 0;
    let copiedBlobs = 0;
    if (nextDir !== previousDir && opts.copyExisting !== false) {
      fs.mkdirSync(path.join(nextDir, "sessions"), { recursive: true });
      fs.mkdirSync(path.join(nextDir, "blobs"), { recursive: true });
      copiedSessions = copyDirectoryFilesIfMissing(sessionsDir(), path.join(nextDir, "sessions"));
      copiedBlobs = copyBlobsIfMissing(blobsDir(), path.join(nextDir, "blobs"));
    }
    dir = nextDir;
    ensureDirs();
    try {
      atomicWriteFileSync(
        configFilePath(),
        JSON.stringify({ sessionDir: dir, updatedAt: Date.now() }, null, 2)
      );
    } catch (err) {
      console.error("[DAWgify Storage] Could not persist storage config:", err?.message || err);
    }
    return { ...getInfo(), previousDir, copiedSessions, copiedBlobs };
  }

  return {
    get dir() { return dir; },
    ensureDirs,
    getInfo,
    setDir,
    listSessions,
    getSessionManifest,
    putSession,
    putBlob,
    getBlob,
    deleteSession,
    normalizeVersionMetadata,
  };
}
