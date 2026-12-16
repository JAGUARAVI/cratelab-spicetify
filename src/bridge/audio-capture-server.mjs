#!/usr/bin/env node
/**
 * CrateLab Local Audio Capture & AI Agent Hub (Linux PipeWire / PulseAudio)
 *
 * 1. Captures Spotify audio cleanly at 48kHz 16-bit stereo PCM -> WAV
 * 2. Real-Time Live FX Insert Routing: isolates Spotify's native playback stream
 *    onto a dedicated silent null-sink (`cratelab_spotify_tap`) while CrateLab's
 *    Web Audio output plays to your speakers — 100% zero feedback & zero dry bleed!
 * 3. Acts as the real-time SSE + HTTP command hub between the CrateLab MCP Server
 *    and the live CrateLab UI running inside Spotify Desktop (or browser preview).
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";

const PORT = Number(process.env.CRATELAB_PORT || 47891);
const SAMPLE_RATE = 48000;
const CHANNELS = 2;
const TAP_SINK_NAME = "cratelab_spotify_tap";

function runCmd(cmd) {
  return execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

function detectCaptureBackend() {
  try {
    execSync("which parec pactl", { stdio: "ignore" });
    let monitor = "";
    try {
      const defSink = runCmd("pactl get-default-sink");
      if (defSink) monitor = `${defSink}.monitor`;
    } catch {
      const sinks = runCmd("pactl list short sources");
      const line = sinks.split("\n").find((l) => l.includes(".monitor"));
      if (line) monitor = line.split("\t")[1];
    }
    return { backend: "parec", source: monitor || "@DEFAULT_MONITOR@" };
  } catch {}

  try {
    execSync("which pw-record", { stdio: "ignore" });
    return { backend: "pw-record", source: "default-monitor" };
  } catch {}

  return { backend: "none", source: "" };
}

/**
 * Parses `pactl list sink-inputs` and returns ONLY Spotify's native music playback
 * stream(s) (`application.name = "Spotify"`), excluding CrateLab's Web Audio stream
 * (`application.name = "Chromium"`).
 */
function findSpotifyMusicSinkInputs() {
  try {
    const out = runCmd("pactl list sink-inputs");
    const blocks = out.split(/Sink Input #/).slice(1);
    const results = [];
    for (const block of blocks) {
      const idMatch = block.match(/^(\d+)/);
      const sinkMatch = block.match(/^\s*Sink:\s*(\S+)/m);
      const appMatch = block.match(/application\.name\s*=\s*"([^"]+)"/);
      const mediaMatch = block.match(/media\.name\s*=\s*"([^"]+)"/);
      if (!idMatch) continue;
      const appName = (appMatch?.[1] || "").toLowerCase();
      const mediaName = (mediaMatch?.[1] || "").toLowerCase();
      if (appName === "spotify" || (mediaName === "spotify" && appName !== "chromium")) {
        results.push({
          id: idMatch[1],
          sink: sinkMatch?.[1] || "",
        });
      }
    }
    return results;
  } catch {
    return [];
  }
}

// --- Isolated Null-Sink Insert Manager for Feedback-Free Live FX ---
let tapModuleId = null;
let originalDefaultSink = "";
let routedSinkInputs = new Set();
let liveFxClients = 0;
let routeWatcherTimer = null;

function ensureTapSink() {
  if (tapModuleId) return true;
  try {
    originalDefaultSink = runCmd("pactl get-default-sink");
  } catch {
    originalDefaultSink = "@DEFAULT_SINK@";
  }

  // Check if tap sink already exists from a previous unclean exit
  try {
    const existing = runCmd("pactl list short sinks");
    if (existing.includes(TAP_SINK_NAME)) {
      tapModuleId = "existing";
      return true;
    }
  } catch {}

  try {
    const modId = runCmd(
      `pactl load-module module-null-sink sink_name=${TAP_SINK_NAME} sink_properties=device.description=CrateLab_Spotify_Tap`
    );
    tapModuleId = modId || "loaded";
    return true;
  } catch (err) {
    console.error("[CrateLab Hub] Failed to create null sink:", err.message);
    return false;
  }
}

function routeSpotifyToTap() {
  const inputs = findSpotifyMusicSinkInputs();
  for (const inp of inputs) {
    try {
      execSync(`pactl move-sink-input ${inp.id} ${TAP_SINK_NAME}`, { stdio: "ignore" });
      routedSinkInputs.add(inp.id);
    } catch {}
  }
  return inputs.length;
}

function restoreSpotifyFromTap() {
  if (routeWatcherTimer) {
    clearInterval(routeWatcherTimer);
    routeWatcherTimer = null;
  }

  const restoreSink = originalDefaultSink || "@DEFAULT_SINK@";
  // Move any currently active Spotify music streams back to speakers
  const currentInputs = findSpotifyMusicSinkInputs();
  const idsToRestore = new Set([...routedSinkInputs, ...currentInputs.map((i) => i.id)]);
  for (const id of idsToRestore) {
    try {
      execSync(`pactl move-sink-input ${id} ${restoreSink}`, { stdio: "ignore" });
    } catch {}
  }
  routedSinkInputs.clear();

  if (tapModuleId && tapModuleId !== "existing" && tapModuleId !== "loaded") {
    try {
      execSync(`pactl unload-module ${tapModuleId}`, { stdio: "ignore" });
    } catch {}
  } else if (tapModuleId) {
    // Find module ID for TAP_SINK_NAME and unload it cleanly
    try {
      const mods = runCmd("pactl list short modules");
      for (const line of mods.split("\n")) {
        if (line.includes(TAP_SINK_NAME)) {
          const mid = line.split("\t")[0];
          if (mid) execSync(`pactl unload-module ${mid}`, { stdio: "ignore" });
        }
      }
    } catch {}
  }
  tapModuleId = null;
}

function wrapPcmAsWav(pcmBuffer, sampleRate = SAMPLE_RATE, channels = CHANNELS) {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const dataSize = pcmBuffer.length;

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

const detected = detectCaptureBackend();
let activeProc = null;
let pcmChunks = [];

// --- Agent Control Hub state ---
// res -> surface ("spotify" | "web" | "unknown"). A command is routed to a
// single UI surface so two open windows (Spotify app + standalone /app tab)
// can't both execute it and race for the result.
const sseClients = new Map();
const uiStates = new Map();
let latestUiState = null;
let latestUiStateAt = 0;
const pendingCommands = new Map();

function pickCommandTargets(preferred) {
  if (preferred === "first") {
    const first = sseClients.keys().next();
    return first.done ? [] : [first.value];
  }
  const targets = [];
  for (const [res, surface] of sseClients) {
    if (preferred === "all" || surface === preferred || surface === "unknown") targets.push(res);
  }
  if (targets.length === 0) {
    for (const res of sseClients.keys()) targets.push(res);
  }
  return targets;
}

function sendCommand(cmdObj, preferred) {
  const payload = `data: ${JSON.stringify(cmdObj)}\n\n`;
  const targets = pickCommandTargets(preferred);
  for (const res of targets) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
  return targets.length;
}

function rejectPendingCommands(reason) {
  for (const [id, pending] of pendingCommands) {
    clearTimeout(pending.timer);
    pendingCommands.delete(id);
    pending.resolve({ ok: false, error: reason });
  }
}

function startRecording() {
  if (activeProc) {
    try { activeProc.kill("SIGTERM"); } catch {}
    activeProc = null;
  }
  pcmChunks = [];

  if (detected.backend === "parec") {
    const args = [
      "--format=s16le",
      `--rate=${SAMPLE_RATE}`,
      `--channels=${CHANNELS}`,
      "--latency-msec=20",
    ];
    // If Live FX tap sink is active, record directly from it; otherwise prefer Spotify's stream or default monitor
    if (tapModuleId) {
      args.push("-d", `${TAP_SINK_NAME}.monitor`);
    } else if (detected.source && detected.source !== "@DEFAULT_MONITOR@") {
      args.push("-d", detected.source);
    }
    activeProc = spawn("parec", args);
  } else if (detected.backend === "pw-record") {
    activeProc = spawn("pw-record", [
      "--format=s16",
      `--rate=${SAMPLE_RATE}`,
      `--channels=${CHANNELS}`,
      "--target=0",
      "-",
    ]);
  } else {
    throw new Error("Neither parec (pulseaudio-utils/pipewire-pulse) nor pw-record found.");
  }

  activeProc.stdout.on("data", (chunk) => pcmChunks.push(chunk));
  activeProc.stderr.on("data", () => {});
  activeProc.on("error", (err) => {
    console.error("[CrateLab Hub] Capture error:", err.message);
  });
}

function stopRecording() {
  return new Promise((resolve) => {
    if (!activeProc) {
      resolve(wrapPcmAsWav(Buffer.concat(pcmChunks)));
      return;
    }
    const proc = activeProc;
    activeProc = null;
    proc.once("close", () => {
      const pcm = Buffer.concat(pcmChunks);
      pcmChunks = [];
      resolve(wrapPcmAsWav(pcm));
    });
    proc.kill("SIGTERM");
  });
}

// --- Local-only request guard -------------------------------------------------
// The hub can drive the DAW, spawn stem separation and write files, so it stays
// loopback-only: reject DNS-rebinding Host headers and cross-site browser
// Origins instead of answering every page with `Access-Control-Allow-Origin: *`.
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function hostHeaderAllowed(req) {
  const raw = String(req.headers.host || "");
  if (!raw) return true; // non-browser clients / HTTP 1.0
  const hostname = raw.replace(/:\d+$/, "").toLowerCase();
  return LOOPBACK_HOSTS.has(hostname);
}

function isLoopbackHostname(hostname) {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

function originAllowed(origin) {
  if (!origin || origin === "null") return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === "spotify:" || parsed.protocol === "spicetify:") return true;
    if (isLoopbackHostname(parsed.hostname)) return true;
    // Spicetify Custom Apps run inside Spotify's CEF webview.
    return parsed.hostname === "xpui.app.spotify.com" || parsed.hostname.endsWith(".spotify.com");
  } catch {
    return false;
  }
}

// --- Rust offline audio engine sidecar (optional accelerator) -----------------
// CPU-heavy offline work (WAV analysis, waveform peaks) can be delegated to the
// `cratelab-engine` Rust binary. Live Web Audio DSP stays in Chromium. Every
// failure mode returns a structured JSON error with `fallback: "js"` so callers
// can fall back to the in-app JS analyzer and the hub never crashes.
const ENGINE_MAX_BODY_BYTES = clampIntEnv(
  process.env.CRATELAB_ENGINE_MAX_BYTES,
  96 * 1024 * 1024,
  1024,
  256 * 1024 * 1024
);
const ENGINE_TIMEOUT_MS = clampIntEnv(process.env.CRATELAB_ENGINE_TIMEOUT_MS, 30000, 100, 300000);
const ENGINE_MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const ENGINE_MAX_BUCKETS = 200000;

function clampIntEnv(raw, fallback, min, max) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function engineExeName() {
  return process.platform === "win32" ? "cratelab-engine.exe" : "cratelab-engine";
}

/**
 * Resolves the sidecar binary:
 *   - CRATELAB_ENGINE_BIN (explicit override; "none"/"off"/"0" disables the engine)
 *   - sibling `cratelab-engine` next to this hub (dist/cratelab/server/)
 *   - repo-local dist/cratelab/server/ and rust/cratelab-engine/target/release/
 * Returns null when no executable binary is installed.
 */
function resolveEngineBin() {
  const override = process.env.CRATELAB_ENGINE_BIN;
  const exe = engineExeName();
  let candidates;
  if (typeof override === "string" && override.length > 0) {
    if (["none", "off", "0", "false"].includes(override.toLowerCase())) return null;
    candidates = [override];
  } else {
    let serverDir;
    try {
      serverDir = path.dirname(fileURLToPath(import.meta.url));
    } catch {
      serverDir = path.dirname(new URL(import.meta.url).pathname);
    }
    const repoRoot = path.resolve(serverDir, "..", "..");
    candidates = [
      path.join(serverDir, exe),
      path.join(repoRoot, "dist", "cratelab", "server", exe),
      path.join(repoRoot, "rust", "cratelab-engine", "target", "release", exe),
    ];
  }
  for (const candidate of candidates) {
    try {
      const resolved = path.resolve(candidate);
      const stat = fs.statSync(resolved);
      if (!stat.isFile()) continue;
      fs.accessSync(resolved, fs.constants.X_OK);
      return resolved;
    } catch {}
  }
  return null;
}

function engineAllowedRoots() {
  const kitDir = path.join(os.homedir(), ".config", "spicetify", "CustomApps", "cratelab", "kits");
  const roots = [path.resolve(os.tmpdir()), path.resolve(kitDir)];
  const extra = process.env.CRATELAB_ENGINE_ALLOWED_DIRS || "";
  for (const dir of extra.split(path.delimiter).map((s) => s.trim()).filter(Boolean)) {
    roots.push(path.resolve(dir));
  }
  // Resolve symlinks on the roots as well so prefix checks compare real paths.
  return roots.map((root) => {
    try {
      return fs.realpathSync(root);
    } catch {
      return root;
    }
  });
}

/**
 * Validates a caller-supplied `path` against the allowed audio directories
 * (temp dir incl. CrateLab renders, installed kits, CRATELAB_ENGINE_ALLOWED_DIRS)
 * and requires a real `.wav` regular file after symlink resolution.
 */
function resolveEngineInputPath(rawPath) {
  if (typeof rawPath !== "string" || rawPath.length === 0 || rawPath.length > 4096) {
    return { error: "path must be a non-empty string (max 4096 chars)" };
  }
  if (rawPath.includes("\0")) return { error: "path contains a NUL byte" };
  let resolved;
  try {
    resolved = fs.realpathSync(path.resolve(rawPath));
  } catch {
    return { error: "path does not exist" };
  }
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    return { error: "path is not accessible" };
  }
  if (!stat.isFile()) return { error: "path is not a regular file" };
  if (stat.size === 0) return { error: "file is empty" };
  const ext = path.extname(resolved).toLowerCase();
  if (ext !== ".wav" && ext !== ".wave") return { error: "only .wav files are accepted" };
  const allowed = engineAllowedRoots().some(
    (root) => resolved === root || resolved.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
  );
  if (!allowed) return { error: "path is outside the allowed audio directories" };
  return { path: resolved };
}

function readBodyLimited(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const fail = (code, message) => {
      if (settled) return;
      settled = true;
      const err = new Error(message);
      err.code = code;
      reject(err);
    };
    req.on("data", (chunk) => {
      if (settled) return; // keep draining an oversized upload
      size += chunk.length;
      if (size > maxBytes) {
        fail("PAYLOAD_TOO_LARGE", `Request body exceeds the ${maxBytes}-byte limit`);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

/** Spawn the sidecar with a hard timeout and bounded output capture. */
function runEngineProcess(bin, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      resolve({ spawnError: err });
      return;
    }
    const outChunks = [];
    let outBytes = 0;
    let stderr = "";
    let killedFor = null;
    let done = false;
    let timer = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    timer = setTimeout(() => {
      killedFor = "timeout";
      try {
        child.kill("SIGKILL");
      } catch {}
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      if (done) return;
      outBytes += chunk.length;
      if (outBytes > ENGINE_MAX_OUTPUT_BYTES) {
        killedFor = "output_limit";
        try {
          child.kill("SIGKILL");
        } catch {}
        return;
      }
      outChunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 8192) stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => finish({ spawnError: err }));
    child.on("close", (code, signal) => {
      if (killedFor === "timeout") {
        finish({
          failure: "ENGINE_TIMEOUT",
          httpStatus: 504,
          error: `cratelab-engine timed out after ${timeoutMs} ms`,
        });
        return;
      }
      if (killedFor === "output_limit") {
        finish({
          failure: "ENGINE_OUTPUT_LIMIT",
          httpStatus: 500,
          error: `cratelab-engine output exceeded ${ENGINE_MAX_OUTPUT_BYTES} bytes`,
        });
        return;
      }
      finish({
        code,
        signal,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: stderr.trim(),
      });
    });
  });
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, { "Content-Type": "application/json", ...extraHeaders });
  res.end(JSON.stringify(payload));
}

function engineError(res, status, code, error, extra = {}) {
  sendJson(res, status, { ok: false, code, error, fallback: "js", ...extra });
}

async function handleEngineRequest(req, res, url) {
  const isAnalyze = url.pathname === "/engine/analyze";
  const isPeaks = url.pathname === "/engine/peaks";

  if (req.method !== "POST") {
    sendJson(res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", error: "Use POST with a JSON body." }, { Allow: "POST" });
    return;
  }

  let body;
  try {
    body = await readBodyLimited(req, ENGINE_MAX_BODY_BYTES);
  } catch (err) {
    if (err && err.code === "PAYLOAD_TOO_LARGE") {
      engineError(res, 413, "PAYLOAD_TOO_LARGE", err.message, { maxBytes: ENGINE_MAX_BODY_BYTES });
      // Drain anything still in flight, then close this connection.
      req.resume();
      res.once("finish", () => {
        try {
          req.socket.end();
        } catch {}
      });
    } else {
      engineError(res, 400, "INVALID_BODY", `Could not read request body: ${err?.message || err}`);
    }
    return;
  }

  let payload;
  try {
    payload = body.length ? JSON.parse(body.toString("utf8")) : {};
  } catch {
    engineError(res, 400, "INVALID_JSON", "Request body must be valid JSON.");
    return;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    engineError(res, 400, "INVALID_JSON", "Request body must be a JSON object.");
    return;
  }

  // Availability is checked before input handling so clients can reliably use
  // the 503 ENGINE_UNAVAILABLE response to switch to the JS fallback path.
  const bin = resolveEngineBin();
  if (!bin) {
    sendJson(res, 503, {
      ok: false,
      code: "ENGINE_UNAVAILABLE",
      fallback: "js",
      error: "cratelab-engine binary is not installed. Run 'npm run build:rust' or set CRATELAB_ENGINE_BIN.",
    });
    return;
  }

  let tempDir = null;
  try {
    let inputPath = null;
    let buckets = null;

    if (typeof payload.wavBase64 === "string" && payload.wavBase64.length > 0) {
      const b64 = payload.wavBase64.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
      if (b64.length === 0 || b64.length > Math.ceil(ENGINE_MAX_BODY_BYTES / 3) * 4 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 === 1) {
        engineError(res, 400, "INVALID_BASE64", "wavBase64 must be valid base64 audio data.");
        return;
      }
      const wavBuf = Buffer.from(b64, "base64");
      if (wavBuf.length < 12) {
        engineError(res, 400, "INVALID_AUDIO", "Decoded WAV payload is too small.");
        return;
      }
      const riff = wavBuf.toString("latin1", 0, 4);
      const wave = wavBuf.toString("latin1", 8, 12);
      if (!((riff === "RIFF" || riff === "RF64") && wave === "WAVE")) {
        engineError(res, 400, "INVALID_AUDIO", "Decoded payload is not a RIFF/RF64 WAVE file.");
        return;
      }
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-engine-"));
      inputPath = path.join(tempDir, "input.wav");
      fs.writeFileSync(inputPath, wavBuf);
    } else if (payload.path !== undefined) {
      const resolved = resolveEngineInputPath(payload.path);
      if (resolved.error) {
        engineError(res, 400, "INVALID_PATH", resolved.error);
        return;
      }
      inputPath = resolved.path;
    } else {
      engineError(res, 400, "INVALID_INPUT", "Provide either 'wavBase64' (WAV bytes) or 'path' (a .wav file in an allowed directory).");
      return;
    }

    let args;
    if (isPeaks) {
      if (!Number.isInteger(payload.buckets) || payload.buckets < 1 || payload.buckets > ENGINE_MAX_BUCKETS) {
        engineError(res, 400, "INVALID_BUCKETS", `buckets must be an integer between 1 and ${ENGINE_MAX_BUCKETS}.`);
        return;
      }
      buckets = payload.buckets;
      args = ["peaks", inputPath, "--buckets", String(buckets), "--json"];
    } else {
      args = ["analyze", inputPath, "--json"];
    }

    const startedAt = Date.now();
    const result = await runEngineProcess(bin, args, ENGINE_TIMEOUT_MS);
    const elapsedMs = Date.now() - startedAt;

    if (result.spawnError) {
      if (result.spawnError.code === "ENOENT" || result.spawnError.code === "EACCES") {
        sendJson(res, 503, {
          ok: false,
          code: "ENGINE_UNAVAILABLE",
          fallback: "js",
          error: `cratelab-engine could not be launched: ${result.spawnError.message}`,
        });
      } else {
        engineError(res, 500, "ENGINE_SPAWN_FAILED", `Failed to launch cratelab-engine: ${result.spawnError.message}`);
      }
      return;
    }
    if (result.failure) {
      engineError(res, result.httpStatus || 500, result.failure, result.error);
      return;
    }
    if (result.code !== 0) {
      const stderr = result.stderr || "";
      const match = stderr.match(/^error \[([A-Z0-9_]+)\]:\s*(.*)$/m);
      const engineCode = match ? match[1] : "ENGINE_FAILED";
      const message = match ? match[2] : stderr || `cratelab-engine exited with code ${result.code}`;
      const status = ["INVALID_WAV", "UNSUPPORTED_WAV", "INVALID_ARGS"].includes(engineCode)
        ? 422
        : engineCode === "IO_ERROR"
          ? 422
          : 500;
      engineError(res, status, "ENGINE_FAILED", message.slice(0, 2000), { engineCode });
      return;
    }

    let output;
    try {
      output = JSON.parse(result.stdout);
    } catch {
      engineError(res, 500, "ENGINE_BAD_OUTPUT", "cratelab-engine returned output that was not valid JSON.");
      return;
    }
    if (!output || typeof output !== "object" || Array.isArray(output)) {
      engineError(res, 500, "ENGINE_BAD_OUTPUT", "cratelab-engine returned an unexpected JSON shape.");
      return;
    }

    sendJson(res, 200, {
      ...output,
      ok: true,
      engine: "rust",
      engineVersion: typeof output.engineVersion === "string" ? output.engineVersion : "unknown",
      elapsedMs,
      ...(isPeaks ? { bucketCount: buckets, buckets: output.buckets } : {}),
    });
  } catch (err) {
    engineError(res, 500, "ENGINE_INTERNAL", `Engine request failed: ${err?.message || err}`);
  } finally {
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {}
    }
  }
}

const server = http.createServer(async (req, res) => {
  const requestOrigin = req.headers.origin;
  if (!hostHeaderAllowed(req)) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "CrateLab Hub only accepts loopback requests." }));
    return;
  }
  if (!originAllowed(requestOrigin)) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "Origin not allowed for the local CrateLab Hub." }));
    return;
  }
  if (requestOrigin && requestOrigin !== "null") {
    res.setHeader("Access-Control-Allow-Origin", requestOrigin);
    res.setHeader("Vary", "Origin");
  } else if (requestOrigin === "null") {
    // file:// dev preview
    res.setHeader("Access-Control-Allow-Origin", "null");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);

  // Standalone / Popout Window UI (http://127.0.0.1:47891/app)
  if (req.method === "GET" && (url.pathname === "/app" || url.pathname === "/app/" || url.pathname === "/app/dev-bundle.js")) {
    const appDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "app");
    const fileName = url.pathname.endsWith(".js") ? "dev-bundle.js" : "index.html";
    const filePath = path.join(appDir, fileName);
    if (!fs.existsSync(filePath)) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Standalone app not built yet.");
      return;
    }
    res.writeHead(200, {
      "Content-Type": fileName.endsWith(".js") ? "application/javascript; charset=utf-8" : "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
    });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  if (url.pathname === "/health" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ok: true,
        audioCaptureAvailable: detected.backend !== "none",
        backend: detected.backend,
        source: detected.source,
        recording: Boolean(activeProc),
        liveFxActive: liveFxClients > 0,
        isolatedTapActive: Boolean(tapModuleId),
        uiConnected: sseClients.size > 0,
        uiClientCount: sseClients.size,
        uiSurfaces: Array.from(new Set(sseClients.values())),
        rustEngine: Boolean(resolveEngineBin()),
      })
    );
    return;
  }

  // --- Rust offline audio engine (optional sidecar accelerator) ---
  if (url.pathname === "/engine/status" && req.method === "GET") {
    const bin = resolveEngineBin();
    let version = null;
    if (bin) {
      const probe = await runEngineProcess(bin, ["--version"], 2000);
      if (!probe.spawnError && !probe.failure && probe.code === 0) {
        const m = String(probe.stdout || "").trim().match(/^cratelab-engine\s+(\S+)$/);
        if (m) version = m[1];
      }
    }
    sendJson(res, 200, {
      ok: true,
      available: Boolean(bin),
      engine: bin ? "rust" : "js",
      fallback: bin ? null : "js",
      version,
      limits: {
        maxBodyBytes: ENGINE_MAX_BODY_BYTES,
        timeoutMs: ENGINE_TIMEOUT_MS,
        maxBuckets: ENGINE_MAX_BUCKETS,
      },
    });
    return;
  }

  if (url.pathname === "/engine/analyze" || url.pathname === "/engine/peaks") {
    await handleEngineRequest(req, res, url);
    return;
  }

  if (url.pathname === "/start" && req.method === "POST") {
    try {
      startRecording();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "recording" }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  if (url.pathname === "/stop" && req.method === "POST") {
    const wav = await stopRecording();
    res.writeHead(200, {
      "Content-Type": "audio/wav",
      "Content-Length": wav.length,
    });
    res.end(wav);
    return;
  }

  // Feedback-free Real-Time Live FX PCM Stream:
  // Isolates Spotify's music stream into a silent null-sink (`cratelab_spotify_tap`)
  // and monitors ONLY that null-sink, while CrateLab plays processed audio to your real speakers.
  if (url.pathname === "/stream/live" && req.method === "GET") {
    if (detected.backend !== "parec") {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Feedback-free Live FX requires pactl + parec (PipeWire-Pulse / PulseAudio)." }));
      return;
    }

    const tapReady = ensureTapSink();
    if (!tapReady) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Failed to initialize isolated null-sink for Spotify." }));
      return;
    }

    liveFxClients++;
    routeSpotifyToTap();
    if (!routeWatcherTimer) {
      // Keep Spotify routed to the isolated tap even across track changes/pauses
      routeWatcherTimer = setInterval(() => {
        if (liveFxClients > 0) routeSpotifyToTap();
      }, 1500);
    }

    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "X-Sample-Rate": String(SAMPLE_RATE),
      "X-Channels": String(CHANNELS),
      "X-Isolated-Tap": "true",
      "Cache-Control": "no-cache",
    });

    const liveProc = spawn("parec", [
      "--format=s16le",
      `--rate=${SAMPLE_RATE}`,
      `--channels=${CHANNELS}`,
      "--latency-msec=12",
      "-d",
      `${TAP_SINK_NAME}.monitor`,
    ]);

    liveProc.stdout.on("data", (chunk) => {
      try {
        res.write(chunk);
      } catch {
        try { liveProc.kill("SIGTERM"); } catch {}
      }
    });
    liveProc.stderr.on("data", () => {});

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try { liveProc.kill("SIGTERM"); } catch {}
      liveFxClients = Math.max(0, liveFxClients - 1);
      if (liveFxClients === 0) {
        restoreSpotifyFromTap();
      }
    };

    req.on("close", cleanup);
    res.on("close", cleanup);
    return;
  }

  // --- Agent Hub Endpoints ---

  if (url.pathname === "/agent/events" && req.method === "GET") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const surfaceParam = String(url.searchParams.get("surface") || "").toLowerCase();
    const surface = surfaceParam === "spotify" || surfaceParam === "web" ? surfaceParam : "unknown";
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, surface })}\n\n`);
    sseClients.set(res, surface);

    const keepAlive = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 15000);

    const unregister = () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
      // Don't leave a caller waiting the full timeout when the only UI closed.
      if (sseClients.size === 0 && pendingCommands.size > 0) {
        rejectPendingCommands(
          "The CrateLab UI disconnected before answering. Reopen CrateLab inside Spotify Desktop."
        );
      }
    };
    req.on("close", unregister);
    res.on("close", unregister);
    return;
  }

  if (url.pathname === "/agent/state" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const surfaceParam = String(url.searchParams.get("surface") || "").toLowerCase();
      const surface = surfaceParam === "spotify" || surfaceParam === "web" ? surfaceParam : "unknown";
      uiStates.set(surface, { state: body, at: Date.now() });
      // Spotify Desktop is the authoritative studio; a standalone /app tab must
      // not overwrite its snapshot (that made `get_studio_state` report an empty
      // studio while the Spotify window had audio loaded).
      const authoritative = uiStates.get("spotify") || uiStates.get("unknown") || uiStates.get("web");
      latestUiState = authoritative?.state ?? body;
      latestUiStateAt = authoritative?.at ?? Date.now();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  if (url.pathname === "/agent/state" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        uiConnected: sseClients.size > 0,
        updatedAt: latestUiStateAt,
        state: latestUiState,
      })
    );
    return;
  }

  // Save rendered WAV audio to disk for AI listening / delivery
  if (url.pathname === "/agent/save-wav" && req.method === "POST") {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const buf = Buffer.concat(chunks);
      const outDir = path.join(os.tmpdir(), "cratelab-renders");
      fs.mkdirSync(outDir, { recursive: true });
      const rawName = url.searchParams.get("filename") || `cratelab_${Date.now()}.wav`;
      const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const outPath = path.join(outDir, safeName);
      fs.writeFileSync(outPath, buf);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, path: outPath, bytes: buf.length }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: String(err) }));
    }
    return;
  }

  // --- Pro Drum Kits Static Server (~/.config/spicetify/CustomApps/cratelab/kits) ---
  const KITS_DIR = path.join(os.homedir(), ".config", "spicetify", "CustomApps", "cratelab", "kits");

  if (url.pathname === "/kits" && req.method === "GET") {
    try {
      fs.mkdirSync(KITS_DIR, { recursive: true });
      const kits = fs
        .readdirSync(KITS_DIR, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => ({
          id: d.name,
          files: fs.readdirSync(path.join(KITS_DIR, d.name)).filter((f) => /\.(wav|mp3|flac|ogg)$/i.test(f)),
        }));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, kits }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: String(err) }));
    }
    return;
  }

  if (url.pathname.startsWith("/kits/") && req.method === "GET") {
    const parts = url.pathname.slice("/kits/".length).split("/").filter(Boolean);
    if (parts.length === 2) {
      const safeKit = parts[0].replace(/[^a-zA-Z0-9._-]/g, "");
      const safeFile = parts[1].replace(/[^a-zA-Z0-9._-]/g, "");
      const filePath = path.join(KITS_DIR, safeKit, safeFile);
      if (fs.existsSync(filePath)) {
        const data = fs.readFileSync(filePath);
        res.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": data.length });
        res.end(data);
        return;
      }
    }
    res.writeHead(404);
    res.end("Kit sample not found");
    return;
  }

  // --- Frontier AI Vocal Isolation (BS-RoFormer 12.97 dB SDR via audio-separator GPU) ---
  if (url.pathname === "/ai/separate" && req.method === "POST") {
    const mode = url.searchParams.get("mode") || "vocals"; // "vocals" | "instrumental"
    const sepBin = path.join(
      os.homedir(),
      ".config",
      "spicetify",
      "CustomApps",
      "cratelab",
      "ai-venv",
      "bin",
      "audio-separator"
    );

    if (!fs.existsSync(sepBin)) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "AI Vocal Separator is still installing or not found." }));
      return;
    }

    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const wavBuf = Buffer.concat(chunks);
      const workDir = path.join(os.tmpdir(), `cratelab-sep-${Date.now()}`);
      fs.mkdirSync(workDir, { recursive: true });
      const inPath = path.join(workDir, "input.wav");
      fs.writeFileSync(inPath, wavBuf);

      const singleStem = mode === "instrumental" ? "Instrumental" : "Vocals";
      const modelFile = "Kim_Vocal_2.onnx";
      const sharedModels = "/mnt/shared/Production/Project0/.ai-models";
      const modelCache = fs.existsSync("/mnt/shared/Production/Project0")
        ? sharedModels
        : path.join(os.homedir(), ".cache", "audio-separator-models");
      fs.mkdirSync(modelCache, { recursive: true });

      await new Promise((resolve, reject) => {
        const proc = spawn(sepBin, [
          inPath,
          "--model_filename",
          modelFile,
          "--model_file_dir",
          modelCache,
          "--output_dir",
          workDir,
          "--output_format",
          "WAV",
          "--single_stem",
          singleStem,
        ]);
        let stderr = "";
        proc.stderr.on("data", (d) => (stderr += d.toString()));
        proc.on("close", (code) => {
          if (code === 0) resolve();
          else reject(new Error(`audio-separator exited ${code}: ${stderr.slice(-400)}`));
        });
        proc.on("error", reject);
      });

      const outFiles = fs
        .readdirSync(workDir)
        .filter((f) => f !== "input.wav" && f.toLowerCase().endsWith(".wav"));
      if (outFiles.length === 0) {
        throw new Error("No separated stem output file was produced.");
      }

      const stemData = fs.readFileSync(path.join(workDir, outFiles[0]));
      try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}

      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Content-Length": stemData.length,
        "X-Stem-Mode": mode,
      });
      res.end(stemData);
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: String(err) }));
    }
    return;
  }

  if (url.pathname.startsWith("/agent/result/") && req.method === "POST") {
    const id = url.pathname.slice("/agent/result/".length);
    const pending = pendingCommands.get(id);
    try {
      const body = await readJsonBody(req);
      if (pending) {
        clearTimeout(pending.timer);
        pendingCommands.delete(id);
        pending.resolve(body);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  if (url.pathname === "/agent/command" && req.method === "POST") {
    if (sseClients.size === 0) {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: false,
          error:
            "No CrateLab UI is currently connected. Open CrateLab inside Spotify Desktop (or open index.html in a browser) while the bridge is running.",
        })
      );
      return;
    }

    try {
      const body = await readJsonBody(req);
      const id = crypto.randomUUID();
      const timeoutMs = Math.min(120000, Number(body.timeoutMs || 15000));

      const surfaces = new Set(sseClients.values());
      const requestedTarget =
        body.target === "spotify" || body.target === "web" || body.target === "all"
          ? body.target
          : null;
      const preferredTarget = requestedTarget || (surfaces.has("spotify") ? "spotify" : "first");

      const resultPromise = new Promise((resolve) => {
        const timer = setTimeout(() => {
          pendingCommands.delete(id);
          resolve({ ok: false, error: `Command '${body.action}' timed out after ${timeoutMs}ms.` });
        }, timeoutMs);
        pendingCommands.set(id, { resolve, timer });
      });

      const sent = sendCommand({ id, action: body.action, args: body.args || {} }, preferredTarget);
      if (sent === 0) {
        pendingCommands.delete(id);
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "No CrateLab UI accepted the command." }));
        return;
      }
      const result = await resultPromise;

      res.writeHead(result.ok === false ? 500 : 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: String(err) }));
    }
    return;
  }

  res.writeHead(404);
  res.end("Not Found");
});

// Always restore Spotify audio back to speakers if the bridge is stopped
function handleShutdown() {
  restoreSpotifyFromTap();
  process.exit(0);
}
process.on("SIGINT", handleShutdown);
process.on("SIGTERM", handleShutdown);

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[CrateLab Hub] Listening on http://127.0.0.1:${PORT}`);
  console.log(`[CrateLab Hub] Audio Capture: ${detected.backend} (${detected.source || "none"})`);
  console.log(`[CrateLab Hub] Live FX: Isolated null-sink insert routing enabled (zero feedback)`);
});
