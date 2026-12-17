/**
 * Server-render tests for the presentational render-cache and session surfaces.
 * Kept browser-free: ReadyMap and SessionMenu only need props + toLocaleString.
 */

import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import { ReadyMap } from "../src/ui/ReadyMap";
import { RenderStatusBar } from "../src/ui/RenderStatusBar";
import { SessionMenu } from "../src/ui/SessionMenu";
import type { RenderStatusUi } from "../src/ui/renderUiTypes";
import type { SavedSessionMeta } from "../src/store/persistence";

const BASE_BEAT = 1_700_000_000_000;

function renderStatus(): RenderStatusUi {
  return {
    performanceMode: true,
    autoRender: true,
    rendering: true,
    progress: 0.5,
    totalBeats: 32,
    beatsPerBar: 4,
    chunkBars: 2,
    quality: "studio",
    cacheBytes: 12_582_912,
    lastRenderedAt: BASE_BEAT,
    chunks: [
      { id: "c1", startBeat: 0, endBeat: 8, state: "ready" },
      { id: "c2", startBeat: 8, endBeat: 16, state: "rendering" },
      { id: "c3", startBeat: 16, endBeat: 24, state: "stale" },
      { id: "c4", startBeat: 24, endBeat: 32, state: "empty" },
    ],
  };
}

function session(overrides: Partial<SavedSessionMeta> & Pick<SavedSessionMeta, "id">): SavedSessionMeta {
  return {
    name: "Night Drive",
    savedAt: BASE_BEAT,
    trackName: "Night Drive",
    bpm: 94,
    bars: 4,
    hasAudio: true,
    version: 1,
    versionGroup: "night drive",
    ...overrides,
  };
}

const fixtures: SavedSessionMeta[] = [
  session({ id: "s1", savedAt: BASE_BEAT, version: 1, hasAudio: true }),
  session({ id: "s2", savedAt: BASE_BEAT + 200_000, version: 2, hasAudio: true }),
  session({
    id: "s3",
    name: "Half Time",
    versionGroup: "half time",
    savedAt: BASE_BEAT + 100_000,
    version: 1,
    bpm: 70,
    bars: 8,
    hasAudio: false,
  }),
];

function countMatches(html: string, pattern: RegExp): number {
  return Array.from(html.matchAll(pattern)).length;
}

test("ReadyMap renders one beat-proportional segment per chunk with state classes", () => {
  const html = renderToString(
    <ReadyMap status={renderStatus()} height={24} showLabels loopRegion={{ enabled: true, startBeat: 8, endBeat: 24 }} />
  );

  assert.match(html, /role="list"/);
  assert.match(html, /aria-label="Render map: 1 of 4 sections ready/);
  assert.match(html, /1 ready, 1 rendering, 1 stale, 1 empty/);
  assert.match(html, /Loop Bars 3–6/);

  assert.match(html, /class="cl-ready-seg is-ready"/);
  assert.match(html, /class="cl-ready-seg is-rendering"/);
  assert.match(html, /class="cl-ready-seg is-stale"/);
  assert.match(html, /class="cl-ready-seg is-empty"/);
  assert.match(html, /title="Bars 1–2 · Ready · beats 0–8"/);
  assert.match(html, /title="Bars 7–8 · Empty · beats 24–32"/);

  assert.equal(countMatches(html, /role="listitem"/g), 4);
  assert.match(html, /class="cl-ready-loop"/);
  assert.match(html, /cl-ready-loop-label">Loop/);
  assert.match(html, /style="height:24px;--cl-ready-bars:8"/);
});

test("ReadyMap keeps an empty rail readable without inventing chunks", () => {
  const status = renderStatus();
  const html = renderToString(
    <ReadyMap status={{ ...status, chunks: [] }} showLabels />
  );

  assert.match(html, /Render map: 0 of 0 sections ready/);
  assert.match(html, /No sections rendered/);
  assert.equal(countMatches(html, /class="cl-ready-seg/g), 0);
});

test("SessionMenu groups versions and hides older ones behind history", () => {
  const html = renderToString(
    <SessionMenu
      sessions={fixtures}
      onLoad={() => {}}
      onDelete={() => {}}
      onDeleteGroup={() => {}}
    />
  );

  assert.match(html, /class="cl-session-menu cl-session-menu--grouped"/);
  assert.match(html, /Sessions \(3 versions · 2 names\)/);
  assert.equal(countMatches(html, /class="cl-session-group"/g), 2);

  // Latest version of each name is visible; older versions live in one history block.
  assert.match(html, /class="cl-session-group-name" title="Night Drive">Night Drive/);
  assert.match(html, /class="cl-session-group-name" title="Half Time">Half Time/);
  assert.match(html, /v2/);
  assert.match(html, /4 bars/);
  assert.match(html, /94 BPM/);
  assert.match(html, /8 bars/);
  assert.match(html, /70 BPM/);
  assert.match(html, />WAV</);
  assert.match(html, />No WAV</);

  assert.equal(countMatches(html, /class="cl-session-history"/g), 1);
  assert.match(html, /class="cl-session-history-summary">History \(2 versions\)/);
  assert.equal(countMatches(html, /class="cl-session-version"/g), 2);
  assert.match(html, /class="cl-session-version-badge">v2/);
  assert.match(html, /class="cl-session-version-badge">v1/);
  assert.match(html, /\(latest\)/);

  // Two latest-row loads plus two history-row loads.
  assert.equal(countMatches(html, /cl-session-action-load/g), 4);
  assert.equal(countMatches(html, /cl-session-action-delete"/g), 4);
  assert.match(html, /Delete all versions/);

  // Newest group first; stable UTC dateTime attributes for hydration.
  const night = html.indexOf('title="Night Drive"');
  const half = html.indexOf('title="Half Time"');
  assert.ok(night >= 0 && half > night);
  assert.match(html, new RegExp(`dateTime="${new Date(BASE_BEAT + 200_000).toISOString()}"`));

  // Summaries must never contain interactive children.
  for (const match of html.matchAll(/<summary[^>]*>([\s\S]*?)<\/summary>/g)) {
    assert.doesNotMatch(match[1], /<button/);
  }
});

test("SessionMenu omits group deletion unless the parent provides it", () => {
  const html = renderToString(<SessionMenu sessions={fixtures} onLoad={() => {}} onDelete={() => {}} />);
  assert.doesNotMatch(html, /Delete all versions/);
  assert.match(html, /Sessions \(3 versions · 2 names\)/);
});

test("SessionMenu renders an explicit empty state", () => {
  const html = renderToString(<SessionMenu sessions={[]} onLoad={() => {}} onDelete={() => {}} />);
  assert.match(html, /Sessions \(0 versions · 0 names\)/);
  assert.match(html, /No saved sessions yet\./);
  assert.equal(countMatches(html, /class="cl-session-group"/g), 0);
});

test("RenderStatusBar shows rendering progress, section counts, quality and cache size", () => {
  const status = renderStatus();
  const html = renderToString(
    <RenderStatusBar
      status={status}
      onRender={() => {}}
      onCancel={() => {}}
      onClearCache={() => {}}
      onTogglePerformanceMode={() => {}}
      onQualityChange={() => {}}
      onChunkBarsChange={() => {}}
      onToggleAutoRender={() => {}}
    />
  );

  assert.match(html, /aria-label="Render and cache status"/);
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-valuenow="50"/);
  assert.match(html, /Rendering 50% · 1\/4 sections ready/);
  assert.match(html, /class="cl-btn cl-btn-primary cl-render-primary"[^>]*disabled=""/);
  assert.match(html, /class="cl-btn cl-btn-ghost-danger cl-render-cancel"/);
  assert.match(html, /Clean cache|Clear cache/);
  assert.match(html, /Cache <strong>12 MB<\/strong>/);
  assert.match(html, /<option value="draft">Draft<\/option>/);
  assert.match(html, /<option value="studio" selected="">Studio<\/option>/);
  assert.match(html, /<option value="2" selected="">2(?:<!-- -->)?[\s\S]{0,30}bars<\/option>/);
  assert.match(html, /<option value="16">16(?:<!-- -->)?[\s\S]{0,30}bars<\/option>/);
  assert.match(html, /aria-label="Playback mode"/);
  assert.match(html, /aria-pressed="true"[^>]*>Performance<\/button>/);
  assert.match(html, /class="cl-btn cl-btn-sm cl-render-auto is-active"/);
  assert.match(html, /aria-pressed="true"[^>]*title="Automatically render ahead/);
});

test("RenderStatusBar reports idle performance playback, errors and empty cache", () => {
  const status = renderStatus();
  const html = renderToString(
    <RenderStatusBar
      status={{
        ...status,
        rendering: false,
        progress: 0,
        performanceMode: true,
        chunks: [{ id: "c1", startBeat: 0, endBeat: 16, state: "ready" }],
        cacheBytes: 0,
        lastRenderedAt: undefined,
        error: "Renderer out of memory",
      }}
      onRender={() => {}}
      onCancel={() => {}}
      onClearCache={() => {}}
      onTogglePerformanceMode={() => {}}
      onQualityChange={() => {}}
      onChunkBarsChange={() => {}}
    />
  );

  assert.match(html, /Performance mode · 1\/1 sections cached/);
  assert.match(html, /Last render <strong>Never<\/strong>/);
  assert.match(html, /role="alert">Renderer out of memory/);
  assert.match(html, /Cache <strong>0 B<\/strong>/);
  assert.match(html, /class="cl-btn cl-btn-sm cl-btn-ghost-danger"[^>]*disabled=""/);
  assert.doesNotMatch(html, /role="progressbar"/);
  assert.doesNotMatch(html, /cl-render-cancel/);
});
