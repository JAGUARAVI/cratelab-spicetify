#!/usr/bin/env node
/**
 * Runs the neural Auto-Tune research harness in headless Chromium.
 *
 * This is intentionally a research script, not part of `npm test`: it loads
 * ONNX Runtime Web, the SwiftF0 model and the 56 MB Chiaki vocoder. It skips
 * cleanly when Chrome or the downloaded models are unavailable.
 */
import esbuild from "esbuild";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const root = process.cwd();
const research = path.join(root, "research", "neural-autotune");
const tmp = path.join(research, ".browser-tmp");
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
const profilePath = path.join(tmp, "profile");
fs.mkdirSync(profilePath, { recursive: true });

const modelDir = path.join(research, "models");
const swiftModel = path.join(modelDir, "swiftf0-model.onnx");
const chiakiModel = path.join(modelDir, "chiaki_vocoder_2026.12.1.onnx");
if (!fs.existsSync(swiftModel)) {
  console.error("[autotune-neural-test] SwiftF0 model missing. Run: node research/neural-autotune/fetch-models.mjs");
  process.exit(2);
}
const hasVocoder = fs.existsSync(chiakiModel);

await esbuild.build({
  entryPoints: [path.join(root, "tests", "autotune-neural-browser.ts")],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome114"],
  outfile: path.join(tmp, "harness.js"),
  nodePaths: [path.join(research, "node_modules")],
  logLevel: "warning",
  loader: { ".wav": "dataurl", ".css": "text" },
});
await esbuild.build({
  entryPoints: [path.join(root, "src", "autotune", "neural", "neuralPitchWorker.ts")],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome114"],
  outfile: path.join(tmp, "neural-worker.js"),
  nodePaths: [path.join(research, "node_modules")],
  logLevel: "warning",
  loader: { ".wav": "dataurl", ".css": "text" },
});
const ortEntry = path.join(tmp, "ort-entry.mjs");
fs.writeFileSync(
  ortEntry,
  `import * as ort from "onnxruntime-web";
ort.env.wasm.wasmPaths = "/ort/";
ort.env.wasm.numThreads = 1;
ort.env.logLevel = "error";
export * from "onnxruntime-web";
export default ort;
`
);
await esbuild.build({
  entryPoints: [ortEntry],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["chrome114"],
  outfile: path.join(tmp, "ort-bundle.mjs"),
  nodePaths: [path.join(research, "node_modules")],
  logLevel: "warning",
  loader: { ".wav": "dataurl", ".css": "text" },
});

const ortDist = path.join(research, "node_modules", "onnxruntime-web", "dist");

function readMaybe(file) {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

let resolveResult;
let settled = false;
const resultPromise = new Promise((resolve) => (resolveResult = resolve));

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
  const url = new URL(req.url, "http://localhost");
  const pathname = decodeURIComponent(url.pathname);
  const send = (data, type) => {
    res.writeHead(200, {
      "Content-Type": type,
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    });
    res.end(data);
  };
  if (pathname === "/" || pathname === "/index.html") {
    return send(
      `<!doctype html><html><head><meta charset="utf-8"><title>CrateLab neural Auto-Tune research</title></head>
<body><pre id="out">running…</pre>
<script type="module" src="/harness.js"></script></body></html>`,
      "text/html"
    );
  }
  if (pathname === "/harness.js") return send(fs.readFileSync(path.join(tmp, "harness.js")), "text/javascript");
  if (pathname === "/neural-worker.js")
    return send(fs.readFileSync(path.join(tmp, "neural-worker.js")), "text/javascript");
  if (pathname === "/ort-bundle.mjs")
    return send(fs.readFileSync(path.join(tmp, "ort-bundle.mjs")), "text/javascript");
  if (pathname.startsWith("/ort/")) {
    const file = path.join(ortDist, path.basename(pathname));
    const data = readMaybe(file);
    if (data) return send(data, file.endsWith(".wasm") ? "application/wasm" : "text/javascript");
  }
  if (pathname.startsWith("/models/")) {
    const file = path.join(modelDir, path.basename(pathname));
    const data = readMaybe(file);
    if (data) return send(data, "application/octet-stream");
  }
  if (pathname.startsWith("/owned/")) {
    const file = path.join(root, "src", "library", "packs", "core", "audio", "vocals", path.basename(pathname));
    const data = readMaybe(file);
    if (data) return send(data, "audio/wav");
  }
  if (pathname.startsWith("/fixtures/")) {
    const file = path.join(research, "fixtures", path.basename(pathname));
    const data = readMaybe(file);
    if (data) return send(data, "audio/wav");
  }
  res.writeHead(404);
  res.end("not found");
});

function chromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    "/opt/google/chrome/chrome",
    "google-chrome",
    "google-chrome-stable",
    "chromium",
    "chromium-browser",
    "/usr/bin/chromium",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ["--version"], { stdio: "ignore", timeout: 10000 });
      return candidate;
    } catch {}
  }
  return null;
}

async function run() {
  const chrome = chromeBinary();
  if (!chrome) {
    console.warn("[autotune-neural-test] Chrome not found — skipping.");
    return { skipped: true };
  }
  const port = await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
  const url = `http://127.0.0.1:${port}/`;
  const proc = spawn(
    chrome,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--autoplay-policy=no-user-gesture-required",
      "--js-flags=--max-old-space-size=4096",
      "--enable-unsafe-webgpu",
      `--user-data-dir=${profilePath}`,
      url,
    ],
    { stdio: "ignore" }
  );
  proc.on("error", () => {});
  const timeout = setTimeout(() => {
    if (!settled) {
      settled = true;
      resolveResult(JSON.stringify({ ok: false, error: "Timed out waiting for neural results" }));
    }
  }, 240000);
  const raw = await resultPromise;
  clearTimeout(timeout);
  try {
    proc.kill("SIGKILL");
  } catch {}
  return JSON.parse(String(raw));
}

let outcome = { ok: false };
try {
  outcome = await run();
} finally {
  server.close();
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {}
}

if (outcome.skipped) process.exit(0);
const resultsDir = path.join(research, "results");
fs.mkdirSync(resultsDir, { recursive: true });
fs.writeFileSync(path.join(resultsDir, "browser.json"), JSON.stringify(outcome, null, 2));
console.log(JSON.stringify(outcome, null, 2));
if (!outcome.ok) {
  console.error("[autotune-neural-test] FAILED");
  process.exit(1);
}
console.log("[autotune-neural-test] browser checks complete.");
