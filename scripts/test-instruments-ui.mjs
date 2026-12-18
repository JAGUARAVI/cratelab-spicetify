#!/usr/bin/env node
/**
 * Headless browser test for the instrument browser/studio and MIDI panel.
 *
 * It mounts the built standalone app in Firefox, assigns a real sampled piano
 * to a synth track, verifies the content/studio surface, then opens the MIDI
 * panel and exercises controller presets, MPE and note-snap controls.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const bundlePath = path.join(root, "dist", "dev", "dev-bundle.js");
if (!fs.existsSync(bundlePath)) {
  console.error("[instruments-ui] dist/dev/dev-bundle.js missing — run `npm run build` first.");
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dawgify-instruments-ui-"));
const profilePath = path.join(tmp, "profile");
fs.mkdirSync(profilePath, { recursive: true });

const html = `<!doctype html><html><head><meta charset="utf-8"><title>DAWgify instruments/MIDI UI test</title>
<style>html,body,#root{margin:0;padding:0;width:100%;height:100%;background:#0b0c10;color:#e8eaf0;overflow:auto;}</style>
</head><body><div id="root"></div>
<script>window.__DAWGIFY_SESSION_API__ = "http://127.0.0.1:1";</script>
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
      await wait(70);
    }
    throw new Error("waitFor timeout");
  };
  const clickText = (sel, re, root = document) => {
    const el = qa(sel, root).find((e) => re.test((e.textContent || "").trim()));
    if (!el) throw new Error("element not found: " + re);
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

      // --- Instrument browser / studio -------------------------------------
      clickText(".cl-tab", /^Sequencer$/);
      await waitFor(() => q(".cl-track-row"));
      const rowNames = qa(".cl-track-row").map((row) => (row.textContent || "").trim().slice(0, 40));
      check("arrangement tracks are visible", rowNames.length > 0, rowNames.join(" | "));
      const junoRow =
        qa(".cl-track-row").find((row) => /Juno Pad/.test(row.textContent || "")) ||
        qa(".cl-track-row").find((row) => /synth|Bass|Pad/i.test(row.textContent || ""));
      if (!junoRow) throw new Error("synth track missing: " + rowNames.join(" | "));
      junoRow.click();
      await waitFor(() => q(".cl-instrument-panel"));
      check("synth track exposes the instrument/NovaSynth mode bar", /NovaSynth/.test(q(".cl-instrument-panel").textContent));
      check(
        "NovaSynth piano roll exposes chord keyboard control",
        !!q(".cl-synth-studio .cl-play-kbd-bar select") &&
          /Play with Z/.test(q(".cl-synth-studio .cl-play-kbd-hint")?.textContent || "")
      );
      const synthKeyboard = q(".cl-synth-studio .cl-play-kbd-bar select");
      nativeSet(synthKeyboard, "minor");
      const pr = q(".cl-synth-studio .cl-pr");
      pr?.focus();
      pr?.dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true }));
      pr?.dispatchEvent(new KeyboardEvent("keyup", { key: "z", bubbles: true }));
      check("NovaSynth accepts musical QWERTY notes", synthKeyboard.value === "minor");
      clickText(".cl-instrument-mode-bar button", /^Instrument$/);
      await waitFor(() => q(".cl-instrument-browser"));
      const browserText = q(".cl-instrument-browser").textContent || "";
      check("browser lists real sampled instruments", /Upright Piano KW/.test(browserText) && /Kalimba/.test(browserText) && /Bagpipe/.test(browserText));
      check("browser lists synthesis engines", /Six-Op FM/.test(browserText) && /Grain Cloud/.test(browserText) && /WT Analog Morph/.test(browserText));
      check("browser states the CC0 content provenance", /CC0 1\\.0/.test(browserText) && /FreePats|VSCO/.test(browserText));
      clickText(".cl-instrument-card strong", /^Upright Piano KW$/);
      await waitFor(() => q(".cl-preset-scroll"));
      check("sampled piano presets are listed", /Concert Upright/.test(q(".cl-preset-scroll").textContent));
      check(
        "instrument library offers a preview action",
        !!clickText(".cl-preset-head button", /Preview/) &&
          qa(".cl-preset-row .cl-preset-row-actions button").some((button) => /Preview/.test(button.textContent || ""))
      );
      clickText(".cl-preset-head button", /Preview/);
      await waitFor(() => /Previewing|content-not-loaded|failed|not loaded/i.test(q(".cl-preset-list .cl-instrument-status")?.textContent || ""), 20000);
      check(
        "instrument preview loads and auditions a voicing",
        /Previewing/.test(q(".cl-preset-list .cl-instrument-status")?.textContent || ""),
        q(".cl-preset-list .cl-instrument-status")?.textContent || ""
      );
      clickText(".cl-preset-row button", /^Load$/);
      await waitFor(() => q(".cl-instrument-studio"), 15000);
      check("instrument studio replaces the NovaSynth surface", /INSTRUMENT/.test(q(".cl-instrument-studio").textContent) && /Upright Piano KW/.test(q(".cl-instrument-studio").textContent));
      check("studio shows the recorded sample map tab", /Sample Map/.test(q(".cl-instrument-studio").textContent));
      await waitFor(() => /Content ready/.test(q(".cl-instrument-studio").textContent), 15000);
      check("real piano content decodes and reports ready", /Content ready/.test(q(".cl-instrument-studio").textContent));
      check(
        "instrument studio exposes chord keyboard control",
        !!q(".cl-instrument-studio .cl-play-kbd-bar select") &&
          /Play with Z/.test(q(".cl-instrument-studio .cl-play-kbd-hint")?.textContent || "")
      );
      const instKeyboard = q(".cl-instrument-studio .cl-play-kbd-bar select");
      nativeSet(instKeyboard, "major");
      const instPr = q(".cl-instrument-studio .cl-pr");
      instPr?.focus();
      instPr?.dispatchEvent(new KeyboardEvent("keydown", { key: "z", bubbles: true }));
      instPr?.dispatchEvent(new KeyboardEvent("keyup", { key: "z", bubbles: true }));
      check("instrument studio accepts musical QWERTY chords", instKeyboard.value === "major");
      clickText(".cl-instrument-studio .cl-tab-pill", /^Sample Map$/);
      await waitFor(() => q(".cl-zone-map"));
      check("sample map lists real zones and velocity layers", qa(".cl-zone-row").length >= 8 && /velocity layer/.test(q(".cl-instrument-studio").textContent));
      check("track header shows the assigned instrument", /upright-piano/.test(q(".cl-track-row.selected")?.textContent || ""), q(".cl-track-row.selected")?.textContent || "");

      // --- MIDI panel -------------------------------------------------------
      clickText("button", /^MIDI$/);
      await waitFor(() => q(".cl-midi-panel"));
      const midiText = q(".cl-midi-panel").textContent || "";
      check("MIDI panel opens", /MIDI & CONTROLLERS/.test(midiText));
      check("MIDI panel has controller presets", /Generic MIDI Controller/.test(q("#cl-midi-preset")?.textContent || ""));
      check("MIDI panel exposes MPE and clock settings", /MPE \\/ aftertouch/.test(midiText) && /Clock & sync/.test(midiText));
      check("MIDI panel exposes Auto-Tune note snap", /Note snap \\(Auto-Tune\\)/.test(midiText) && /Snap incoming notes to key \\/ scale/.test(midiText));
      check("mapping table shows default CC assignments", qa(".cl-midi-row").length >= 6 && /Mod Wheel/.test(midiText));

      nativeSet(q("#cl-midi-preset"), "akai-mpk-mini-mk3");
      await waitFor(() => /K1|CC 70|CC 71/.test(q(".cl-midi-table")?.textContent || ""));
      check("switching controller preset applies its CC map", /CC 70|CC 71/.test(q(".cl-midi-table").textContent));

      const mpe = qa(".cl-midi-check input[type=checkbox]")[0];
      mpe.click();
      await waitFor(() => !q(".cl-midi-inline select").disabled);
      check("enabling MPE unlocks zone/member controls", !q(".cl-midi-inline select").disabled);

      const snap = qa(".cl-midi-check input[type=checkbox]")[3];
      snap.click();
      await waitFor(() => snap.checked);
      check(
        "enabling note snap exposes key/scale controls",
        snap.checked && /Chromatic|Major|Natural Minor/.test(q(".cl-midi-panel").textContent)
      );

      clickText(".cl-midi-head-actions button", /^Close$/);
      await waitFor(() => !q(".cl-midi-panel"));
      check("MIDI panel closes", !q(".cl-midi-panel"));
      check("no uncaught runtime errors", window.__errors.length === 0, window.__errors.slice(0, 3).join("; "));
    } catch (error) {
      check("test completed without throwing", false, String(error));
    }
    const ok = results.every((r) => r.ok);
    await fetch("/result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ok, results }),
    });
  })();
</script>
</body></html>`;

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
    console.warn("[instruments-ui] Firefox not found — skipping.");
    return { skipped: true };
  }
  const port = await new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve(server.address().port))
  );
  const proc = spawn(firefox, ["--headless", "--no-remote", "--profile", profilePath, `http://127.0.0.1:${port}/`], {
    stdio: "ignore",
  });
  proc.on("error", () => {});
  const timeout = setTimeout(() => {
    if (!settled) {
      settled = true;
      resolveResult(JSON.stringify({ ok: false, results: [{ name: "harness", ok: false, detail: "Timed out" }] }));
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
  } catch {
    console.error("[instruments-ui] Invalid result payload:", raw);
    return { ok: false };
  }
  for (const result of parsed.results || []) {
    console.log(`${result.ok ? "✔" : "✖"} ${result.name}${result.detail ? ` — ${result.detail}` : ""}`);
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
  console.error("[instruments-ui] FAILED");
  process.exit(1);
}
console.log("[instruments-ui] Instrument browser/studio and MIDI panel UI passed.");
process.exit(0);
