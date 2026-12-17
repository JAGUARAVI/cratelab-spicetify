import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";

import { AutotuneStudioPanel } from "../../src/ui/AutotuneStudioPanel";
import { AUTOTUNE_DEFAULT_PARAMS } from "../../src/autotune/types";
import { makeFakeBuffer } from "../autotune/harness";

const slice = {
  id: "slice-1",
  index: 0,
  ordinal: 1,
  name: "Chorus",
  start: 0.2,
  end: 0.9,
  color: "#fff",
  pitchSemitones: 0,
  detuneCents: 0,
  reverse: false,
  gain: 1,
  pan: 0,
  attack: 0.01,
  decay: 0.2,
  sustain: 0.8,
  release: 0.1,
  triggerMode: "oneshot" as const,
  chokeGroup: 0,
  keyBinding: "1",
};

function renderPanel(buffer: AudioBuffer | null) {
  return renderToString(
    React.createElement(AutotuneStudioPanel, {
      buffer,
      slice,
      params: { ...AUTOTUNE_DEFAULT_PARAMS },
      onParamsChange: () => {},
      onRender: async () => {
        throw new Error("not rendered in SSR");
      },
      onPreview: () => {},
      onStopPreview: () => {},
      onApply: () => {},
    })
  );
}

test("Auto-Tune Studio panel renders real controls and the monophonic contract", () => {
  const buffer = makeFakeBuffer([new Float32Array(44100)], 44100);
  const html = renderPanel(buffer);

  assert.match(html, /Auto-Tune Studio/);
  assert.match(html, /TD-PSOLA/);
  assert.match(html, /Monophonic vocals and instruments only/);
  assert.match(html, /Auto-Tune key/);
  assert.match(html, /Auto-Tune scale/);
  assert.match(html, /Retune speed/);
  assert.match(html, /Transition/);
  assert.match(html, /Humanize/);
  assert.match(html, /Vibrato/);
  assert.match(html, /Formant/);
  assert.match(html, /Transpose/);
  assert.match(html, /Correction range/);
  assert.match(html, /Tracking/);
  assert.match(html, /Selected slice/);
  assert.match(html, /Full sample/);
  assert.match(html, /Apply correction/);
  assert.match(html, /Detected/);
  assert.match(html, /Target/);
  assert.match(html, /Corrected/);
  // Apply is disabled until a real analysis has found correctable pitch.
  assert.match(html, /<button[^>]*disabled[^>]*>Apply correction<\/button>/);
});

test("Auto-Tune Studio panel explains the empty state instead of faking data", () => {
  const html = renderPanel(null);
  assert.match(html, /Load a sample or select a slice to analyse its pitch/);
  assert.match(html, /waiting for audio|no pitch yet/);
  assert.match(html, /<button[^>]*disabled[^>]*>Apply correction<\/button>/);
  assert.match(html, /aria-label="Auto-Tune key"/);
  assert.match(html, /B<\/option>/); // full 12-note key list, C..B
});
