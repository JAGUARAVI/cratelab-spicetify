import { describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";

import MidiPanel from "../../src/ui/MidiPanel";
import { midiMappingStore } from "../../src/midi/mappingStore";
import { midiMonitor } from "../../src/midi/monitor";
import { parseMidiMessage } from "../../src/midi/messages";

function panel(extra: Partial<React.ComponentProps<typeof MidiPanel>> = {}) {
  return renderToString(
    <MidiPanel
      devices={[
        { id: "in-1", name: "Launchkey 25", manufacturer: "Novation", state: "connected" },
      ]}
      status="1 MIDI input connected"
      enabled
      onToggleEnabled={() => {}}
      onClose={() => {}}
      selectedTrackName="Piano"
      clockState={{
        running: true,
        bpm: 120,
        confident: true,
        pulseInBeat: 4,
        beatsSinceStart: 8,
        lastPulseAt: 1000,
      }}
      {...extra}
    />
  );
}

describe("MIDI panel UI", () => {
  it("renders inputs, controller preset, MPE, clock, snap and monitor", () => {
    midiMappingStore.applyPreset("generic");
    const html = panel();
    assert.match(html, /MIDI &amp; CONTROLLERS/);
    assert.match(html, /Launchkey 25/);
    assert.match(html, /Novation/);
    assert.match(html, /1 MIDI input connected/);
    assert.match(html, /Controller preset/);
    assert.match(html, /Generic MIDI Controller/);
    assert.match(html, /MPE \/ aftertouch/);
    assert.match(html, /Clock &amp; sync/);
    assert.match(html, /Follow external tempo/);
    assert.match(html, /Note snap \(Auto-Tune\)/);
    assert.match(html, /Snap incoming notes to key \/ scale/);
    assert.match(html, /CC learn &amp; mappings/);
    assert.match(html, /Learn CC/);
    assert.match(html, /MIDI monitor/);
    assert.match(html, /Selected track: Piano/);
    assert.match(html, /External clock/);
    assert.match(html, /120\.0 BPM/);
  });

  it("renders the learned mapping table with CC names and targets", () => {
    midiMappingStore.applyPreset("generic");
    const html = panel();
    assert.match(html, /Mod Wheel/);
    assert.match(html, /Channel Volume/);
    assert.match(html, /Macro/);
    assert.match(html, /Track/);
    assert.match(html, /Linear/);
  });

  it("shows the monitor entries with channel and note labels", () => {
    midiMonitor.clear();
    midiMonitor.record(parseMidiMessage([0x90, 60, 100], 1000)!, "in", "Launchkey 25", 1000);
    midiMonitor.record(parseMidiMessage([0xb0, 74, 64], 1010)!, "in", "Launchkey 25", 1010);
    const html = panel();
    assert.match(html, /C4 on/);
    assert.match(html, /Cutoff/);
    assert.match(html, /Launchkey 25/);
  });

  it("renders an honest empty state when no inputs are connected", () => {
    const html = panel({ devices: [], status: "MIDI on · waiting for a controller" });
    assert.match(html, /waiting for a controller/);
    assert.match(html, /No MIDI inputs detected/);
  });
});
