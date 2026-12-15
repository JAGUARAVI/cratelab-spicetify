/**
 * In-app multi-sample self-test.
 *
 * Proves the *real* engine (OfflineAudioContext bounce, asset registry, clip
 * scheduler, gain envelope) renders two independently sampled tracks as two
 * different sounds — without needing Spotify, a microphone or any external
 * files. Two deterministic tones are generated locally, assigned to two sampler
 * tracks, bounced together and bounced solo, then probed with Goertzel.
 *
 * Used by the MCP tool `verify_multisample_engine` and the Sequencer's
 * "Test Samples" button.
 */

import type { DawTrack, FxGraphState, Slice } from "../types";
import { audioEngine } from "../audio/AudioEngine";
import { bounceArrangementToWav, DawTransport, type ArrangementState } from "../audio/DawTransport";
import { FX_PRESETS } from "../audio/NodeDefinitions";
import { makeSampleClip, LEGACY_ASSET_ID } from "./clipModel";
import { projectAssets } from "./assetRegistry";
import { createToneBuffer } from "./testTone";
import { bufferTonePower, powerRatio, rmsOfBuffer } from "./audioProbe";
import { audioBufferToWavBase64, decodeWavBase64 } from "./audioTransfer";

export interface MultiSampleSelfTestOptions {
  frequencyA?: number;
  frequencyB?: number;
  bpm?: number;
}

export interface SelfTestCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface MultiSampleSelfTestReport {
  ok: boolean;
  frequencies: { a: number; b: number };
  assets: { a: string; b: string };
  mix: { powerA: number; powerB: number; ratioA: number; ratioB: number; rms: number };
  stems: Array<{
    trackId: string;
    frequency: number;
    targetPower: number;
    otherPower: number;
    ratio: number;
  }>;
  bounceSeconds: number;
  checks: SelfTestCheck[];
  cache: { cachedBuffers: number; memoryBytes: number };
  message: string;
}

function makeTestTrack(
  id: string,
  name: string,
  color: string,
  assetId: string
): DawTrack {
  return {
    id,
    name,
    type: "sampler",
    color,
    volume: 1,
    pan: 0,
    stereoWidth: 1,
    muted: false,
    solo: false,
    sendToFx: false,
    fxBusId: "dry",
    mutedBars: [],
    events: [],
    assetId,
    clips: [
      makeSampleClip({
        trackId: id,
        assetId,
        startBeat: 0,
        endBeat: 2,
        offsetSec: 0,
        gain: 1,
        name,
      }),
    ],
  };
}

function dryGraph(): FxGraphState {
  const preset = FX_PRESETS.find((p) => p.id === "dry") || FX_PRESETS[0];
  return JSON.parse(JSON.stringify(preset.graph)) as FxGraphState;
}

/** A one-second one-shot slice definition shared by both chop-test tracks. */
const CHOP_SLICE: Slice = {
  id: "selftest-slice-0",
  index: 0,
  ordinal: 1,
  name: "Self-test chop",
  start: 0,
  end: 1,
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

function chopTrack(
  base: DawTrack,
  id: string,
  name: string,
  color: string,
  assetId: string
): DawTrack {
  return {
    ...base,
    id,
    name,
    color,
    assetId,
    clips: [],
    events: [
      {
        id: `${id}-chop`,
        sliceIndex: 0,
        beatStart: 0,
        durationBeats: 2,
        chromaticOffset: 0,
        velocity: 1,
      },
    ],
  };
}

function stateWith(tracks: DawTrack[], bpm: number): ArrangementState {
  return {
    bpm,
    bars: 2,
    slices: [],
    tracks,
    playbackSpeed: 1,
    loopRegion: { enabled: false, startBeat: 0, endBeat: 8 },
    swing: 0,
    metronome: false,
    fxBuses: [],
    controllers: [],
  };
}

/** Arrangement where the tracks play from their default asset via chop events. */
function stateWithChops(tracks: DawTrack[], bpm: number): ArrangementState {
  return { ...stateWith(tracks, bpm), slices: [CHOP_SLICE] };
}

async function renderAndDecode(
  ctx: AudioContext,
  state: ArrangementState,
  graph: FxGraphState
): Promise<{ buffer: AudioBuffer; seconds: number }> {
  const started = performance.now();
  const blob = await bounceArrangementToWav(null, graph, state, {
    resolveAssetBuffer: (assetId) => projectAssets.getBuffer(assetId),
  });
  const bytes = await blob.arrayBuffer();
  const buffer = await ctx.decodeAudioData(bytes.slice(0));
  return { buffer, seconds: (performance.now() - started) / 1000 };
}

/**
 * Runs the full verification. Does not mutate the user's arrangement: the two
 * generated assets are registered under stable `selftest-...` ids so repeated
 * runs replace them instead of accumulating memory.
 */
export async function runMultiSampleSelfTest(
  options: MultiSampleSelfTestOptions = {}
): Promise<MultiSampleSelfTestReport> {
  const freqA = Math.max(40, Math.min(6000, options.frequencyA ?? 220));
  const freqB = Math.max(40, Math.min(6000, options.frequencyB ?? 660));
  const bpm = Math.max(40, Math.min(240, options.bpm ?? 120));
  const ctx = audioEngine.ensureContext();

  const toneA = createToneBuffer(ctx, { frequency: freqA, seconds: 1, waveform: "sine", gain: 0.5 });
  const toneB = createToneBuffer(ctx, { frequency: freqB, seconds: 1, waveform: "sine", gain: 0.5 });
  const assetA = `selftest-tone-${Math.round(freqA)}hz`;
  const assetB = `selftest-tone-${Math.round(freqB)}hz`;
  projectAssets.registerBuffer(
    {
      assetId: assetA,
      name: `Self-test ${Math.round(freqA)} Hz`,
      kind: "generated",
      type: "fx",
      license: "original",
    },
    toneA
  );
  projectAssets.registerBuffer(
    {
      assetId: assetB,
      name: `Self-test ${Math.round(freqB)} Hz`,
      kind: "generated",
      type: "fx",
      license: "original",
    },
    toneB
  );

  const trackA = makeTestTrack("selftest-track-a", "Self-test A", "#38bdf8", assetA);
  const trackB = makeTestTrack("selftest-track-b", "Self-test B", "#f472b6", assetB);
  const graph = dryGraph();

  const mixRender = await renderAndDecode(ctx, stateWith([trackA, trackB], bpm), graph);
  const stemARender = await renderAndDecode(ctx, stateWith([trackA], bpm), graph);
  const stemBRender = await renderAndDecode(ctx, stateWith([trackB], bpm), graph);

  const mixPowerA = bufferTonePower(mixRender.buffer, freqA);
  const mixPowerB = bufferTonePower(mixRender.buffer, freqB);
  const stemAPowerA = bufferTonePower(stemARender.buffer, freqA);
  const stemAPowerB = bufferTonePower(stemARender.buffer, freqB);
  const stemBPowerA = bufferTonePower(stemBRender.buffer, freqA);
  const stemBPowerB = bufferTonePower(stemBRender.buffer, freqB);

  const checks: SelfTestCheck[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  add(
    "bounce renders non-silent audio",
    rmsOfBuffer(mixRender.buffer) > 0.01,
    `mix RMS ${rmsOfBuffer(mixRender.buffer).toFixed(4)}`
  );
  add(
    "mix contains track A's frequency",
    mixPowerA > 1e5,
    `${Math.round(freqA)} Hz power ${mixPowerA.toExponential(2)}`
  );
  add(
    "mix contains track B's frequency",
    mixPowerB > 1e5,
    `${Math.round(freqB)} Hz power ${mixPowerB.toExponential(2)}`
  );
  add(
    "both tracks are present at comparable level in the mix",
    powerRatio(mixPowerA, mixPowerB) > 0.2 && powerRatio(mixPowerA, mixPowerB) < 5,
    `A/B power ratio ${powerRatio(mixPowerA, mixPowerB).toFixed(2)}`
  );
  add(
    "track A solo bounces only its own sample",
    powerRatio(stemAPowerA, stemAPowerB) > 20,
    `${Math.round(freqA)} Hz / ${Math.round(freqB)} Hz = ${powerRatio(stemAPowerA, stemAPowerB).toFixed(1)}`
  );
  add(
    "track B solo bounces only its own sample",
    powerRatio(stemBPowerB, stemBPowerA) > 20,
    `${Math.round(freqB)} Hz / ${Math.round(freqA)} Hz = ${powerRatio(stemBPowerB, stemBPowerA).toFixed(1)}`
  );
  add(
    "two independent assets are registered",
    projectAssets.hasAudio(assetA) &&
      projectAssets.hasAudio(assetB) &&
      assetA !== LEGACY_ASSET_ID &&
      assetB !== LEGACY_ASSET_ID,
    `${assetA} + ${assetB}`
  );

  // Per-track default asset path (chop events, not clips).
  const chopTrackA = chopTrack(trackA, "selftest-chop-a", "Chop A", "#38bdf8", assetA);
  const chopTrackB = chopTrack(trackB, "selftest-chop-b", "Chop B", "#f472b6", assetB);
  const chopRender = await renderAndDecode(
    ctx,
    stateWithChops([chopTrackA, chopTrackB], bpm),
    graph
  );
  const chopPowerA = bufferTonePower(chopRender.buffer, freqA);
  const chopPowerB = bufferTonePower(chopRender.buffer, freqB);
  add(
    "per-track default samples drive chop events in the bounce",
    chopPowerA > 1e5 &&
      chopPowerB > 1e5 &&
      powerRatio(chopPowerA, chopPowerB) > 0.2 &&
      powerRatio(chopPowerA, chopPowerB) < 5,
    `${Math.round(freqA)}/${Math.round(freqB)} power ${chopPowerA.toExponential(2)}/${chopPowerB.toExponential(2)}`
  );

  // Project JSON export/import carries assets as base64 WAVs; make sure that
  // exact transfer path preserves both length and pitch.
  try {
    const base64 = await audioBufferToWavBase64(toneA);
    const roundTrip = await decodeWavBase64(ctx, base64);
    const roundTripPower = bufferTonePower(roundTrip, freqA);
    add(
      "project export audio round-trips (base64 WAV)",
      Math.abs(roundTrip.duration - toneA.duration) < 0.01 && roundTripPower > 1e5,
      `${roundTrip.duration.toFixed(3)}s, ${Math.round(freqA)} Hz power ${roundTripPower.toExponential(2)}`
    );
  } catch (err) {
    add("project export audio round-trips (base64 WAV)", false, String(err));
  }

  const ok = checks.every((c) => c.ok);
  return {
    ok,
    frequencies: { a: freqA, b: freqB },
    assets: { a: assetA, b: assetB },
    mix: {
      powerA: mixPowerA,
      powerB: mixPowerB,
      ratioA: powerRatio(mixPowerA, mixPowerB),
      ratioB: powerRatio(mixPowerB, mixPowerA),
      rms: rmsOfBuffer(mixRender.buffer),
    },
    stems: [
      {
        trackId: trackA.id,
        frequency: freqA,
        targetPower: stemAPowerA,
        otherPower: stemAPowerB,
        ratio: powerRatio(stemAPowerA, stemAPowerB),
      },
      {
        trackId: trackB.id,
        frequency: freqB,
        targetPower: stemBPowerB,
        otherPower: stemBPowerA,
        ratio: powerRatio(stemBPowerB, stemBPowerA),
      },
    ],
    bounceSeconds: Number(
      (mixRender.seconds + stemARender.seconds + stemBRender.seconds).toFixed(3)
    ),
    checks,
    cache: {
      cachedBuffers: projectAssets.cachedBufferCount(),
      memoryBytes: projectAssets.memoryBytes(),
    },
    message: ok
      ? `PASS — ${trackA.name} (${freqA} Hz) and ${trackB.name} (${freqB} Hz) render independently in the offline bounce.`
      : `FAIL — ${checks.filter((c) => !c.ok).map((c) => c.name).join("; ")}`,
  };
}


/* ------------------------------------------------------------------------ */
/* Live (realtime) verification                                              */
/* ------------------------------------------------------------------------ */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface LiveSelfTestReport {
  ok: boolean;
  frequencies: { a: number; b: number };
  mix: { powerA: number; powerB: number; ratio: number; rms: number };
  stems: Array<{
    trackId: string;
    frequency: number;
    targetPower: number;
    otherPower: number;
    ratio: number;
  }>;
  recordingSeconds: number;
  checks: SelfTestCheck[];
  message: string;
}

async function recordOnce(state: ArrangementState, seconds: number): Promise<AudioBuffer> {
  const ctx = audioEngine.ensureContext();
  await ctx.resume().catch(() => {});
  if (!audioEngine.startRecording()) {
    throw new Error("MediaRecorder live capture is unavailable in this browser");
  }
  const transport = new DawTransport(() => state);
  try {
    transport.start(0);
    // Clips are 2 beats (1 s at 120 BPM). Record 1.8 s so the tone is fully
    // captured with room for start/latency jitter.
    await sleep(Math.round(seconds * 1000));
  } finally {
    transport.stop();
    audioEngine.stopAllVoices();
  }
  const blob = await audioEngine.stopRecordingToWav();
  if (!blob) throw new Error("Live recording produced no audio");
  const bytes = await blob.arrayBuffer();
  return ctx.decodeAudioData(bytes.slice(0));
}

/**
 * MediaRecorder can occasionally start its first data chunk after a silent
 * gap in headless/automated runs; retry with a short settle instead of failing
 * a valid engine. Realtime playback is inherently timing-sensitive.
 */
async function recordArrangement(
  state: ArrangementState,
  seconds: number
): Promise<AudioBuffer> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      if (attempt > 0) await sleep(250);
      const buffer = await recordOnce(state, seconds);
      if (rmsOfBuffer(buffer) > 0.001) return buffer;
      lastError = new Error(`Live capture was silent (attempt ${attempt + 1})`);
    } catch (err) {
      lastError = err;
    }
    await sleep(150);
  }
  throw lastError instanceof Error ? lastError : new Error("Live capture failed");
}

/**
 * Realtime counterpart of the offline self-test: plays the same two generated
 * tracks through the live transport, captures the master with MediaRecorder and
 * probes the recording. Proves live scheduling + per-track asset resolution,
 * not just the bounce.
 */
export async function runMultiSampleLiveTest(
  options: MultiSampleSelfTestOptions = {}
): Promise<LiveSelfTestReport> {
  const freqA = Math.max(40, Math.min(6000, options.frequencyA ?? 220));
  const freqB = Math.max(40, Math.min(6000, options.frequencyB ?? 660));
  const bpm = Math.max(40, Math.min(240, options.bpm ?? 120));
  const ctx = audioEngine.ensureContext();
  const toneA = createToneBuffer(ctx, { frequency: freqA, seconds: 1, waveform: "sine", gain: 0.5 });
  const toneB = createToneBuffer(ctx, { frequency: freqB, seconds: 1, waveform: "sine", gain: 0.5 });
  const assetA = `selftest-tone-${Math.round(freqA)}hz`;
  const assetB = `selftest-tone-${Math.round(freqB)}hz`;
  projectAssets.registerBuffer(
    { assetId: assetA, name: `Self-test ${Math.round(freqA)} Hz`, kind: "generated", type: "fx", license: "original" },
    toneA
  );
  projectAssets.registerBuffer(
    { assetId: assetB, name: `Self-test ${Math.round(freqB)} Hz`, kind: "generated", type: "fx", license: "original" },
    toneB
  );

  const trackA = makeTestTrack("selftest-live-a", "Live test A", "#38bdf8", assetA);
  const trackB = makeTestTrack("selftest-live-b", "Live test B", "#f472b6", assetB);

  const mixBuffer = await recordArrangement(stateWith([trackA, trackB], bpm), 1.8);
  const stemABuffer = await recordArrangement(stateWith([trackA], bpm), 1.8);
  const stemBBuffer = await recordArrangement(stateWith([trackB], bpm), 1.8);

  const mixPowerA = bufferTonePower(mixBuffer, freqA);
  const mixPowerB = bufferTonePower(mixBuffer, freqB);
  const stemAPowerA = bufferTonePower(stemABuffer, freqA);
  const stemAPowerB = bufferTonePower(stemABuffer, freqB);
  const stemBPowerA = bufferTonePower(stemBBuffer, freqA);
  const stemBPowerB = bufferTonePower(stemBBuffer, freqB);

  const chopTrackA = chopTrack(trackA, "selftest-live-chop-a", "Live chop A", "#38bdf8", assetA);
  const chopTrackB = chopTrack(trackB, "selftest-live-chop-b", "Live chop B", "#f472b6", assetB);
  const chopMixBuffer = await recordArrangement(
    stateWithChops([chopTrackA, chopTrackB], bpm),
    1.8
  );
  const chopMixPowerA = bufferTonePower(chopMixBuffer, freqA);
  const chopMixPowerB = bufferTonePower(chopMixBuffer, freqB);

  const checks: SelfTestCheck[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  add("live capture is audible", rmsOfBuffer(mixBuffer) > 0.002, `RMS ${rmsOfBuffer(mixBuffer).toFixed(4)}`);
  add(
    "live mix contains track A's frequency",
    mixPowerA > 1e5,
    `${Math.round(freqA)} Hz power ${mixPowerA.toExponential(2)}`
  );
  add(
    "live mix contains track B's frequency",
    mixPowerB > 1e5,
    `${Math.round(freqB)} Hz power ${mixPowerB.toExponential(2)}`
  );
  add(
    "live solo A plays only its sample",
    powerRatio(stemAPowerA, stemAPowerB) > 10,
    `ratio ${powerRatio(stemAPowerA, stemAPowerB).toFixed(1)}`
  );
  add(
    "live solo B plays only its sample",
    powerRatio(stemBPowerB, stemBPowerA) > 10,
    `ratio ${powerRatio(stemBPowerB, stemBPowerA).toFixed(1)}`
  );
  add(
    "per-track default samples drive chop events live",
    chopMixPowerA > 1e5 &&
      chopMixPowerB > 1e5 &&
      powerRatio(chopMixPowerA, chopMixPowerB) > 0.2 &&
      powerRatio(chopMixPowerA, chopMixPowerB) < 5,
    `${Math.round(freqA)}/${Math.round(freqB)} power ${chopMixPowerA.toExponential(2)}/${chopMixPowerB.toExponential(2)}`
  );

  const ok = checks.every((c) => c.ok);
  return {
    ok,
    frequencies: { a: freqA, b: freqB },
    mix: {
      powerA: mixPowerA,
      powerB: mixPowerB,
      ratio: powerRatio(mixPowerA, mixPowerB),
      rms: rmsOfBuffer(mixBuffer),
    },
    stems: [
      {
        trackId: trackA.id,
        frequency: freqA,
        targetPower: stemAPowerA,
        otherPower: stemAPowerB,
        ratio: powerRatio(stemAPowerA, stemAPowerB),
      },
      {
        trackId: trackB.id,
        frequency: freqB,
        targetPower: stemBPowerB,
        otherPower: stemBPowerA,
        ratio: powerRatio(stemBPowerB, stemBPowerA),
      },
    ],
    recordingSeconds: Number(mixBuffer.duration.toFixed(3)),
    checks,
    message: ok
      ? `PASS — live transport played ${freqA} Hz and ${freqB} Hz on independent tracks.`
      : `FAIL — ${checks.filter((c) => !c.ok).map((c) => c.name).join("; ")}`,
  };
}
