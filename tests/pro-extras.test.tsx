/**
 * SSR render coverage for the W15 pro extras: score editor, video dock,
 * multichannel panel, local loop library, controller panel and the Pro shell.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DawTrack } from "../src/types";
import { buildScoreFromArrangement } from "../src/notation/scoreModel";
import { layoutScore } from "../src/notation/scoreLayout";
import { getControllerPreset, sanitizeControllerSettings } from "../src/midi/controllerPresets";
import { sanitizeVideoClip } from "../src/video/videoModel";
import type { LoopEntry } from "../src/library/loopLibrary";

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
    confirm: () => true,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    innerWidth: 1440,
    innerHeight: 900,
  };
  Object.defineProperty(globalThis, "navigator", {
    value: { platform: "Linux x86_64", userAgent: "node" },
    configurable: true,
    writable: true,
  });
  (globalThis as any).document = {
    documentElement: { setAttribute: () => {}, style: { setProperty: () => {}, removeProperty: () => {} } },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({
      style: {},
      setAttribute: () => {},
      removeAttribute: () => {},
      appendChild: () => {},
      load: () => {},
    }),
    body: { appendChild: () => {} },
    head: { appendChild: () => {} },
    activeElement: null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as any).localStorage = localStorage;
}

async function render(element: any): Promise<string> {
  const React = await import("react");
  const { renderToString } = await import("react-dom/server");
  return renderToString(element);
}

function tracks(): DawTrack[] {
  return [
    {
      id: "lead",
      name: "Lead",
      type: "synth",
      color: "#fff",
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: false,
      synthSteps: [
        { step: 0, midi: 60, velocity: 0.8, lengthSteps: 4 },
        { step: 8, midi: 64, velocity: 0.7, lengthSteps: 2 },
      ],
    },
    {
      id: "drums",
      name: "Drums",
      type: "drums",
      color: "#fff",
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: false,
      drumGrid: {
        kick: [true, ...new Array(15).fill(false)],
        sub808: new Array(16).fill(false),
        snare: [false, false, false, false, true, ...new Array(11).fill(false)],
        hatClosed: new Array(16).fill(false),
        hatOpen: new Array(16).fill(false),
        perc: new Array(16).fill(false),
      },
    },
  ];
}

function loopEntry(id: string): LoopEntry {
  return {
    id,
    name: "Acid Bass",
    fileName: "acid-bass-124-Fmin.wav",
    mime: "audio/wav",
    sizeBytes: 1024,
    durationSec: 4.5,
    sampleRate: 48000,
    channels: 2,
    bpm: 124,
    key: "F minor",
    tags: ["loop", "bass", "acid"],
    favorite: false,
    createdAt: 1,
    updatedAt: 1,
    sha256: "abc",
  };
}

test("score editor renders the engraved SVG, note hit targets and export actions", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { ScoreEditor } = await import("../src/ui/ScoreEditor");
  const score = buildScoreFromArrangement(
    { bpm: 94, bars: 2, slices: [], tracks: tracks() },
    { title: "Render Score", key: "F Minor" }
  );
  const layout = layoutScore(score);
  const html = await render(
    React.createElement(ScoreEditor, {
      score,
      currentBeat: 4,
      isPlaying: false,
      dirty: false,
      onChangeScore: () => {},
      onSeekBeat: () => {},
      onApplyToArrangement: () => {},
      onRefreshFromArrangement: () => {},
      onExport: () => {},
      onPrint: () => {},
      statusMessage: "ready",
    })
  );
  assert.ok(html.includes("cl-score-panel"));
  assert.ok(html.includes("<svg"));
  assert.ok(html.includes("Render Score"));
  assert.ok(html.includes("MusicXML"));
  assert.ok(html.includes("Apply to arrangement"));
  assert.ok(html.includes("Click a note"));
  const noteButtons = (html.match(/class="cl-score-note /g) || []).length;
  assert.equal(noteButtons, layout.notes.length);
  assert.ok(noteButtons >= 4);
  assert.ok(html.includes("Part"));
  assert.ok(html.includes("Bar 2") || html.includes("2:1"));
});

test("video panel renders import, offset/fps controls and the export hook", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { VideoPanel } = await import("../src/ui/VideoPanel");
  const clip = sanitizeVideoClip({
    id: "vid-1",
    name: "Spot",
    fileName: "spot.mp4",
    durationSec: 62,
    width: 1920,
    height: 1080,
    fps: 25,
    offsetSec: 0.4,
    volume: 0.8,
  })!;
  const html = await render(
    React.createElement(VideoPanel, {
      video: clip,
      currentBeat: 4,
      isPlaying: false,
      bpm: 120,
      bars: 8,
      timeSignature: { numerator: 4, denominator: 4 },
      markers: [{ id: "m1", beat: 8, name: "Drop", kind: "section" }],
      onImportFile: () => {},
      onUpdateVideo: () => {},
      onRemoveVideo: () => {},
      onExportAudio: () => {},
      onSeekBeat: () => {},
    })
  );
  assert.ok(html.includes("cl-video-panel"));
  assert.ok(html.includes("Replace video"));
  assert.ok(html.includes("Export audio for video"));
  assert.ok(html.includes("frame "));
  assert.ok(html.includes("00:00:"));
  assert.ok(html.includes("1920×1080"));
  assert.ok(html.includes("Drop"));
  assert.ok(html.includes("Local only"));
  assert.ok(html.includes("does not re-encode"));
  assert.ok(html.includes("−1f"));
  assert.ok(html.includes("FPS"));
});

test("multichannel panel exposes masks, ambisonic order and the Atmos limitation", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { MultichannelPanel } = await import("../src/ui/MultichannelPanel");
  const html = await render(
    React.createElement(MultichannelPanel, {
      bpm: 120,
      bars: 4,
      timeSignature: { numerator: 4, denominator: 4 },
      sampleRate: 48000,
      onExport: () => {},
      lastExport: {
        layoutId: "5.1",
        label: "5.1 surround",
        channels: 6,
        mask: 0x3f,
        bitDepth: 24,
        bytes: 1024,
        sampleRate: 48000,
        durationSec: 8,
        warnings: ["Matrix upmix from the stereo master"],
      },
    })
  );
  const text = html.replace(/<!-- -->/g, "");
  assert.ok(text.includes("Multichannel"));
  assert.ok(text.includes("5.1 surround"));
  assert.ok(text.includes("mask 0x3f"));
  assert.ok(text.includes("AmbiX"));
  assert.ok(text.includes("Dolby Atmos limitation"));
  assert.ok(text.includes("not available"));
  assert.ok(text.includes("FL"));
  assert.ok(text.includes("TBR") === false, "5.1 must not list 7.1.4 speakers");
});

test("loop library renders local rows, filters and the no-marketplace policy", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { LoopLibraryPanel } = await import("../src/ui/LoopLibraryPanel");
  const html = await render(
    React.createElement(LoopLibraryPanel, {
      projectBpm: 94,
      getAudioContext: () => ({}) as AudioContext,
      onAddToProject: () => {},
      initialEntries: [loopEntry("loop-1")],
    })
  );
  assert.ok(html.includes("Local loop library"));
  assert.ok(html.includes("no cloud marketplace"));
  assert.ok(html.includes("Acid Bass"));
  assert.ok(html.includes("124 BPM"));
  assert.ok(html.includes("F minor"));
  assert.ok(html.includes("Preview"));
  assert.ok(html.includes("To project"));
  assert.ok(html.includes("Import folder"));
  assert.ok(html.includes("Search loops"));
});

test("controller panel renders presets, mappings, learn and monitor", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { ControllerPanel } = await import("../src/ui/ControllerPanel");
  const preset = getControllerPreset("akai-mpk-mini");
  const html = await render(
    React.createElement(ControllerPanel, {
      settings: sanitizeControllerSettings({ presetId: preset.id }),
      devices: [{ id: "d1", name: "MPK mini 3" }],
      supported: true,
      connected: true,
      lastMessage: { type: "cc", number: 70, channel: 0, value: 96, deviceName: "MPK mini 3" },
      learningBindingId: null,
      onPresetChange: () => {},
      onRequestAccess: () => {},
      onLearn: () => {},
      onResetOverrides: () => {},
    })
  );
  const text = html.replace(/<!-- -->/g, "");
  assert.ok(text.includes("MIDI controller integration"));
  assert.ok(text.includes("MIDI connected"));
  assert.ok(text.includes("MPK mini 3"));
  assert.ok(text.includes("Track volume"));
  assert.ok(text.includes("CC 70"));
  assert.ok(text.includes("Learn"));
  assert.ok(text.includes("Last: CC 70"));
  assert.ok(text.includes("value 96"));
  assert.ok(text.includes("Selected track · volume"));
});

test("pro workspace switches between all four panels", async () => {
  installBrowserStubs();
  const React = await import("react");
  const { ProWorkspace } = await import("../src/ui/ProWorkspace");
  const make = (active: "video" | "surround" | "loops" | "controllers") =>
    React.createElement(ProWorkspace, {
      active,
      onTab: () => {},
      video: React.createElement("div", null, "VIDEO-PANEL"),
      surround: React.createElement("div", null, "SURROUND-PANEL"),
      loops: React.createElement("div", null, "LOOPS-PANEL"),
      controllers: React.createElement("div", null, "CONTROLLERS-PANEL"),
    });
  for (const [tab, marker] of [
    ["video", "VIDEO-PANEL"],
    ["surround", "SURROUND-PANEL"],
    ["loops", "LOOPS-PANEL"],
    ["controllers", "CONTROLLERS-PANEL"],
  ] as const) {
    const html = await render(make(tab));
    assert.ok(html.includes(marker), `${tab} marker`);
    assert.ok(html.includes('role="tablist"'));
    assert.equal((html.match(/role="tab"/g) || []).length, 4);
  }
});

test("pro panels ship real layout styles (not unstyled markup)", () => {
  const css = fs.readFileSync(path.join(process.cwd(), "src/ui/styles.css"), "utf8");
  for (const selector of [
    ".cl-score-panel",
    ".cl-score-stage-wrap",
    ".cl-score-note",
    ".cl-pro-subtabs",
    ".cl-pro-subtab.active",
    ".cl-video-panel",
    ".cl-video-preview",
    ".cl-video-timeline",
    ".cl-surround-panel",
    ".cl-surround-channel",
    ".cl-loops-panel",
    ".cl-loop-row.selected",
    ".cl-controller-panel",
    ".cl-controller-row.head",
  ]) {
    assert.ok(css.includes(selector), `styles.css must define ${selector}`);
  }
  assert.doesNotMatch(css, /(^|\n)\+\.cl-/, "styles.css must not contain diff-marker prefixes");
});

