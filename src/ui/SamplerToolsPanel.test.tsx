import { describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import type { Slice } from "../types";
import { SamplerToolsPanel } from "./SamplerToolsPanel";

function fakeBuffer(seconds = 0.25, channels = 2, sampleRate = 48000): AudioBuffer {
  const length = Math.round(seconds * sampleRate);
  const data = Array.from({ length: channels }, (_, ch) => {
    const channel = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      channel[i] = 0.4 * Math.sin((2 * Math.PI * (220 + ch * 110) * i) / sampleRate);
    }
    return channel;
  });
  return {
    numberOfChannels: channels,
    length,
    sampleRate,
    duration: seconds,
    getChannelData: (ch: number) => data[ch],
  } as unknown as AudioBuffer;
}

const slice: Slice = {
  id: "s",
  index: 0,
  ordinal: 1,
  name: "Verse vox",
  start: 0.02,
  end: 0.2,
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

const noop = () => {};

describe("sampler tools panel", () => {
  it("renders the real time/pitch/formant/resample and non-destructive command UI", () => {
    const html = renderToString(
      <SamplerToolsPanel
        buffer={fakeBuffer()}
        slice={slice}
        onPreview={noop}
        onStopPreview={noop}
        onCommit={noop}
      />
    );
    assert.match(html, /Sample tools/);
    assert.match(html, /Verse vox/);
    assert.match(html, /WSOLA/);
    assert.match(html, /Phase vocoder/);
    assert.match(html, /Add stretch/);
    assert.match(html, /Add pitch/);
    assert.match(html, /Add formant/);
    assert.match(html, /Add resample/);
    assert.match(html, /Add dither/);
    assert.match(html, /TPDF \+ shaping|TPDF/);
    assert.match(html, /Normalize/);
    assert.match(html, /Trim to selection/);
    assert.match(html, /No commands yet/);
    assert.match(html, /Render as new asset/);
    assert.match(html, /non-destructive/i);
    assert.match(html, /data-testid="sampler-tools-panel"/);
  });

  it("shows an empty state without a buffer", () => {
    const html = renderToString(
      <SamplerToolsPanel
        buffer={null}
        slice={null}
        onPreview={noop}
        onStopPreview={noop}
        onCommit={noop}
      />
    );
    assert.match(html, /Load a sample or select a chop/);
  });
});
