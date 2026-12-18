/**
 * Overlay render tests: palette, shortcut sheet, tour, help drawer, empty state
 * and toast centre all rendered open. Catches markup/ARIA regressions that the
 * closed-shell smoke test cannot see.
 */

import test from "node:test";
import assert from "node:assert/strict";

function ariaReferenceIssues(html: string): string[] {
  const ids = new Set(Array.from(html.matchAll(/id="([^"]+)"/g)).map((m) => m[1]));
  const issues: string[] = [];
  const refRe = /aria-(controls|labelledby|describedby|activedescendant)="([^"]+)"/g;
  for (const match of html.matchAll(refRe)) {
    for (const token of match[2].split(/\s+/).filter(Boolean)) {
      if (!ids.has(token)) issues.push(`${match[1]} -> #${token}`);
    }
  }
  return issues;
}

function installBrowserStubs() {
  const storage = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, String(value)),
    removeItem: (key: string) => void storage.delete(key),
  };
  (globalThis as any).window = {
    location: { search: "", href: "http://localhost/" },
    localStorage,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimeout: (id: any) => clearTimeout(id),
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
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
    head: { appendChild: () => {} },
    activeElement: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as any).localStorage = localStorage;
}

async function render(element: any) {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  return renderToString(element);
}

/** Every function on the context returns a no-op; state fields get defaults. */
function stubContext() {
  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === "activeTab") return "sampler";
        if (prop === "canUndo" || prop === "canRedo") return false;
        if (prop === "hasBuffer" || prop === "hasSelection") return true;
        if (prop === "bridgeOnline") return true;
        if (prop === "controlsCollapsed" || prop === "helpOpen") return false;
        if (prop === "reducedMotion" || prop === "highContrast") return false;
        return () => {};
      },
    }
  ) as any;
}

test("command palette renders a searchable, keyboard-navigable list", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { CommandPalette } = await import("../src/ui/CommandPalette");
  const { buildCommands } = await import("../src/ui/commands");
  const commands = buildCommands(stubContext());

  const html = await render(
    React.createElement(CommandPalette, {
      open: true,
      commands,
      recentCommandIds: ["tab.sequencer", "slice.16"],
      onClose: () => {},
      onRun: () => {},
    })
  );

  assert.ok(html.includes('role="dialog"'));
  assert.ok(html.includes('aria-modal="true"'));
  assert.ok(html.includes('role="combobox"'));
  assert.ok(html.includes('aria-controls="cl-palette-list"'));
  assert.ok(html.includes('role="listbox"'));
  assert.ok(html.includes('role="option"'));
  assert.ok(html.includes('aria-activedescendant='));
  assert.ok(html.includes("Recent"), "recent group is rendered");
  assert.ok(html.includes("action") || html.includes("actions"), "action count shown");
  const optionCount = (html.match(/role="option"/g) || []).length;
  assert.ok(optionCount >= 45, `expected 45+ options, got ${optionCount}`);
  assert.ok(html.includes("Slice by transients"));
  assert.ok(html.includes("Bounce arrangement to WAV"));
  assert.ok(html.includes("Ctrl+K") || html.includes("Ctrl+Z"));
  assert.deepEqual(ariaReferenceIssues(html), []);
});

test("shortcut sheet renders grouped, searchable bindings", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { ShortcutSheet } = await import("../src/ui/ShortcutSheet");

  const html = await render(React.createElement(ShortcutSheet, { open: true, onClose: () => {} }));
  assert.ok(html.includes("Keyboard shortcuts"));
  assert.ok(html.includes("Transport &amp; arrangement") || html.includes("Transport & arrangement"));
  assert.ok(html.includes("Command palette"));
  assert.ok(html.includes("Filter shortcuts"));
  assert.ok((html.match(/<kbd>/g) || []).length > 10);
});

test("onboarding tour renders its first step and controls", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { OnboardingTour } = await import("../src/ui/OnboardingTour");

  const html = await render(
    React.createElement(OnboardingTour, { open: true, onClose: () => {}, reducedMotion: true })
  );
  assert.ok(html.includes("Welcome to CrateLab"));
  assert.ok(html.includes('aria-modal="true"'));
  assert.ok(html.includes("cl-tour-progress"));
  assert.ok(html.includes("Step"));
  assert.ok(html.includes("Skip"));
  assert.ok(html.includes("Start producing") || html.includes("Next"));
});

test("help drawer exposes guide, settings, templates and shortcuts", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { HelpPanel } = await import("../src/ui/HelpPanel");
  const { TEMPLATES } = await import("../src/ui/templates");

  const html = await render(
    React.createElement(HelpPanel, {
      open: true,
      onClose: () => {},
      templates: TEMPLATES,
      onApplyTemplate: () => {},
      onOpenTour: () => {},
      onOpenShortcuts: () => {},
      onResetLayout: () => {},
      bridgeOnline: true,
      agentConnected: false,
      keysLocked: true,
      trackCount: 4,
      sliceCount: 16,
      bpm: 94,
      activeBusName: "Main FX Bus",
    })
  );

  assert.ok(html.includes('id="cl-help-panel"'));
  assert.ok(html.includes('role="tablist"'));
  assert.ok(html.includes('role="tab"'));
  assert.ok(html.includes("Workspace tabs"));
  for (const tab of ["Sampler", "Library", "Analyze", "Sequencer", "Patterns", "Score", "Pro", "Mixer", "Node FX", "Split"]) {
    assert.ok(html.includes(`>${tab}<`) || html.includes(`>${tab} `), `help guide documents ${tab}`);
  }
  assert.ok(html.includes("The four-step loop"));
  assert.ok(html.includes("Dense controls, decoded"));
  assert.ok(html.includes("Resize help panel"), "resize separator is labelled");
  assert.ok(html.includes('role="separator"'));
  assert.deepEqual(ariaReferenceIssues(html), []);
});

test("help drawer exposes the complete FX node manual", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { HelpPanel } = await import("../src/ui/HelpPanel");
  const { TEMPLATES } = await import("../src/ui/templates");

  const html = await render(
    React.createElement(HelpPanel, {
      open: true,
      initialTab: "fx",
      onClose: () => {},
      templates: TEMPLATES,
      onApplyTemplate: () => {},
      onOpenTour: () => {},
      onOpenShortcuts: () => {},
      onResetLayout: () => {},
      bridgeOnline: true,
      agentConnected: false,
      keysLocked: true,
      trackCount: 4,
      sliceCount: 16,
      bpm: 94,
      activeBusName: "Main FX Bus",
    })
  );

  assert.ok(html.includes("FX Nodes"));
  assert.ok(html.includes("Fusion FX node manual"));
  assert.ok(html.includes("Wet/Dry Merge"));
  assert.ok(html.includes("Input A"));
  assert.ok(html.includes("Input B"));
  assert.ok(html.includes("Convolver Reverb"));
  assert.ok(html.includes("Punch Comp"));
  assert.ok(html.includes("Quick recipes"));
  assert.ok(html.includes("A ↔ B") || html.includes("A &harr; B"));
  assert.deepEqual(ariaReferenceIssues(html), []);
});

test("template cards and empty state render every starting point", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { EmptyState } = await import("../src/ui/EmptyState");
  const { TEMPLATES } = await import("../src/ui/templates");

  const html = await render(
    React.createElement(EmptyState, {
      templates: TEMPLATES,
      bridgeOnline: false,
      busy: false,
      onApplyTemplate: () => {},
      onLoadDemo: () => {},
      onImport: () => {},
      onCapture: () => {},
    })
  );
  assert.ok(html.includes("Load a sample"));
  for (const name of ["Spotify flip", "Drum loop", "Synth beat", "Empty session"]) {
    assert.ok(html.includes(name), `missing template ${name}`);
  }
  assert.ok(html.includes("needs the local bridge") || html.includes("Needs the local bridge"));
});

test("toast centre renders an error with a recovery action", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { ToastCenter } = await import("../src/ui/ToastCenter");

  const html = await render(
    React.createElement(ToastCenter, {
      toasts: [
        { id: "t1", kind: "error", message: "Bridge offline", action: { label: "Retry", run: () => {} } },
        { id: "t2", kind: "success", message: "Session saved" },
      ],
      onDismiss: () => {},
    })
  );
  assert.ok(html.includes("Bridge offline"));
  assert.ok(html.includes("Retry"));
  assert.ok(html.includes("Session saved"));
  assert.ok(html.includes("Dismiss notification"));
});
