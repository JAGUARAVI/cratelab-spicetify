#!/usr/bin/env node
/**
 * Headless UI test for the Auto-Tune tuner/panel.
 *
 * Bundles tests/autotune-ui-harness.tsx with esbuild, serves it to headless
 * Firefox and lets the harness drive a real Web Audio AnalyserNode (fed by an
 * oscillator test signal) through the actual React panel. Skips when Firefox
 * is not installed.
 */
import esbuild from "esbuild";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-autotune-ui-"));
const profilePath = path.join(tmp, "profile");
const bundlePath = path.join(tmp, "harness.js");
fs.mkdirSync(profilePath, { recursive: true });

// Firefox blocks Web Audio until a user gesture by default. The harness never
// touches speakers (its analyser output goes through a near-silent gain), so we
// only need the context to run for the duration of the test.
fs.writeFileSync(
  path.join(profilePath, "user.js"),
  [
    'user_pref("media.autoplay.default", 0);',
    'user_pref("media.autoplay.blocking_policy", 0);',
    'user_pref("media.autoplay.block-webaudio", false);',
    'user_pref("media.autoplay.allow-muted", true);',
    'user_pref("media.autoplay.allow-extension-background-pages", true);',
    'user_pref("dom.webaudio.enabled", true);',
  ].join("\n")
);

await esbuild.build({
  entryPoints: [path.join(root, "tests", "autotune-ui-harness.tsx")],
  bundle: true,
  platform: "browser",
  format: "esm",
  target: ["firefox115"],
  jsx: "automatic",
  loader: { ".css": "text", ".wav": "dataurl" },
  define: { "process.env.NODE_ENV": '"production"' },
  outfile: bundlePath,
  logLevel: "warning",
});

const html = `<!doctype html><html><head><meta charset="utf-8"><title>CrateLab Auto-Tune UI test</title>
<style>html,body,#root{margin:0;padding:0;width:100%;min-height:100%;background:#0b0c10;color:#e8eaf0;overflow:auto;}</style>
</head><body>
<div id="root"></div>
<script type="module" src="/harness.js"></script>
</body></html>`;

let resolveResult;
let settled = false;
const resultPromise = new Promise((resolve) => (resolveResult = resolve));

const server = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/result") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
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
  res.end(html);
});

function firefoxBinary() {
  for (const candidate of ["firefox", "/usr/bin/firefox", "/snap/bin/firefox"]) {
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
    console.warn("[autotune-ui-test] Firefox not found — skipping UI test.");
    return { skipped: true };
  }
  const port = await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
  const url = `http://127.0.0.1:${port}/`;
  const proc = spawn(
    firefox,
    ["--headless", "--no-remote", "--profile", profilePath, "--width", "900", "--height", "1000", url],
    { stdio: "ignore" }
  );
  proc.on("error", () => {});
  const timeout = setTimeout(() => {
    if (!settled) {
      settled = true;
      resolveResult(
        JSON.stringify({
          ok: false,
          results: [{ name: "autotune panel harness", ok: false, detail: "timeout waiting for UI" }],
        })
      );
    }
  }, 90000);
  const raw = await resultPromise;
  clearTimeout(timeout);
  try {
    proc.kill("SIGKILL");
  } catch {}
  try {
    return JSON.parse(String(raw));
  } catch {
    return {
      ok: false,
      results: [{ name: "autotune panel harness", ok: false, detail: String(raw) }],
    };
  }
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
for (const result of outcome.results || []) {
  console.log(`${result.ok ? "✔" : "✖"} ${result.name} — ${result.detail}`);
}
if (!outcome.ok) {
  console.error("[autotune-ui-test] FAILED");
  process.exit(1);
}
console.log("[autotune-ui-test] Auto-Tune tuner/panel UI test passed.");
process.exit(0);
