#!/usr/bin/env node
/**
 * Headless UI smoke test for the W6 pattern workspace: pattern library,
 * arrangement pattern clips and the scene launcher grid.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const bundlePath = path.join(root, "dist", "dev", "dev-bundle.js");
if (!fs.existsSync(bundlePath)) {
  console.error("[patterns-ui] dist/dev/dev-bundle.js missing — run `npm run build` first.");
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-patterns-ui-"));
const profilePath = path.join(tmp, "profile");
fs.mkdirSync(profilePath, { recursive: true });

const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body,#root{margin:0;padding:0;width:100%;height:100%;background:#0b0c10;color:#e8eaf0;overflow:auto;}</style></head>
<body><div id="root"></div>
<script>window.__CRATELAB_SESSION_API__ = "http://127.0.0.1:1";</script>
<script>
  window.__errors = [];
  window.addEventListener("error", (e) => window.__errors.push(String(e.error || e.message)));
  window.addEventListener("unhandledrejection", (e) => window.__errors.push(String(e.reason)));
</script>
<script type="module" src="/bundle.js"></script>
<script type="module">
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const q = (sel, root = document) => root.querySelector(sel);
  const qa = (sel, root = document) => [...root.querySelectorAll(sel)];
  const waitFor = async (fn, timeout = 10000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try { const v = fn(); if (v) return v; } catch {}
      await wait(60);
    }
    throw new Error("waitFor timeout");
  };
  const clickText = (sel, re) => {
    const el = qa(sel).find((e) => re.test((e.textContent || "").trim()));
    if (!el) throw new Error("button not found: " + re);
    el.click();
    return el;
  };
  const nativeSet = (el, value) => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  };
  (async () => {
    const results = [];
    const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail: String(detail) });
    try {
      await waitFor(() => q(".cl-topbar"));
      clickText(".cl-tab", /^Patterns$/);
      await waitFor(() => q('[data-testid="patterns-workspace"]'), 8000);
      check("patterns workspace mounts", !!q('[data-testid="patterns-workspace"]'));
      check("pattern rack and scene launcher present", !!q(".cl-pattern-rack") && !!q(".cl-scene-launcher"));

      // Layout regression: the rack used to span both grid rows while the
      // full-width scene launcher was auto-placed into an implicit third row.
      // That collapsed the first rows to 0px and painted the launcher on top of
      // the rack. Assert the three panels occupy distinct vertical bands.
      const layout = (() => {
        const rack = q(".cl-pattern-rack").getBoundingClientRect();
        const clips = q(".cl-pattern-clips").getBoundingClientRect();
        const scene = q(".cl-scene-launcher").getBoundingClientRect();
        const overlaps = (a, b) =>
          !(a.bottom <= b.top + 1 || b.bottom <= a.top + 1) &&
          !(a.right <= b.left + 1 || b.right <= a.left + 1);
        return { rack, clips, scene, overlap: overlaps(rack, scene) || overlaps(clips, scene) };
      })();
      check(
        "pattern panels do not overlap",
        !layout.overlap && layout.rack.height > 80 && layout.clips.height > 80 && layout.scene.height > 100,
        "rack=" + Math.round(layout.rack.height) +
          " clips=" + Math.round(layout.clips.height) +
          " scene=" + Math.round(layout.scene.height) +
          " overlap=" + layout.overlap
      );

      clickText("button", /^\\+ From Track$/);
      await waitFor(() => qa(".cl-pattern-row").length > 0, 5000);
      check("from-track creates a named pattern", qa(".cl-pattern-row").length === 1, "rows=" + qa(".cl-pattern-row").length);
      check("pattern metadata shows a bar length", /bar/.test(q(".cl-pattern-meta")?.textContent || ""), q(".cl-pattern-meta")?.textContent || "");

      clickText("button", /^\\+ Clip at playhead$/);
      await waitFor(() => qa('[data-testid="pattern-clip-block"]').length > 0, 5000);
      check("pattern clip placed on the arrangement", qa('[data-testid="pattern-clip-block"]').length === 1);
      check("clip inspector exposes overrides", !!q('[data-testid="pattern-clip-inspector"]'));

      clickText("button", /^\\+ Scene$/);
      await waitFor(() => qa(".cl-scene-cell").length > 0, 5000);
      check("scene launcher grid has a scene", qa(".cl-scene-cell").length >= 1, "cells=" + qa(".cl-scene-cell").length);

      const cellSelect = q(".cl-scene-cell select");
      const patternOption = [...cellSelect.options].find((o) => o.value);
      check("scene cell lists the track pattern", !!patternOption, "options=" + cellSelect.options.length);
      nativeSet(cellSelect, patternOption.value);
      await waitFor(() => q(".cl-scene-cell select").value === patternOption.value);

      const perf = q('[data-testid="launcher-performance-mode"]');
      perf.click();
      await waitFor(() => perf.getAttribute("aria-pressed") === "true");
      check("performance mode toggles", perf.getAttribute("aria-pressed") === "true");

      const sceneLaunch = q("[data-testid^='scene-launch-']");
      sceneLaunch.click();
      await waitFor(() => q(".cl-scene-cell.active") || q(".cl-scene-pending"), 6000).catch(() => {});
      check("scene launch queues or activates a slot", !!q(".cl-scene-cell.active") || !!q(".cl-scene-pending"));

      const errors = window.__errors.slice(0, 5);
      check("no runtime errors", errors.length === 0, errors.join("; "));
      fetch("/result", {
        method: "POST",
        body: JSON.stringify({ ok: results.every((r) => r.ok), results })
      });
    } catch (err) {
      results.push({ name: "patterns ui flow", ok: false, detail: String(err?.message || err) });
      fetch("/result", { method: "POST", body: JSON.stringify({ ok: false, results }) });
    }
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
    console.warn("[patterns-ui] Firefox not found — skipping UI smoke test.");
    return { skipped: true };
  }
  const port = await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
  const url = `http://127.0.0.1:${port}/?tab=patterns`;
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
          results: [{ name: "patterns ui flow", ok: false, detail: "timeout waiting for UI" }],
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
    return { ok: false, results: [{ name: "patterns ui flow", ok: false, detail: String(raw) }] };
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
  console.error("[patterns-ui] FAILED");
  process.exit(1);
}
console.log("[patterns-ui] Pattern workspace UI smoke test passed.");
process.exit(0);
