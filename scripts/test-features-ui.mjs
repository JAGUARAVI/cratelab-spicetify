import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const bundlePath = path.join(root, "dist", "dev", "dev-bundle.js");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-features-ui-"));
const profilePath = path.join(tmp, "profile");
fs.mkdirSync(profilePath, { recursive: true });

const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body,#root{margin:0;padding:0;width:100%;height:100%;background:#0b0c10;color:#e8eaf0;overflow:auto;}</style></head>
<body><div id="root"></div>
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
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  };
  (async () => {
    const results = [];
    const check = (name, ok, detail = "") => results.push({ name, ok: !!ok, detail: String(detail) });
    try {
      await waitFor(() => q(".cl-topbar"));
      check("sampler track bar visible", !!q('[data-testid="sampler-track-bar"]'));
      clickText("button", /^Demo Loop$/);
      await waitFor(() => qa(".cl-pad").length > 0, 12000);
      check("demo loads chops into main sampler", qa(".cl-slice-list-row").length === 16, "rows=" + qa(".cl-slice-list-row").length);
      clickText('[data-testid="sampler-track-bar"] button', /\\+ Sampler/);
      await waitFor(() => qa('[data-testid="sampler-track-bar"] select option').length === 2);
      await waitFor(() => qa(".cl-slice-list-row").length === 0);
      check("second sampler track starts empty", /0 chops/.test(q('.cl-sampler-track-meta')?.textContent || ""), q('.cl-sampler-track-meta')?.textContent || "");
      clickText("button", /^Demo Loop$/);
      await waitFor(() => qa(".cl-slice-list-row").length === 16, 12000);

      // Edit slice 1 ordinal to 5 -> swaps with slice 5
      const ord = q('.cl-slice-identity input[type="number"]');
      nativeSet(ord, "5");
      await waitFor(() => {
        const rows = qa(".cl-slice-list-row");
        return rows[0] && /#5/.test(rows[0].textContent) && /Chop 1/.test(rows[0].textContent);
      });
      const rowsAfterOrd = qa(".cl-slice-list-row");
      check("slice ordinal edit renumbers and swaps owner",
        /#5/.test(rowsAfterOrd[0].textContent) && /Chop 1/.test(rowsAfterOrd[0].textContent) &&
        /#1/.test(rowsAfterOrd[4].textContent) && /Chop 5/.test(rowsAfterOrd[4].textContent),
        rowsAfterOrd[0].textContent + " | " + rowsAfterOrd[4].textContent);

      // Edit trigger key: slice 1 ('1') -> '2' swaps with slice 2 ('2')
      const keyInput = q('.cl-slice-identity .cl-key-input');
      keyInput.focus();
      nativeSet(keyInput, "2");
      await waitFor(() => qa(".cl-slice-list-row")[0].querySelector(".cl-slice-list-key")?.textContent.trim() === "2");
      const rowsAfterKey = qa(".cl-slice-list-row");
      check("slice trigger key assigns and swaps owners",
        rowsAfterKey[0].querySelector(".cl-slice-list-key").textContent.trim() === "2" &&
        rowsAfterKey[1].querySelector(".cl-slice-list-key").textContent.trim() === "1",
        rowsAfterKey[0].textContent + " | " + rowsAfterKey[1].textContent);
      clickText('.cl-slice-identity button', /^Clear key$/);
      await waitFor(() => qa(".cl-slice-list-row")[0].querySelector(".cl-slice-list-key")?.textContent.trim() === "—");
      check("clear trigger key removes binding", q(".cl-slice-identity .cl-key-input").value === "");

      // Switch to first sampler track: its bank must be untouched
      const sel = q('[data-testid="sampler-track-bar"] select');
      const firstId = sel.options[0].value;
      nativeSet(sel, firstId);
      await waitFor(() => {
        const rows = qa(".cl-slice-list-row");
        return rows[0] && /#1/.test(rows[0].textContent) && rows[0].querySelector(".cl-slice-list-key")?.textContent.trim() === "1";
      });
      check("first sampler track keeps independent chop bank", /#1/.test(qa(".cl-slice-list-row")[0].textContent));
      // Switch back to second and confirm edits persist
      const secondId = [...sel.options].find((o) => o.value !== firstId).value;
      nativeSet(sel, secondId);
      await waitFor(() => {
        const rows = qa(".cl-slice-list-row");
        return rows[0] && /#5/.test(rows[0].textContent) && rows[0].querySelector(".cl-slice-list-key")?.textContent.trim() === "—";
      });
      check("second sampler track resumes its edited bank", true);

      // FX preset flavors present and addable
      clickText(".cl-tab", /Node FX/);
      await waitFor(() => q(".cl-node-palette"));
      check("FX library includes Preset Flavors", /Preset Flavors/.test(q(".cl-node-palette").textContent));
      const halfBtn = qa(".cl-palette-btn").find((b) => /Half-Time Pump/.test(b.textContent));
      check("FX library lists Half-Time Pump", !!halfBtn);
      const nodeCountBefore = qa(".cl-fx-node").length;
      halfBtn.click();
      await waitFor(() => qa(".cl-fx-node").length === nodeCountBefore + 1);
      check("Half-Time Pump adds an FX node", qa(".cl-fx-node").some((n) => /Half-Time Pump/.test(n.textContent)));

      // Sequencer: add chop event then drag lane block
      clickText(".cl-tab", /Sequencer/);
      await waitFor(() => q(".cl-daw-wrap") && q(".cl-chop-timeline"));
      const chopTl = q(".cl-chop-timeline");
      const tlRect = chopTl.getBoundingClientRect();
      const blocksBefore = qa(".cl-lane-block").length;
      chopTl.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: tlRect.left + tlRect.width * 0.25, clientY: tlRect.top + tlRect.height * 0.5 }));
      await waitFor(() => qa(".cl-lane-block").length > blocksBefore);
      check("chop timeline click adds a lane block", qa(".cl-lane-block").length === blocksBefore + 1, "blocks=" + qa(".cl-lane-block").length);
      const block = qa(".cl-lane-block").find((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.left > 0;
      }) || qa(".cl-lane-block")[0];
      const leftBefore = block.style.left;
      const br = block.getBoundingClientRect();
      block.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: br.left + 4, clientY: br.top + br.height / 2, button: 0 }));
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: br.left + 90, clientY: br.top + br.height / 2 }));
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: br.left + 90, clientY: br.top + br.height / 2 }));
      await waitFor(() => qa(".cl-lane-block")[0] && qa(".cl-lane-block").some((b) => b.style.left !== leftBefore), 4000).catch(() => {});
      const leftAfter = qa(".cl-lane-block").find((b) => b.style.left !== leftBefore)?.style.left || leftBefore;
      check("lane block drag moves chop", leftAfter !== leftBefore, leftBefore + " -> " + leftAfter);
      if (q('.cl-lane-block-resize')) {
        const resBlock = qa(".cl-lane-block").find((b) => b.querySelector(".cl-lane-block-resize"));
        const widthBefore = resBlock.style.width;
        const rr = resBlock.getBoundingClientRect();
        const handle = resBlock.querySelector(".cl-lane-block-resize");
        handle.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX: rr.right - 2, clientY: rr.top + 5, button: 0 }));
        window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: rr.right + 50, clientY: rr.top + 5 }));
        window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: rr.right + 50, clientY: rr.top + 5 }));
        await waitFor(() => resBlock.style.width !== widthBefore, 3000).catch(() => {});
        check("lane block resize changes length", resBlock.style.width !== widthBefore, widthBefore + " -> " + resBlock.style.width);
      }
    } catch (err) {
      check("test script completed", false, String(err && err.stack || err));
    }
    const errors = window.__errors.slice(0, 6);
    const ok = results.length > 0 && results.every((r) => r.ok) && errors.length === 0;
    fetch("/result", { method: "POST", body: JSON.stringify({ ok, results, errors }) });
  })();
</script></body></html>`;

let resolveResult;
let settled = false;
const resultPromise = new Promise((resolve) => (resolveResult = resolve));
const server = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/result") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.writeHead(200); res.end("ok");
      if (!settled) { settled = true; resolveResult(body); }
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
const firefox = ["firefox", "/usr/bin/firefox", "/snap/bin/firefox"].find((c) => { try { execFileSync(c, ["--version"], { stdio: "ignore", timeout: 10000 }); return true; } catch { return false; } });
if (!firefox) {
  console.warn("[features-ui] Firefox not found — skipping feature UI test.");
  server.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  process.exit(0);
}
const port = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const url = `http://127.0.0.1:${port}/?tab=sampler`;
if (!fs.existsSync(bundlePath)) {
  console.error("[features-ui] dist/dev/dev-bundle.js missing — run `npm run build` first.");
  process.exit(1);
}
const proc = spawn(firefox, ["--headless", "--no-remote", "--profile", profilePath, url], { stdio: "ignore" });
proc.on("error", () => {});
const timer = setTimeout(() => { if (!settled) { settled = true; resolveResult(JSON.stringify({ ok: false, results: [{ name: "timeout", ok: false, detail: "timeout" }], errors: [] })); } }, 90000);
const raw = await resultPromise;
clearTimeout(timer);
try { proc.kill(); } catch {}
server.close();
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
const data = JSON.parse(raw);
for (const r of data.results) console.log(`${r.ok ? "✔" : "✖"} ${r.name}${r.detail ? " — " + r.detail : ""}`);
if (data.errors?.length) console.log("PAGE ERRORS:", data.errors);
console.log(data.ok ? "[features-ui] Sampler, slice labels, FX flavors and drag test passed." : "[features-ui] FAILED");
process.exit(data.ok ? 0 : 1);
