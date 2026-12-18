#!/usr/bin/env node
/**
 * Headless UI smoke test for the W15 pro extras: the Score tab renders the
 * engraved SVG with note hit targets, and the Pro workspace exposes video,
 * surround/ambisonic, loop library and controller panels without runtime
 * errors.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const bundlePath = path.join(root, "dist", "dev", "dev-bundle.js");
if (!fs.existsSync(bundlePath)) {
  console.error("[pro-ui-test] dist/dev/dev-bundle.js missing — run `npm run build` first.");
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-pro-ui-"));
const profilePath = path.join(tmp, "profile");
fs.mkdirSync(profilePath, { recursive: true });

const html = `<!doctype html><html><head><meta charset="utf-8"><title>CrateLab pro UI test</title>
<style>html,body,#root{margin:0;padding:0;width:100%;height:100%;background:#0b0c10;color:#e8eaf0;overflow:auto;}</style></head>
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
  const q = (sel, root = document) => root.querySelector(sel);
  const qa = (sel, root = document) => [...root.querySelectorAll(sel)];
  const waitFor = async (fn, timeout = 15000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      try { const v = fn(); if (v) return v; } catch {}
      await wait(80);
    }
    throw new Error("timeout");
  };
  const results = [];
  const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail: String(detail) });
  (async () => {
    try {
      await waitFor(() => q(".cl-score-panel"));
      const svg = q(".cl-score-panel .cl-score-svg svg");
      const notes = qa(".cl-score-note").length;
      const toolbar = q(".cl-score-toolbar")?.textContent || "";
      check("Score tab renders the engraved SVG", !!svg && svg.querySelectorAll("path,ellipse,line,text").length > 20,
        "svg=" + !!svg);
      check("Score exposes note hit targets", notes >= 3, "notes=" + notes);
      check("Score toolbar exposes MIDI/MusicXML/print/apply", /MusicXML/.test(toolbar) && /MIDI/.test(toolbar) && /Print/.test(toolbar) && /Apply to arrangement/.test(toolbar), toolbar.slice(0, 120));
      const scoreStyle = getComputedStyle(q(".cl-score-panel"));
      check("Score panel has real flex layout styles",
        scoreStyle.display === "flex" && parseFloat(scoreStyle.gap || "0") > 0,
        "display=" + scoreStyle.display + " gap=" + scoreStyle.gap);

      const proTab = qa('.cl-tab').find((b) => (b.textContent || "").trim() === "Pro");
      proTab.click();
      await waitFor(() => q(".cl-pro-workspace"));
      check("Pro workspace mounts with four sub-tabs", qa(".cl-pro-subtab").length === 4, "tabs=" + qa(".cl-pro-subtab").length);
      const proStyle = getComputedStyle(q(".cl-pro-workspace"));
      check("Pro workspace has real panel layout", proStyle.display === "flex" && parseFloat(proStyle.gap || "0") > 0,
        "display=" + proStyle.display + " gap=" + proStyle.gap);
      check("Video panel offers import + audio-for-video export",
        /Import video/.test(q(".cl-video-panel")?.textContent || "") && /Export audio for video/.test(q(".cl-video-panel")?.textContent || ""));

      const clickSub = (label) => {
        const tab = qa(".cl-pro-subtab").find((b) => (b.textContent || "").trim() === label);
        if (!tab) throw new Error("subtab not found: " + label);
        tab.click();
      };
      clickSub("Surround / Ambisonic");
      await waitFor(() => q(".cl-surround-panel"));
      const surroundText = q(".cl-surround-panel").textContent || "";
      check("Surround panel shows masks and the Atmos limitation",
        /mask 0x/.test(surroundText) && /Dolby Atmos/.test(surroundText) && /not available/.test(surroundText),
        surroundText.slice(0, 160));

      clickSub("Loop Library");
      await waitFor(() => q(".cl-loops-panel"));
      const loopsText = q(".cl-loops-panel").textContent || "";
      check("Loop library is local-only with folder import",
        /no cloud marketplace/.test(loopsText) && /Import folder/.test(loopsText),
        loopsText.slice(0, 140));

      clickSub("Controllers");
      await waitFor(() => q(".cl-controller-panel"));
      const controllerText = q(".cl-controller-panel").textContent || "";
      const allText = document.body.textContent || "";
      check("Controller panel lists presets and learn",
        /Generic 8-knob/.test(controllerText) && /Learn/.test(controllerText),
        controllerText.slice(0, 140));
      check("No runtime errors while exercising pro extras", window.__errors.length === 0, window.__errors.slice(0, 3).join(" | "));
      void allText;
    } catch (err) {
      check("pro extras smoke", false, String(err && err.stack || err));
    }
    fetch("/result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
    console.warn("[pro-ui-test] Firefox not found — skipping UI smoke test.");
    return { skipped: true };
  }
  const port = await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
  const url = `http://127.0.0.1:${port}/?tab=score`;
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
          results: [{ name: "pro extras smoke", ok: false, detail: "timeout waiting for UI" }],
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
    return { ok: false, results: [{ name: "pro extras smoke", ok: false, detail: String(raw) }] };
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
  console.error("[pro-ui-test] FAILED");
  process.exit(1);
}
console.log("[pro-ui-test] Score + Pro workspace UI smoke test passed.");
process.exit(0);
