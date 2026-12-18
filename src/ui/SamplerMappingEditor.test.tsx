import { describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import type { Slice } from "../types";
import {
  createEmptyMapping,
  createMappingFromSlices,
  createSamplerPad,
  createSamplerZone,
} from "../sampler/mappingModel";
import { SamplerMappingEditor } from "./SamplerMappingEditor";

function slice(index: number): Slice {
  return {
    id: `s-${index}`,
    index,
    ordinal: index + 1,
    name: `Chop ${index + 1}`,
    start: index,
    end: index + 1,
    color: "#38bdf8",
    pitchSemitones: 0,
    detuneCents: 0,
    reverse: false,
    gain: 1,
    pan: 0,
    attack: 0.002,
    decay: 0.05,
    sustain: 1,
    release: 0.03,
    triggerMode: "oneshot",
    chokeGroup: 0,
    keyBinding: "1",
  };
}

const noop = () => {};

describe("sampler mapping editor", () => {
  it("renders an empty mapping with build and import/export affordances", () => {
    const html = renderToString(
      <SamplerMappingEditor
        mapping={null}
        slices={[slice(0)]}
        onMappingChange={noop}
        onTriggerPad={noop}
        onReleasePad={noop}
      />
    );
    assert.match(html, /Multisample Mapping/);
    assert.match(html, /Build from chops/);
    assert.match(html, /Export JSON/);
    assert.match(html, /Export SFZ/);
    assert.match(html, /Slice → pads/);
    assert.match(html, /No zones yet/);
    assert.match(html, /data-testid="sampler-mapping-editor"/);
  });

  it("renders authored zones, loop/filter/LFO fields, pads and chord sets", () => {
    const base = createMappingFromSlices([slice(0), slice(1)]);
    base.zones[0].loop = {
      enabled: true,
      startSec: 0.1,
      endSec: 0.6,
      crossfadeSec: 0.02,
      crossfadeCurve: "equal-power",
    };
    base.zones[0].filter = { ...base.zones[0].filter, enabled: true, cutoffHz: 900 };
    base.zones[0].lfo = { ...base.zones[0].lfo, enabled: true, target: "pitch", depth: 0.4 };
    base.zones[0].startMod.startVelSec = 0.05;
    base.zones[0].roundRobinGroup = "rr";
    base.pads[0] = createSamplerPad({
      index: 0,
      name: "Layered Kick",
      key: 36,
      zoneIds: [base.zones[0].id, base.zones[1].id],
      chokeGroup: 2,
    });
    base.chordSets = [{ id: "c", name: "Minor", padIndices: [0, 1], offsets: [0, 3] }];
    base.activeChordSetId = "c";
    const html = renderToString(
      <SamplerMappingEditor
        mapping={base}
        slices={[slice(0), slice(1)]}
        onMappingChange={noop}
        onTriggerPad={noop}
        onReleasePad={noop}
      />
    );
    assert.match(html, /Layered Kick/);
    assert.match(html, /Loop \/ crossfade/);
    assert.match(html, /Sample start \/ end modulation/);
    assert.match(html, /Filter/);
    assert.match(html, /LFO/);
    assert.match(html, /Amp envelope/);
    assert.match(html, /Granular/);
    assert.match(html, /Cloud/);
    assert.match(html, /Scan speed/);
    assert.match(html, /Chord sets/);
    assert.match(html, /Minor/);
    assert.match(html, /value="0.02"/);
    assert.match(html, /choke 2/);
  });

  it("keeps em dashes and control labels accessible", () => {
    const mapping = createEmptyMapping({
      zones: [createSamplerZone({ id: "z", name: "Zone A", sliceIndex: 0 })],
    });
    const html = renderToString(
      <SamplerMappingEditor
        mapping={mapping}
        slices={[slice(0)]}
        onMappingChange={noop}
        onTriggerPad={noop}
        onReleasePad={noop}
      />
    );
    assert.match(html, /aria-label="Sampler mapping editor"/);
    assert.match(html, /aria-label="Sampler zones"/);
    assert.match(html, /aria-label="Import sampler mapping"/);
  });
});
