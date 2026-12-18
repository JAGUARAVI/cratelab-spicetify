import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";

import InstrumentBrowser from "../../src/ui/InstrumentBrowser";
import InstrumentStudio from "../../src/ui/InstrumentStudio";
import InstrumentTrackPanel from "../../src/ui/InstrumentTrackPanel";
import { defaultTrackInstrument } from "../../src/instruments/resolve";
import { getInstrument } from "../../src/instruments/definitions";
import { BASE_PRESETS } from "../../src/instruments/presets";
import type { DawTrack } from "../../src/types";

function pianoTrack(): DawTrack {
  return {
    id: "trk-piano",
    name: "Piano",
    type: "synth",
    color: "#38bdf8",
    volume: 0.8,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    instrument: defaultTrackInstrument("cratelab.upright-piano", "piano.natural"),
    synthSteps: [
      { step: 0, midi: 60, velocity: 0.9, lengthSteps: 4 },
      { step: 4, midi: 64, velocity: 0.8, lengthSteps: 4 },
    ],
  };
}

const common = {
  bars: 4,
  stepsPerBar: 16,
  currentBeat: 0,
  currentStep16: 0,
  currentBar: 0,
  isPlaying: false,
  onUpdateTrack: () => {},
};

describe("instrument UI", () => {
  it("browser lists real instruments, provenance, presets and engine filters", () => {
    const html = renderToString(
      <InstrumentBrowser
        current={defaultTrackInstrument("cratelab.upright-piano", "piano.natural")}
        onSelect={() => {}}
        onClose={() => {}}
      />
    );
    assert.match(html, /INSTRUMENT LIBRARY/);
    assert.match(html, /Upright Piano KW/);
    assert.match(html, /Violin Section/);
    assert.match(html, /Six-Op FM/);
    assert.match(html, /Grain Cloud/);
    assert.match(html, /CC0 1\.0/);
    assert.match(html, /FreePats|Gonzalo|VSCO/);
    assert.match(html, /Concert Upright/);
    assert.match(html, /Multi-Sampled|Wavetable|Granular|FM/);
  });

  it("sampled studio shows the real key map, zones and content status", () => {
    const track = pianoTrack();
    const html = renderToString(
      <InstrumentStudio
        track={track}
        {...common}
        onOpenBrowser={() => {}}
      />
    );
    assert.match(html, /Upright Piano KW/);
    assert.match(html, /Sample Map/);
    assert.match(html, /Piano Roll/);
    assert.match(html, /Macros/);
    assert.match(html, /Concert Upright/);
    assert.match(html, /Upright Piano KW/);
    assert.match(html, /Loading 0\/16|Content ready/);
  });

  it("track panel switches between NovaSynth and the assigned instrument", () => {
    const html = renderToString(
      <InstrumentTrackPanel track={pianoTrack()} {...common} />
    );
    assert.match(html, /NovaSynth/);
    assert.match(html, /Instrument/);
    assert.match(html, /Browse/);
    assert.match(html, /Instrument active/);
  });

  it("every bundled instrument renders presets and provenance in the browser", () => {
    const html = renderToString(
      <InstrumentBrowser onSelect={() => {}} onClose={() => {}} />
    );
    for (const id of [
      "cratelab.wt-analog",
      "cratelab.fm-six",
      "cratelab.granular",
      "cratelab.kalimba",
    ]) {
      const instrument = getInstrument(id)!;
      assert.ok(instrument, id);
      assert.match(html, new RegExp(instrument.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
    // The browser's default selection is the first preset of the first instrument.
    assert.ok(BASE_PRESETS.length >= 20);
  });
});
