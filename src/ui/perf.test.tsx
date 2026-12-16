import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import { playheadStore, readPlayheadBeat } from "./playheadStore";
import { PlayheadCursor, TransportPosition, PlayheadValue } from "./Playhead";
import { AutomationLanes } from "./AutomationLanes";
import { SampleClipLane } from "./SampleClipLane";
import { SynthStudio } from "./SynthStudio";
import { DawSequencer } from "./DawSequencer";
import { DawTrack } from "../types";

/**
 * Deterministic UI performance-regression guards (run by `npm test`).
 *
 * These do not assert wall-clock timings (which are flaky on CI). Instead they
 * pin the structural invariants that keep playback at 30 fps from re-rendering
 * the studio shell and arrangement:
 *   - the playhead store is the single source of truth and de-dupes ticks,
 *   - uncontrolled playhead leaves render from the store (so AppShell no longer
 *     needs transport state), while explicit props still win (controlled API),
 *   - heavy arrangement leaves stay memoized.
 */

beforeEach(() => {
  playheadStore.reset();
});

describe("playhead store", () => {
  it("notifies subscribers only when the playhead actually changes", () => {
    let calls = 0;
    const unsubscribe = playheadStore.subscribe(() => {
      calls++;
    });
    playheadStore.set(1.5, 6);
    playheadStore.set(1.5, 6); // same tick (throttled transport duplicate)
    assert.equal(calls, 1);
    assert.deepEqual(playheadStore.getSnapshot(), { beat: 1.5, step16: 6 });
    playheadStore.set(2, 8);
    assert.equal(calls, 2);
    unsubscribe();
    playheadStore.set(3, 12);
    assert.equal(calls, 2);
  });

  it("reset() rewinds and notifies without emitting a redundant tick", () => {
    let calls = 0;
    playheadStore.set(4, 0);
    const unsubscribe = playheadStore.subscribe(() => {
      calls++;
    });
    playheadStore.reset();
    assert.deepEqual(playheadStore.getSnapshot(), { beat: 0, step16: 0 });
    assert.equal(calls, 1);
    playheadStore.reset();
    assert.equal(calls, 1);
    unsubscribe();
  });

  it("readPlayheadBeat honours explicit props and falls back to the store", () => {
    playheadStore.set(6, 8);
    assert.equal(readPlayheadBeat(), 6);
    assert.equal(readPlayheadBeat(2), 2);
  });
});

describe("playhead leaves (uncontrolled store subscription)", () => {
  it("PlayheadCursor renders from the store when no beat prop is given", () => {
    playheadStore.set(4, 0);
    const html = renderToString(
      <PlayheadCursor className="cl-tl-playhead" totalBeats={16} />
    );
    assert.match(html, /class="cl-tl-playhead"/);
    assert.match(html, /left:25%/);
  });

  it("PlayheadCursor clamps out-of-range beats and honours a controlled beat prop", () => {
    playheadStore.set(100, 0);
    const clamped = renderToString(
      <PlayheadCursor className="cl-tl-playhead" totalBeats={16} />
    );
    assert.match(clamped, /left:100%/);
    // Controlled prop overrides the store (existing component API).
    const controlled = renderToString(
      <PlayheadCursor className="cl-tl-playhead" totalBeats={16} beat={2} />
    );
    assert.match(controlled, /left:12\.5%/);
    const zero = renderToString(
      <PlayheadCursor className="cl-tl-playhead" totalBeats={0} />
    );
    assert.match(zero, /left:0%/);
  });

  it("TransportPosition renders bar:beat from the store when uncontrolled", () => {
    playheadStore.set(5.5, 6);
    const live = renderToString(<TransportPosition perBar={4} />);
    assert.match(live, />2:2</);
    const controlled = renderToString(<TransportPosition perBar={4} beat={0.25} />);
    assert.match(controlled, />1:1</);
  });

  it("PlayheadValue derives its readout from the live beat", () => {
    playheadStore.set(3, 4);
    const live = renderToString(
      <PlayheadValue format={(b) => `beat ${b.toFixed(1)}`} />
    );
    assert.match(live, /beat 3\.0/);
  });
});

describe("perf-sensitive subtrees stay memoized", () => {
  const MEMO = Symbol.for("react.memo");
  it("SampleClipLane, AutomationLanes, SynthStudio and playhead leaves are React.memo components", () => {
    for (const [name, component] of Object.entries({
      SampleClipLane,
      AutomationLanes,
      SynthStudio,
      PlayheadCursor,
      TransportPosition,
      PlayheadValue,
    })) {
      assert.equal(
        (component as any).$$typeof,
        MEMO,
        `${name} should remain wrapped in React.memo`
      );
    }
  });
});

describe("DawSequencer playhead wiring", () => {
  function makeProps() {
    const noop = () => {};
    const track: DawTrack = {
      id: "trk-1",
      name: "Keys",
      type: "synth",
      color: "#38bdf8",
      volume: 0.8,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: false,
      synthVoice: "junoPad",
      synthSteps: [{ step: 0, midi: 48, velocity: 0.8, lengthSteps: 4 }],
    };
    return {
      isPlaying: false,
      isRecordingPattern: false,
      bars: 4,
      bpm: 94,
      quantize: "1/16" as const,
      loopRegion: { enabled: false, startBeat: 0, endBeat: 16 },
      swing: 0,
      metronome: false,
      timeSignature: { numerator: 4, denominator: 4 },
      markers: [],
      automation: [],
      countInBars: 0,
      onUpdateAutomation: noop,
      onUpdateMarkers: noop,
      onAddMarker: noop,
      onChangeTimeSignature: noop,
      onChangeCountIn: noop,
      onApplyTemplate: noop,
      onBeginArrangementEdit: noop,
      onImportMidi: noop,
      onExportMidi: noop,
      canUndo: false,
      canRedo: false,
      savedSessions: [],
      onSaveNamedSession: noop,
      onLoadNamedSession: noop,
      onDeleteNamedSession: noop,
      fxBuses: [
        {
          id: "fx-1",
          name: "FX",
          color: "#fff",
          volume: 1,
          muted: false,
          graph: { nodes: [], connections: [] },
        },
      ],
      activeFxBusId: "fx-1",
      controllers: [],
      onAddFxBus: noop,
      onSelectFxBus: noop,
      onUpdateFxBus: noop,
      onRemoveFxBus: noop,
      onAddController: noop,
      onUpdateController: noop,
      onRemoveController: noop,
      slices: [],
      selectedSliceIndex: 0,
      tracks: [track],
      selectedTrackId: track.id,
      onSelectTrack: noop,
      onAddTrack: noop,
      onDuplicateTrack: noop,
      onRemoveTrack: noop,
      onUpdateTrack: noop,
      onTogglePlay: noop,
      onStopRewind: noop,
      onSeekBeat: noop,
      onLoopRegionChange: noop,
      onSwingChange: noop,
      onToggleMetronome: noop,
      onTapTempo: noop,
      onUndo: noop,
      onRedo: noop,
      onSaveProject: noop,
      onLoadProject: noop,
      onToggleRecordPattern: noop,
      onBarsChange: noop,
      onQuantizeChange: noop,
      onAddSamplerEvent: noop,
      onRemoveSamplerEvent: noop,
      assets: [],
      playbackSpeed: 1,
      onAddSampleClip: noop,
      onUpdateSampleClip: noop,
      onRemoveSampleClip: noop,
      onDropSampleOnTrack: noop,
      onAssignTrackAsset: noop,
      onUndoSamplerEvent: noop,
      onClearSamplerEvents: noop,
      onToggleDrumStep: noop,
      onToggleDrumMute: noop,
      onLoadDrumPreset: noop,
      drumKit: "trap-808",
      onLoadDrumKit: noop,
      onLoadCustomDrumSample: noop,
      onImportDrumKitFiles: noop,
      onToggleSynthStep: noop,
      onClearSynthSteps: noop,
      onBounceWav: noop,
      onVerifyMultisample: noop,
    };
  }

  it("reads the shared playhead when currentBeat/currentStep16 are omitted", () => {
    playheadStore.set(4, 0);
    const html = renderToString(<DawSequencer {...makeProps()} />);
    // Bar : Beat readout + both ruler and lane playheads follow the store.
    assert.match(html, /cl-pos-readout[^>]*>2:1</);
    assert.match(html, /cl-ruler-playhead[^>]*left:25%/);
    assert.match(html, /cl-tl-playhead[^>]*left:25%/);
  });

  it("still honours explicit currentBeat/currentStep16 props (controlled API)", () => {
    playheadStore.set(12, 0);
    const html = renderToString(
      <DawSequencer {...makeProps()} currentBeat={2} currentStep16={8} />
    );
    assert.match(html, /cl-pos-readout[^>]*>1:3</);
    assert.match(html, /cl-ruler-playhead[^>]*left:12\.5%/);
    assert.doesNotMatch(html, /cl-ruler-playhead[^>]*left:75%/);
  });
});
