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
import crypto from "node:crypto";
import { createSessionStore } from "./session-store.mjs";
import { createRenderCacheStore } from "./render-cache-store.mjs";

const PORT = Number(process.env.CRATELAB_PORT || 47891);
const sessionStore = createSessionStore();
const renderCacheStore = createRenderCacheStore({ getDir: () => sessionStore.dir });
const ALLOW_ANY_LOCAL_ORIGIN = process.env.CRATELAB_ALLOW_LOCAL_ORIGINS === "1";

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

function readBodyWithLimit(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        reject(new Error(`Request body exceeds limit (${maxBytes} bytes).`));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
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

/**
 * Session mutations are only accepted from the Spotify custom app, the hub's
 * own standalone /app page, or non-browser local tools. Other loopback origins
 * (e.g. headless test servers) cannot touch the production session folder.
 */
function sessionMutationOriginAllowed(origin) {
  if (!origin || origin === "null") return true;
  if (ALLOW_ANY_LOCAL_ORIGIN) return originAllowed(origin);
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === "spotify:" || parsed.protocol === "spicetify:") return true;
    if (parsed.hostname === "xpui.app.spotify.com" || parsed.hostname.endsWith(".spotify.com")) return true;
    if (isLoopbackHostname(parsed.hostname)) {
      const originPort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
      return originPort === String(PORT);
    }
    return false;
  } catch {
    return false;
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
    res.setHeader("Vary", "Origin, Access-Control-Request-Private-Network");
  } else if (requestOrigin === "null") {
    // file:// dev preview
    res.setHeader("Access-Control-Allow-Origin", "null");
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Cratelab-Cache-Meta");
  // Chromium releases that still enforce the Private Network Access preflight
  // require this grant for a public HTTPS page (Spotify) to reach loopback.
  // Local Network Access uses the loopback-network permission on top of CORS.
  if (req.headers["access-control-request-private-network"] === "true") {
    res.setHeader("Access-Control-Allow-Private-Network", "true");
  } else if (requestOrigin) {
    res.setHeader("Access-Control-Allow-Private-Network", "true");
  }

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
        sessionStorage: {
          backend: "filesystem",
          dir: sessionStore.dir,
        },
      })
    );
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

  // --- Persistent Filesystem Session Storage (outside Spotify profile) ---
  // Audio is content-addressed by sha256 in <dir>/blobs, session manifests live
  // in <dir>/sessions. IndexedDB is no longer the source of truth.
  const isSessionStorageRoute =
    url.pathname === "/sessions" ||
    url.pathname.startsWith("/sessions/") ||
    url.pathname.startsWith("/blobs/") ||
    url.pathname === "/render-cache" ||
    url.pathname.startsWith("/render-cache/");
  if (isSessionStorageRoute && req.method !== "GET" && !sessionMutationOriginAllowed(requestOrigin)) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ok: false,
        error: "Session storage can only be modified by CrateLab inside Spotify or the hub's own /app page.",
      })
    );
    return;
  }

  if (url.pathname === "/sessions/info" && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ...sessionStore.getInfo(), renderCache: renderCacheStore.getInfo() }));
    return;
  }

  if (url.pathname === "/sessions/config" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      const result = sessionStore.setDir(body.dir, { copyExisting: body.copyExisting !== false });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
    }
    return;
  }

  if (url.pathname === "/sessions/normalize-versions" && req.method === "POST") {
    try {
      const changed = sessionStore.normalizeVersionMetadata();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, changed }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
    }
    return;
  }

  if (url.pathname === "/sessions" && req.method === "GET") {
    try {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ok: true, ...sessionStore.getInfo(), sessions: sessionStore.listSessions(), renderCache: renderCacheStore.getInfo() }));
    } catch (err) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
    }
    return;
  }

  if (url.pathname.startsWith("/sessions/")) {
    let sessionId = "";
    try {
      sessionId = decodeURIComponent(url.pathname.slice("/sessions/".length));
    } catch {}
    if (!sessionId || sessionId.includes("/")) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Invalid session id." }));
      return;
    }

    if (req.method === "GET") {
      try {
        const manifest = sessionStore.getSessionManifest(sessionId);
        if (!manifest) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Session not found." }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify(manifest));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
      }
      return;
    }

    if (req.method === "PUT") {
      try {
        const raw = await readBodyWithLimit(req, 64 * 1024 * 1024);
        const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
        const result = sessionStore.putSession(sessionId, body);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
      } catch (err) {
        if (err?.code === "MISSING_BLOBS") {
          res.writeHead(409, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, code: err.code, error: err.message, missing: err.missing || [] }));
        } else {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
        }
      }
      return;
    }

    if (req.method === "DELETE") {
      try {
        const result = sessionStore.deleteSession(sessionId);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
      }
      return;
    }
  }

  if (url.pathname === "/render-cache" || url.pathname.startsWith("/render-cache/")) {
    if (url.pathname === "/render-cache" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ ...renderCacheStore.getInfo(), entries: renderCacheStore.listEntries() }));
      return;
    }
    if (url.pathname === "/render-cache" && req.method === "DELETE") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(renderCacheStore.clear()));
      return;
    }
    if (url.pathname === "/render-cache/prune" && req.method === "POST") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(renderCacheStore.prune()));
      return;
    }
    const rest = url.pathname.slice("/render-cache/".length);
    const isAudio = rest.endsWith("/audio");
    const rawId = isAudio ? rest.slice(0, -"/audio".length) : rest;
    let id = "";
    try {
      id = decodeURIComponent(rawId);
    } catch {}
    if (!id || id.includes("/")) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Invalid render-cache entry id." }));
      return;
    }
    if (req.method === "GET" && isAudio) {
      try {
        const found = renderCacheStore.getAudio(id);
        if (!found) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Render-cache entry not found." }));
          return;
        }
        res.writeHead(200, {
          "Content-Type": "audio/wav",
          "Content-Length": found.audio.length,
          "Cache-Control": "no-store",
        });
        res.end(found.audio);
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
      }
      return;
    }
    if (req.method === "GET") {
      try {
        const entry = renderCacheStore.getEntry(id);
        if (!entry) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Render-cache entry not found." }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ ok: true, entry }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
      }
      return;
    }
    if (req.method === "PUT") {
      try {
        const rawMeta = req.headers["x-cratelab-cache-meta"];
        if (!rawMeta || typeof rawMeta !== "string") {
          throw new Error("Missing X-Cratelab-Cache-Meta header.");
        }
        let meta;
        try {
          meta = JSON.parse(decodeURIComponent(rawMeta));
        } catch {
          throw new Error("Invalid X-Cratelab-Cache-Meta header.");
        }
        const wav = await readBodyWithLimit(req, 512 * 1024 * 1024);
        const result = renderCacheStore.putEntry(id, meta, wav);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
      }
      return;
    }
    if (req.method === "DELETE") {
      try {
        const result = renderCacheStore.deleteEntry(id);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
      }
      return;
    }
  }

  if (url.pathname.startsWith("/blobs/")) {
    const sha = url.pathname.slice("/blobs/".length).toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha)) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "Blob id must be a sha256 hex digest." }));
      return;
    }

    if (req.method === "PUT") {
      try {
        const buf = await readBodyWithLimit(req, 512 * 1024 * 1024);
        const result = sessionStore.putBlob(sha, buf);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
      }
      return;
    }

    if (req.method === "GET") {
      const buf = sessionStore.getBlob(sha);
      if (!buf) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Blob not found." }));
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": buf.length,
        "Cache-Control": "private, max-age=31536000, immutable",
      });
      res.end(buf);
      return;
    }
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
  console.log(`[CrateLab Hub] Persistent sessions: ${sessionStore.dir}`);
});
