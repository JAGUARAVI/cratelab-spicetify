#!/usr/bin/env node
/**
 * Runs the real-time Auto-Tune node integration harness in headless Chromium.
 *
 * The node uses ScriptProcessorNode because Fusion graphs are compiled
 * synchronously. Chromium (the engine Spotify Desktop uses) renders
 * ScriptProcessorNode correctly inside OfflineAudioContext. Firefox currently
 * drops ScriptProcessor blocks in offline rendering even for a bare
 * passthrough, so this check intentionally uses Chrome and skips when no Chrome
 * binary is available.
 */
import esbuild from "esbuild";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-autotune-render-"));
const bundlePath = path.join(tmp, "harness.js");
const htmlPath = path.join(tmp, "index.html");
const profilePath = path.join(tmp, "profile");
fs.mkdirSync(profilePath, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "tests", "autotune-render-harness.ts")],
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
  `<!doctype html><html><head><meta charset="utf-8"><title>CrateLab Auto-Tune render test</title></head>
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
    console.warn("[autotune-render-test] Chrome/Chromium not found — skipping browser integration test.");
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
      `--user-data-dir=${profilePath}`,
      url,
    ],
    { stdio: "ignore", detached: false }
  );
  proc.on("error", () => {});

  const timeout = setTimeout(() => {
    if (!settled) {
      settled = true;
      resolveResult(
        JSON.stringify({
          ok: false,
          results: [
            { name: "harness", ok: false, detail: "Timed out waiting for render results" },
          ],
        })
      );
    }
  }, 120000);

  const raw = await resultPromise;
  clearTimeout(timeout);
  try {
    proc.kill("SIGKILL");
  } catch {}

  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    console.error("[autotune-render-test] Invalid result payload:", raw);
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
  console.error("[autotune-render-test] FAILED");
  process.exit(1);
}
console.log("[autotune-render-test] All Auto-Tune offline render checks passed.");
process.exit(0);
