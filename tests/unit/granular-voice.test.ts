import test from "node:test";
import assert from "node:assert/strict";
import { scheduleMappedVoice } from "../../src/sampler/voiceGraph";
import { resolveZonePlay } from "../../src/sampler/zonePlayback";
import { createSamplerZone, DEFAULT_GRANULAR_SETTINGS } from "../../src/sampler/mappingModel";

interface StartedSource {
  computed?: number;
  when: number;
  offset?: number;
  duration?: number;
  stopAt?: number;
}

function fakeContext() {
  const sources: StartedSource[] = [];
  const curves: Array<{ times: number; duration: number; points: number }> = [];
  let computed = 0;

  const param = () => ({
    value: 0,
    setValueAtTime(value: number) {
      return this;
    },
    linearRampToValueAtTime(value: number) {
      return this;
    },
    setTargetAtTime(value: number) {
      return this;
    },
    cancelScheduledValues() {
      return this;
    },
    setValueCurveAtTime(curve: Float32Array, time: number, duration: number) {
      curves.push({ times: time, duration, points: curve.length });
      return this;
    },
  });

  const connect = (target: any) => target;

  const node = (extra: Record<string, unknown> = {}) => ({
    connect,
    disconnect() {},
    ...extra,
  });

  const ctx = {
    currentTime: computed,
    createGain: () => node({ gain: param() }),
    createStereoPanner: () => node({ pan: param() }),
    createBiquadFilter: () => node({ frequency: param(), Q: param(), type: "lowpass" }),
    createOscillator: () => node({ frequency: param(), detune: param(), type: "sine", start() {}, stop() {} }),
    createBufferSource: () => {
      const started: StartedSource = { when: 0 };
      const src = node({
        playbackRate: param(),
        detune: param(),
        buffer: null,
        loop: false,
        loopStart: 0,
        loopEnd: 0,
        onended: null,
        start(when: number, offset?: number, duration?: number) {
          started.when = when;
          started.offset = offset;
          started.duration = duration;
        },
        stop(at?: number) {
          started.stopAt = at;
        },
      });
      const originalStart = src.start;
      src.start = (when: number, offset?: number, duration?: number) => {
        originalStart(when, offset, duration);
        sources.push(started);
      };
      return src;
    },
  };
  return { ctx, sources, curves };
}

test("granular voice graph schedules one windowed source and panner per grain", () => {
  const zone = createSamplerZone({
    id: "gran",
    sliceIndex: 0,
    granular: {
      ...DEFAULT_GRANULAR_SETTINGS,
      enabled: true,
      mode: "fixed",
      grainMs: 100,
      overlap: 2,
      spraySec: 0,
      panSpread: 0.5,
      position: 0.2,
    },
  });
  const buffer = { duration: 2 } as AudioBuffer;
  const play = resolveZonePlay(zone, {
    key: 60,
    velocity: 0.9,
    assetDurationSec: 2,
    slice: null,
    gateSec: 1,
  });
  assert.ok(play);
  assert.equal(play!.granular.enabled, true);
  // 1 second at 100 ms grains / 2 overlap = 20 grains.
  assert.ok(Math.abs(play!.durationSec - 1) < 1e-9);

  const { ctx, sources, curves } = fakeContext();
  const dest = { connect() {}, disconnect() {} };
  const graph = scheduleMappedVoice(ctx as unknown as BaseAudioContext, buffer, play!, dest as unknown as AudioNode, 0);
  assert.ok(graph);
  assert.equal(sources.length, 20);
  assert.equal(curves.length, 20);
  assert.ok(curves.every((curve) => curve.points >= 4 && curve.duration > 0.001));
  assert.equal(graph!.extraSources.length, 20);
  assert.equal(graph!.endTime, 1);
  // Sources advance in time and read inside the selected region.
  assert.ok(Math.abs(sources[0].when - 0) < 1e-9);
  assert.ok(Math.abs(sources[1].when - 0.05) < 1e-9);
  assert.ok(sources[1].offset! >= 0 && sources[1].offset! <= 2);
  assert.ok(sources.every((source) => Number.isFinite(source.stopAt)));
});

test("granular voice graph with pitch scales source length but not output spacing", () => {
  const zone = createSamplerZone({
    id: "gran-pitch",
    sliceIndex: 0,
    granular: {
      ...DEFAULT_GRANULAR_SETTINGS,
      enabled: true,
      mode: "fixed",
      grainMs: 100,
      overlap: 1,
      pitchSemitones: 12,
      panSpread: 0,
    },
  });
  const buffer = { duration: 4 } as AudioBuffer;
  const play = resolveZonePlay(zone, {
    key: 60,
    velocity: 1,
    assetDurationSec: 4,
    slice: null,
    gateSec: 0.5,
  });
  const { ctx, sources } = fakeContext();
  const graph = scheduleMappedVoice(
    ctx as unknown as BaseAudioContext,
    buffer,
    play!,
    { connect() {}, disconnect() {} } as unknown as AudioNode,
    0
  );
  assert.ok(graph);
  assert.ok(sources.length >= 4);
  // Source read is 200 ms at rate 2, giving the same 100 ms output grain.
  assert.ok(Math.abs(sources[0].duration! - 0.2) < 1e-6);
  assert.ok(Math.abs(sources[1].when - sources[0].when - 0.1) < 1e-9);
});
