/**
 * Browser render harness for the W13 instrument engines and content.
 *
 * Runs in headless Firefox (real Web Audio). Renders every preset, then checks
 * sampled pitch/velocity/loop/round-robin behaviour, wavetable morphing, FM
 * algorithms, granular scheduling, macro/automation response, deterministic
 * bounces and the arrangement (DawTransport) integration.
 */

import { INSTRUMENTS, getInstrument } from "../../src/instruments/definitions";
import { BASE_PRESETS, getPreset } from "../../src/instruments/presets";
import { defaultTrackInstrument, resolveInstrument } from "../../src/instruments/resolve";
import {
  prepareInstrumentTracks,
  resetInstrumentPlaybackState,
  triggerInstrumentNote,
  instrumentReadyCount,
} from "../../src/instruments/engine";
import { instrumentContent, INSTRUMENT_CONTENT_FILES } from "../../src/instruments/content";
import { bounceArrangementToWav } from "../../src/audio/DawTransport";
import type { ArrangementState } from "../../src/audio/DawTransport";
import type { DawTrack } from "../../src/types";
import type { TrackInstrumentState } from "../../src/instruments/types";

type Result = { name: string; ok: boolean; detail: string };
const results: Result[] = [];
const SR = 48000;

function record(name: string, ok: boolean, detail: string) {
  results.push({ name, ok, detail });
}

async function run(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
  } catch (error) {
    record(name, false, `threw: ${String(error)}`);
  }
}

function mono(buffer: AudioBuffer): Float32Array {
  const out = new Float32Array(buffer.length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) out[i] += data[i] / buffer.numberOfChannels;
  }
  return out;
}

function rms(data: Float32Array, start = 0, end = data.length): number {
  let sum = 0;
  const from = Math.max(0, Math.floor(start));
  const to = Math.min(data.length, Math.floor(end));
  for (let i = from; i < to; i++) sum += data[i] * data[i];
  return Math.sqrt(sum / Math.max(1, to - from));
}

function peak(data: Float32Array): number {
  let max = 0;
  for (const value of data) max = Math.max(max, Math.abs(value));
  return max;
}

function goertzel(data: Float32Array, sampleRate: number, freq: number): number {
  const n = data.length;
  if (n === 0) return 0;
  const k = Math.round((n * freq) / sampleRate) % n;
  const w = (2 * Math.PI * k) / n;
  const coeff = 2 * Math.cos(w);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    s0 = data[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

/**
 * Harmonic brightness of a C4 test note: energy above the 4th harmonic divided
 * by the fundamental + 2nd harmonic. Using the played note's harmonics (rather
 * than absolute 220/440 Hz bins) keeps the metric meaningful for every engine.
 */
function brightness(data: Float32Array, sampleRate: number, fundamental = 261.63): number {
  const low = goertzel(data, sampleRate, fundamental) + goertzel(data, sampleRate, fundamental * 2);
  const high = goertzel(data, sampleRate, fundamental * 4) + goertzel(data, sampleRate, fundamental * 8);
  return high / Math.max(1e-9, low);
}

function correlation(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / Math.sqrt(na * nb || 1);
}

function maxDiff(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let diff = Math.abs(a.length - b.length) > 0 ? 1 : 0;
  for (let i = 0; i < n; i++) diff = Math.max(diff, Math.abs(a[i] - b[i]));
  return diff;
}

function detectPitch(data: Float32Array, sampleRate: number, expected: number): number {
  const minLag = Math.max(2, Math.floor(sampleRate / (expected * Math.pow(2, 2 / 12))));
  const maxLag = Math.min(data.length - 2, Math.ceil(sampleRate / (expected * Math.pow(2, -2 / 12))));
  let bestLag = -1;
  let best = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    let a = 0;
    let b = 0;
    for (let i = 0; i + lag < data.length; i++) {
      const x = data[i];
      const y = data[i + lag];
      sum += x * y;
      a += x * x;
      b += y * y;
    }
    const normalized = sum / Math.sqrt(a * b || 1);
    if (normalized > best) {
      best = normalized;
      bestLag = lag;
    }
  }
  return bestLag > 0 ? sampleRate / bestLag : 0;
}

interface Rendering {
  buffer: AudioBuffer;
  data: Float32Array;
  result: ReturnType<typeof triggerInstrumentNote>;
}

async function renderNote(
  state: TrackInstrumentState,
  note: { midi: number; velocity: number; durationSec: number },
  seconds: number,
  overrides?: { params?: Record<string, number | string | boolean> }
): Promise<Rendering> {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
  await prepareInstrumentTracks(ctx, [{ instrument: state }], { throwOnError: true, pin: false });
  const out = ctx.createGain();
  out.gain.value = 1;
  out.connect(ctx.destination);
  const result = triggerInstrumentNote(ctx, out, state, { ...note, startTime: 0, trackKey: "render-test" }, overrides);
  const buffer = await ctx.startRendering();
  return { buffer, data: mono(buffer), result };
}

function stateFor(presetId: string): TrackInstrumentState {
  const preset = getPreset(presetId);
  if (!preset) throw new Error(`Missing preset ${presetId}`);
  return defaultTrackInstrument(preset.instrumentId, presetId);
}

function testNoteFor(instrumentId: string): number {
  const instrument = getInstrument(instrumentId);
  if (!instrument) return 60;
  if (instrument.content.kind === "sampled") {
    return Math.max(instrument.content.keyLow + 2, Math.min(60, instrument.content.keyHigh - 2));
  }
  return 60;
}

async function main() {
  console.log("[instruments] starting harness");
  const sampled = INSTRUMENTS.filter((instrument) => instrument.engine === "sampled");

  await run("decode all bundled instrument content", async () => {
    const ctx = new OfflineAudioContext(2, 128, SR);
    const keys = Array.from(new Set(sampled.flatMap((instrument) => {
      if (instrument.content.kind !== "sampled") return [];
      return instrument.content.zones.map((zone) => zone.assetId);
    })));
    await instrumentContent.ensureLoaded(ctx, keys);
    const missing = keys.filter((key) => !instrumentContent.has(key));
    const resident = instrumentContent.residentBytes();
    record(
      "decode all bundled instrument content",
      missing.length === 0 && resident <= instrumentContent.budgetBytes,
      `${keys.length - missing.length}/${keys.length} files · ${(resident / 1048576).toFixed(1)} MiB resident · budget ${(
        instrumentContent.budgetBytes / 1048576
      ).toFixed(0)} MiB`
    );
  });

  await run("render every shipped preset", async () => {
    const failures: string[] = [];
    for (const preset of BASE_PRESETS) {
      const state = stateFor(preset.id);
      const instrument = getInstrument(preset.instrumentId);
      const midi = testNoteFor(preset.instrumentId);
      try {
        const rendered = await renderNote(state, { midi, velocity: 0.82, durationSec: 1.1 }, 3.2);
        const level = rms(rendered.data, 0, rendered.data.length - 2400);
        const pk = peak(rendered.data);
        if (!(level > 1e-4) || !Number.isFinite(level)) {
          failures.push(`${preset.id} rms=${level}`);
        }
        if (pk > 2.5) failures.push(`${preset.id} peak=${pk}`);
      } catch (error) {
        failures.push(`${preset.id}: ${String(error)}`);
      }
      record(
        `preset ${preset.id} renders (${instrument?.engine})`,
        !failures.some((failure) => failure.startsWith(preset.id)),
        failures.find((failure) => failure.startsWith(preset.id)) || "non-silent, finite, unclipped"
      );
    }
    // Collapse the per-preset records into the overall result for readability.
    record(
      "all shipped presets render audible audio",
      failures.length === 0,
      failures.length === 0 ? `${BASE_PRESETS.length} presets` : failures.slice(0, 4).join("; ")
    );
  });

  await run("sampled piano: pitch, velocity layers and macro tone", async () => {
    resetInstrumentPlaybackState();
    const state = stateFor("piano.natural");
    const soft = await renderNote(state, { midi: 60, velocity: 0.22, durationSec: 1.0 }, 2.4);
    const hard = await renderNote(state, { midi: 60, velocity: 0.95, durationSec: 1.0 }, 2.4);
    const softRms = rms(soft.data, 0, SR * 0.8);
    const hardRms = rms(hard.data, 0, SR * 0.8);
    const freq = detectPitch(hard.data.subarray(Math.floor(SR * 0.1), Math.floor(SR * 0.45)), SR, 261.63);
    const cents = Math.abs(1200 * Math.log2(freq / 261.63));
    record(
      "sampled piano pitch is within 50 cents of C4",
      freq > 0 && cents < 50,
      `${freq.toFixed(1)} Hz (${cents.toFixed(1)} cents)`
    );
    record(
      "sampled velocity selects the recorded soft/hard layer and scales level",
      hardRms > softRms * 1.25,
      `soft ${softRms.toFixed(4)} · hard ${hardRms.toFixed(4)} · ratio ${(hardRms / Math.max(1e-9, softRms)).toFixed(2)}`
    );
    const dark = await renderNote(
      { ...state, macros: { ...state.macros, tone: 0.1 } },
      { midi: 60, velocity: 0.8, durationSec: 1.0 },
      2.4
    );
    const bright = await renderNote(
      { ...state, macros: { ...state.macros, tone: 0.95 } },
      { midi: 60, velocity: 0.8, durationSec: 1.0 },
      2.4
    );
    const darkB = brightness(dark.data, SR);
    const brightB = brightness(bright.data, SR);
    record(
      "sampled Tone macro changes the rendered spectrum",
      brightB > darkB * 1.15,
      `dark ${darkB.toFixed(3)} · bright ${brightB.toFixed(3)}`
    );
    const filtered = await renderNote(state, { midi: 60, velocity: 0.8, durationSec: 1.0 }, 2.4, {
      params: { filterCutoff: 600 },
    });
    record(
      "automation filter override is applied after macros",
      brightness(filtered.data, SR) < brightB,
      `override ${brightness(filtered.data, SR).toFixed(3)} < macro ${brightB.toFixed(3)}`
    );
  });

  await run("sampled strings/brass loop indefinitely and stay in tune", async () => {
    for (const [instrumentId, presetId, midi] of [
      ["cratelab.violin-section", "violin.ensemble", 57],
      ["cratelab.cello-section", "cello.deep", 45],
      ["cratelab.french-horn", "horn.warm", 45],
      ["cratelab.bagpipe", "bagpipe.chanter", 69],
    ] as const) {
      const state = stateFor(presetId);
      const rendered = await renderNote(state, { midi, velocity: 0.8, durationSec: 5.0 }, 6.4);
      const tail = rms(rendered.data, SR * 4.2, SR * 4.9);
      record(
        `${instrumentId} loop keeps sustaining after 4 seconds`,
        tail > 0.01,
        `tail rms ${tail.toFixed(4)}`
      );
    }
  });

  await run("round robin selects a different recorded take per note", async () => {
    resetInstrumentPlaybackState();
    const state = stateFor("kalimba.natural");
    const first = await renderNote(state, { midi: 60, velocity: 0.8, durationSec: 0.4 }, 1.4);
    const second = await renderNote(state, { midi: 60, velocity: 0.8, durationSec: 0.4 }, 1.4);
    const rr1 = first.result.engine === "sampled" ? first.result.roundRobin : -1;
    const rr2 = second.result.engine === "sampled" ? second.result.roundRobin : -1;
    const diff = maxDiff(
      first.data.subarray(0, Math.floor(SR * 0.12)),
      second.data.subarray(0, Math.floor(SR * 0.12))
    );
    record(
      "kalimba round robin alternates recorded takes",
      rr1 !== rr2 && diff > 1e-5,
      `rr ${rr1}/${rr2} · sample diff ${diff.toExponential(2)}`
    );
  });

  await run("wavetable morph, unison and deterministic render", async () => {
    const base = stateFor("wt.analog-sweep");
    const low = await renderNote({ ...base, macros: { ...base.macros, position: 0.02 } }, { midi: 60, velocity: 0.8, durationSec: 1.0 }, 2.4);
    const high = await renderNote({ ...base, macros: { ...base.macros, position: 0.98 } }, { midi: 60, velocity: 0.8, durationSec: 1.0 }, 2.4);
    const mono1 = await renderNote({ ...base, macros: { ...base.macros, unison: 0, position: 0.3 } }, { midi: 60, velocity: 0.8, durationSec: 1.0 }, 2.4);
    const mono6 = await renderNote({ ...base, macros: { ...base.macros, unison: 1, position: 0.3 } }, { midi: 60, velocity: 0.8, durationSec: 1.0 }, 2.4);
    const again = await renderNote({ ...base, macros: { ...base.macros, position: 0.02 } }, { midi: 60, velocity: 0.8, durationSec: 1.0 }, 2.4);
    record(
      "wavetable frame position changes the waveform",
      correlation(low.data, high.data) < 0.98,
      `correlation ${correlation(low.data, high.data).toFixed(3)}`
    );
    record(
      "wavetable unison changes the rendered texture",
      correlation(mono1.data, mono6.data) < 0.99,
      `correlation ${correlation(mono1.data, mono6.data).toFixed(3)}`
    );
    record(
      "wavetable render is deterministic",
      maxDiff(low.data, again.data) < 1e-6,
      `max diff ${maxDiff(low.data, again.data).toExponential(2)}`
    );
    if (low.result.engine !== "wavetable") throw new Error("wrong engine");
    record("wavetable reports active frames", low.result.frames[0] <= low.result.frames[1], `frames ${low.result.frames.join("→")}`);
  });

  await run("FM algorithms, index macro and operator routing", async () => {
    const lead = stateFor("fm.brass");
    const chain = await renderNote({ ...lead, params: { ...lead.params, fmAlgorithm: 1 } }, { midi: 60, velocity: 0.8, durationSec: 1.0 }, 2.6);
    const fan = await renderNote({ ...lead, params: { ...lead.params, fmAlgorithm: 3 } }, { midi: 60, velocity: 0.8, durationSec: 1.0 }, 2.6);
    const lowIndex = await renderNote({ ...lead, macros: { ...lead.macros, index: 0.05 } }, { midi: 60, velocity: 0.8, durationSec: 1.0 }, 2.6);
    const highIndex = await renderNote({ ...lead, macros: { ...lead.macros, index: 0.9 } }, { midi: 60, velocity: 0.8, durationSec: 1.0 }, 2.6);
    const again = await renderNote({ ...lead, params: { ...lead.params, fmAlgorithm: 1 } }, { midi: 60, velocity: 0.8, durationSec: 1.0 }, 2.6);
    record(
      "FM algorithms produce different spectra",
      correlation(chain.data, fan.data) < 0.99,
      `correlation ${correlation(chain.data, fan.data).toFixed(3)}`
    );
    record(
      "FM index macro increases brightness",
      brightness(highIndex.data, SR) > brightness(lowIndex.data, SR) * 1.2,
      `low ${brightness(lowIndex.data, SR).toFixed(3)} · high ${brightness(highIndex.data, SR).toFixed(3)}`
    );
    record(
      "FM render is deterministic",
      maxDiff(chain.data, again.data) < 1e-6,
      `max diff ${maxDiff(chain.data, again.data).toExponential(2)}`
    );
    if (chain.result.engine !== "fm") throw new Error("wrong engine");
    record("FM reports algorithm and carriers", chain.result.algorithmId === 1 && chain.result.carriers.length > 0, `algo ${chain.result.algorithmId} carriers ${chain.result.carriers.join(",")}`);
  });

  await run("granular engine schedules real grains and responds to macros", async () => {
    const base = stateFor("gr.piano-cloud");
    const sparse = await renderNote({ ...base, macros: { ...base.macros, density: 0.05, size: 0.2 } }, { midi: 60, velocity: 0.8, durationSec: 1.4 }, 3.0);
    const dense = await renderNote({ ...base, macros: { ...base.macros, density: 0.9, size: 0.5 } }, { midi: 60, velocity: 0.8, durationSec: 1.4 }, 3.0);
    const violin = await renderNote(
      stateFor("gr.violin-mist"),
      { midi: 57, velocity: 0.8, durationSec: 1.2 },
      2.6
    );
    if (sparse.result.engine !== "granular" || dense.result.engine !== "granular") {
      throw new Error("wrong engine");
    }
    const sparseGrains = sparse.result.grains;
    const denseGrains = dense.result.grains;
    record(
      "granular density macro changes grain count",
      denseGrains > sparseGrains * 3,
      `${sparseGrains} → ${denseGrains} grains`
    );
    record(
      "granular source switch renders the violin texture",
      rms(violin.data, 0, violin.data.length - 2400) > 1e-4,
      `rms ${rms(violin.data, 0, violin.data.length - 2400).toFixed(4)}`
    );
    const again = await renderNote({ ...base, macros: { ...base.macros, density: 0.05, size: 0.2 } }, { midi: 60, velocity: 0.8, durationSec: 1.4 }, 3.0);
    record(
      "granular render is deterministic",
      maxDiff(sparse.data, again.data) < 1e-6,
      `max diff ${maxDiff(sparse.data, again.data).toExponential(2)}`
    );
  });

  await run("arrangement bounce renders instrument tracks through DawTransport", async () => {
    const state = stateFor("piano.natural");
    const track: DawTrack = {
      id: "trk-inst",
      name: "Piano",
      type: "synth",
      color: "#38bdf8",
      volume: 0.85,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: false,
      instrument: state,
      synthSteps: [
        { step: 0, midi: 60, velocity: 0.9, lengthSteps: 4 },
        { step: 4, midi: 64, velocity: 0.8, lengthSteps: 4 },
        { step: 8, midi: 67, velocity: 0.8, lengthSteps: 4 },
        { step: 12, midi: 72, velocity: 0.9, lengthSteps: 4 },
      ],
    };
    const arrangementState: ArrangementState = {
      bpm: 120,
      bars: 1,
      slices: [],
      tracks: [track],
      playbackSpeed: 1,
      swing: 0,
      fxBuses: [],
      controllers: [],
      automation: [],
      timeSignature: { numerator: 4, denominator: 4 },
    };
    const blob = await bounceArrangementToWav(null, { nodes: [], connections: [] } as never, arrangementState);
    const bytes = await blob.arrayBuffer();
    const decodeCtx = new OfflineAudioContext(2, 128, SR);
    const buffer = await decodeCtx.decodeAudioData(bytes.slice(0));
    const data = mono(buffer);
    const level = rms(data, 0, data.length);
    record(
      "bounceArrangementToWav renders an instrument track",
      bytes.byteLength > 1000 && level > 1e-4,
      `${(bytes.byteLength / 1024).toFixed(0)} KiB · rms ${level.toFixed(4)} · ${buffer.duration.toFixed(1)} s`
    );
  });

  await run("missing content fails with a typed error (no silent fallback)", async () => {
    const state = stateFor("piano.natural");
    const keys = Array.from(new Set(
      (getInstrument("cratelab.upright-piano")!.content as any).zones.map((zone: any) => zone.assetId)
    ));
    instrumentContent.release(keys);
    const ctx = new OfflineAudioContext(2, 128, SR);
    const out = ctx.createGain();
    out.connect(ctx.destination);
    let code = "";
    try {
      triggerInstrumentNote(ctx, out, state, { midi: 60, velocity: 0.8, durationSec: 0.5, startTime: 0 });
    } catch (error) {
      code = (error as { code?: string }).code || "";
    }
    // Restore for any later checks.
    await prepareInstrumentTracks(ctx, [{ instrument: state }], { throwOnError: true, pin: false });
    record(
      "missing content throws content-not-loaded",
      code === "content-not-loaded",
      code || "no error"
    );
  });

  await run("memory budget is respected after rendering every preset", async () => {
    const ready = instrumentReadyCount(stateFor("piano.natural"));
    record(
      "decoded instrument memory stays inside the configured budget",
      instrumentContent.residentBytes() <= instrumentContent.budgetBytes && ready.ready === ready.total,
      `${(instrumentContent.residentBytes() / 1048576).toFixed(1)} MiB ≤ ${(
        instrumentContent.budgetBytes / 1048576
      ).toFixed(0)} MiB · piano ${ready.ready}/${ready.total}`
    );
    record(
      "all bundled content files are accounted for",
      INSTRUMENT_CONTENT_FILES.length === 65,
      `${INSTRUMENT_CONTENT_FILES.length} files`
    );
  });

  const ok = results.every((result) => result.ok);
  await fetch("/result", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ok, results }),
  });
}

main().catch((error) => {
  fetch("/result", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ok: false,
      results: [...results, { name: "harness", ok: false, detail: String(error) }],
    }),
  });
});
