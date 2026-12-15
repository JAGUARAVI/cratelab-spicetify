import React from "react";
import { createRoot } from "react-dom/client";
import { AppShell } from "./ui/AppShell";
import { runMultiSampleLiveTest, runMultiSampleSelfTest } from "./samples/selfTest";
import cssText from "./ui/styles.css";

const style = document.createElement("style");
style.id = "cratelab-styles";
style.textContent = cssText;
document.head.appendChild(style);

const rootEl = document.getElementById("root");
const params = new URLSearchParams(window.location.search);

/**
 * Headless verification mode for the multi-sample engine:
 *   index.html?selftest=1
 * Runs the real OfflineAudioContext bounce without mounting the Studio (so it
 * never touches the capture hub) and writes the JSON report into the DOM for
 * `scripts/test-multisample-browser.mjs`.
 */
const selftestMode = params.get("selftest");
if (selftestMode === "1" || selftestMode === "live" || selftestMode === "engine") {
  const out = document.createElement("pre");
  out.id = "cratelab-selftest";
  out.style.cssText = "white-space:pre-wrap;font:12px monospace;padding:12px;color:#e8eaf0";
  out.textContent = "running";
  document.body.appendChild(out);

  const run = async () => {
    if (selftestMode === "live") {
      const live = await runMultiSampleLiveTest();
      return { ...live, mode: "live" };
    }
    if (selftestMode === "engine") {
      const offline = await runMultiSampleSelfTest();
      const live = await runMultiSampleLiveTest();
      return {
        ok: offline.ok && live.ok,
        mode: "engine",
        offline,
        live,
        message: `${offline.ok ? "offline PASS" : "offline FAIL"} · ${live.ok ? "live PASS" : "live FAIL"}`,
      };
    }
    const offline = await runMultiSampleSelfTest();
    return { ...offline, mode: "offline" };
  };

  run()
    .then((report) => {
      (window as any).__cratelabSelfTestReport = report;
      out.textContent = JSON.stringify(report);
    })
    .catch((err) => {
      out.textContent = JSON.stringify({ ok: false, error: String(err) });
    });
} else if (rootEl) {
  createRoot(rootEl).render(React.createElement(AppShell));
}
