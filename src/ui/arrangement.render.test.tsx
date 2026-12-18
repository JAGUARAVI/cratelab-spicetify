import { describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import { DawTrack, AutomationLane } from "../types";
import { PianoRoll } from "./PianoRoll";
import { AutomationLanes } from "./AutomationLanes";
import { SectionStrip, ArrangementSettings } from "./ArrangementExtras";
import { SynthStudio } from "./SynthStudio";
import { DawSequencer } from "./DawSequencer";
import { TempoLane } from "./TempoLane";

/**
 * Server-render smoke tests: these catch real React errors (bad props, unstable
 * derivations, bad conditional hooks) in the new UI without a browser, and
 * verify that notes/points/sections actually make it into the DOM.
 */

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
      { step: 0, midi: 48, velocity: 0.8, lengthSteps: 4 },
      { step: 8, midi: 52, velocity: 0.6, lengthSteps: 2 },
      { step: 20, midi: 55, velocity: 0.9, lengthSteps: 1 },
    ],
  };
}

function lane(): AutomationLane {
  return {
    id: "lane-1",
    trackId: "t1",
    param: "volume",
    enabled: true,
    points: [
      { id: "p1", beat: 0, value: 0.2, curve: "ease" },
      { id: "p2", beat: 8, value: 1, curve: "linear" },
    ],
  };
}

describe("arrangement UI rendering", () => {
  it("renders the piano roll notes, ghost notes and velocity lane", () => {
    const html = renderToString(
      <PianoRoll
        track={synthTrack()}
        bars={4}
        stepsPerBar={16}
        currentBeat={4}
        isPlaying
        onUpdateTrack={() => {}}
        ghostSteps={[{ step: 0, midi: 50, velocity: 0.5, lengthSteps: 2 }]}
      />
    );
    assert.match(html, /cl-pr-note/);
    assert.match(html, /cl-pr-ghost/);
    assert.match(html, /cl-pr-vel-lane/);
    assert.match(html, /C4/);
    assert.match(html, /Dup →/);
    assert.match(html, /Quantize/);
    assert.match(html, /Auto-Tune MIDI/);
    // 3 notes in the first two visible bars, one outside the visible window.
    const noteCount = (html.match(/cl-pr-note-label/g) || []).length;
    assert.ok(noteCount >= 2);
  });

  it("renders the NovaSynth studio with the new piano roll inside", () => {
    const html = renderToString(
      <SynthStudio
        track={synthTrack()}
        bars={4}
        stepsPerBar={16}
        currentBeat={0}
        currentStep16={0}
        currentBar={0}
        isPlaying={false}
        onUpdateTrack={() => {}}
      />
    );
    assert.match(html, /NOVASYNTH/);
    assert.match(html, /cl-pr-grid/);
    assert.match(html, /Filter XY Pad/);
  });

  it("renders the full arrangement view with sections, automation and MIDI controls", () => {
    const noop = () => {};
    const html = renderToString(
      <DawSequencer
        isPlaying={false}
        isRecordingPattern={false}
        currentBeat={2}
        currentStep16={8}
        bars={4}
        quantize="1/16"
        loopRegion={{ enabled: true, startBeat: 0, endBeat: 8 }}
        swing={0.1}
        metronome
        timeSignature={{ numerator: 3, denominator: 4 }}
        markers={[{ id: "m1", beat: 0, name: "Intro", kind: "section" }]}
        automation={[lane()]}
        countInBars={1}
        onUpdateAutomation={noop}
        onUpdateMarkers={noop}
        onAddMarker={noop}
        onChangeTimeSignature={noop}
        onChangeCountIn={noop}
        onApplyTemplate={noop}
        onBeginArrangementEdit={noop}
        onImportMidi={noop}
        onExportMidi={noop}
        canUndo
        canRedo={false}
        savedSessions={[]}
        onSaveNamedSession={noop}
        onLoadNamedSession={noop}
        onDeleteNamedSession={noop}
        fxBuses={[{ id: "fx-1", name: "FX", color: "#fff", volume: 1, muted: false, graph: { nodes: [], connections: [] } }]}
        activeFxBusId="fx-1"
        controllers={[]}
        onAddFxBus={noop}
        onSelectFxBus={noop}
        onUpdateFxBus={noop}
        onRemoveFxBus={noop}
        onAddController={noop}
        onUpdateController={noop}
        onRemoveController={noop}
        slices={[]}
        selectedSliceIndex={0}
        tracks={[synthTrack()]}
        selectedTrackId="t1"
        onSelectTrack={noop}
        onAddTrack={noop}
        onDuplicateTrack={noop}
        onRemoveTrack={noop}
        onUpdateTrack={noop}
        onTogglePlay={noop}
        onStopRewind={noop}
        onSeekBeat={noop}
        onLoopRegionChange={noop}
        onSwingChange={noop}
        onToggleMetronome={noop}
        onTapTempo={noop}
        onUndo={noop}
        onRedo={noop}
        onSaveProject={noop}
        onLoadProject={noop}
        onToggleRecordPattern={noop}
        onBarsChange={noop}
        onQuantizeChange={noop}
        onAddSamplerEvent={noop}
        onRemoveSamplerEvent={noop}
        onUndoSamplerEvent={noop}
        onClearSamplerEvents={noop}
        onToggleDrumStep={noop}
        onToggleDrumMute={noop}
        onLoadDrumPreset={noop}
        drumKit="trap-808"
        onLoadDrumKit={noop}
        onLoadCustomDrumSample={noop}
        onImportDrumKitFiles={noop}
        onToggleSynthStep={noop}
        onClearSynthSteps={noop}
        onBounceWav={noop}
      />
    );
    assert.match(html, /Arrangement/);
    assert.match(html, /SECTIONS \/ MARKERS/);
    assert.match(html, /Automation Lanes/);
    assert.match(html, /cl-transport-play/);
    assert.match(html, /Arrangement length in bars/);
    assert.match(html, /NOVASYNTH/);
    // Meter/length setup folds away by default to keep the timeline compact.
    assert.match(html, /Setup/);
  });

  it("renders a selected sampler track that owns clips without a TDZ crash", () => {
    const sampler = {
      ...synthTrack(),
      id: "s1",
      name: "Hat Rolls",
      type: "sampler" as const,
      synthVoice: undefined,
      synthSteps: [],
      assetId: "a1",
      clips: [
        {
          id: "c1",
          trackId: "s1",
          assetId: "a1",
          startBeat: 0,
          endBeat: 1,
          offsetSec: 0,
          gain: 0.9,
          fadeInSec: 0.01,
          fadeOutSec: 0.05,
        },
      ],
    } as any;
    const props: any = {
      isPlaying: false,
      isRecordingPattern: false,
      currentBeat: 0,
      currentStep16: 0,
      bars: 4,
      bpm: 140,
      quantize: "1/16",
      loopRegion: { enabled: false, startBeat: 0, endBeat: 16 },
      swing: 0,
      metronome: false,
      timeSignature: { numerator: 4, denominator: 4 },
      markers: [],
      automation: [],
      countInBars: 0,
      fxBuses: [],
      activeFxBusId: "fx-1",
      controllers: [],
      slices: [],
      selectedSliceIndex: 0,
      tracks: [sampler],
      selectedTrackId: "s1",
      drumKit: "trap-808",
      assets: [
        {
          assetId: "a1",
          name: "Hat Roll Sample",
          kind: "library",
          license: "original",
          createdAt: 1,
        },
      ],
      playbackSpeed: 1,
      savedSessions: [],
      canUndo: false,
      canRedo: false,
    };
    const html = renderToString(React.createElement(DawSequencer, props));
    assert.match(html, /cl-sample-clip/);
    assert.match(html, /Hat Roll Sample|Hat Rolls/);
    assert.match(html, /Auto-Tune MIDI/);
  });

  it("renders an automation lane with points and an editable envelope", () => {
    const html = renderToString(
      <AutomationLanes
        tracks={[synthTrack()]}
        lanes={[lane()]}
        bars={4}
        beatsPerBar={4}
        currentBeat={2}
        onChange={() => {}}
      />
    );
    assert.match(html, /cl-auto-lane/);
    assert.match(html, /cl-auto-point/);
    assert.match(html, /cl-auto-line/);
    assert.match(html, /Fade In/);
    assert.match(html, /Keys[\s\S]*Volume/);
  });

  it("shows the empty automation state and add-lane controls", () => {
    const html = renderToString(
      <AutomationLanes
        tracks={[synthTrack()]}
        lanes={[]}
        bars={4}
        beatsPerBar={4}
        currentBeat={0}
        onChange={() => {}}
      />
    );
    assert.match(html, /No drawn automation yet/);
    assert.match(html, /\+ Lane/);
  });

  it("renders the global tempo lane with points, curve controls and the warp limitation", () => {
    const html = renderToString(
      <TempoLane
        tempoMap={[
          { beat: 0, bpm: 94, curve: "step" },
          { beat: 8, bpm: 120, curve: "linear" },
          { beat: 16, bpm: 90, curve: "step" },
        ]}
        bpm={94}
        bars={4}
        beatsPerBar={4}
        currentBeat={8}
        collapsed={false}
        onToggleCollapsed={() => {}}
        onChange={() => {}}
      />
    );
    assert.match(html, /Global tempo map/);
    assert.match(html, /TEMPO/);
    assert.match(html, /cl-tempo-lane/);
    assert.match(html, /cl-tempo-point/);
    const points = (html.match(/cl-tempo-point/g) || []).length;
    assert.ok(points >= 3, `expected 3 tempo points, got ${points}`);
    assert.match(html, /Ramp/);
    assert.match(html, /Step/);
    assert.match(html, /Delete point/);
    assert.match(html, /Fixed tempo/);
    assert.match(html, /Selected tempo point BPM/);
    assert.match(html, /Map range 90.0–120.0 BPM/);
    assert.match(html, /Audio clips are not auto-warped/);
    assert.match(html, /current tempo/i);
  });

  it("collapses the tempo lane while keeping the live BPM readout", () => {
    const html = renderToString(
      <TempoLane
        tempoMap={[{ beat: 0, bpm: 94, curve: "step" }]}
        bpm={94}
        bars={4}
        beatsPerBar={4}
        collapsed
        onToggleCollapsed={() => {}}
        onChange={() => {}}
      />
    );
    assert.match(html, /Expand global tempo map/);
    assert.match(html, /BPM/);
    assert.doesNotMatch(html, /class="cl-tempo-lane/);
  });

  it("renders the tempo lane inside the sequencer on the shared beat timeline", () => {
    const noop = () => {};
    const props: any = {
      isPlaying: false,
      isRecordingPattern: false,
      currentBeat: 2,
      currentStep16: 8,
      bars: 4,
      bpm: 100,
      tempoMap: [
        { beat: 0, bpm: 100, curve: "step" },
        { beat: 8, bpm: 130, curve: "linear" },
      ],
      onTempoMapChange: noop,
      quantize: "1/16",
      loopRegion: { enabled: false, startBeat: 0, endBeat: 16 },
      swing: 0,
      metronome: false,
      timeSignature: { numerator: 4, denominator: 4 },
      markers: [],
      automation: [],
      countInBars: 0,
      fxBuses: [],
      activeFxBusId: "fx-1",
      controllers: [],
      slices: [],
      selectedSliceIndex: 0,
      tracks: [synthTrack()],
      selectedTrackId: "t1",
      drumKit: "trap-808",
      assets: [],
      playbackSpeed: 1,
      savedSessions: [],
      canUndo: false,
      canRedo: false,
    };
    const html = renderToString(React.createElement(DawSequencer, props));
    assert.match(html, /cl-tempo/);
    assert.match(html, /cl-tempo-lane/);
    assert.match(html, /TEMPO/);
    // Transport and ruler both show the current BPM.
    assert.ok((html.match(/cl-transport-bpm/g) || []).length >= 1);
    assert.ok((html.match(/cl-ruler-bpm/g) || []).length >= 1);
  });

  it("renders section bands, marker chips and the transport settings", () => {
    const strip = renderToString(
      <SectionStrip
        markers={[
          { id: "m1", beat: 0, name: "Intro", kind: "section", endBeat: 8 },
          { id: "m2", beat: 8, name: "Drop", kind: "section" },
          { id: "m3", beat: 4, name: "Fill", kind: "marker" },
        ]}
        bars={4}
        beatsPerBar={4}
        currentBeat={4}
        onChange={() => {}}
      />
    );
    assert.match(strip, /cl-section-band/);
    assert.match(strip, /Intro/);
    assert.match(strip, /Drop/);
    assert.match(strip, /cl-marker-flag/);
    assert.match(strip, /cl-marker-chips/);

    const settings = renderToString(
      <ArrangementSettings
        bars={8}
        timeSignature={{ numerator: 3, denominator: 4 }}
        countInBars={1}
        onChangeBars={() => {}}
        onChangeTimeSignature={() => {}}
        onChangeCountIn={() => {}}
        onApplyTemplate={() => {}}
      />
    );
    assert.match(settings, /Meter/);
    assert.match(settings, /3\/4/);
    assert.match(settings, /Count-in/);
    assert.match(settings, /Apply/);
    assert.match(settings, /Boom-Bap Starter/);
  });
});
