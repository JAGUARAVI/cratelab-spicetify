#!/usr/bin/env node
/**
 * Headless-browser verification of the real multi-sample engine.
 *
 * Serves the built standalone bundle, opens `index.html?selftest=1` in headless
 * Chrome (which runs the actual OfflineAudioContext bounce) and reads the JSON
 * report the page writes into `#cratelab-selftest` over the DevTools protocol.
 *
 * Requires Chrome/Chromium. `npm test` remains the dependency-free Node
 * harness; run this with `npm run test:browser`.
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bundle = path.join(root, "dist", "dev", "dev-bundle.js");
if (!fs.existsSync(bundle)) {
  console.error("Build first: npm run build (missing dist/dev/dev-bundle.js)");
  process.exit(1);
}

const chromeCandidates = [
  process.env.CHROME_PATH,
  "/usr/bin/google-chrome-stable",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);
const chrome = chromeCandidates.find((p) => fs.existsSync(p));
if (!chrome) {
  console.error("Chrome/Chromium not found. Set CHROME_PATH to run the browser test.");
  process.exit(1);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  const resolved = path.resolve(root, `.${urlPath === "/" ? "/index.html" : urlPath}`);
  if (!resolved.startsWith(root) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404);
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": MIME[path.extname(resolved)] || "application/octet-stream" });
  fs.createReadStream(resolved).pipe(res);
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const mode = process.argv[2] || "engine";
const url = `http://127.0.0.1:${port}/index.html?selftest=${encodeURIComponent(mode)}`;
console.log(`Opening ${url}`);

// Keep Chrome's profile on the tmpfs (never the root filesystem) and delete it
// afterwards: repeated headless runs otherwise leave hundreds of MB behind.
const profileDir = path.join("/tmp/opencode", `cratelab-chrome-selftest-${process.pid}`);
fs.mkdirSync(profileDir, { recursive: true });

const proc = spawn(
  chrome,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--mute-audio",
    "--autoplay-policy=no-user-gesture-required",
    `--user-data-dir=${profileDir}`,
    `--disk-cache-dir=${profileDir}/cache`,
    "--remote-debugging-port=0",
    url,
  ],
  { stdio: ["ignore", "ignore", "pipe"] }
);

const cleanup = async () => {
  try {
    proc.kill("SIGKILL");
  } catch {}
  server.close();
  // Wait for Chrome to actually exit before deleting its profile; a killed
  // process can otherwise recreate the directory after the rm.
  await Promise.race([
    new Promise((resolve) => proc.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 1000)),
  ]);
  try {
    fs.rmSync(profileDir, { recursive: true, force: true });
  } catch {}
};

const wsLine = await new Promise((resolve, reject) => {
  let stderr = "";
  const timer = setTimeout(() => reject(new Error("Chrome did not expose DevTools in time")), 25000);
  proc.stderr.on("data", (d) => {
    stderr += d.toString();
    const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
    if (m) {
      clearTimeout(timer);
      resolve(m[1]);
    }
  });
  proc.on("exit", (code) => {
    clearTimeout(timer);
    reject(new Error(`Chrome exited early (${code}): ${stderr.slice(-400)}`));
  });
});

const debugPort = Number(new URL(wsLine).port);
let target = null;
for (let i = 0; i < 60 && !target; i++) {
  try {
    const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
    const list = await res.json();
    target = list.find((t) => t.type === "page" && t.url.includes("selftest=")) || list.find((t) => t.type === "page");
  } catch {}
  if (!target) await new Promise((r) => setTimeout(r, 250));
}
if (!target) {
  await cleanup();
  console.error("No page target found in Chrome");
  process.exit(1);
}

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.onopen = resolve;
  ws.onerror = () => reject(new Error("Could not connect to DevTools target"));
});

let msgId = 0;
const pending = new Map();
ws.onmessage = (event) => {
  let msg;
  try {
    msg = JSON.parse(event.data);
  } catch {
    return;
  }
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  }
};
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

await send("Runtime.enable");

const expression = `(() => {
  if (window.__cratelabSelfTestReport) return JSON.stringify(window.__cratelabSelfTestReport);
  const el = document.getElementById("cratelab-selftest");
  return el ? el.textContent : "";
})()`;

let report = null;
let last = "";
const deadline = Date.now() + 75000;
while (Date.now() < deadline) {
  const res = await send("Runtime.evaluate", { expression, returnByValue: true });
  const value = res?.result?.value;
  if (typeof value === "string" && value && value !== "running" && value !== last) {
    last = value;
    try {
      report = JSON.parse(value);
      break;
    } catch {
      // still running or partial DOM; keep polling
    }
  }
  await new Promise((r) => setTimeout(r, 300));
}

if (!report) {
  let body = "";
  try {
    const res = await send("Runtime.evaluate", {
      expression: "document.body ? document.body.innerText.slice(0, 1500) : ''",
      returnByValue: true,
    });
    body = res?.result?.value || "";
  } catch {}
  await cleanup();
  console.error("Timed out waiting for the self-test report.");
  if (body) console.error(body);
  process.exit(1);
}

cleanup();

function printSection(label, section) {
  console.log(`\n${label}`);
  console.log(`  frequencies: ${section.frequencies?.a} Hz / ${section.frequencies?.b} Hz`);
  for (const check of section.checks || []) {
    console.log(`  ${check.ok ? "✓" : "✗"} ${check.name} — ${check.detail}`);
  }
  if (section.bounceSeconds !== undefined) console.log(`  bounce time: ${section.bounceSeconds}s`);
  if (section.recordingSeconds !== undefined) console.log(`  live recording: ${section.recordingSeconds}s`);
  if (section.cache) console.log(`  cache: ${JSON.stringify(section.cache)}`);
  console.log(`  ${section.ok ? "PASS" : "FAIL"} — ${section.message}`);
}

if (report.offline || report.live) {
  console.log("\nMulti-sample engine browser verification");
  if (report.offline) printSection("Offline bounce (real engine)", report.offline);
  if (report.live) printSection("Live transport (MediaRecorder capture)", report.live);
} else {
  printSection("Multi-sample engine browser verification", report);
}

if (!report.ok) {
  console.error(`\nFAIL — ${report.message || report.error || "unknown error"}`);
  process.exit(1);
}
console.log(`\nPASS — ${report.message || "all checks passed"}`);
