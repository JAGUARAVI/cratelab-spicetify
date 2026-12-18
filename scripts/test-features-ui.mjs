import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import net from "node:net";

const root = process.cwd();
const bundlePath = path.join(root, "dist", "dev", "dev-bundle.js");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dawgify-features-ui-"));
const profilePath = path.join(tmp, "profile");
fs.mkdirSync(profilePath, { recursive: true });

const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body,#root{margin:0;padding:0;width:100%;height:100%;background:#0b0c10;color:#e8eaf0;overflow:auto;}</style></head>
<body><div id="root"></div>
<script>window.__DAWGIFY_SESSION_API__ = __SESSION_API__;</script>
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

      const previewButton = () => qa(".cl-control-strip button").find((b) => /^(Preview|Stop)$/.test((b.textContent || "").trim()));
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", key: " ", bubbles: true }));
      await waitFor(() => (previewButton()?.textContent || "").includes("Stop"), 4000);
      check("Space previews the active sample on the Sampler tab", (previewButton()?.textContent || "").includes("Stop"), previewButton()?.textContent || "");
      window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", key: " ", bubbles: true }));
      await waitFor(() => (previewButton()?.textContent || "").includes("Preview"), 4000);
      check("Space stops the sample preview", (previewButton()?.textContent || "").includes("Preview"), previewButton()?.textContent || "");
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

      // Real granular mode + non-destructive sample tools.
      clickText('[data-testid="sampler-track-bar"] button', /^Granular$/);
      await waitFor(() => q(".cl-map-granular"), 4000);
      const granularToggle = q('.cl-map-granular input[type="checkbox"]');
      check(
        "Granular button enables the selected zone and opens the mapping editor",
        !!granularToggle && granularToggle.checked,
        granularToggle ? "checked=" + granularToggle.checked : "no toggle"
      );
      const granularMode = q('.cl-map-granular select');
      if (granularMode) {
        nativeSet(granularMode, "scan");
        await waitFor(() => granularMode.value === "scan");
      }
      check(
        "granular mode, grain and pan controls are wired",
        granularMode?.value === "scan" &&
          /Grain/.test(q(".cl-map-granular")?.textContent || "") &&
          /Scan speed/.test(q(".cl-map-granular")?.textContent || "") &&
          /Pan spread/.test(q(".cl-map-granular")?.textContent || ""),
        granularMode?.value || "missing mode"
      );
      const tools = q('[data-testid="sampler-tools-panel"]');
      check(
        "sample tools panel exposes time, pitch, formant and resample commands",
        !!tools && /WSOLA/.test(tools.textContent || "") && /Phase vocoder/.test(tools.textContent || "") &&
          /Add pitch/.test(tools.textContent || "") && /Add formant/.test(tools.textContent || "") &&
          /Add dither/.test(tools.textContent || "") && /TPDF/.test(tools.textContent || "") &&
          /Render as new asset/.test(tools.textContent || "")
      );
      clickText('[data-testid="sampler-tools-panel"] button', /^Add pitch$/);
      await waitFor(() => /Pitch/.test(q(".cl-tools-commands")?.textContent || ""), 3000);
      check(
        "non-destructive command stack records an edit without touching the source",
        /1 command/.test(q(".cl-tools-readout")?.textContent || "") &&
          /Pitch/.test(q(".cl-tools-commands")?.textContent || ""),
        q(".cl-tools-readout")?.textContent || "missing readout"
      );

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

      // Composition: chord track generation, pad perform and undo/redo.
      const chordSection = await waitFor(() => q(".cl-chord-section"), 8000);
      const generateChords = qa(".cl-chord-section button").find((b) => /^Generate$/.test((b.textContent || "").trim()));
      check(
        "chord track panel renders with pad perform",
        !!chordSection && !!generateChords && qa(".cl-chord-pad").length >= 7,
        "pads=" + qa(".cl-chord-pad").length
      );
      if (generateChords && !generateChords.disabled) {
        generateChords.click();
        await waitFor(() => qa(".cl-chord-chip").length >= 4, 8000).catch(() => {});
      }
      check("Generate writes chord events to the chord lane", qa(".cl-chord-chip").length >= 4,
        "chords=" + qa(".cl-chord-chip").length);
      const firstChordPad = qa(".cl-chord-pad")[0];
      if (firstChordPad) firstChordPad.click();
      check("chord pad perform buttons are interactive", !!firstChordPad && !firstChordPad.disabled);

      const chordsAfterGenerate = qa(".cl-chord-chip").length;
      const undoBtn = q('button[aria-label="Undo"]');
      const redoBtn = q('button[aria-label="Redo"]');
      if (undoBtn && chordsAfterGenerate > 0) undoBtn.click();
      await waitFor(() => qa(".cl-chord-chip").length === 0, 5000).catch(() => {});
      const chordsAfterUndo = qa(".cl-chord-chip").length;
      if (redoBtn && !redoBtn.disabled) redoBtn.click();
      await waitFor(() => qa(".cl-chord-chip").length === chordsAfterGenerate, 5000).catch(() => {});
      const chordsAfterRedo = qa(".cl-chord-chip").length;
      check(
        "generated chords undo and redo cleanly",
        chordsAfterGenerate > 0 && chordsAfterUndo === 0 && chordsAfterRedo === chordsAfterGenerate,
        "after=" + chordsAfterGenerate + " undo=" + chordsAfterUndo + " redo=" + chordsAfterRedo
      );

      // Automation modes, clips and macro knobs are real, interactive controls.
      const autoPanel = await waitFor(() => q(".cl-auto-mod"), 8000);
      const modeSelect = qa(".cl-auto-mod select").find((sel) =>
        [...sel.options].some((o) => o.value === "latch")
      );
      check(
        "automation mode selector exposes read/write/latch/touch/trim",
        !!autoPanel && !!modeSelect &&
          ["read", "write", "latch", "touch", "trim"].every((m) => [...modeSelect.options].some((o) => o.value === m)),
        modeSelect ? [...modeSelect.options].map((o) => o.value).join(",") : "missing"
      );
      if (modeSelect) {
        nativeSet(modeSelect, "touch");
        await waitFor(() => modeSelect.value === "touch", 3000).catch(() => {});
        nativeSet(modeSelect, "read");
      }
      const macroButton = qa(".cl-auto-mod button").find((b) => /^\\+ Macro$/.test((b.textContent || "").trim()));
      if (macroButton) macroButton.click();
      await waitFor(() => qa(".cl-macro-card").length > 0, 4000).catch(() => {});
      check("macro knob cards can be created", qa(".cl-macro-card").length > 0, "macros=" + qa(".cl-macro-card").length);
      const clipButton = qa(".cl-auto-mod button").find((b) => /^\\+ Clip at/.test((b.textContent || "").trim()));
      if (clipButton) clipButton.click();
      await waitFor(() => qa(".cl-auto-clip-card").length > 0, 4000).catch(() => {});
      check("automation clips can be created and edited", qa(".cl-auto-clip-card").length > 0,
        "clips=" + qa(".cl-auto-clip-card").length);

      // Cache panel is collapsed by default; open it from the transport toolbar.
      const cacheTrigger = qa(".cl-daw-transport button").find((b) => /^Cache /.test((b.textContent || "").trim()));
      if (cacheTrigger && !q("#cl-cache-panel")) cacheTrigger.click();
      await waitFor(() => q(".cl-render-status") && q(".cl-ready-map"), 5000);
      const renderSelects = qa(".cl-render-select");
      const freezeButtons = qa(".cl-track-freeze");
      check(
        "render status bar and ready map are visible",
        !!q(".cl-render-status") && !!q(".cl-ready-map") &&
          /Render full/.test(q(".cl-render-status").textContent || "") &&
          /Render sections/.test(q(".cl-render-status").textContent || ""),
        (q(".cl-render-status")?.textContent || "").slice(0, 90)
      );
      check(
        "render quality and chunk selects are wired",
        renderSelects.length >= 2 &&
          [...renderSelects[0].options].some((o) => o.value === "draft") &&
          [...renderSelects[0].options].some((o) => o.value === "studio") &&
          [...renderSelects[1].options].some((o) => o.value === "4"),
        renderSelects.map((s) => s.value).join("/")
      );
      check(
        "track freeze controls render on arrangement tracks",
        freezeButtons.length >= 4 &&
          freezeButtons.every((b) => /Freeze/.test(b.getAttribute("aria-label") || "") && b.getAttribute("data-freeze-state") === "live"),
        "buttons=" + freezeButtons.length
      );

      // Changing the render quality invalidates the cache; the background job
      // should refill it and playback should automatically use cached sections.
      await wait(500);
      nativeSet(renderSelects[0], "draft");
      await waitFor(() => qa(".cl-render-select")[0]?.value === "draft", 3000);
      await waitFor(
        () =>
          q(".cl-ready-seg.is-ready") &&
          (q(".cl-render-status")?.textContent || "").includes("Cached playback") &&
          (q(".cl-render-status")?.textContent || "").includes("1/1 sections"),
        20000
      );
      const autoStatus = q(".cl-render-status")?.textContent || "";
      const autoCacheText = q(".cl-render-cache strong")?.textContent || "0 B";
      check(
        "auto render caches sections and auto-selects cached playback",
        qa(".cl-ready-seg.is-ready").length >= 1 &&
          autoStatus.includes("Cached playback · 1/1 sections") &&
          autoCacheText !== "0 B" &&
          q(".cl-render-auto")?.getAttribute("aria-pressed") === "true",
        autoStatus.slice(0, 110) + " cache=" + autoCacheText
      );

      // Clearing the cache suppresses the idle auto-render timer. Pressing Play
      // should still fill the cache in the background while live playback runs.
      clickText(".cl-render-status button", /^Clear cache$/);
      await waitFor(
        () =>
          qa(".cl-ready-seg.is-ready").length === 0 &&
          (q(".cl-render-cache strong")?.textContent || "") === "0 B",
        4000
      );
      const playBeat = q('.cl-daw-transport .cl-transport-play');
      check("transport play control is available", !!playBeat);
      playBeat.click();
      await waitFor(() => q('.cl-daw-transport [aria-label="Pause playback"]'), 4000);
      await wait(150);
      const stopBeat = q('.cl-daw-transport [aria-label="Pause playback"]');
      if (stopBeat) stopBeat.click();
      await waitFor(
        () =>
          q(".cl-ready-seg.is-ready") &&
          (q(".cl-render-status")?.textContent || "").includes("Cached playback · 1/1 sections") &&
          (q(".cl-render-cache strong")?.textContent || "0 B") !== "0 B",
        20000
      );
      check(
        "pressing Play saves the arrangement to the render cache",
        qa(".cl-ready-seg.is-ready").length >= 1 &&
          (q(".cl-render-cache strong")?.textContent || "0 B") !== "0 B",
        "cache=" + (q(".cl-render-cache strong")?.textContent || "0 B")
      );

      // Clear again and verify the manual Render sections button still works.
      clickText(".cl-render-status button", /^Clear cache$/);
      await waitFor(
        () =>
          qa(".cl-ready-seg.is-ready").length === 0 &&
          (q(".cl-render-cache strong")?.textContent || "") === "0 B",
        4000
      );
      clickText(".cl-render-status button", /^Render sections$/);
      await waitFor(
        () =>
          q(".cl-ready-seg.is-ready") &&
          (q(".cl-render-status")?.textContent || "").includes("Cached playback · 1/1 sections") &&
          (q(".cl-render-cache strong")?.textContent || "0 B") !== "0 B",
        20000
      );
      const readyStatus = q(".cl-render-status")?.textContent || "";
      const cacheText = q(".cl-render-cache strong")?.textContent || "0 B";
      check(
        "manual render sections completes after clearing cache",
        qa(".cl-ready-seg.is-ready").length >= 1 &&
          readyStatus.includes("Cached playback · 1/1 sections") &&
          cacheText !== "0 B",
        (q(".cl-ready-map")?.textContent || readyStatus).slice(0, 100) + " cache=" + cacheText
      );
      check(
        "valid cached sections are used automatically for playback",
        /Cached playback/.test(q(".cl-render-status")?.textContent || "") &&
          qa(".cl-ready-seg.is-ready").length >= 1,
        q(".cl-render-status")?.textContent?.slice(0, 80) || ""
      );

      // The rendered sections must also land in the persistent filesystem cache
      // with their section fingerprints, so a reload can validate and reuse them.
      // Cache flushes are async; poll briefly instead of assuming one fixed delay
      // (the full UI suite can be under load while the WAV write is in flight).
      let diskEntries = [];
      const cacheDeadline = Date.now() + 10000;
      while (Date.now() < cacheDeadline) {
        try {
          const res = await fetch(window.__DAWGIFY_SESSION_API__ + "/render-cache", { cache: "no-store" });
          const diskCache = await res.json();
          diskEntries = Array.isArray(diskCache?.entries) ? diskCache.entries : [];
          if (
            diskEntries.some(
              (e) => e && e.kind === "performance" && typeof e.fingerprint === "string" && e.fingerprint.length > 0
            )
          ) {
            break;
          }
        } catch {}
        await wait(250);
      }
      check(
        "rendered sections persist to disk with fingerprints",
        diskEntries.length >= 1 &&
          diskEntries.some(
            (e) => e && e.kind === "performance" && typeof e.fingerprint === "string" && e.fingerprint.length > 0
          ),
        "entries=" + diskEntries.length + " " + (diskEntries[0]?.id || "")
      );

      // Freeze a track through the track row control, then unfreeze it.
      const freezeBtn =
        qa(".cl-track-freeze").find((b) => /Moog 808 Bass/.test(b.getAttribute("aria-label") || "")) ||
        qa(".cl-track-freeze")[0];
      freezeBtn.click();
      await waitFor(() => freezeBtn.getAttribute("data-freeze-state") === "frozen", 15000);
      check(
        "track freeze renders a cached track and toggles frozen state",
        freezeBtn.getAttribute("data-freeze-state") === "frozen" &&
          freezeBtn.getAttribute("aria-pressed") === "true" &&
          /Unfreeze/.test(freezeBtn.getAttribute("aria-label") || ""),
        freezeBtn.getAttribute("title") || ""
      );
      freezeBtn.click();
      await waitFor(() => freezeBtn.getAttribute("data-freeze-state") === "live", 4000);
      check(
        "track unfreeze returns the track to live synthesis",
        freezeBtn.getAttribute("data-freeze-state") === "live" &&
          freezeBtn.getAttribute("aria-pressed") === "false",
        freezeBtn.getAttribute("title") || ""
      );

      // Saving the same name repeatedly creates a version history instead of clutter.
      Object.defineProperty(window, "prompt", { configurable: true, value: () => "Night Drive" });
      Object.defineProperty(window, "confirm", { configurable: true, value: () => true });
      clickText("button", /^Save Session$/);
      await waitFor(
        () => (q(".cl-session-summary")?.textContent || "").includes("Sessions (1)"),
        15000
      );
      const loadedChip = q('[data-testid="session-current"]');
      check(
        "loaded session name and saved state are visible",
        /Night Drive/.test(loadedChip?.textContent || "") && /Saved/.test(loadedChip?.textContent || ""),
        loadedChip?.textContent || "missing session chip"
      );

      // Any project edit marks the loaded session as modified.
      const barsSelect = q('select[aria-label="Arrangement length in bars"]');
      nativeSet(barsSelect, "8");
      await waitFor(
        () => /Modified/.test(q('[data-testid="session-current"]')?.textContent || ""),
        4000
      );
      check(
        "editing marks the loaded session modified",
        /Modified/.test(q('[data-testid="session-current"]')?.textContent || ""),
        q('[data-testid="session-current"]')?.textContent || "missing session chip"
      );

      clickText("button", /^Save Session$/);
      await waitFor(
        () => (q(".cl-session-summary")?.textContent || "").includes("Sessions (2)"),
        15000
      );
      const savedChip = q('[data-testid="session-current"]');
      check(
        "saving same name updates the chip to the new version and clears modified",
        /Night Drive/.test(savedChip?.textContent || "") &&
          /v2/.test(savedChip?.textContent || "") &&
          /Saved/.test(savedChip?.textContent || ""),
        savedChip?.textContent || "missing session chip"
      );
      const menu = q(".cl-session-menu");
      if (menu) menu.open = true;
      await waitFor(() => q(".cl-session-group"), 4000);
      const groupTitle = q(".cl-session-group-title")?.textContent || "";
      const historySummary = q(".cl-session-history-summary")?.textContent || "";
      const versionRows = qa(".cl-session-version");
      const versionTime = q(".cl-session-version time");
      check(
        "same-name saves create a version group with history",
        /Night Drive/.test(groupTitle) && /v2/.test(groupTitle) &&
          historySummary.includes("History (2 versions)") && versionRows.length === 2,
        groupTitle + " | " + historySummary
      );
      check(
        "version history shows dates/times",
        !!versionTime && !!versionTime.getAttribute("datetime") &&
          (versionTime.textContent || "").length > 4,
        versionTime ? versionTime.getAttribute("datetime") + " " + versionTime.textContent : "missing"
      );
    } catch (err) {
      check("test script completed", false, String(err && err.stack || err));
    }
    const errors = window.__errors.slice(0, 6);
    const ok = results.length > 0 && results.every((r) => r.ok) && errors.length === 0;
    fetch("/result", { method: "POST", body: JSON.stringify({ ok, results, errors }) });
  })();
</script></body></html>`;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const a = srv.address();
      const port = typeof a === "object" && a ? a.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

const sessionStoreDir = fs.mkdtempSync(path.join(os.tmpdir(), "dawgify-features-store-"));
const hubPort = await freePort();
const hubUrl = `http://127.0.0.1:${hubPort}`;
const testHub = spawn(process.execPath, [path.join(root, "src", "bridge", "audio-capture-server.mjs")], {
  env: {
    ...process.env,
    DAWGIFY_PORT: String(hubPort),
    DAWGIFY_SESSION_DIR: sessionStoreDir,
    DAWGIFY_CONFIG_PATH: path.join(sessionStoreDir, "test-config.json"),
    DAWGIFY_ALLOW_LOCAL_ORIGINS: "1",
  },
  stdio: "ignore",
});
{
  const deadline = Date.now() + 10000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${hubUrl}/health`);
      if (r.ok) { ready = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 50));
  }
  if (!ready) {
    try { testHub.kill("SIGKILL"); } catch {}
    throw new Error("Test session hub did not start");
  }
}
function cleanupTestHub() {
  try { testHub.kill("SIGKILL"); } catch {}
  try { fs.rmSync(sessionStoreDir, { recursive: true, force: true }); } catch {}
}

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
  res.end(html.replace("__SESSION_API__", JSON.stringify(hubUrl)));
});
const firefox = ["firefox", "/usr/bin/firefox", "/snap/bin/firefox"].find((c) => { try { execFileSync(c, ["--version"], { stdio: "ignore", timeout: 10000 }); return true; } catch { return false; } });
if (!firefox) {
  console.warn("[features-ui] Firefox not found — skipping feature UI test.");
  server.close();
  cleanupTestHub();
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
const timer = setTimeout(() => { if (!settled) { settled = true; resolveResult(JSON.stringify({ ok: false, results: [{ name: "timeout", ok: false, detail: "timeout" }], errors: [] })); } }, 180000);
const raw = await resultPromise;
clearTimeout(timer);
try { proc.kill(); } catch {}
server.close();
cleanupTestHub();
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
const data = JSON.parse(raw);
for (const r of data.results) console.log(`${r.ok ? "✔" : "✖"} ${r.name}${r.detail ? " — " + r.detail : ""}`);
if (data.errors?.length) console.log("PAGE ERRORS:", data.errors);
console.log(data.ok ? "[features-ui] Sampler, render cache, session versions, slice labels and drag test passed." : "[features-ui] FAILED");
process.exit(data.ok ? 0 : 1);
