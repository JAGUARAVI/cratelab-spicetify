import { describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import { AutotuneMidiPanel, AutotuneMidiPreview } from "../../src/ui/AutotuneMidiPanel";
import { PianoRoll } from "../../src/ui/PianoRoll";
import {
  DEFAULT_AUTOTUNE_MIDI_SETTINGS,
  buildTargetTimelineFromSynthSteps,
  sanitizeAutotuneMidiSettings,
} from "../../src/autotune/midi";
import type { DawTrack, SynthStep } from "../../src/types";

function synthTrack(): DawTrack {
  return {
    id: "t1",
    name: "Keys",
    type: "synth",
    color: "#38bdf8",
    volume: 0.7,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    synthVoice: "junoPad",
    synthSteps: [
      { step: 0, midi: 61, velocity: 0.8, lengthSteps: 4 },
      { step: 4, midi: 63, velocity: 0.6, lengthSteps: 2 },
    ],
  };
}

const preview: AutotuneMidiPreview = {
  selectionChanged: 1,
  trackChanged: 2,
  selectionTotal: 1,
  trackTotal: 2,
  outsideRange: 0,
};

function panel(settingsPatch: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const settings = sanitizeAutotuneMidiSettings({
    ...DEFAULT_AUTOTUNE_MIDI_SETTINGS,
    ...settingsPatch,
  });
  const notes = buildTargetTimelineFromSynthSteps(synthTrack().synthSteps || []);
  return renderToString(
    <AutotuneMidiPanel
      keyRoot={0}
      scale="major"
      settings={settings}
      onSettingsChange={() => {}}
      selectedPitchClasses={[1, 5]}
      selectedCount={1}
      totalCount={2}
      onApplySelection={() => {}}
      onApplyTrack={() => {}}
      preview={preview}
      followEnabled
      onFollowChange={() => {}}
      followSource="track"
      onFollowSourceChange={() => {}}
      followNotes={notes}
      currentBeat={1}
      {...extra}
    />
  );
}

describe("Auto-Tune MIDI UI", () => {
  it("renders the piano-roll Auto-Tune button alongside the scale controls", () => {
    const html = renderToString(
      <PianoRoll
        track={synthTrack()}
        bars={4}
        stepsPerBar={16}
        currentBeat={1}
        isPlaying={false}
        onUpdateTrack={() => {}}
      />
    );
    assert.match(html, /Auto-Tune MIDI/);
    assert.match(html, /Lock/);
    assert.match(html, /Fit/);
  });

  it("renders the panel with scale, strength, range, humanize and follow controls", () => {
    const html = panel();
    assert.match(html, /AUTO-TUNE MIDI/);
    assert.match(html, /C Major/);
    assert.match(html, /Apply selection/);
    assert.match(html, /Apply track/);
    assert.match(html, /Strength/);
    assert.match(html, /Range/);
    assert.match(html, /Humanize/);
    assert.match(html, /Transition/);
    assert.match(html, /MIDI follow/);
    assert.match(html, /2 target notes/);
    assert.match(html, /now C#4|now D#4/);
    assert.match(html, /LIVE TARGET/);
    assert.match(html, /Selection:/);
    assert.match(html, /of/);
  });

  it("explains chromatic mode instead of pretending to correct notes", () => {
    const html = panel({ mode: "chromatic", scale: "chromatic" });
    assert.match(html, /Chromatic/);
    assert.match(html, /Chromatic — no correction/);
    // Apply buttons stay in the DOM but are disabled.
    assert.match(html, /Apply selection/);
    assert.match(html, /disabled/);
  });

  it("shows chord-aware state and keeps an explicit target count", () => {
    const html = panel({ chordPitchClasses: [1, 5], chordToneBias: 0 }, { followEnabled: false });
    assert.match(html, /Chord .*\(2\)/);
    assert.match(html, /Off/);
  });

  it("shows the follow source selection and a no-target state without notes", () => {
    const html = panel({}, { followNotes: [], followEnabled: false, followSource: "selection" });
    assert.match(html, /Whole track/);
    assert.match(html, /Selection/);
    assert.match(html, /Off/);
  });
});
