/**
 * UX tests — run with `npm run test:ux`.
 *
 * Covers the pure layers that the palette, templates and preference store are
 * built on: command catalogue integrity, fuzzy ranking, highlight offsets,
 * template shape/isolation, corrupt-preference recovery and panel size memory.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  buildCommands,
  filterCommands,
  highlightRanges,
  scoreCommand,
  type CommandContext,
} from "../src/ui/commands";
import { SHORTCUT_GROUPS } from "../src/ui/shortcuts";
import { TEMPLATES, getTemplate } from "../src/ui/templates";
import {
  DEFAULT_PREFERENCES,
  sanitizePreferences,
  readPanelSize,
  writePanelSize,
} from "../src/ui/uiPreferences";
import { selectContextualTip } from "../src/ui/Tips";
import { closeOverlay, isOverlayOpen, openOverlay } from "../src/ui/overlayLock";
import { looksLikeError } from "../src/ui/a11y";
import { getPreferences, pushRecentCommand } from "../src/ui/uiPreferences";

/** Minimal context: records which action fired. */
function createContext() {
  const calls: string[] = [];
  const tick = (name: string) => () => {
    calls.push(name);
  };
  const ctx: CommandContext = {
    activeTab: "sampler",
    setTab: tick("setTab"),
    isPlaying: false,
    isRecordingPattern: false,
    isPreviewing: false,
    isLoopEnabled: false,
    isMetronomeOn: false,
    togglePlay: tick("togglePlay"),
    stopRewind: tick("stopRewind"),
    toggleLoop: tick("toggleLoop"),
    toggleMetronome: tick("toggleMetronome"),
    tapTempo: tick("tapTempo"),
    toggleRecordPattern: tick("toggleRecordPattern"),
    togglePreview: tick("togglePreview"),
    panic: tick("panic"),
    isCapturing: false,
    isLiveFx: false,
    isIsolating: false,
    bridgeOnline: true,
    toggleCapture: tick("toggleCapture"),
    syncTrack: tick("syncTrack"),
    toggleLiveFx: tick("toggleLiveFx"),
    isolateVocals: tick("isolateVocals"),
    loadDemo: tick("loadDemo"),
    openImport: tick("openImport"),
    toggleJamRecord: tick("toggleJamRecord"),
    isRecordingJam: false,
    openPopout: tick("openPopout"),
    hasBuffer: true,
    hasSelection: true,
    sliceTransients: tick("sliceTransients"),
    sliceOneBeat: tick("sliceOneBeat"),
    sliceHalfBar: tick("sliceHalfBar"),
    slice16: tick("slice16"),
    slice32: tick("slice32"),
    insertSliceAtPlayhead: tick("insertSliceAtPlayhead"),
    deleteSelectedSlice: tick("deleteSelectedSlice"),
    exportSelectedSlice: tick("exportSelectedSlice"),
    loadDrumKit: tick("loadDrumKit"),
    importCustomKit: tick("importCustomKit"),
    setDrumPattern: tick("setDrumPattern"),
    addFxBus: tick("addFxBus"),
    toggleFxBusMute: tick("toggleFxBusMute"),
    addLfo: tick("addLfo"),
    selectTrackByOffset: tick("selectTrackByOffset"),
    toggleSelectedTrackMute: tick("toggleSelectedTrackMute"),
    toggleSelectedTrackSolo: tick("toggleSelectedTrackSolo"),
    duplicateSelectedTrack: tick("duplicateSelectedTrack"),
    saveProject: tick("saveProject"),
    openProject: tick("openProject"),
    saveNamedSession: tick("saveNamedSession"),
    undo: tick("undo"),
    redo: tick("redo"),
    canUndo: true,
    canRedo: false,
    bounceWav: tick("bounceWav"),
    keysLocked: true,
    toggleKeysLock: tick("toggleKeysLock"),
    toggleControlsStrip: tick("toggleControlsStrip"),
    controlsCollapsed: false,
    toggleHelpPanel: tick("toggleHelpPanel"),
    helpOpen: false,
    cycleAccent: tick("cycleAccent"),
    toggleReducedMotion: tick("toggleReducedMotion"),
    reducedMotion: false,
    toggleHighContrast: tick("toggleHighContrast"),
    highContrast: false,
    resetLayout: tick("resetLayout"),
    applyTemplate: tick("applyTemplate"),
    openShortcuts: tick("openShortcuts"),
    openTour: tick("openTour"),
  };
  return { ctx, calls };
}

test("command catalogue is large, unique and category-complete", () => {
  const { ctx } = createContext();
  const commands = buildCommands(ctx);
  assert.ok(commands.length >= 45, `expected 45+ commands, got ${commands.length}`);

  const ids = new Set(commands.map((c) => c.id));
  assert.equal(ids.size, commands.length, "command ids must be unique");

  const categories = new Set(commands.map((c) => c.category));
  for (const required of [
    "Workspace",
    "Transport",
    "Capture",
    "Slice",
    "Library",
    "FX",
    "Mixer",
    "Session",
    "Export",
    "View",
    "Help",
  ]) {
    assert.ok(categories.has(required as never), `missing category ${required}`);
  }
});

test("every enabled command runs without throwing", () => {
  const { ctx, calls } = createContext();
  const commands = buildCommands(ctx).filter((c) => c.enabled !== false && c.id !== "help.palette");
  for (const command of commands) {
    assert.doesNotThrow(() => command.run(), `command ${command.id} threw`);
  }
  assert.ok(calls.length >= commands.length - 1, "most commands should invoke a context action");
});

test("disabled commands are respected", () => {
  const { ctx } = createContext();
  ctx.hasBuffer = false;
  ctx.canUndo = false;
  const commands = buildCommands(ctx);
  assert.equal(commands.find((c) => c.id === "slice.transients")?.enabled, false);
  assert.equal(commands.find((c) => c.id === "session.undo")?.enabled, false);
  assert.notEqual(commands.find((c) => c.id === "transport.play")?.enabled, false);
});

test("fuzzy search ranks titles and finds synonyms", () => {
  const { ctx } = createContext();
  const commands = buildCommands(ctx);

  const sliceResults = filterCommands(commands, "slice");
  assert.ok(sliceResults.length > 0);
  assert.equal(sliceResults[0].category, "Slice");

  const synonym = filterCommands(commands, "acapella");
  assert.ok(
    synonym.some((c) => c.id === "capture.isolate"),
    "keyword search should surface vocal isolation"
  );

  const typo = filterCommands(commands, "xport");
  assert.ok(typo.some((c) => c.id === "export.bounce"), "subsequence search should match export");

  assert.equal(filterCommands(commands, "zzzzz").length, 0);
  assert.ok(scoreCommand(commands[0], "") > 0);
});

test("highlight ranges line up with the displayed string", () => {
  const text = "Export project JSON";
  const ranges = highlightRanges(text, "export");
  assert.deepEqual(ranges, [{ start: 0, end: 6 }]);

  const scattered = highlightRanges(text, "epj");
  assert.ok(scattered.length >= 1);
  for (const range of scattered) {
    assert.ok(range.start >= 0 && range.end <= text.length && range.start < range.end);
  }
  assert.deepEqual(highlightRanges(text, "zzz"), []);
});

test("shortcut sheet data is complete", () => {
  assert.ok(SHORTCUT_GROUPS.length >= 4);
  for (const group of SHORTCUT_GROUPS) {
    assert.ok(group.items.length > 0, `${group.id} has no items`);
    for (const item of group.items) {
      assert.ok(item.keys.length > 0);
      assert.ok(item.label.length > 0);
    }
  }
});

test("templates build isolated, valid track lists", () => {
  assert.equal(TEMPLATES.length, 4);
  const ids = TEMPLATES.map((t) => t.id);
  assert.deepEqual(ids, ["spotify-flip", "drum-loop", "synth-beat", "empty"]);

  for (const template of TEMPLATES) {
    const first = template.build();
    const second = template.build();
    assert.ok(first.length > 0);
    assert.notEqual(first, second, `${template.id} must return a fresh array`);

    const trackIds = new Set(first.map((t) => t.id));
    assert.equal(trackIds.size, first.length, `${template.id} has duplicate track ids`);
    for (const track of first) {
      assert.ok(["sampler", "drums", "synth"].includes(track.type));
      assert.ok(track.volume >= 0);
    }

    // Mutating one build must not leak into the next.
    first[0].name = "mutated";
    assert.notEqual(second[0].name, "mutated");
  }

  assert.equal(getTemplate("drum-loop").bpm, 92);
  assert.equal(getTemplate("spotify-flip").needsSample, true);
});

test("corrupt preference blobs fall back to defaults", () => {
  assert.deepEqual(sanitizePreferences(null), DEFAULT_PREFERENCES);
  assert.deepEqual(sanitizePreferences("not-an-object"), DEFAULT_PREFERENCES);
  assert.deepEqual(sanitizePreferences([1, 2, 3]), DEFAULT_PREFERENCES);

  const partial = sanitizePreferences({
    accent: "not-a-colour",
    reducedMotion: "yes",
    highContrast: 1,
    onboardingDone: true,
    dismissedTips: ["tip.slice", 42, null],
    recentCommands: ["slice.16", "slice.16", 7],
    collapsed: { controls: true, help: "no" },
  });
  assert.equal(partial.accent, DEFAULT_PREFERENCES.accent);
  assert.equal(partial.reducedMotion, false);
  assert.equal(partial.highContrast, false);
  assert.equal(partial.onboardingDone, true);
  assert.deepEqual(partial.dismissedTips, ["tip.slice"]);
  assert.deepEqual(partial.recentCommands, ["slice.16", "slice.16"]);
  assert.deepEqual(partial.collapsed, { controls: true });
});

test("panel sizes are remembered and clamped by consumers", () => {
  const fallback = 136;
  assert.equal(readPanelSize("test.panel", fallback), fallback);
  writePanelSize("test.panel", 211.6);
  assert.equal(readPanelSize("test.panel", fallback), 212);
});

test("contextual tips respect dismissal and state", () => {
  const base = {
    hasBuffer: true,
    sliceCount: 8,
    hasArrangement: false,
    activeTab: "sampler" as const,
    controllerCount: 0,
    isCapturing: false,
  };
  const first = selectContextualTip(base, []);
  assert.ok(first);
  assert.equal(first?.action, "sequencer");

  assert.equal(selectContextualTip(base, [first!.id]), null);

  const fusion = selectContextualTip({ ...base, hasArrangement: true, activeTab: "fusion" }, []);
  assert.equal(fusion?.action, "addLfo");

  const empty = selectContextualTip({ ...base, hasBuffer: false, sliceCount: 0 }, []);
  assert.equal(empty?.action, "help");
});

test("overlay lock only unlocks after every owner closes", () => {
  assert.equal(isOverlayOpen(), false);
  openOverlay();
  openOverlay();
  assert.equal(isOverlayOpen(), true);
  closeOverlay();
  assert.equal(isOverlayOpen(), true, "one modal still open");
  closeOverlay();
  assert.equal(isOverlayOpen(), false);
  closeOverlay();
  assert.equal(isOverlayOpen(), false, "underflow must not go negative");
});

test("error detection is conservative", () => {
  assert.equal(looksLikeError("Exported full arrangement WAV"), false);
  assert.equal(looksLikeError('Saved session "Night Drive"'), false);
  assert.equal(looksLikeError("Failed to decode audio file: x"), true);
  assert.equal(looksLikeError("Bridge offline — run npm run bridge"), true);
  assert.equal(looksLikeError("Could not read that session from persistent storage"), true);
  assert.equal(looksLikeError("Captured buffer was empty"), true);
});

test("recent commands are deduped, newest first, capped", () => {
  for (let i = 0; i < 9; i += 1) pushRecentCommand(`cmd.${i}`);
  pushRecentCommand("cmd.4");
  const recent = getPreferences().recentCommands;
  assert.equal(recent.length, 6);
  assert.equal(recent[0], "cmd.4");
  assert.equal(new Set(recent).size, recent.length);
});

test("session popover is raised above the arrangement panel", () => {
  const css = fs.readFileSync(path.join(process.cwd(), "src/ui/styles.css"), "utf8");
  const transport = css.match(/\.cl-daw-transport\s*\{([^}]+)\}/)?.[1] || "";
  assert.match(transport, /position:\s*sticky/);
  assert.match(transport, /top:\s*0/);
  assert.match(transport, /z-index:\s*30/);
  const ruler = css.match(/\.cl-ruler-row\s*\{([^}]+)\}/)?.[1] || "";
  assert.match(ruler, /position:\s*sticky/);
  const popover = css.match(/\.cl-session-popover\s*\{([^}]+)\}/)?.[1] || "";
  assert.match(popover, /z-index:\s*\d+/);
});
