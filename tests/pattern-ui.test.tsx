/**
 * Server-render tests for the pattern library, pattern clip editor and scene
 * launcher. They catch markup/ARIA regressions and guarantee the new surfaces
 * mount without a browser.
 */

import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import { PatternRack } from "../src/ui/patterns/PatternRack";
import { PatternClipEditor } from "../src/ui/patterns/PatternClipEditor";
import { SceneLauncherGrid } from "../src/ui/patterns/SceneLauncherGrid";
import { DawTrack, LauncherScene, PatternClip, TrackPattern } from "../src/types";

function drumPattern(id = "pat-1", name = "Verse"): TrackPattern {
  return {
    id,
    trackId: "trk-1",
    name,
    color: "#38bdf8",
    lengthBeats: 4,
    content: {
      drumGrid: {
        kick: Array(16).fill(false).map((_, i) => i % 4 === 0),
        sub808: Array(16).fill(false),
        snare: Array(16).fill(false).map((_, i) => i === 4 || i === 12),
        hatClosed: Array(16).fill(false),
        hatOpen: Array(16).fill(false),
        perc: Array(16).fill(false),
      },
    },
    automation: [
      {
        id: "lane-1",
        trackId: "trk-1",
        param: "volume",
        enabled: true,
        points: [
          { id: "p1", beat: 0, value: 0.5, curve: "linear" },
          { id: "p2", beat: 4, value: 1, curve: "linear" },
        ],
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  };
}

function track(): DawTrack {
  const pattern = drumPattern();
  const clip: PatternClip = {
    id: "clip-1",
    trackId: "trk-1",
    patternId: pattern.id,
    startBeat: 0,
    endBeat: 8,
    loop: true,
    gain: 0.8,
    velocityScale: 1,
    transposeSemitones: 2,
  };
  return {
    id: "trk-1",
    name: "Drums",
    type: "drums",
    color: "#38bdf8",
    volume: 0.8,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    patterns: [pattern, drumPattern("pat-2", "Chorus")],
    patternClips: [clip],
    activePatternId: pattern.id,
    drumGrid: pattern.content.drumGrid,
  };
}

const noop = () => {};

test("pattern rack renders the selected track's patterns and library actions", () => {
  const html = renderToString(
    <PatternRack
      tracks={[track()]}
      selectedTrackId="trk-1"
      selectedPatternId="pat-1"
      onSelectTrack={noop}
      onSelectPattern={noop}
      onCreatePattern={noop}
      onDuplicatePattern={noop}
      onRenamePattern={noop}
      onDeletePattern={noop}
      onConvertTrack={noop}
      beatsPerBar={4}
    />
  );
  const text = html.replace(/<!--.*?-->/g, "");
  assert.match(text, /Pattern Rack/);
  assert.match(text, /Verse/);
  assert.match(text, /Chorus/);
  assert.match(text, /1 bar/);
  assert.match(text, /4b/);
  assert.match(html, /drum hit/);
  assert.match(html, /auto lane/);
  assert.match(html, /role="listbox"/);
  assert.match(html, /aria-selected="true"/);
  assert.match(html, /data-testid="pattern-new-from-track"/);
  assert.match(html, /Convert track to patterns|Fill song with pattern/);
});

test("pattern clip editor renders the clip lane, inspector and automation", () => {
  const t = track();
  const html = renderToString(
    <PatternClipEditor
      track={t}
      patterns={t.patterns || []}
      selectedPatternId="pat-1"
      currentBeat={2}
      bars={4}
      beatsPerBar={4}
      onSelectPattern={noop}
      onAddClip={noop}
      onUpdateClip={noop}
      onRemoveClip={noop}
      onSetClipAutomation={noop}
      onUpdatePatternAutomation={noop}
    />
  );
  assert.match(html, /Pattern Clips/);
  assert.match(html, /data-testid="pattern-clip-timeline"/);
  assert.match(html, /data-testid="pattern-clip-block"/);
  assert.match(html, /Verse/);
  assert.match(html, /loop/);
  assert.match(html, /\+2st/);
  assert.match(html, /Pattern automation/);
  assert.match(html, /data-testid="pattern-automation-toggle"/);
  assert.match(html, /data-testid="clip-pattern-select"/);
});

test("scene launcher renders tracks, scenes, follow actions and transport controls", () => {
  const t = track();
  const scenes: LauncherScene[] = [
    {
      id: "scene-1",
      name: "Scene 1",
      color: "#38bdf8",
      slots: {
        "trk-1": {
          patternId: "pat-1",
          follow: { action: "next", afterBars: 2 },
        },
      },
    },
    {
      id: "scene-2",
      name: "Scene 2",
      color: "#a78bfa",
      slots: { "trk-1": { patternId: "pat-2" } },
    },
  ];
  const html = renderToString(
    <SceneLauncherGrid
      tracks={[t]}
      scenes={scenes}
      activeSlots={[
        { trackId: "trk-1", sceneId: "scene-1", patternId: "pat-1", startBeat: 0 },
      ]}
      pending={[{ kind: "launch", trackId: "trk-1", targetBeat: 8 }]}
      quantizeBeats={4}
      performanceMode={true}
      beatsPerBar={4}
      currentBeat={4}
      onLaunchScene={noop}
      onLaunchSlot={noop}
      onStopTrack={noop}
      onStopAll={noop}
      onAddScene={noop}
      onRenameScene={noop}
      onDeleteScene={noop}
      onSetSlotPattern={noop}
      onSetFollow={noop}
      onSetQuantize={noop}
      onTogglePerformanceMode={noop}
      onCaptureScene={noop}
    />
  );
  assert.match(html, /Scene Launcher/);
  assert.match(html, /Performance mode/);
  assert.match(html, /data-testid="launcher-quantize"/);
  assert.match(html, /data-testid="launcher-stop-all"/);
  assert.match(html, /data-testid="scene-slot-scene-1-trk-1"/);
  assert.match(html, /Scene 1/);
  assert.match(html, /Scene 2/);
  assert.match(html, /Next scene/);
  assert.match(html, /queued/);
  assert.match(html, /active/);
  assert.match(html, /aria-pressed="true"/);
});
