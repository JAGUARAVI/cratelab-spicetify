/**
 * Render smoke test: AppShell must produce a complete, accessible shell with no
 * DOM access at module scope. Uses react-dom/server so it runs in plain Node and
 * catches the kind of render-time regression that a typecheck cannot (missing
 * ARIA wiring, undefined state during first paint, empty-state crash paths).
 */

import test from "node:test";
import assert from "node:assert/strict";

/** Verifies every aria-controls/labelledby/describedby/activedescendant target exists. */
function ariaReferenceIssues(html: string, allowedMissing: string[] = []): string[] {
  const ids = new Set(Array.from(html.matchAll(/id="([^"]+)"/g)).map((m) => m[1]));
  const issues: string[] = [];
  const refRe = /aria-(controls|labelledby|describedby|activedescendant)="([^"]+)"/g;
  for (const match of html.matchAll(refRe)) {
    for (const token of match[2].split(/\s+/).filter(Boolean)) {
      if (!ids.has(token) && !allowedMissing.includes(token)) {
        issues.push(`${match[1]} -> #${token}`);
      }
    }
  }
  return issues;
}

function installBrowserStubs() {
  const listeners: string[] = [];
  const storage = new Map<string, string>();

  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, String(value)),
    removeItem: (key: string) => void storage.delete(key),
  };

  (globalThis as any).window = {
    location: { search: "", href: "http://localhost/" },
    localStorage,
    addEventListener: (type: string) => void listeners.push(type),
    removeEventListener: () => {},
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: any) => clearTimeout(id),
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    prompt: () => null,
    open: () => null,
    innerWidth: 1440,
    innerHeight: 900,
    Spicetify: undefined,
  };
  Object.defineProperty(globalThis, "navigator", {
    value: { platform: "Linux x86_64", userAgent: "node" },
    configurable: true,
    writable: true,
  });
  const documentElement = {
    setAttribute: () => {},
    style: { setProperty: () => {}, removeProperty: () => {} },
  };
  (globalThis as any).document = {
    documentElement,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {}, set textContent(_v: string) {} }),
    body: { appendChild: () => {} },
    activeElement: null,
    head: { appendChild: () => {} },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as any).localStorage = localStorage;
  (globalThis as any).requestAnimationFrame = (fn: (t: number) => void) => setTimeout(() => fn(0), 0);
  (globalThis as any).cancelAnimationFrame = (id: any) => clearTimeout(id);
}

test("AppShell renders the full shell in a new session", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { AppShell } = await import("../src/ui/AppShell");

  const html = renderToString(React.createElement(AppShell));

  assert.ok(html.length > 2000, "shell should render a substantial tree");
  assert.ok(html.includes("CrateLab"), "brand present");
  assert.ok(html.includes('role="tablist"'), "workspace tabs expose a tablist");
  assert.ok(html.includes('role="tab"'), "workspace tabs are real tabs");
  assert.ok(html.includes('aria-selected="true"'), "one tab is selected");
  assert.ok(html.includes('role="tabpanel"'), "workspace exposes a tabpanel");
  assert.ok(html.includes("Add a sample") || html.includes("Load a sample"), "empty state is shown");
  assert.ok(html.includes("Spotify flip"), "template picker lists the Spotify flip");
  assert.ok(html.includes("Drum loop"), "template picker lists the drum loop");
  assert.ok(html.includes("Synth beat"), "template picker lists the synth beat");
  assert.ok(html.includes("Command palette") === false, "overlays stay closed on first paint");
  assert.ok(html.includes("Ctrl K") || html.includes("⌘K"), "command button advertises its shortcut");
  assert.ok(html.includes("aria-label=\"Project tempo in beats per minute\""), "tempo input is labelled");
  assert.ok(html.includes("aria-label=\"Command palette\"") === false);
  // Closed overlays (help drawer, cache popover portal) are referenced by
  // aria-controls before their content is mounted.
  assert.deepEqual(ariaReferenceIssues(html, ["cl-help-panel", "cl-cache-panel"]), []);
});

test("AppShell renders with a corrupt preference blob and a query-string tab", async () => {
  installBrowserStubs();
  (globalThis as any).window.localStorage.setItem("cratelab.ui.prefs.v1", "{not json");
  (globalThis as any).window.location.search = "?tab=sequencer&track=trk-sampler-1";

  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  const { AppShell } = await import("../src/ui/AppShell");

  const html = renderToString(React.createElement(AppShell));
  assert.ok(html.includes('id="cl-tab-sequencer"'));
  assert.ok(html.includes('aria-selected="true"'));
  assert.deepEqual(ariaReferenceIssues(html, ["cl-help-panel", "cl-cache-panel"]), []);
});
