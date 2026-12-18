#!/usr/bin/env node
/**
 * Runs the mixer renderer integration harness in headless Firefox.
 *
 * Web Audio is not available in Node, so this builds a browser bundle, serves
 * it locally, launches Firefox headless with a throwaway profile, and waits for
 * the harness to POST its JSON results back. This exercises real
 * OfflineAudioContext rendering: master chain, EQ/comp strips, sidechain,
 * mono/dim, limiter, range pre-roll, normalization, stems and WAV encoding.
 */
import esbuild from "esbuild";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-render-test-"));
const bundlePath = path.join(tmp, "harness.js");
const htmlPath = path.join(tmp, "index.html");
const profilePath = path.join(tmp, "profile");
fs.mkdirSync(profilePath, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "tests", "render-harness.ts")],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["firefox115"],
  outfile: bundlePath,
  logLevel: "warning",
  loader: { ".wav": "dataurl", ".css": "text" },
});

fs.writeFileSync(
  htmlPath,
  `<!doctype html><html><head><meta charset="utf-8"><title>CrateLab render test</title></head>
<body><script type="module" src="/harness.js"></script></body></html>`
);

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

function firefoxBinary() {
  const candidates = ["firefox", "/usr/bin/firefox", "/snap/bin/firefox"];
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ["--version"], { stdio: "ignore", timeout: 10000 });
      return candidate;
    } catch {}
  }
  return null;
}

async function run() {
  const firefox = firefoxBinary();
  if (!firefox) {
    console.warn("[render-test] Firefox not found — skipping browser integration tests.");
    return { skipped: true };
  }

  const port = await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
  const url = `http://127.0.0.1:${port}/`;

  const proc = spawn(
    firefox,
    ["--headless", "--no-remote", "--profile", profilePath, url],
    { stdio: "ignore", detached: false }
  );
  proc.on("error", () => {});

  const timeout = setTimeout(() => {
    if (!settled) {
      settled = true;
      resolveResult(JSON.stringify({ ok: false, results: [{ name: "harness", ok: false, detail: "Timed out waiting for render results" }] }));
    }
  }, 180000);

  const raw = await resultPromise;
  clearTimeout(timeout);
  try {
    proc.kill("SIGKILL");
  } catch {}

  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch (err) {
    console.error("[render-test] Invalid result payload:", raw);
    return { ok: false };
  }
  for (const result of parsed.results || []) {
    console.log(`${result.ok ? "✔" : "✖"} ${result.name} — ${result.detail}`);
  }
  return parsed;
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
if (!outcome.ok) {
  console.error("[render-test] FAILED");
  process.exit(1);
}
console.log("[render-test] All browser render checks passed.");
process.exit(0);
