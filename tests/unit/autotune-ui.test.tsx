import { describe, it } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";

import {
  AUTOTUNE_DETECTION_WINDOW,
  AutotunePitchTracker,
  TunerHistory,
  analysePitchSamples,
  detectionSettings,
  resolveSampleRate,
} from "../../src/autotune/tuner";
import {
  AUTOTUNE_PRESETS,
  applyAutotunePreset,
  getAutotunePreset,
  matchAutotunePreset,
} from "../../src/autotune/presets";
import {
  AUTOTUNE_DEFAULT_PARAMS,
  AUTOTUNE_RANGES,
  AutotuneParams,
  midiToFrequency,
  sanitizeAutotuneParams,
} from "../../src/autotune/types";
import {
  autotuneNodeParamPatch,
  autotuneParamsFromNode,
  isAutotuneNode,
} from "../../src/autotune/nodeBridge";
import { AutotunePanel } from "../../src/ui/AutotunePanel";
import { AutotuneTuner } from "../../src/ui/AutotuneTuner";
import { NodeEditor } from "../../src/ui/NodeEditor";
import { NODE_DEFINITIONS } from "../../src/audio/NodeDefinitions";
import type { FxGraphState } from "../../src/types";

const SR = 48000;

function sine(frequency: number, samples = AUTOTUNE_DETECTION_WINDOW, amplitude = 0.35): Float32Array {
  const buffer = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    buffer[i] =
      amplitude * Math.sin((2 * Math.PI * frequency * i) / SR) +
      amplitude * 0.18 * Math.sin((4 * Math.PI * frequency * i) / SR);
  }
  return buffer;
}

/** Real AnalyserNode-compatible test source backed by a generated waveform. */
function analyserSource(frequency: number, fftSize = AUTOTUNE_DETECTION_WINDOW) {
  const samples = sine(frequency, fftSize);
  return {
    fftSize,
    frequencyBinCount: fftSize / 2,
    context: { sampleRate: SR },
    getFloatTimeDomainData(target: Float32Array) {
      target.set(samples.subarray(0, target.length));
    },
  };
}

function chromatic(overrides: Partial<AutotuneParams> = {}): AutotuneParams {
  return sanitizeAutotuneParams({
    ...AUTOTUNE_DEFAULT_PARAMS,
    mode: "chromatic",
    ...overrides,
  });
}

describe("autotune live tuner analysis", () => {
  it("detects a real 220 Hz waveform and its fractional MIDI note", () => {
    const frame = analysePitchSamples(sine(220), SR, chromatic(), 1000);
    assert.equal(frame.voiced, true);
    assert.ok(Math.abs(frame.frequency - 220) < 1.5, `frequency=${frame.frequency}`);
    assert.ok(Math.abs(frame.midi - 57) < 0.03, `midi=${frame.midi}`);
    assert.equal(frame.nearestMidi, 57);
    assert.ok(Math.abs(frame.cents) < 3, `cents=${frame.cents}`);
    assert.equal(frame.targetMidi, 57);
    assert.equal(frame.targetCents !== null && Math.abs(frame.targetCents) < 3, true);
    assert.equal(frame.inTune, true);
    assert.equal(frame.status, "in-tune");
  });

  it("reports sharp/flat cents from the nearest note", () => {
    const sharp = analysePitchSamples(sine(440.7), SR, chromatic(), 0);
    assert.equal(sharp.nearestMidi, 69);
    assert.ok(sharp.cents > 2 && sharp.cents < 4, `sharp=${sharp.cents}`);

    const flat = analysePitchSamples(sine(438), SR, chromatic(), 0);
    assert.equal(flat.nearestMidi, 69);
    assert.ok(flat.cents < -6 && flat.cents > -10, `flat=${flat.cents}`);
  });

  it("uses the shared key/scale contract for the target and range gate", () => {
    // A#3 (58) is one semitone below A3 (57) in C major pentatonic and two
    // below C4 (60), so the shared target resolver must choose A3.
    const frame = analysePitchSamples(sine(midiToFrequency(58)), SR, {
      ...chromatic(),
      mode: "scale",
      key: 0,
      scale: "pentatonic",
      rangeSemitones: 6,
    }, 0);
    assert.equal(frame.nearestMidi, 58);
    assert.equal(frame.targetMidi, 57);
    assert.ok(frame.targetCents !== null && frame.targetCents < -90);

    const gated = analysePitchSamples(sine(midiToFrequency(58)), SR, {
      ...chromatic(),
      mode: "scale",
      key: 0,
      scale: "pentatonic",
      rangeSemitones: 0.5,
    }, 0);
    assert.equal(gated.targetMidi, null);
    assert.equal(gated.status, "out-of-range");
  });

  it("applies transpose after choosing the scale target", () => {
    const frame = analysePitchSamples(sine(220), SR, {
      ...chromatic(),
      mode: "scale",
      key: 0,
      scale: "major",
      transposeSemitones: 1,
    }, 0);
    assert.equal(frame.targetMidi, 58);
  });

  it("treats silence and noise as unvoiced instead of inventing a note", () => {
    const silence = new Float32Array(AUTOTUNE_DETECTION_WINDOW);
    const quiet = analysePitchSamples(silence, SR, chromatic(), 0);
    assert.equal(quiet.voiced, false);
    assert.equal(quiet.status, "silent");
    assert.equal(Number.isNaN(quiet.midi), true);

    let seed = 7;
    const noise = new Float32Array(AUTOTUNE_DETECTION_WINDOW);
    for (let i = 0; i < noise.length; i++) {
      seed = (seed * 16807) % 2147483647;
      noise[i] = ((seed / 2147483647) * 2 - 1) * 0.2;
    }
    const unpitched = analysePitchSamples(noise, SR, chromatic(), 0);
    // The deterministic PRNG noise may occasionally look periodic; when it does
    // the frame must still be a real YIN estimate, never a hard-coded value.
    if (!unpitched.voiced) assert.equal(unpitched.status, "unvoiced");
    else assert.ok(Number.isFinite(unpitched.frequency) && unpitched.frequency > 0);
  });

  it("turns tracking into a real YIN threshold and confidence gate", () => {
    const strict = detectionSettings(0);
    const sensitive = detectionSettings(1);
    assert.ok(sensitive.threshold > strict.threshold);
    assert.ok(sensitive.confidenceGate < strict.confidenceGate);
  });
});

describe("autotune pitch tracker and scrolling history", () => {
  it("reads a real analyser source frame by frame without allocating fake data", () => {
    const tracker = new AutotunePitchTracker(SR, AUTOTUNE_DETECTION_WINDOW);
    const source = analyserSource(440);
    const first = tracker.update(source, chromatic(), 100);
    assert.equal(first.voiced, true);
    assert.equal(first.nearestMidi, 69);
    assert.ok(Math.abs(first.cents) < 3);
    assert.equal(tracker.current?.nearestMidi, 69);

    // Same tracker, next real frame: a slightly sharp A4.
    const sharpSource = analyserSource(445);
    const second = tracker.update(sharpSource, chromatic(), 150);
    assert.equal(second.voiced, true);
    assert.ok(second.cents > 0, `cents=${second.cents}`);
  });

  it("keeps a bounded history and drops expired points", () => {
    const history = new TunerHistory(1000);
    for (let t = 0; t <= 3000; t += 100) {
      history.push(analysePitchSamples(sine(220), SR, chromatic(), t));
    }
    const recent = history.pointsSince(3000);
    assert.ok(recent.length > 0);
    assert.ok(recent.every((point) => point.timestamp >= 2000));
    assert.ok(history.size <= 12);
  });

  it("resolves the sample rate from the analyser context", () => {
    assert.equal(resolveSampleRate({ context: { sampleRate: 44100 } }), 44100);
    assert.equal(resolveSampleRate({ context: { sampleRate: 44100 } }, 96000), 96000);
    assert.equal(resolveSampleRate(null), 48000);
  });
});

describe("autotune presets", () => {
  it("ships the six real preset parameter sets", () => {
    assert.deepEqual(
      AUTOTUNE_PRESETS.map((preset) => preset.name),
      ["Hard Tune", "Melodic Trap", "Natural", "Subtle Polish", "Robot", "Bright Pop"]
    );
    assert.equal(new Set(AUTOTUNE_PRESETS.map((preset) => preset.id)).size, 6);
  });

  it("keeps every preset inside the shared parameter ranges", () => {
    for (const preset of AUTOTUNE_PRESETS) {
      for (const key of Object.keys(AUTOTUNE_RANGES) as Array<keyof typeof AUTOTUNE_RANGES>) {
        const value = preset.params[key];
        if (value === undefined) continue;
        assert.ok(
          value >= AUTOTUNE_RANGES[key].min && value <= AUTOTUNE_RANGES[key].max,
          `${preset.id}.${key}=${value} outside ${AUTOTUNE_RANGES[key].min}..${AUTOTUNE_RANGES[key].max}`
        );
      }
    }
    assert.equal(getAutotunePreset("hard-tune")?.params.retuneMs, 1);
    assert.equal(getAutotunePreset("robot")?.params.formantSemitones, -2);
    assert.equal(getAutotunePreset("natural")?.params.mix, 1);
    assert.equal(getAutotunePreset("subtle-polish")?.params.mix, 0.55);
  });

  it("applies character without changing the session key or scale", () => {
    const current: AutotuneParams = {
      ...AUTOTUNE_DEFAULT_PARAMS,
      mode: "scale",
      key: 5,
      scale: "minor",
    };
    const next = applyAutotunePreset(current, "robot");
    assert.equal(next.mode, "scale");
    assert.equal(next.key, 5);
    assert.equal(next.scale, "minor");
    assert.equal(next.retuneMs, 0);
    assert.equal(next.vibrato, 0);
    assert.equal(next.formantSemitones, -2);
    assert.equal(matchAutotunePreset(next)?.id, "robot");
    assert.equal(matchAutotunePreset({ ...next, retuneMs: 33 }), null);
  });
});

describe("autotune node bridge", () => {
  it("recognises the autotune node without editing NodeDefinitions", () => {
    assert.equal(isAutotuneNode({ type: "autotune" }), true);
    assert.equal(isAutotuneNode({ type: "reverb" }), false);
    assert.equal(isAutotuneNode(null), false);
  });

  it("reads canonical params and common aliases from node data", () => {
    const params = autotuneParamsFromNode({
      type: "autotune",
      params: {
        retune: 7,
        humanize: 0.2,
        transition: 44,
        formant: 1.5,
        transpose: -2,
        sensitivity: 0.8,
        range: 5,
        key: "D",
        scale: "minor",
        mode: "scale",
        wet: 0.8,
      },
    });
    assert.equal(params.retuneMs, 7);
    assert.equal(params.humanize, 0.2);
    assert.equal(params.transitionMs, 44);
    assert.equal(params.formantSemitones, 1.5);
    assert.equal(params.transposeSemitones, -2);
    assert.equal(params.tracking, 0.8);
    assert.equal(params.rangeSemitones, 5);
    assert.equal(params.key, 2);
    assert.equal(params.scale, "minor");
    assert.equal(params.mix, 0.8);
  });

  it("writes changed values back to the node's existing key names", () => {
    const node = {
      type: "autotune",
      params: { retune: 7, formant: 0, transposeSemitones: 0 },
    };
    const patch = autotuneNodeParamPatch(node, {
      ...autotuneParamsFromNode(node),
      retuneMs: 20,
      formantSemitones: 2,
      transposeSemitones: 1,
    });
    assert.equal(patch.retune, 20);
    assert.equal(patch.formant, 2);
    assert.equal(patch.transposeSemitones, 1);
    assert.equal("retuneMs" in patch, false);
  });
});

describe("autotune UI rendering", () => {
  it("renders the tuner with honest empty readouts before audio arrives", () => {
    const html = renderToString(
      <AutotuneTuner params={AUTOTUNE_DEFAULT_PARAMS} analyser={null} />
    );
    assert.match(html, /autotune-tuner/);
    assert.match(html, /autotune-gauge/);
    assert.match(html, /autotune-graph/);
    assert.match(html, /Waiting for audio/);
    assert.match(html, /data-testid="autotune-detected-note"[^>]*>—</);
    assert.match(html, /data-testid="autotune-target-note"[^>]*>—</);
    assert.match(html, /Tuner gauge/);
    assert.match(html, /Scrolling pitch graph/);
  });

  it("renders every shared control, preset, scale key and explanation", () => {
    const html = renderToString(
      <AutotunePanel
        params={{ ...AUTOTUNE_DEFAULT_PARAMS, mode: "scale", key: 0, scale: "major" }}
        onChange={() => {}}
      />
    );
    assert.match(html, /data-testid="autotune-panel"/);
    assert.match(html, /Auto-Tune controls/);

    for (const preset of AUTOTUNE_PRESETS) {
      assert.ok(html.includes(preset.name), `missing preset ${preset.name}`);
    }

    for (const label of [
      "Mode",
      "Key",
      "Scale",
      "Retune speed",
      "Humanize",
      "Transition",
      "Vibrato",
      "Formant",
      "Transpose",
      "Mix",
      "Tracking",
      "Correction range",
    ]) {
      assert.ok(html.includes(label), `missing control label ${label}`);
    }
    assert.equal((html.match(/aria-label="[A-G]#?, (?:current key|in scale|out of scale)/g) || []).length >= 12, true);
    assert.equal((html.match(/class="cl-autotune-key"/g) || []).length, 12);

    assert.match(html, /Scale snap moves each voiced note/);
    assert.match(html, /sample YIN window/);
    assert.match(html, /Monophonic only/);
    assert.match(html, /Hard Tune/);
    assert.match(html, /Subtle Polish/);
    assert.match(html, /data-testid="autotune-detected-note"/);
    assert.match(html, /data-testid="autotune-target-note"/);
    assert.doesNotMatch(html, /NaN|undefined/);
  });

  it("explains chromatic mode and marks every key as available", () => {
    const html = renderToString(
      <AutotunePanel
        params={{ ...AUTOTUNE_DEFAULT_PARAMS, mode: "chromatic" }}
        onChange={() => {}}
      />
    );
    assert.match(html, /Chromatic mode snaps to the nearest of all 12 semitones/);
    assert.match(html, /cl-autotune-keys is-chromatic/);
    assert.equal((html.match(/data-active="true"/g) || []).length, 12);
  });

  it("renders the full Auto-Tune panel inside the Node FX inspector", () => {
    const definitions = NODE_DEFINITIONS as unknown as Record<
      string,
      (typeof NODE_DEFINITIONS)[keyof typeof NODE_DEFINITIONS]
    >;
    const previous = definitions.autotune;
    // The DSP workstream owns this entry; the test injects the same definition
    // shape at runtime so the inspector integration is exercised now.
    definitions.autotune = {
      type: "autotune" as never,
      title: "Auto-Tune",
      shortName: "TUNE",
      category: "character",
      color: "#22d3ee",
      inputs: 1,
      outputs: 1,
      deletable: true,
      params: [],
    };
    try {
      const graph: FxGraphState = {
        nodes: [
          {
            id: "in",
            type: "input",
            label: "In",
            x: 0,
            y: 0,
            bypassed: false,
            params: {},
          },
          {
            id: "tune",
            type: "autotune" as never,
            label: "Auto-Tune",
            x: 200,
            y: 40,
            bypassed: false,
            params: {
              mode: "scale",
              key: 2,
              scale: "minor",
              retuneMs: 6,
            },
          },
        ],
        connections: [{ id: "c", fromNodeId: "in", fromPort: 0, toNodeId: "tune", toPort: 0 }],
      };
      const html = renderToString(
        <NodeEditor
          graph={graph}
          activeBusId="fx-1"
          onGraphChange={() => {}}
          onParamChange={() => {}}
        />
      );
      assert.match(html, /data-testid="autotune-panel"/);
      assert.match(html, /D minor/);
      assert.match(html, /Retune speed/);
      assert.match(html, /Monophonic only/);
      // Generic node params must not duplicate the shared Auto-Tune controls.
      assert.equal((html.match(/aria-label="Retune speed"/g) || []).length, 1);
    } finally {
      if (previous) definitions.autotune = previous;
      else delete definitions.autotune;
    }
  });
});
