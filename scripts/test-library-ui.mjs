#!/usr/bin/env node
/**
 * Headless Library layout smoke test. The sidebar used to place Smart
 * collections outside its scroll container, which pushed the import actions
 * over the navigation rows. This asserts the scroll pane owns the navigation
 * and the action bar never overlaps it.
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const bundlePath = path.join(root, "dist", "dev", "dev-bundle.js");
if (!fs.existsSync(bundlePath)) {
  console.error("[library-ui] dist/dev/dev-bundle.js missing — run `npm run build` first.");
  process.exit(1);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dawgify-library-ui-"));
const profilePath = path.join(tmp, "profile");
fs.mkdirSync(profilePath, { recursive: true });

const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body,#root{margin:0;padding:0;width:100%;height:100%;background:#0b0c10;color:#e8eaf0;overflow:auto;}</style></head>
<body><div id="root"></div>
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
  (async () => {
    const results = [];
    const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail: String(detail) });
    try {
      await waitFor(() => q(".cl-topbar"));
      const tab = qa(".cl-tab").find((el) => /^Library$/.test((el.textContent || "").trim()));
      tab?.click();
      await waitFor(() => q(".cl-lib"));
      await waitFor(() => qa(".cl-lib-side-scroll .cl-lib-nav").length >= 3);
      const scroll = q(".cl-lib-side-scroll");
      const actions = q(".cl-lib-side-actions");
      const side = q(".cl-lib-side");
      const navRows = qa(".cl-lib-side-scroll .cl-lib-nav");
      const rect = (el) => el.getBoundingClientRect();
      const scrollRect = rect(scroll);
      const actionsRect = rect(actions);
      const sideRect = rect(side);
      const overlaps = (a, b) =>
        !(a.bottom <= b.top + 1 || b.bottom <= a.top + 1) &&
        !(a.right <= b.left + 1 || b.right <= a.left + 1);
      const navOverlap = navRows.some((row) => overlaps(rect(row), actionsRect));
      check("Library sidebar renders its navigation", navRows.length >= 3, "rows=" + navRows.length);
      check(
        "Library scroll pane has usable height",
        scrollRect.height > 80,
        "scroll=" + Math.round(scrollRect.height) + " side=" + Math.round(sideRect.height)
      );
      check(
        "Library import actions never overlap navigation",
        !navOverlap && actionsRect.top >= scrollRect.bottom - 1,
        "navOverlap=" + navOverlap +
          " actionsTop=" + Math.round(actionsRect.top) +
          " scrollBottom=" + Math.round(scrollRect.bottom)
      );
      check(
        "Smart collections live inside the scrolling sidebar",
        !/Smart collections/.test(side.textContent || "") || /Smart collections/.test(scroll.textContent || "")
      );
      check(
        "All three import actions are available",
        qa(".cl-lib-side-actions button").length >= 3,
        "buttons=" + qa(".cl-lib-side-actions button").length
      );
      check("no uncaught runtime errors", window.__errors.length === 0, window.__errors.slice(0, 3).join("; "));
      fetch("/result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: results.every((item) => item.ok), results }),
      });
    } catch (error) {
      fetch("/result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ok: false,
          results: [...results, { name: "library flow", ok: false, detail: String(error?.message || error) }],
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
const firefox = ["firefox", "/usr/bin/firefox", "/snap/bin/firefox"].find((candidate) => {
  try {
    execFileSync(candidate, ["--version"], { stdio: "ignore", timeout: 10000 });
    return true;
  } catch {
    return false;
  }
});
if (!firefox) {
  console.warn("[library-ui] Firefox not found — skipping.");
  server.close();
  process.exit(0);
}
const port = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const url = `http://127.0.0.1:${port}/?tab=library`;
const proc = spawn(firefox, ["--headless", "--no-remote", "--profile", profilePath, url], { stdio: "ignore" });
proc.on("error", () => {});
const timeout = setTimeout(() => {
  if (!settled) {
    settled = true;
    resolveResult(JSON.stringify({ ok: false, results: [{ name: "timeout", ok: false, detail: "timeout" }] }));
  }
}, 90000);
const raw = await resultPromise;
clearTimeout(timeout);
try { proc.kill("SIGKILL"); } catch {}
server.close();
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
const data = JSON.parse(String(raw));
for (const item of data.results) console.log(`${item.ok ? "✔" : "✖"} ${item.name}${item.detail ? " — " + item.detail : ""}`);
console.log(data.ok ? "[library-ui] Library sidebar layout passed." : "[library-ui] FAILED");
process.exit(data.ok ? 0 : 1);
