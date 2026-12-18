#!/usr/bin/env node
/**
 * Headless UI smoke test: serves the built standalone app, opens it on the
 * Mixer tab in Firefox, and verifies the mix console mounts with channel
 * strips, master section and delivery actions without runtime errors.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const bundlePath = path.join(root, "dist", "dev", "dev-bundle.js");
if (!fs.existsSync(bundlePath)) {
  console.error("[ui-test] dist/dev/dev-bundle.js missing — run `npm run build` first.");
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-ui-test-"));
const profilePath = path.join(tmp, "profile");
fs.mkdirSync(profilePath, { recursive: true });

const html = `<!doctype html><html><head><meta charset="utf-8"><title>CrateLab UI test</title></head>
<body>
<div id="root"></div>
<script>window.__CRATELAB_SESSION_API__ = "http://127.0.0.1:1";</script>
<script>
  window.__errors = [];
  window.addEventListener("error", (e) => window.__errors.push(String(e.error || e.message)));
  window.addEventListener("unhandledrejection", (e) => window.__errors.push(String(e.reason)));
</script>
<script type="module" src="/bundle.js"></script>
<script type="module">
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  (async () => {
    const deadline = Date.now() + 12000;
    while (!document.querySelector(".cl-mixer") && Date.now() < deadline) await wait(100);
    const mixer = !!document.querySelector(".cl-mixer");
    const strips = document.querySelectorAll(".cl-mix-strip").length;
    const master = !!document.querySelector(".cl-mix-master");
    const meters = document.querySelectorAll(".cl-mix-meter").length;
    const tabs = [...document.querySelectorAll(".cl-tab")].map((b) => b.textContent.trim());
    const actions = [...document.querySelectorAll(".cl-mix-export-actions .cl-btn")].map((b) => b.textContent.trim());
    const hasBounce = actions.some((a) => /Bounce Master/.test(a));
    const hasStems = actions.some((a) => /Track Stems/.test(a));
    const dynPanel = !!document.querySelector(".cl-dyn-meters .cl-dyn-spectrum");
    const dynBands = document.querySelectorAll(".cl-dyn-band").length;
    const tpButton = [...document.querySelectorAll(".cl-chip")].some((b) => /TRUE-PEAK LIMITER/.test(b.textContent));
    const limMeter = !!document.querySelector(".cl-master-lim-meter");
    const errors = window.__errors.slice(0, 4);
    const ok = mixer && strips >= 4 && master && meters >= 5 && dynPanel && dynBands >= 7 && tpButton && limMeter && tabs.some((t) => /Mixer/.test(t)) && hasBounce && hasStems && errors.length === 0;
    fetch("/result", {
      method: "POST",
      body: JSON.stringify({
        ok,
        results: [{ name: "mix console mounts", ok, detail: "strips=" + strips + " meters=" + meters + " dynBands=" + dynBands + " tp=" + tpButton + " tabs=" + tabs.join("|") + " actions=" + actions.length + " errors=" + errors.join("; ") }]
      })
    });
  })();
</script>
</body></html>`;

let resolveResult;
let settled = false;
const resultPromise = new Promise((resolve) => (resolveResult = resolve));

const server = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/result") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      res.writeHead(200);
      res.end("ok");
      if (!settled) {
        settled = true;
        resolveResult(body);
      }
    });
    return;
  }
  if (req.url === "/bundle.js") {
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
    console.warn("[ui-test] Firefox not found — skipping UI smoke test.");
    return { skipped: true };
  }
  const port = await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
  const url = `http://127.0.0.1:${port}/?tab=mixer`;
  const proc = spawn(firefox, ["--headless", "--no-remote", "--profile", profilePath, url], {
    stdio: "ignore",
  });
  proc.on("error", () => {});
  const timeout = setTimeout(() => {
    if (!settled) {
      settled = true;
      resolveResult(
        JSON.stringify({
          ok: false,
          results: [{ name: "mix console mounts", ok: false, detail: "timeout waiting for UI" }],
        })
      );
    }
  }, 60000);
  const raw = await resultPromise;
  clearTimeout(timeout);
  try {
    proc.kill("SIGKILL");
  } catch {}
  try {
    return JSON.parse(String(raw));
  } catch {
    return { ok: false, results: [{ name: "mix console mounts", ok: false, detail: String(raw) }] };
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
  console.error("[ui-test] FAILED");
  process.exit(1);
}
console.log("[ui-test] Mix console UI smoke test passed.");
process.exit(0);
