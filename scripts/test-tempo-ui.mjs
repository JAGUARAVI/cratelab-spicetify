#!/usr/bin/env node
/**
 * Headless browser test for the global Tempo lane.
 *
 * Exercises the real React handlers in Firefox: click-to-add, numeric BPM
 * editing, collapse/expand and the fixed-tempo reset. Run with
 * `npm run test:tempo-ui` after `npm run build`.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const bundlePath = path.join(root, "dist", "dev", "dev-bundle.js");
if (!fs.existsSync(bundlePath)) {
  console.error("[tempo-ui-test] dist/dev/dev-bundle.js missing — run `npm run build` first.");
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-tempo-ui-"));
const profilePath = path.join(tmp, "profile");
fs.mkdirSync(profilePath, { recursive: true });

const html = `<!doctype html><html><head><meta charset="utf-8">
<style>html,body,#root{margin:0;padding:0;width:100%;height:100%;background:#0b0c10;color:#e8eaf0;overflow:auto;}</style>
</head>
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
  const waitFor = async (fn, timeout = 12000) => {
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
    const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLSelectElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  (async () => {
    const results = [];
    const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail: String(detail) });
    try {
      await waitFor(() => q(".cl-topbar"));
      clickText(".cl-tab", /^Sequencer$/);
      const lane = await waitFor(() => q(".cl-tempo-lane"), 8000);
      check("tempo lane mounts in the Sequencer", !!lane);

      const initialPoints = qa(".cl-tempo-point").length;
      check("fixed tempo starts with one point", initialPoints === 1, "points=" + initialPoints);
      const readout = q(".cl-tempo-current")?.textContent || "";
      check("current BPM readout is visible", /\\d+(\\.\\d+)?\\s*BPM/.test(readout), readout.trim());

      const rect = lane.getBoundingClientRect();
      const mouse = (x, y) => lane.dispatchEvent(new MouseEvent("mousedown", {
        bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0,
      }));
      mouse(rect.left + rect.width * 0.5, rect.top + rect.height * 0.25);
      await waitFor(() => qa(".cl-tempo-point").length === 2, 4000);
      check("clicking the lane adds a tempo point", qa(".cl-tempo-point").length === 2, "points=" + qa(".cl-tempo-point").length);
      const added = qa(".cl-tempo-point").find((p) => Math.abs(Number(p.dataset.beat) - 8) < 0.01);
      check("new point snaps to the beat grid", !!added, added?.dataset.beat || "missing");
      const rangeText = q(".cl-tempo-range")?.textContent || "";
      check("range/point count display updates", /2/.test(rangeText), rangeText.trim());

      const number = q('input[aria-label="Selected tempo point BPM"]');
      check("numeric BPM input is accessible", !!number);
      nativeSet(number, "150");
      await waitFor(() => qa(".cl-tempo-point").some((p) => Number(p.dataset.bpm) === 150), 4000);
      check("numeric BPM edits mutate the selected point", qa(".cl-tempo-point").some((p) => Number(p.dataset.bpm) === 150));

      clickText(".cl-tempo-controls .cl-chip", /^Ramp$/);
      await waitFor(() => qa(".cl-tempo-point").some((p) => p.classList.contains("is-ramp")), 4000);
      check("Ramp/Step curve toggle updates the point", qa(".cl-tempo-point").some((p) => p.classList.contains("is-ramp")));

      const collapse = q(".cl-tempo-collapse");
      collapse.click();
      await waitFor(() => !q(".cl-tempo-lane"), 4000);
      check("tempo lane collapses", !q(".cl-tempo-lane") && q(".cl-tempo-current"));
      q(".cl-tempo-collapse").click();
      await waitFor(() => q(".cl-tempo-lane"), 4000);
      check("tempo lane expands again", !!q(".cl-tempo-lane"));

      clickText(".cl-tempo-controls .cl-btn", /^Fixed tempo$/);
      await waitFor(() => qa(".cl-tempo-point").length === 1, 4000);
      check("Fixed tempo resets to a single point", qa(".cl-tempo-point").length === 1, "points=" + qa(".cl-tempo-point").length);

      check("no uncaught runtime errors", window.__errors.length === 0, window.__errors.slice(0, 3).join("; "));
    } catch (err) {
      check("tempo lane interaction flow", false, err && err.message ? err.message : String(err));
    }
    fetch("/result", {
      method: "POST",
      body: JSON.stringify({ ok: results.every((r) => r.ok), results }),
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
    console.warn("[tempo-ui-test] Firefox not found — skipping UI test.");
    return { skipped: true };
  }
  const port = await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
  const url = `http://127.0.0.1:${port}/?tab=sequencer`;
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
          results: [{ name: "tempo lane", ok: false, detail: "timeout waiting for UI" }],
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
    return { ok: false, results: [{ name: "tempo lane", ok: false, detail: String(raw) }] };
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
  console.error("[tempo-ui-test] FAILED");
  process.exit(1);
}
console.log("[tempo-ui-test] Tempo lane UI test passed.");
process.exit(0);
