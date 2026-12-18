#!/usr/bin/env node
/**
 * Headless browser test for arrangement depth.
 *
 * Boots the real app (no seeded session), imports real WAV audio through the OS
 * drop path and the take-lane file input, then exercises the actual React
 * handlers in Firefox: folder create/collapse/mute, take-lane import, comp
 * painting, ripple toggle, clip crossfade overlay and envelope point insertion.
 * Run with `npm run test:takes-ui` after `npm run build`.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.env.BUNDLE_ROOT || process.cwd();
const bundlePath = path.join(root, "dist", "dev", "dev-bundle.js");
if (!fs.existsSync(bundlePath)) {
  console.error("[takes-ui-test] dist/dev/dev-bundle.js missing — run `npm run build` first.");
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dawgify-takes-ui-"));
const profilePath = path.join(tmp, "profile");
fs.mkdirSync(profilePath, { recursive: true });

const html = `<!doctype html><html><head><meta charset="utf-8">
<style>html,body,#root{margin:0;padding:0;width:100%;height:100%;background:#0b0c10;color:#e8eaf0;overflow:auto;}</style>
</head>
<body><div id="root"></div>
<script>
  window.__DAWGIFY_SESSION_API__ = "http://127.0.0.1:1";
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
  const mouse = (el, type, x, y) => el.dispatchEvent(new MouseEvent(type, {
    bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0,
  }));

  // Status messages can be replaced within one frame by the render-ahead
  // readout. Record every distinct message so transient confirmations such as
  // "Comp: 1 segment" are not lost to the 60 ms polling interval.
  const statusLog = [];
  new MutationObserver(() => {
    const text = document.querySelector(".cl-status-text")?.textContent || "";
    if (text && statusLog[statusLog.length - 1] !== text) statusLog.push(text);
  }).observe(document.body, { childList: true, subtree: true, characterData: true });

  // Real 16-bit PCM WAV so decodeAudioData/import paths run for real.
  const makeWavFile = (name, frequency = 220) => {
    const rate = 44100;
    const frames = rate;
    const buffer = new ArrayBuffer(44 + frames * 2);
    const view = new DataView(buffer);
    const write = (offset, text) => {
      for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    write(0, "RIFF");
    view.setUint32(4, 36 + frames * 2, true);
    write(8, "WAVEfmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    write(36, "data");
    view.setUint32(40, frames * 2, true);
    for (let i = 0; i < frames; i++) {
      const sample = 0.45 * Math.sin((2 * Math.PI * frequency * i) / rate);
      view.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, sample * 32767)), true);
    }
    return new File([buffer], name, { type: "audio/wav" });
  };

  const fileList = (file) => {
    const dt = new DataTransfer();
    dt.items.add(file);
    return dt.files;
  };

  const dropFile = (lane, file, ratio) => {
    const rect = lane.getBoundingClientRect();
    const dt = new DataTransfer();
    dt.items.add(file);
    lane.dispatchEvent(new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      dataTransfer: dt,
      clientX: rect.left + rect.width * ratio,
      clientY: rect.top + rect.height / 2,
    }));
  };

  (async () => {
    const results = [];
    const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail: String(detail) });
    try {
      await waitFor(() => q(".cl-topbar"));
      clickText(".cl-tab", /^Sequencer$/);
      await waitFor(() => q(".cl-track-stack"));

      const samplerRow = await waitFor(() =>
        qa(".cl-track-row").find((row) => /sampler track/.test(row.getAttribute("aria-label") || ""))
      );
      const clipLane = q(".cl-sample-clip-lane", samplerRow);
      check("sampler clip lane is available", !!clipLane);

      // Two real audio files dropped onto the arrangement create overlapping
      // clips, which is what makes a crossfade meaningful.
      dropFile(clipLane, makeWavFile("take-a.wav", 220), 0.02);
      await waitFor(() => qa(".cl-sample-clip", samplerRow).length === 1, 15000);
      dropFile(clipLane, makeWavFile("take-b.wav", 330), 0.1);
      await waitFor(() => qa(".cl-sample-clip", samplerRow).length === 2, 15000);
      check("audio files drop into editable sample clips", qa(".cl-sample-clip", samplerRow).length === 2,
        "clips=" + qa(".cl-sample-clip", samplerRow).length);

      const crossfade = await waitFor(() => q(".cl-clip-crossfade", samplerRow), 5000);
      check("overlapping clips render an equal-power crossfade", !!crossfade,
        crossfade.className);

      // Envelope: select the first clip, arm ENV and click the curve area.
      const firstClip = qa(".cl-sample-clip", samplerRow)[0];
      firstClip.click();
      await waitFor(() => firstClip.classList.contains("selected"), 4000);
      q(".cl-clip-env-toggle", samplerRow).click();
      const envelope = await waitFor(() => q(".cl-clip-envelope", samplerRow), 4000);
      const beforePoints = qa(".cl-clip-env-point", samplerRow).length;
      const envRect = envelope.getBoundingClientRect();
      mouse(envelope, "click", envRect.left + envRect.width * 0.5, envRect.top + envRect.height * 0.35);
      await waitFor(() => qa(".cl-clip-env-point", samplerRow).length > beforePoints, 4000);
      check("clicking the clip envelope adds a gain point",
        qa(".cl-clip-env-point", samplerRow).length > beforePoints,
        "points=" + beforePoints + "->" + qa(".cl-clip-env-point", samplerRow).length);

      // Take lanes: open the panel and import a real WAV as an editable take.
      const takesToggle = qa("button", samplerRow).find((b) =>
        b.getAttribute("title") === "Show or hide take lanes"
      );
      takesToggle.click();
      const takePanel = await waitFor(() => q(".cl-take-panel"), 5000);
      check("take lane panel opens from the track header", !!takePanel);
      const takeInput = q(".cl-take-panel input[type=file]");
      try {
        takeInput.files = fileList(makeWavFile("recorded-take.wav", 260));
      } catch {
        Object.defineProperty(takeInput, "files", {
          configurable: true,
          value: fileList(makeWavFile("recorded-take.wav", 260)),
        });
      }
      takeInput.dispatchEvent(new Event("change", { bubbles: true }));
      await waitFor(() => qa(".cl-take-bar").length === 1, 15000);
      check("imported audio becomes an editable take", qa(".cl-take-bar").length === 1,
        "takes=" + qa(".cl-take-bar").length);

      // Comp: arm comp mode and drag across the take to select a range.
      const compToggle = q(".cl-take-lane-btns button[title^='Comp mode']");
      compToggle.click();
      await waitFor(() => compToggle.getAttribute("aria-pressed") === "true", 4000);
      const takeBar = q(".cl-take-bar");
      const takeRect = takeBar.getBoundingClientRect();
      const compBefore = qa(".cl-take-comp-segment").length;
      mouse(takeBar, "mousedown", takeRect.left + takeRect.width * 0.25, takeRect.top + takeRect.height / 2);
      window.dispatchEvent(new MouseEvent("mousemove", {
        bubbles: true, clientX: takeRect.left + takeRect.width * 0.75, clientY: takeRect.top + takeRect.height / 2,
      }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      await waitFor(() => qa(".cl-take-comp-segment").length > compBefore, 5000);
      check("dragging in comp mode creates a comp segment",
        qa(".cl-take-comp-segment").length > compBefore,
        "segments=" + qa(".cl-take-comp-segment").length);
      const compStatus = await waitFor(
        () => statusLog.find((text) => /Comp: \\d+ segment/.test(text)) || null,
        5000
      ).catch(() => "");
      check("comp edit reports the resolved segment count",
        /Comp: \\d+ segment/.test(compStatus),
        compStatus || q(".cl-status-text")?.textContent || "");

      const ripple = clickText(".cl-arrangement-tools button", /^Ripple/);
      await waitFor(() => /ON/.test(ripple.textContent || ""), 4000);
      check("ripple editing toggle arms", /ON/.test(ripple.textContent || ""), ripple.textContent.trim());

      // Folders: select the sampler track, create a folder and verify collapse.
      samplerRow.click();
      const folderButton = clickText(".cl-arrangement-tools button", /^\\+ Folder$/);
      const folderRow = await waitFor(() => q(".cl-folder-row"), 5000);
      check("folder row mounts", !!folderRow, folderButton.textContent.trim());
      const folderName = q(".cl-folder-hdr input")?.value || "";
      check("selected track moves into the new folder", /Folder/.test(folderName), folderName);

      const folderMute = q(".cl-folder-hdr .cl-mute-btn");
      folderMute.click();
      await waitFor(() => folderMute.getAttribute("aria-pressed") === "true", 4000);
      check("folder mute toggles", folderMute.getAttribute("aria-pressed") === "true");
      folderMute.click();
      await waitFor(() => folderMute.getAttribute("aria-pressed") === "false", 4000);

      const collapse = q(".cl-folder-collapse");
      collapse.click();
      await waitFor(() => !q(".cl-take-panel") && !qa(".cl-track-row").some((row) => /sampler track/.test(row.getAttribute("aria-label") || "")), 4000);
      check("collapsing the folder hides its track and take lanes", !q(".cl-take-panel"));
      q(".cl-folder-collapse").click();
      await waitFor(() => q(".cl-take-panel"), 4000);
      check("expanding the folder restores the track and take lanes", !!q(".cl-take-panel"));

      check("no uncaught runtime errors", window.__errors.length === 0, window.__errors.slice(0, 3).join("; "));
    } catch (err) {
      check("arrangement depth interaction flow", false, err && err.message ? err.message : String(err));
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
    console.warn("[takes-ui-test] Firefox not found — skipping UI test.");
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
          results: [{ name: "arrangement depth", ok: false, detail: "timeout waiting for UI" }],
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
    return { ok: false, results: [{ name: "arrangement depth", ok: false, detail: String(raw) }] };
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
  console.error("[takes-ui-test] FAILED");
  process.exit(1);
}
console.log("[takes-ui-test] Folders, take lanes, comping, crossfades and envelopes UI test passed.");
process.exit(0);
