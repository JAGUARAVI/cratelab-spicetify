#!/usr/bin/env node
/**
 * Runs the creative-FX live/offline parity harness in headless Chrome.
 *
 * Web Audio's AudioWorklet is available in both OfflineAudioContext and a
 * realtime AudioContext, but the two paths have different scheduling and block
 * delivery. This test renders the same bitcrusher/granular/spectral graphs in
 * both, captures the realtime output with a worklet, and compares the streams.
 */
import esbuild from "esbuild";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-creative-test-"));
const bundlePath = path.join(tmp, "harness.js");
const htmlPath = path.join(tmp, "index.html");
const profilePath = path.join("/tmp/opencode", `cratelab-creative-chrome-${process.pid}`);
fs.mkdirSync(profilePath, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "tests", "creative-live-harness.ts")],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome114"],
  outfile: bundlePath,
  logLevel: "warning",
  loader: { ".wav": "dataurl", ".css": "text" },
});

fs.writeFileSync(
  htmlPath,
  `<!doctype html><html><head><meta charset="utf-8"><title>CrateLab creative parity</title></head>
<body><script type="module" src="/harness.js"></script></body></html>`
);

const candidates = [
  process.env.CHROME_PATH,
  "/usr/bin/google-chrome-stable",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);
const chrome = candidates.find((candidate) => {
  try {
    execFileSync(candidate, ["--version"], { stdio: "ignore", timeout: 10000 });
    return true;
  } catch {
    return fs.existsSync(candidate);
  }
});

if (!chrome) {
  console.error("[creative-test] Chrome/Chromium not found (set CHROME_PATH).");
  process.exit(1);
}

let resolveResult;
let settled = false;
const resultPromise = new Promise((resolve) => {
  resolveResult = resolve;
});

const server = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/result") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
      if (!settled) {
        settled = true;
        resolveResult(body);
      }
    });
    return;
  }
  if (req.url === "/harness.js") {
    res.setHeader("Content-Type", "text/javascript");
    res.end(fs.readFileSync(bundlePath));
    return;
  }
  res.setHeader("Content-Type", "text/html");
  res.end(fs.readFileSync(htmlPath));
});

const port = await new Promise((resolve) => {
  server.listen(0, "127.0.0.1", () => resolve(server.address().port));
});
const url = `http://127.0.0.1:${port}/`;

console.log(`[creative-test] ${chrome} → ${url}`);
const proc = spawn(
  chrome,
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--autoplay-policy=no-user-gesture-required",
    `--user-data-dir=${profilePath}`,
    url,
  ],
  { stdio: "ignore" }
);
proc.on("error", (err) => {
  if (!settled) {
    settled = true;
    resolveResult(
      JSON.stringify({
        ok: false,
        results: [{ name: "harness", ok: false, detail: `Chrome failed: ${err}` }],
      })
    );
  }
});

const timeout = setTimeout(() => {
  if (!settled) {
    settled = true;
    resolveResult(
      JSON.stringify({
        ok: false,
        results: [{ name: "harness", ok: false, detail: "Timed out waiting for parity results" }],
      })
    );
  }
}, 120000);

const raw = await resultPromise;
clearTimeout(timeout);
try {
  proc.kill("SIGKILL");
} catch {}
server.close();
fs.rmSync(profilePath, { recursive: true, force: true });
fs.rmSync(tmp, { recursive: true, force: true });

let parsed;
try {
  parsed = JSON.parse(String(raw));
} catch {
  console.error("[creative-test] Invalid result payload:", raw);
  process.exit(1);
}

let failed = 0;
for (const result of parsed.results || []) {
  if (result.ok) {
    console.log(`  ✔ ${result.name} — ${result.detail}`);
  } else {
    failed++;
    console.error(`  ✖ ${result.name} — ${result.detail}`);
  }
}
if (!parsed.ok || failed > 0) {
  console.error(`[creative-test] FAILED (${failed} failed check(s)).`);
  process.exit(1);
}
console.log("[creative-test] All live/offline parity checks passed.");
