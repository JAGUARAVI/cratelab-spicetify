#!/usr/bin/env node
/**
 * Headless UI smoke test for the routing workstream: group buses, VCA strips,
 * the routing matrix and drum multi-out.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const bundlePath = path.join(root, "dist", "dev", "dev-bundle.js");
if (!fs.existsSync(bundlePath)) {
  console.error("[routing-ui] dist/dev/dev-bundle.js missing — run `npm run build` first.");
  process.exit(1);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-routing-ui-"));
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
    if (!el) throw new Error("element not found: " + re);
    el.click();
    return el;
  };
  const nativeSet = (el, value) => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, String(value));
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  };
  const rowFor = (name) =>
    qa(".cl-routing-matrix tbody tr").find((row) =>
      ((row.querySelector("th") || {}).textContent || "").includes(name)
    );
  const commitNumber = async (input, value) => {
    input.focus();
    await wait(40);
    nativeSet(input, value);
    await wait(40);
    input.blur();
    await wait(120);
  };
  (async () => {
    const results = [];
    const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail: String(detail) });
    try {
      await waitFor(() => q(".cl-topbar"));
      clickText(".cl-tab", /^Mixer$/);
      await waitFor(() => q(".cl-mixer"), 8000);
      check("mix console mounts", !!q(".cl-mixer"));
      check("routing matrix is present", !!q(".cl-routing-matrix"));
      check("group/VCA add controls exist", !!qa("button").find((b) => /^\\+ Group$/.test((b.textContent || "").trim())) && !!qa("button").find((b) => /^\\+ VCA$/.test((b.textContent || "").trim())));

      clickText("button", /^\\+ Group$/);
      await waitFor(() => qa(".cl-mix-group-strip").length === 1, 5000);
      check("adding a group creates a group strip", qa(".cl-mix-group-strip").length === 1);
      const groupName = q(".cl-mix-group-strip input[aria-label='Group name']");
      check("group strip has an editable name", groupName && groupName.value === "Group 1", groupName?.value);
      check("matrix gains a group destination column", qa(".cl-routing-matrix thead th").some((th) => /Group 1/.test(th.textContent || "")));

      // Route the drum track to the new group (matrix cell gain 75%).
      const drumRow = rowFor("Main Drums");
      check("matrix lists the drum track", !!drumRow);
      const drumCells = drumRow ? qa(".cl-routing-cell input", drumRow) : [];
      check("matrix row has a master and group cell", drumCells.length === 2, "cells=" + drumCells.length);
      if (drumCells[1]) {
        await commitNumber(drumCells[1], "75");
        check("matrix cell accepts an explicit gain", Number(drumCells[1].value) === 75, "value=" + drumCells[1].value);
      }

      clickText("button", /^\\+ VCA$/);
      await waitFor(() => qa(".cl-mix-vca").length === 1, 5000);
      check("adding a VCA creates a VCA strip", qa(".cl-mix-vca").length === 1);
      const vcaMembers = q(".cl-mix-vca-members");
      check("VCA strip exposes members", !!vcaMembers);
      if (vcaMembers) {
        vcaMembers.open = true;
        await wait(60);
        const drumMember = qa(".cl-mix-vca-member-list label").find((label) =>
          /Main Drums/.test(label.textContent || "")
        );
        const box = drumMember ? q("input[type=checkbox]", drumMember) : null;
        check("VCA can include tracks", !!box);
        if (box) {
          box.click();
          await waitFor(() => q(".cl-mix-vca-count").textContent.trim() === "1", 3000);
          check("VCA member count updates", q(".cl-mix-vca-count").textContent.trim() === "1");
        }
      }

      // Mute propagation control lives on the group strip and reflects state.
      const groupStrip = q(".cl-mix-group-strip");
      const mute = groupStrip ? q("button[title='Mute group']", groupStrip) : null;
      check("group strip has mute", !!mute);
      if (mute) {
        mute.click();
        await waitFor(() => q(".cl-mix-group-strip.muted"), 3000);
        check("group mute state propagates to the strip", !!q(".cl-mix-group-strip.muted"));
        mute.click();
        await waitFor(() => !q(".cl-mix-group-strip.muted"), 3000);
        check("group mute toggles back", !q(".cl-mix-group-strip.muted"));
      }

      // Drum multi-out: route kick through the group.
      const kickSelect = q("select[aria-label='Main Drums kick output']");
      check("drum multi-out select exists", !!kickSelect);
      if (kickSelect) {
        const groupOption = [...kickSelect.options].find((o) => /Group 1/.test(o.textContent || ""));
        check("multi-out lists the group destination", !!groupOption, "options=" + kickSelect.options.length);
        if (groupOption) {
          nativeSet(kickSelect, groupOption.value);
          await waitFor(() => kickSelect.value === groupOption.value, 3000);
          check("multi-out assignment updates", kickSelect.value === groupOption.value);
          const laneGain = q("input[aria-label='Main Drums kick gain']");
          check("multi-out lane gain is editable", !!laneGain);
          if (laneGain) {
            await commitNumber(laneGain, "60");
            check("multi-out lane gain commits", Number(laneGain.value) === 60, "value=" + laneGain.value);
          }
        }
      }

      const errors = window.__errors.slice(0, 5);
      check("no runtime errors", errors.length === 0, errors.join("; "));
      fetch("/result", {
        method: "POST",
        body: JSON.stringify({ ok: results.every((r) => r.ok), results })
      });
    } catch (err) {
      results.push({ name: "routing ui flow", ok: false, detail: String(err?.message || err) });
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
    console.warn("[routing-ui] Firefox not found — skipping UI smoke test.");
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
          results: [{ name: "routing ui flow", ok: false, detail: "timeout waiting for UI" }],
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
    return { ok: false, results: [{ name: "routing ui flow", ok: false, detail: String(raw) }] };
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
  console.error("[routing-ui] FAILED");
  process.exit(1);
}
console.log("[routing-ui] Routing matrix/group UI smoke test passed.");
process.exit(0);
