#!/usr/bin/env node
/**
 * Headless browser test for sample intelligence (Analyze tab) and the delivery
 * export dialog.
 *
 * Exercises the real React handlers in Firefox: load a library loop, run
 * analysis, inspect BPM/key/collections, open the export dialog, verify the
 * MP3 blocker is shown as unavailable and export both FLAC and WAV through the
 * in-browser encoders. Run with `npm run test:analysis-ui` after `npm run build`.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const bundlePath = path.join(root, "dist", "dev", "dev-bundle.js");
if (!fs.existsSync(bundlePath)) {
  console.error("[analysis-ui-test] dist/dev/dev-bundle.js missing — run `npm run build` first.");
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-analysis-ui-"));
const profilePath = path.join(tmp, "profile");
fs.mkdirSync(profilePath, { recursive: true });

const html = `<!doctype html><html><head><meta charset="utf-8">
<style>html,body,#root{margin:0;padding:0;width:100%;height:100%;background:#0b0c10;color:#e8eaf0;overflow:auto;}</style>
</head>
<body><div id="root"></div>
<script>
  // Never talk to a live hub during the test: reroute the capture bridge to an
  // unreachable port so exports take the local download path.
  window.__CRATELAB_SESSION_API__ = "http://127.0.0.1:1";
  (() => {
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : (input && input.url) || "";
      if (url.includes("127.0.0.1:47891")) return Promise.reject(new Error("hub blocked in UI test"));
      return realFetch(input, init);
    };
    const RealWS = window.WebSocket;
    window.WebSocket = function (url, protocols) {
      const target = String(url).includes("127.0.0.1:47891") ? "ws://127.0.0.1:1" : url;
      return protocols ? new RealWS(target, protocols) : new RealWS(target);
    };
    window.WebSocket.prototype = RealWS.prototype;
  })();
</script>
<script>
  window.__errors = [];
  window.addEventListener("error", (e) => window.__errors.push(String(e.error || e.message)));
  window.addEventListener("unhandledrejection", (e) => window.__errors.push(String(e.reason)));
  // Capture downloads without leaving the page.
  window.__downloads = [];
  HTMLAnchorElement.prototype.click = function () {
    const record = { name: this.download || "", href: this.href || "", type: "", size: 0 };
    window.__downloads.push(record);
    if (record.href.startsWith("blob:")) {
      fetch(record.href).then((r) => r.blob()).then((blob) => {
        record.type = blob.type;
        record.size = blob.size;
      }).catch(() => {});
    }
  };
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
    throw new Error("waitFor timeout: " + fn.toString().slice(0, 80));
  };
  const clickText = (sel, re) => {
    const el = qa(sel).find((e) => re.test((e.textContent || "").trim()));
    if (!el) throw new Error("element not found: " + re);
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
      check("app shell mounts", true);

      // 1. Load a library loop so the analysis runs on real content.
      clickText(".cl-tab", /^Library$/);
      const search = await waitFor(() => q('input[aria-label="Search samples"]'), 8000);
      nativeSet(search, "House Drums");
      const row = await waitFor(() => qa(".cl-lib-row").find((r) => /House Drums/i.test(r.textContent || "")), 8000);
      row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      await waitFor(() => /House Drums/.test(q(".cl-topbar")?.textContent || ""), 8000);
      check("library loop loads into the sampler", /House Drums/.test(q(".cl-topbar")?.textContent || ""), (q(".cl-topbar")?.textContent || "").replace(/\s+/g, " ").slice(0, 80));

      // 2. Analyze tab.
      clickText(".cl-tab", /^Analyze$/);
      await waitFor(() => q(".cl-analysis"), 8000);
      check("analyze tab mounts", true);
      clickText(".cl-analysis-actions button", /Analyse sample/);
      const bpmEl = await waitFor(() => {
        const el = q('[data-testid="analysis-bpm"]');
        return el && /\\d/.test(el.textContent || "") ? el : null;
      }, 15000);
      const bpmText = bpmEl.textContent.trim();
      const bpm = parseFloat(bpmText);
      check("analysis reports the loop BPM from metadata-hinted detection", Math.abs(bpm - 124) <= 1.5, bpmText);
      const keyText = q('[data-testid="analysis-key"]')?.textContent?.trim() || "";
      // The loop is drums-only: no pitched content means no key must be invented.
      check("drum-only loop reports no invented key", keyText.length > 0 && /^[—-]$/.test(keyText), keyText);
      const tags = qa(".cl-analysis-tags .cl-tag").map((t) => t.textContent.trim());
      check("auto tags are rendered", tags.length >= 2, tags.join(","));
      check("loop tag is present", tags.includes("loop"), tags.join(","));
      const facts = q(".cl-analysis-facts")?.textContent || "";
      check("detection facts include groove and loudness", /swing/.test(facts) && /RMS/.test(facts), facts.replace(/\\s+/g, " ").slice(0, 120));
      check("waveform overlay canvas rendered", (q(".cl-analysis-canvas")?.width || 0) > 10);

      // 3. Export dialog.
      const openExport = await waitFor(() => q('[data-testid="open-export"]'), 6000);
      openExport.click();
      await waitFor(() => q(".cl-export-dialog"), 6000);
      const formats = qa(".cl-export-format").map((el) => (el.textContent || "").trim());
      check("export dialog lists WAV/FLAC formats", formats.some((f) => /WAV 24-bit/.test(f)) && formats.some((f) => /FLAC 16-bit/.test(f)), formats.join(" | ").slice(0, 200));
      const mp3Input = q('input[name="export-format"][value="mp3"]');
      check("MP3 is offered as disabled, not faked", mp3Input && mp3Input.disabled === true, mp3Input ? "disabled" : "missing");
      const mp3Title = q('input[name="export-format"][value="mp3"]')?.closest("label")?.getAttribute("title") || "";
      check("MP3 blocker explains the licence/technical reason", /LGPL/i.test(mp3Title), mp3Title.slice(0, 120));
      const preview = q('[data-testid="export-filename-preview"]')?.textContent?.trim() || "";
      check("batch naming preview renders a filename", /_\\d+bpm_/.test(preview), preview);
      // Metadata field edit updates the filename template output.
      const titleInput = qa(".cl-export-field").find((f) => /Title/.test(f.textContent || ""))?.querySelector("input");
      if (titleInput) nativeSet(titleInput, "UI Export");

      // FLAC export through the real render -> encode path.
      const flacRadio = q('input[name="export-format"][value="flac16"]');
      flacRadio.click();
      await waitFor(() => flacRadio.checked, 3000);
      q('[data-testid="export-submit"]').click();
      const report = await waitFor(() => q('[data-testid="export-report"]'), 30000);
      const reportText = report.textContent || "";
      check("FLAC export completes and reports measurements", /dBTP/.test(reportText) && /native/.test(reportText), reportText.replace(/\\s+/g, " ").slice(0, 160));
      await waitFor(() => (window.__downloads || []).some((d) => d.type === "audio/flac" && d.size > 1000), 5000);
      const downloads = window.__downloads || [];
      check("FLAC download was produced", downloads.some((d) => d.type === "audio/flac" && d.size > 1000), JSON.stringify(downloads.slice(-3)));

      // WAV 16-bit export.
      const wavRadio = q('input[name="export-format"][value="wav16"]');
      wavRadio.click();
      await waitFor(() => wavRadio.checked, 3000);
      q('[data-testid="export-submit"]').click();
      await waitFor(() => (window.__downloads || []).some((d) => d.type === "audio/wav" && d.size > 1000), 30000);
      check("WAV export download produced a real WAV blob", true, JSON.stringify((window.__downloads || []).slice(-2)));
      clickText(".cl-export-head button", /Close/);
      await waitFor(() => !q(".cl-export-dialog"), 3000);
      check("export dialog closes", true);

      // 4. Apply the detected BPM to the project.
      clickText(".cl-analysis-buttons button", /Apply/);
      await waitFor(() => /Project tempo set/i.test(q(".cl-status-text")?.textContent || ""), 4000);
      check("apply BPM writes the detected tempo to the project", true, q(".cl-status-text")?.textContent?.slice(0, 80));

      const errors = (window.__errors || []).slice(0, 4);
      check("no runtime errors", errors.length === 0, errors.join("; "));
      const ok = results.every((r) => r.ok);
      fetch("/result", { method: "POST", body: JSON.stringify({ ok, results }) });
    } catch (err) {
      fetch("/result", {
        method: "POST",
        body: JSON.stringify({
          ok: false,
          results: [
            ...results,
            {
              name: "harness",
              ok: false,
              detail:
                String(err && err.message || err) +
                " | tabs=" + qa(".cl-tab").map((t) => t.textContent.trim()).join(",") +
                " rows=" + qa(".cl-lib-row").length +
                " status=" + (q(".cl-status-text")?.textContent || "") +
                " body=" + (document.body.innerText || "").replace(/\\s+/g, " ").slice(0, 300),
            },
          ],
        }),
      });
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
    console.warn("[analysis-ui-test] Firefox not found — skipping UI test.");
    return { skipped: true };
  }
  const port = await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
  const url = `http://127.0.0.1:${port}/?tab=library`;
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
          results: [{ name: "analysis UI", ok: false, detail: "timeout waiting for UI" }],
        })
      );
    }
  }, 120000);
  const raw = await resultPromise;
  clearTimeout(timeout);
  try {
    proc.kill("SIGKILL");
  } catch {}
  try {
    return JSON.parse(String(raw));
  } catch {
    return { ok: false, results: [{ name: "analysis UI", ok: false, detail: "invalid result payload" }] };
  } finally {
    try {
      server.close();
    } catch {}
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {}
  }
}

const result = await run();
if (result.skipped) {
  process.exit(0);
}
for (const item of result.results) {
  console.log(`${item.ok ? "✔" : "✖"} ${item.name}${item.detail ? ` — ${item.detail}` : ""}`);
}
if (!result.ok) {
  console.error("[analysis-ui-test] FAILED");
  process.exit(1);
}
console.log("[analysis-ui-test] OK");
