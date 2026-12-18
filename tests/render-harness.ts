/**
 * Browser integration harness for the CrateLab mixer renderer.
 *
 * Runs inside headless Firefox (Web Audio is unavailable in Node). Each test
 * builds a real OfflineAudioContext through MixerEngine, then posts a JSON
 * summary back to the runner over HTTP.
 */
import {
  createDefaultMixState,
  ensureMixState,
  measureLoudness,
  renderArrangementAudio,
  renderMasterMix,
  renderTrackFreezeAudio,
  renderTrackStem,
} from "../src/audio/MixerEngine";
import { encodeWavPcm, renderSliceToWav } from "../src/audio/WavExporter";
import { extractSidechainHits } from "../src/audio/mixUtils";
import { DawTrack, MixState, Slice } from "../src/types";
import type { ArrangementState } from "../src/audio/DawTransport";
import {
  createDynamicsNode,
  ensureDynamicsWorklet,
  isDynamicsWorkletReady,
} from "../src/audio/dynamics/worklet";
import { createDynamicsDsp } from "../src/audio/dynamics/kernels";
import { measureTruePeak } from "../src/audio/dynamics/metering";
import { NodeGraphEngine } from "../src/audio/NodeGraphEngine";
import { createDefaultParams } from "../src/audio/NodeDefinitions";

type Result = { name: string; ok: boolean; detail: string };
const results: Result[] = [];

function record(name: string, ok: boolean, detail: string) {
  results.push({ name, ok, detail });
}

async function run(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
  } catch (err) {
    record(name, false, `threw: ${String(err)}`);
  }
}

const SR = 44100;
const BPM = 120;
const SEC_PER_BEAT = 60 / BPM;

function srBuffer(seconds: number): AudioBuffer {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
  const buf = ctx.createBuffer(2, Math.ceil(seconds * SR), SR);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < d.length; i++) {
      d[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / SR);
    }
  }
  return buf;
}

function slice(name: string, index: number, start: number, end: number): Slice {
  return {
    id: `slice-${index}`,
    index,
    ordinal: index + 1,
    name,
    start,
    end,
    color: "#fff",
    pitchSemitones: 0,
    detuneCents: 0,
    reverse: false,
    gain: 0.8,
    pan: 0,
    attack: 0.005,
    decay: 0.2,
    sustain: 0.8,
    release: 0.15,
    triggerMode: "oneshot",
    chokeGroup: 0,
    keyBinding: "1",
  };
}

const emptyGrid = () => ({
  kick: new Array(16).fill(false),
  sub808: new Array(16).fill(false),
  snare: new Array(16).fill(false),
  hatClosed: new Array(16).fill(false),
  hatOpen: new Array(16).fill(false),
  perc: new Array(16).fill(false),
});

function kickGrid(): DawTrack["drumGrid"] {
  const g = emptyGrid();
  g.kick[0] = true;
  g.kick[4] = true;
  g.kick[8] = true;
  g.kick[12] = true;
  g.sub808[0] = true;
  g.sub808[8] = true;
  return g;
}

function baseTrack(p: Partial<DawTrack> & { id: string }): DawTrack {
  return {
    name: p.id,
    type: "synth",
    color: "#fff",
    volume: 0.8,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    ...p,
  } as DawTrack;
}

function arrangement(tracks: DawTrack[], mix?: MixState, bars = 2): ArrangementState {
  return {
    bpm: BPM,
    bars,
    slices: [],
    tracks,
    playbackSpeed: 1,
    swing: 0,
    fxBuses: [
      {
        id: "fx-1",
        name: "Main",
        color: "#fff",
        volume: 1,
        muted: false,
        graph: {
          nodes: [
            { id: "in", type: "input", label: "In", x: 0, y: 0, bypassed: false, params: {} },
            { id: "out", type: "output", label: "Out", x: 200, y: 0, bypassed: false, params: { volume: 1, limiter: false } },
          ],
          connections: [{ id: "c", fromNodeId: "in", fromPort: 0, toNodeId: "out", toPort: 0 }],
        },
      },
    ],
    mix,
  };
}

function rmsOf(buffer: AudioBuffer, fromSec = 0, toSec = buffer.duration): number {
  let sum = 0;
  let count = 0;
  const sr = buffer.sampleRate;
  const from = Math.max(0, Math.floor(fromSec * sr));
  const to = Math.min(buffer.length, Math.floor(toSec * sr));
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const d = buffer.getChannelData(ch);
    for (let i = from; i < to; i++) {
      sum += d[i] * d[i];
      count++;
    }
  }
  return Math.sqrt(sum / Math.max(1, count));
}

function windowRmsSeries(buffer: AudioBuffer, winSec = 0.05): number[] {
  const out: number[] = [];
  const total = buffer.duration;
  for (let t = 0; t < total; t += winSec) {
    out.push(rmsOf(buffer, t, Math.min(total, t + winSec)));
  }
  return out;
}

function variance(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
  return values.reduce((a, b) => a + (b - mean) * (b - mean), 0) / Math.max(1, values.length);
}

async function main() {
  const source = srBuffer(4);

  await run("basic master render is audible and finite", async () => {
    const tracks = [
      baseTrack({ id: "drums", type: "drums", drumGrid: kickGrid() }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        synthSteps: [
          { step: 0, midi: 41, velocity: 0.9, lengthSteps: 4 },
          { step: 8, midi: 44, velocity: 0.8, lengthSteps: 4 },
        ],
      }),
    ];
    const mut = arrangement(tracks);
    const mix = ensureMixState(undefined, tracks);
    const rendered = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, { ...mut, mix }, { applyMaster: true });
    const report = rendered.report;
    let finite = true;
    for (let ch = 0; ch < rendered.buffer.numberOfChannels; ch++) {
      const d = rendered.buffer.getChannelData(ch);
      for (let i = 0; i < d.length; i++) {
        if (!Number.isFinite(d[i])) {
          finite = false;
          break;
        }
      }
    }
    const ok = finite && report.integratedLufs > -40 && report.integratedLufs < 0 && rendered.buffer.duration > 3;
    record(
      "basic master render is audible and finite",
      ok,
      `lufs=${report.integratedLufs} tp=${report.truePeakDb} dur=${rendered.buffer.duration.toFixed(2)} finite=${finite}`
    );
  });

  await run("track stems sum to the premaster mix", async () => {
    const tracks = [
      baseTrack({ id: "drums", type: "drums", drumGrid: kickGrid(), volume: 0.7 }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        volume: 0.65,
        pan: -0.2,
        synthSteps: [{ step: 0, midi: 41, velocity: 0.9, lengthSteps: 8 }],
      }),
      baseTrack({
        id: "pad",
        type: "synth",
        synthVoice: "moog808",
        volume: 0.4,
        pan: 0.3,
        synthSteps: [{ step: 0, midi: 53, velocity: 0.7, lengthSteps: 16 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix);
    const full = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, st, {
      applyMaster: false,
    });
    const stems = [];
    for (const t of tracks) {
      stems.push(
        await renderArrangementAudio(source, { nodes: [], connections: [] } as any, st, {
          trackIds: [t.id],
          ignoreMuteSolo: true,
          applyMaster: false,
        })
      );
    }
    let maxDiff = 0;
    let peak = 0;
    const n = full.buffer.length;
    for (let ch = 0; ch < 2; ch++) {
      const f = full.buffer.getChannelData(ch);
      const summed = new Float32Array(n);
      for (const stem of stems) {
        const s = stem.buffer.getChannelData(ch);
        for (let i = 0; i < n; i++) summed[i] += s[i] || 0;
      }
      for (let i = 0; i < n; i++) {
        const diff = Math.abs(f[i] - summed[i]);
        if (diff > maxDiff) maxDiff = diff;
        if (Math.abs(f[i]) > peak) peak = Math.abs(f[i]);
      }
    }
    const ok = stems.every((s) => Number.isFinite(s.report.integratedLufs) && s.report.integratedLufs > -90);
    record(
      "track stems sum to the premaster mix",
      ok && maxDiff < 5e-4 && peak > 0.001,
      `stems=${stems.length} maxDiff=${maxDiff.toExponential(2)} peak=${peak.toFixed(3)}`
    );
  });

  await testSidechain(source);
  await testMonoAndDim(source);
  await testLimiter(source);
  await testRangePreRoll(source);
  await testNormalize(source);
  await testEmptyAndMutedBus(source);
  await testWavAndMeters(source);
  await testEightTrackSession(source);
  await testClipsAndAutomation();
  await testParallelRender(source);
  await testParallelClipBoundary(source);
  await testTempoMapRender();

  await fetch("/result", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ok: results.every((r) => r.ok), results }),
  });
}

async function testSidechain(source: AudioBuffer) {
  await run("sidechain key ducks the bass channel", async () => {
    const tracks = [
      baseTrack({ id: "kick", type: "drums", drumGrid: kickGrid(), volume: 0.9 }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        synthSteps: [{ step: 0, midi: 41, velocity: 0.95, lengthSteps: 16 }],
        volume: 0.9,
      }),
    ];
    const dryMix = ensureMixState(undefined, tracks);
    const wetMix: MixState = JSON.parse(JSON.stringify(dryMix));
    wetMix.strips.bass.comp.enabled = true;
    wetMix.strips.bass.comp.threshold = 0;
    wetMix.strips.bass.comp.ratio = 1;
    wetMix.strips.bass.comp.mix = 1;
    wetMix.strips.bass.comp.sidechainTrackId = "kick";
    wetMix.strips.bass.comp.sidechainDepth = 0.8;
    wetMix.strips.bass.comp.sidechainRelease = 0.16;

    const dry = await renderArrangementAudio(
      source,
      { nodes: [], connections: [] } as any,
      arrangement(tracks, dryMix),
      { trackIds: ["bass"], ignoreMuteSolo: true, applyMaster: false }
    );
    const wet = await renderArrangementAudio(
      source,
      { nodes: [], connections: [] } as any,
      arrangement(tracks, wetMix),
      { trackIds: ["bass"], ignoreMuteSolo: true, applyMaster: false }
    );
    const dryRms = rmsOf(dry.buffer);
    const wetRms = rmsOf(wet.buffer);
    const drySeries = windowRmsSeries(dry.buffer, 0.05);
    const wetSeries = windowRmsSeries(wet.buffer, 0.05);
    const ratios = wetSeries.map((w, i) => (drySeries[i] > 1e-5 ? w / drySeries[i] : 1));
    const steady = ratios.slice(10); // skip the note attack at the very start
    const minRatio = Math.min(...steady);
    const sorted = [...steady].sort((a, b) => a - b);
    const medianRatio = sorted[Math.floor(sorted.length / 2)];
    const hits = extractSidechainHits(tracks[0], 8);
    const ok =
      hits.length === 8 &&
      minRatio < 0.7 &&
      medianRatio > 0.88 &&
      wetRms < dryRms;
    const preview = steady.slice(0, 10).map((v) => v.toFixed(2)).join(",");
    record(
      "sidechain key ducks the bass channel",
      ok,
      `hits=${hits.length} dryRms=${dryRms.toFixed(4)} wetRms=${wetRms.toFixed(4)} minRatio=${minRatio.toFixed(2)} medianRatio=${medianRatio.toFixed(2)} wet/dry[0.5s+]=${preview}`
    );
  });
}

async function testMonoAndDim(source: AudioBuffer) {
  await run("master mono check folds L/R and dim lowers level", async () => {
    const tracks = [
      baseTrack({
        id: "left",
        type: "synth",
        synthVoice: "junoPad",
        pan: -1,
        synthSteps: [{ step: 0, midi: 53, velocity: 0.8, lengthSteps: 16 }],
      }),
      baseTrack({
        id: "right",
        type: "synth",
        synthVoice: "rhodes",
        pan: 1,
        synthSteps: [{ step: 0, midi: 60, velocity: 0.8, lengthSteps: 16 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix);
    const stereo = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, st, { applyMaster: true });
    const monoMix: MixState = JSON.parse(JSON.stringify(mix));
    monoMix.master.mono = true;
    const mono = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, { ...st, mix: monoMix }, { applyMaster: true });
    let maxLR = 0;
    let stereoLR = 0;
    for (let i = 0; i < mono.buffer.length; i++) {
      const d = Math.abs(mono.buffer.getChannelData(0)[i] - mono.buffer.getChannelData(1)[i]);
      if (d > maxLR) maxLR = d;
      const s = Math.abs(stereo.buffer.getChannelData(0)[i] - stereo.buffer.getChannelData(1)[i]);
      if (s > stereoLR) stereoLR = s;
    }
    const dimMix: MixState = JSON.parse(JSON.stringify(mix));
    dimMix.master.dim = true;
    dimMix.master.dimDb = 6;
    const dimmed = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, { ...st, mix: dimMix }, { applyMaster: true });
    const delta = stereo.report.integratedLufs - dimmed.report.integratedLufs;
    const ok = maxLR < 1e-5 && stereoLR > 0.01 && Math.abs(delta - 6) < 1.2;
    record(
      "master mono check folds L/R and dim lowers level",
      ok,
      `monoLR=${maxLR.toExponential(2)} stereoLR=${stereoLR.toFixed(3)} dimDelta=${delta.toFixed(2)}dB`
    );
  });
}

async function testLimiter(source: AudioBuffer) {
  await run("master limiter keeps true peak under the ceiling", async () => {
    const tracks = [
      baseTrack({
        id: "hot",
        type: "synth",
        synthVoice: "moog808",
        volume: 1.5,
        synthSteps: [
          { step: 0, midi: 36, velocity: 1, lengthSteps: 8 },
          { step: 8, midi: 43, velocity: 1, lengthSteps: 8 },
        ],
      }),
      baseTrack({
        id: "hot2",
        type: "synth",
        synthVoice: "brass",
        volume: 1.4,
        synthSteps: [{ step: 0, midi: 48, velocity: 1, lengthSteps: 16 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    mix.master.limiterEnabled = true;
    mix.master.ceilingDb = -3;
    const out = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, arrangement(tracks, mix), { applyMaster: true });
    const ok = out.report.truePeakDb <= -2.5 && out.report.clippedSamples === 0;
    record(
      "master limiter keeps true peak under the ceiling",
      ok,
      `tp=${out.report.truePeakDb} ceiling=-3 clipped=${out.report.clippedSamples}`
    );
  });
}

async function testRangePreRoll(source: AudioBuffer) {
  await run("range bounce renders pre-roll tails and trims to the selection", async () => {
    const tracks = [
      baseTrack({
        id: "sustain",
        type: "synth",
        synthVoice: "junoPad",
        synthSteps: [{ step: 12, midi: 53, velocity: 0.9, lengthSteps: 8 }],
        volume: 0.9,
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix, 4);
    const withPre = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, st, {
      applyMaster: false,
      startBeat: 4,
      endBeat: 8,
      preRollBeats: 4,
    });
    const noPre = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, st, {
      applyMaster: false,
      startBeat: 4,
      endBeat: 8,
      preRollBeats: 0,
    });
    const preStart = rmsOf(withPre.buffer, 0, 0.2);
    const noPreStart = rmsOf(noPre.buffer, 0, 0.2);
    const expectedDur = 4 * SEC_PER_BEAT + 4;
    const ok =
      preStart > 0.005 &&
      noPreStart < preStart * 0.2 &&
      Math.abs(withPre.buffer.duration - expectedDur) < 0.05;
    record(
      "range bounce renders pre-roll tails and trims to the selection",
      ok,
      `preStart=${preStart.toFixed(4)} noPreStart=${noPreStart.toFixed(4)} dur=${withPre.buffer.duration.toFixed(2)}`
    );
  });
}

async function testNormalize(source: AudioBuffer) {
  await run("LUFS-normalized master hits the target and respects true peak", async () => {
    const tracks = [
      baseTrack({ id: "drums", type: "drums", drumGrid: kickGrid(), volume: 0.32 }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        volume: 0.34,
        synthSteps: [{ step: 0, midi: 41, velocity: 0.8, lengthSteps: 16 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const res = await renderMasterMix(source, { nodes: [], connections: [] } as any, arrangement(tracks, mix), {
      normalize: "lufs",
      targetLufs: -20,
      format: "wav24",
      fadeInSec: 0.05,
      fadeOutSec: 0.2,
    });
    // A loud target on this material is peak-limited: the guard must back off
    // instead of clipping, even if that means missing the LUFS target.
    const loud = await renderMasterMix(source, { nodes: [], connections: [] } as any, arrangement(tracks, mix), {
      normalize: "lufs",
      targetLufs: -8,
      format: "wav16",
    });
    const ok =
      Math.abs(res.report.integratedLufs - -20) < 0.5 &&
      res.report.truePeakDb <= -0.9 &&
      res.blob.size > 44 &&
      loud.report.truePeakDb <= -0.9;
    record(
      "LUFS-normalized master hits the target and respects true peak",
      ok,
      `lufs=${res.report.integratedLufs} tp=${res.report.truePeakDb} gain=${res.normalizeGainDb} bytes=${res.blob.size} loudTp=${loud.report.truePeakDb}`
    );
  });
}

async function testEmptyAndMutedBus(source: AudioBuffer) {
  await run("empty tracks and muted FX buses render safely", async () => {
    const empty = baseTrack({ id: "empty", type: "synth", synthSteps: [] });
    const sampler = baseTrack({
      id: "chops",
      type: "sampler",
      sendToFx: true,
      fxBusId: "fx-1",
      events: [{ id: "e1", sliceIndex: 0, beatStart: 0, durationBeats: 8, chromaticOffset: 0, velocity: 1 }],
    });
    const drums = baseTrack({ id: "drydrums", type: "drums", drumGrid: kickGrid(), volume: 0.7 });
    const tracks = [empty, sampler, drums];
    const st = arrangement(tracks, ensureMixState(undefined, tracks));
    st.slices = [slice("loop", 0, 0, 2)];
    const emptyStem = await renderTrackStem(source, { nodes: [], connections: [] } as any, st, "empty", {});
    const unmuted = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, st, { applyMaster: false });
    const mutedState: ArrangementState = JSON.parse(JSON.stringify(st));
    mutedState.fxBuses![0].muted = true;
    const muted = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, mutedState, { applyMaster: false });
    const unmutedRms = rmsOf(unmuted.buffer);
    const mutedRms = rmsOf(muted.buffer);
    const emptySilent = !Number.isFinite(emptyStem.report.integratedLufs);
    const ok = emptySilent && mutedRms < unmutedRms * 0.8 && mutedRms > 0;
    record(
      "empty tracks and muted FX buses render safely",
      ok,
      `emptyLufs=${emptyStem.report.integratedLufs} unmutedRms=${unmutedRms.toFixed(4)} mutedRms=${mutedRms.toFixed(4)}`
    );
  });
}

async function testEightTrackSession(source: AudioBuffer) {
  await run("8-track session exports master + non-silent stems with matching report", async () => {
    const tracks = [
      baseTrack({ id: "drums", type: "drums", drumGrid: kickGrid(), volume: 0.7 }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        volume: 0.55,
        synthSteps: [
          { step: 0, midi: 41, velocity: 0.85, lengthSteps: 4 },
          { step: 8, midi: 44, velocity: 0.8, lengthSteps: 4 },
        ],
      }),
      baseTrack({
        id: "pad",
        type: "synth",
        synthVoice: "junoPad",
        volume: 0.35,
        pan: -0.3,
        synthSteps: [{ step: 0, midi: 53, velocity: 0.6, lengthSteps: 16 }],
      }),
      baseTrack({
        id: "keys",
        type: "synth",
        synthVoice: "rhodes",
        volume: 0.4,
        pan: 0.25,
        synthSteps: [
          { step: 0, midi: 60, velocity: 0.6, lengthSteps: 6 },
          { step: 8, midi: 63, velocity: 0.6, lengthSteps: 6 },
        ],
      }),
      baseTrack({
        id: "lead",
        type: "synth",
        synthVoice: "travisLead",
        volume: 0.3,
        synthSteps: [{ step: 4, midi: 72, velocity: 0.6, lengthSteps: 4 }],
      }),
      baseTrack({
        id: "bell",
        type: "synth",
        synthVoice: "crystalBell",
        volume: 0.28,
        pan: 0.4,
        synthSteps: [{ step: 12, midi: 77, velocity: 0.5, lengthSteps: 3 }],
      }),
      baseTrack({
        id: "perc",
        type: "drums",
        volume: 0.35,
        drumGrid: (() => {
          const g = emptyGrid();
          g.hatClosed[2] = true;
          g.hatClosed[6] = true;
          g.hatClosed[10] = true;
          g.hatClosed[14] = true;
          g.perc[7] = true;
          return g;
        })(),
      }),
      baseTrack({
        id: "chops",
        type: "sampler",
        volume: 0.4,
        events: [{ id: "c1", sliceIndex: 0, beatStart: 2, durationBeats: 2, chromaticOffset: 0, velocity: 0.7 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    // Use strips + a send so the full chain is part of the session render.
    mix.strips.pad.eq.high = 3;
    mix.strips.bass.comp.enabled = true;
    mix.strips.bass.comp.threshold = 0;
    mix.strips.bass.comp.ratio = 1;
    mix.strips.bass.comp.mix = 1;
    mix.strips.bass.comp.sidechainTrackId = "drums";
    mix.strips.bass.comp.sidechainDepth = 0.5;
    mix.strips.keys.sends.reverb = 0.25;
    mix.strips.pad.sends.delay = 0.15;
    const st = arrangement(tracks, mix, 4);
    st.slices = [slice("chop", 0, 0, 1.5)];

    const master = await renderMasterMix(source, { nodes: [], connections: [] } as any, st, {
      format: "wav16",
      normalize: "off",
    });
    // Decode the encoded 16-bit WAV and re-measure: the reported LUFS/TP must
    // match what actually landed in the file.
    const decoded = await new OfflineAudioContext(2, 1, source.sampleRate).decodeAudioData(
      await master.blob.arrayBuffer()
    );
    const decodedReport = measureLoudness(decoded);

    const stems = [];
    for (const t of tracks) {
      const stem = await renderArrangementAudio(
        source,
        { nodes: [], connections: [] } as any,
        st,
        { trackIds: [t.id], ignoreMuteSolo: true, applyMaster: false }
      );
      stems.push({ id: t.id, report: stem.report });
    }
    const allStemsAudible = stems.every(
      (s) => Number.isFinite(s.report.integratedLufs) && s.report.integratedLufs > -70
    );
    const lufsMatch = Math.abs(master.report.integratedLufs - decodedReport.integratedLufs) < 0.25;
    const tpMatch = Math.abs(master.report.truePeakDb - decodedReport.truePeakDb) < 0.4;
    const ok =
      tracks.length === 8 &&
      allStemsAudible &&
      lufsMatch &&
      tpMatch &&
      master.durationSec > 8 &&
      master.blob.size > 100000;
    record(
      "8-track session exports master + non-silent stems with matching report",
      ok,
      `stems=${stems.length} lufs=${master.report.integratedLufs} decoded=${decodedReport.integratedLufs} delta=${(
        master.report.integratedLufs - decodedReport.integratedLufs
      ).toFixed(3)} tp=${master.report.truePeakDb}/${decodedReport.truePeakDb} quiet=${stems
        .filter((s) => !Number.isFinite(s.report.integratedLufs) || s.report.integratedLufs <= -70)
        .map((s) => s.id)
        .join(",") || "none"}`
    );
  });
}


async function testClipsAndAutomation() {
  await run("multi-sample clips render from per-track assets without a legacy buffer", async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(2 * SR), SR);
    const asset = ctx.createBuffer(1, Math.ceil(2 * SR), SR);
    const data = asset.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = 0.6 * Math.sin((2 * Math.PI * 330 * i) / SR);
    const tracks = [
      baseTrack({
        id: "clips",
        type: "sampler",
        assetId: "asset-a",
        clips: [
          {
            id: "clip-a",
            trackId: "clips",
            assetId: "asset-a",
            startBeat: 0,
            endBeat: 8,
            offsetSec: 0,
            gain: 1,
            fadeInSec: 0,
            fadeOutSec: 0,
            loop: true,
          },
        ],
      }),
    ];
    const state = arrangement(tracks, ensureMixState(undefined, tracks), 2);
    const rendered = await renderArrangementAudio(null, { nodes: [], connections: [] } as any, state, {
      applyMaster: true,
      resolveAssetBuffer: (id: string) => (id === "asset-a" ? asset : null),
    });
    const rms = rmsOf(rendered.buffer, 0, 2);
    const ok = Number.isFinite(rms) && rms > 0.02;
    record(
      "multi-sample clips render from per-track assets without a legacy buffer",
      ok,
      `rms=${rms.toFixed(4)}`
    );
  });

  await run("drawn volume automation shapes the rendered mix", async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(2 * SR), SR);
    const asset = ctx.createBuffer(1, Math.ceil(2 * SR), SR);
    const data = asset.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = 0.7 * Math.sin((2 * Math.PI * 220 * i) / SR);
    const tracks = [
      baseTrack({
        id: "auto",
        type: "sampler",
        assetId: "asset-b",
        clips: [
          {
            id: "clip-b",
            trackId: "auto",
            assetId: "asset-b",
            startBeat: 0,
            endBeat: 8,
            offsetSec: 0,
            gain: 1,
            fadeInSec: 0,
            fadeOutSec: 0,
            loop: true,
          },
        ],
      }),
    ];
    const state = {
      ...arrangement(tracks, ensureMixState(undefined, tracks), 2),
      automation: [
        {
          id: "lane-volume",
          trackId: "auto",
          param: "volume" as const,
          enabled: true,
          points: [
            { id: "p1", beat: 0, value: 0.04, curve: "linear" as const },
            { id: "p2", beat: 8, value: 0.9, curve: "linear" as const },
          ],
        },
      ],
    };
    const rendered = await renderArrangementAudio(null, { nodes: [], connections: [] } as any, state, {
      applyMaster: false,
      resolveAssetBuffer: (id: string) => (id === "asset-b" ? asset : null),
    });
    const head = rmsOf(rendered.buffer, 0.1, 0.8);
    const tail = rmsOf(rendered.buffer, 3.1, 3.8);
    const ok = tail > head * 3 && tail > 0.01;
    record(
      "drawn volume automation shapes the rendered mix",
      ok,
      `head=${head.toFixed(4)} tail=${tail.toFixed(4)}`
    );
  });
}

async function testWavAndMeters(source: AudioBuffer) {
  await run("WAV encode round-trip preserves level and stereo", async () => {
    const tracks = [
      baseTrack({ id: "drums", type: "drums", drumGrid: kickGrid() }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        synthSteps: [{ step: 0, midi: 41, velocity: 0.8, lengthSteps: 16 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const out = await renderArrangementAudio(source, { nodes: [], connections: [] } as any, arrangement(tracks, mix), { applyMaster: true });
    const wav16 = await encodeWavPcm(out.buffer, 16).arrayBuffer();
    const wav24 = await encodeWavPcm(out.buffer, 24).arrayBuffer();
    const header = new DataView(wav16);
    const bits16 = header.getUint16(34, true);
    const bits24 = new DataView(wav24).getUint16(34, true);
    const ok =
      bits16 === 16 &&
      bits24 === 24 &&
      wav16.byteLength === 44 + out.buffer.length * 4 &&
      wav24.byteLength === 44 + out.buffer.length * 6 &&
      out.report.rmsDb < 0 &&
      out.report.rmsDb > -60;
    record(
      "WAV encode round-trip preserves level and stereo",
      ok,
      `16=${wav16.byteLength}B 24=${wav24.byteLength}B rms=${out.report.rmsDb}dB`
    );
  });

  await run("track freeze renders pre-routing source independent of fader and quality", async () => {
    const trackLow = baseTrack({
      id: "freeze-me",
      type: "synth",
      synthVoice: "moog808",
      volume: 0.05,
      pan: -0.8,
      synthSteps: [
        { step: 0, midi: 41, velocity: 0.85, lengthSteps: 8 },
        { step: 8, midi: 44, velocity: 0.7, lengthSteps: 8 },
      ],
    });
    const trackHigh = baseTrack({ ...trackLow, volume: 1.1, pan: 0.6 });
    const mix = ensureMixState(undefined, [trackLow]);
    const low = await renderTrackFreezeAudio(srBuffer(4), { nodes: [], connections: [] } as any, arrangement([trackLow], mix), trackLow.id, { sampleRate: 32000 });
    const high = await renderTrackFreezeAudio(srBuffer(4), { nodes: [], connections: [] } as any, arrangement([trackHigh], mix), trackHigh.id, { sampleRate: 32000 });
    let maxDiff = 0;
    for (let ch = 0; ch < Math.min(low.buffer.numberOfChannels, high.buffer.numberOfChannels); ch++) {
      const a = low.buffer.getChannelData(ch);
      const b = high.buffer.getChannelData(ch);
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]));
      }
    }
    const expectedDuration = 2 * 4 * SEC_PER_BEAT;
    const ok =
      low.buffer.sampleRate === 32000 &&
      high.buffer.sampleRate === 32000 &&
      Math.abs(low.buffer.duration - expectedDuration) < 0.05 &&
      maxDiff < 1e-6 &&
      rmsOf(low.buffer, 0.1, 0.9) > 0.005;
    record(
      "track freeze renders pre-routing source independent of fader and quality",
      ok,
      `sr=${low.buffer.sampleRate} dur=${low.buffer.duration.toFixed(2)} diff=${maxDiff.toExponential(2)} rms=${rmsOf(low.buffer, 0.1, 0.9).toFixed(3)}`
    );
  });

  await run("renderSliceToWav exactDuration matches sample length without trailing tail", async () => {
    const source = srBuffer(1.5);
    const full = slice("full", 0, 0, 1.5);
    const dryGraph = {
      nodes: [
        { id: "in", type: "input", label: "In", x: 0, y: 0, bypassed: false, params: {} },
        { id: "out", type: "output", label: "Out", x: 100, y: 0, bypassed: false, params: {} },
      ],
      connections: [
        { id: "c", fromNodeId: "in", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    } as any;
    const exact = await renderSliceToWav(source, full, dryGraph, 120, 0, {
      exactDuration: source.duration,
    });
    const decodedExact = await new OfflineAudioContext(2, 1, source.sampleRate).decodeAudioData(
      await exact.arrayBuffer()
    );
    const tailed = await renderSliceToWav(source, full, dryGraph, 120, 1.0);
    const decodedTailed = await new OfflineAudioContext(2, 1, source.sampleRate).decodeAudioData(
      await tailed.arrayBuffer()
    );
    const ok =
      Math.abs(decodedExact.duration - source.duration) < 0.03 &&
      Math.abs(decodedTailed.duration - (source.duration + 1.0)) < 0.05;
    record(
      "renderSliceToWav exactDuration matches sample length without trailing tail",
      ok,
      `exact=${decodedExact.duration.toFixed(3)} tailed=${decodedTailed.duration.toFixed(3)} src=${source.duration.toFixed(3)}`
    );
  });
}

async function testParallelRender(source: AudioBuffer) {
  await run("parallel chunk render matches sequential duration and loudness", async () => {
    const tracks = [
      baseTrack({ id: "drums", type: "drums", drumGrid: kickGrid(), volume: 0.55 }),
      baseTrack({
        id: "bass",
        type: "synth",
        synthVoice: "moog808",
        volume: 0.5,
        synthSteps: [
          { step: 0, midi: 41, velocity: 0.8, lengthSteps: 8 },
          { step: 8, midi: 44, velocity: 0.7, lengthSteps: 8 },
          { step: 20, midi: 48, velocity: 0.7, lengthSteps: 8 },
        ],
      }),
      baseTrack({
        id: "pad",
        type: "synth",
        synthVoice: "junoPad",
        volume: 0.3,
        pan: 0.2,
        synthSteps: [{ step: 0, midi: 53, velocity: 0.6, lengthSteps: 8 }],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix, 4);
    const graph = { nodes: [], connections: [] } as any;
    const sequentialStart = performance.now();
    const sequential = await renderArrangementAudio(source, graph, st, {
      applyMaster: true,
      tailSeconds: 1,
    });
    const sequentialMs = performance.now() - sequentialStart;
    const parallelStart = performance.now();
    const parallel = await renderArrangementAudio(source, graph, st, {
      applyMaster: true,
      tailSeconds: 1,
      parallel: true,
      concurrency: 2,
      parallelMinSeconds: 0,
      parallelMaxSeconds: 60,
      parallelChunkSeconds: 4,
    });
    const parallelMs = performance.now() - parallelStart;
    let finite = true;
    for (let ch = 0; ch < parallel.buffer.numberOfChannels; ch++) {
      const data = parallel.buffer.getChannelData(ch);
      for (let i = 0; i < data.length; i++) {
        if (!Number.isFinite(data[i])) {
          finite = false;
          break;
        }
      }
    }
    const lufsDelta = Math.abs(
      sequential.report.integratedLufs - parallel.report.integratedLufs
    );
    const ok =
      finite &&
      sequential.buffer.length === parallel.buffer.length &&
      sequential.buffer.sampleRate === parallel.buffer.sampleRate &&
      lufsDelta < 1 &&
      parallel.report.truePeakDb <= 0 &&
      rmsOf(parallel.buffer, 0.1, 0.9) > 0.001;
    record(
      "parallel chunk render matches sequential duration and loudness",
      ok,
      `len=${sequential.buffer.length}/${parallel.buffer.length} lufs=${sequential.report.integratedLufs}/${parallel.report.integratedLufs} delta=${lufsDelta.toFixed(3)} tp=${parallel.report.truePeakDb} seq=${sequentialMs.toFixed(0)}ms par=${parallelMs.toFixed(0)}ms`
    );
  });
}

async function testParallelClipBoundary(source: AudioBuffer) {
  await run("parallel render keeps a boundary-crossing clip in one chunk", async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(2 * SR), SR);
    const asset = ctx.createBuffer(1, Math.ceil(2 * SR), SR);
    const data = asset.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = 0.6 * Math.sin((2 * Math.PI * 330 * i) / SR);
    }
    const tracks = [
      baseTrack({
        id: "clip-track",
        type: "sampler",
        assetId: "clip-asset",
        clips: [
          {
            id: "clip-long",
            trackId: "clip-track",
            assetId: "clip-asset",
            startBeat: 2,
            endBeat: 12,
            offsetSec: 0,
            gain: 0.8,
            fadeInSec: 0,
            fadeOutSec: 0,
            loop: true,
          },
        ],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix, 4);
    const graph = { nodes: [], connections: [] } as any;
    const resolveAssetBuffer = (id: string) => (id === "clip-asset" ? asset : null);
    const sequential = await renderArrangementAudio(null, graph, st, {
      applyMaster: true,
      tailSeconds: 1,
      resolveAssetBuffer,
    });
    const parallel = await renderArrangementAudio(null, graph, st, {
      applyMaster: true,
      tailSeconds: 1,
      resolveAssetBuffer,
      parallel: true,
      concurrency: 2,
      parallelMinSeconds: 0,
      parallelMaxSeconds: 60,
      parallelChunkSeconds: 2,
    });
    const lufsDelta = Math.abs(
      sequential.report.integratedLufs - parallel.report.integratedLufs
    );
    // Compare the region around the old grid boundary (beat 8 = 4 s) where a
    // naive split would have re-triggered the clip and doubled it.
    const sequentialBoundary = rmsOf(sequential.buffer, 4, 4.8);
    const parallelBoundary = rmsOf(parallel.buffer, 4, 4.8);
    const rmsDelta = Math.abs(sequentialBoundary - parallelBoundary);
    const ok =
      sequential.buffer.length === parallel.buffer.length &&
      lufsDelta < 0.5 &&
      rmsDelta < 0.03 &&
      sequentialBoundary > 0.01;
    record(
      "parallel render keeps a boundary-crossing clip in one chunk",
      ok,
      `len=${sequential.buffer.length}/${parallel.buffer.length} lufsΔ=${lufsDelta.toFixed(
        3
      )} rmsΔ=${rmsDelta.toFixed(4)} (${sequentialBoundary.toFixed(3)}/${parallelBoundary.toFixed(3)})`
    );
  });

  // --- Dynamics worklet: real DSP and live/offline parity ------------------

  await run("dynamics worklet renders the true-peak limiter", async () => {
    const frames = SR;
    const ctx = new OfflineAudioContext(2, frames, SR);
    await ensureDynamicsWorklet(ctx);
    const node = createDynamicsNode(ctx, {
      kind: "limiter",
      params: { ceiling: -1, lookahead: 5, release: 0.1, stereoLink: true },
    });
    const buf = ctx.createBuffer(2, frames, SR);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < frames; i++) {
        data[i] = Math.sin((2 * Math.PI * (SR / 4) * i) / SR + Math.PI / 4);
      }
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(node);
    node.connect(ctx.destination);
    src.start(0);
    const out = await ctx.startRendering();
    const tpDb = 20 * Math.log10(measureTruePeak(out.getChannelData(0), out.getChannelData(1)));

    // The same kernel run directly (the live-engine code path) must match the
    // worklet output sample-for-sample.
    const proc = createDynamicsDsp().create("limiter", SR, {
      ceiling: -1,
      lookahead: 5,
      release: 0.1,
      stereoLink: true,
    });
    const l = buf.getChannelData(0).slice();
    const r = buf.getChannelData(1).slice();
    const ol = new Float32Array(frames);
    const or = new Float32Array(frames);
    proc.process(l, r, ol, or, frames);
    let maxDiff = 0;
    let sumDiff = 0;
    for (let i = 0; i < frames; i++) {
      const d = Math.abs(ol[i] - out.getChannelData(0)[i]);
      if (d > maxDiff) maxDiff = d;
      sumDiff += d * d;
    }
    const rmsDiff = Math.sqrt(sumDiff / frames);
    record(
      "dynamics worklet renders the true-peak limiter",
      isDynamicsWorkletReady(ctx) && tpDb <= -0.8 && rmsDiff < 1e-3,
      `tp=${tpDb.toFixed(2)}dBTP kernelΔrms=${rmsDiff.toExponential(2)} max=${maxDiff.toExponential(2)}`
    );
  });

  await run("Fusion graph compiles and renders a real dynamics node", async () => {
    const frames = SR;
    const ctx = new OfflineAudioContext(2, frames, SR);
    await ensureDynamicsWorklet(ctx);
    const engine = new NodeGraphEngine(ctx);
    engine.compile(
      {
        nodes: [
          { id: "in", type: "input", label: "In", x: 0, y: 0, bypassed: false, params: {} },
          {
            id: "lim",
            type: "limiter",
            label: "Limiter",
            x: 100,
            y: 0,
            bypassed: false,
            params: { ...createDefaultParams("limiter"), ceiling: -6, lookahead: 4, inputGain: 3 },
          },
          { id: "out", type: "output", label: "Out", x: 200, y: 0, bypassed: false, params: { volume: 1, limiter: false } },
        ],
        connections: [
          { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "lim", toPort: 0 },
          { id: "c2", fromNodeId: "lim", fromPort: 0, toNodeId: "out", toPort: 0 },
        ],
      },
      120
    );
    engine.output.connect(ctx.destination);
    const buf = ctx.createBuffer(2, frames, SR);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < frames; i++) data[i] = 0.8 * Math.sin((2 * Math.PI * 997 * i) / SR);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(engine.input);
    src.start(0);
    const out = await ctx.startRendering();
    const tpDb = 20 * Math.log10(measureTruePeak(out.getChannelData(0), out.getChannelData(1)));
    const latency = engine.getNodeLatencySamples("lim");
    engine.dispose();
    record(
      "Fusion graph compiles and renders a real dynamics node",
      tpDb <= -5.5 && latency > 0,
      `tp=${tpDb.toFixed(2)}dBTP latency=${latency}`
    );
  });

  await run("arrangement bounce runs the mastering chain deterministically", async () => {
    const graph = {
      nodes: [
        { id: "in", type: "input" as const, label: "In", x: 0, y: 0, bypassed: false, params: {} },
        {
          id: "mst",
          type: "mastering" as const,
          label: "Mastering",
          x: 100,
          y: 0,
          bypassed: false,
          params: {
            ...createDefaultParams("mastering"),
            inputGain: 6,
            glueThreshold: -24,
            glueRatio: 3,
            makeup: 2,
            ceiling: -2,
            limiterRelease: 0.08,
            lookahead: 5,
          },
        },
        { id: "out", type: "output" as const, label: "Out", x: 200, y: 0, bypassed: false, params: { volume: 1, limiter: false } },
      ],
      connections: [
        { id: "c1", fromNodeId: "in", fromPort: 0, toNodeId: "mst", toPort: 0 },
        { id: "c2", fromNodeId: "mst", fromPort: 0, toNodeId: "out", toPort: 0 },
      ],
    };
    const tracks = [
      baseTrack({ id: "kick", type: "drums", drumGrid: kickGrid(), drumKitId: "trap-808", sendToFx: true, fxBusId: "fx-1" }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = arrangement(tracks, mix, 2);
    // Route the drums through the mastering bus graph.
    (st.fxBuses as any)[0].graph = graph;
    const opts = { applyMaster: true, tailSeconds: 1 } as const;
    const first = await renderArrangementAudio(null, graph, st, opts);
    const second = await renderArrangementAudio(null, graph, st, opts);
    let maxDiff = 0;
    for (let ch = 0; ch < first.buffer.numberOfChannels; ch++) {
      const a = first.buffer.getChannelData(ch);
      const b = second.buffer.getChannelData(ch);
      for (let i = 0; i < a.length; i++) maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]));
    }
    const tpDb = 20 * Math.log10(measureTruePeak(first.buffer.getChannelData(0), first.buffer.getChannelData(1)));
    const finite = first.buffer.getChannelData(0).every((v) => Number.isFinite(v));
    record(
      "arrangement bounce runs the mastering chain deterministically",
      tpDb <= -1.7 && maxDiff === 0 && finite,
      `tp=${tpDb.toFixed(2)}dBTP diff=${maxDiff.toExponential(2)} finite=${finite}`
    );
  });

  await run("master true-peak limiter engages in an offline master bounce", async () => {
    const tracks = [
      baseTrack({ id: "kick", type: "drums", drumGrid: kickGrid(), drumKitId: "trap-808" }),
    ];
    const mix = ensureMixState(undefined, tracks);
    mix.master.truePeakLimiter = true;
    mix.master.ceilingDb = -3;
    mix.master.limiterLookaheadMs = 5;
    const st = arrangement(tracks, mix, 2);
    const dryGraph = { nodes: [], connections: [] };
    const out = await renderArrangementAudio(null, dryGraph, st, { applyMaster: true, tailSeconds: 1 });
    const tpDb = 20 * Math.log10(measureTruePeak(out.buffer.getChannelData(0), out.buffer.getChannelData(1)));
    record(
      "master true-peak limiter engages in an offline master bounce",
      tpDb <= -2.5,
      `tp=${tpDb.toFixed(2)}dBTP ceiling=-3`
    );
  });
}

async function testTempoMapRender() {
  await run("tempo-map render duration and ramp scheduling match the map", async () => {
    const map = [
      { beat: 0, bpm: 120, curve: "step" as const },
      { beat: 4, bpm: 60, curve: "step" as const },
    ];
    const tracks = [
      baseTrack({
        id: "tempo-lead",
        type: "synth",
        synthVoice: "rhodes",
        volume: 0.8,
        synthSteps: [
          { step: 0, midi: 60, velocity: 1, lengthSteps: 1 },
          { step: 16, midi: 67, velocity: 1, lengthSteps: 1 },
        ],
      }),
    ];
    const mix = ensureMixState(undefined, tracks);
    const st = { ...arrangement(tracks, mix, 2), tempoMap: map };
    const graph = { nodes: [], connections: [] } as any;
    const rendered = await renderArrangementAudio(sourceClipBuffer(), graph, st, {
      applyMaster: false,
      tailSeconds: 0,
      sampleRate: SR,
    });
    const expectedDuration = 2 + 4; // 4 beats @120 then 4 beats @60
    const durationError = Math.abs(rendered.buffer.duration - expectedDuration);
    // Find the first audible window after the first note's short release; under
    // the step map the second hit (beat 4) must land at 2.0 s, not 1.0 s.
    const windows = windowRmsSeries(rendered.buffer, 0.01);
    let onset = -1;
    for (let i = 100; i < windows.length; i++) {
      if (windows[i] > 0.01) {
        onset = i * 0.01;
        break;
      }
    }
    const onsetError = onset < 0 ? Infinity : Math.abs(onset - 2);
    const ok = durationError < 1 / SR && onsetError < 0.06;
    record(
      "tempo-map render duration and ramp scheduling match the map",
      ok,
      `duration=${rendered.buffer.duration.toFixed(3)} expected=${expectedDuration} onset=${onset.toFixed(
        3
      )}s err=${onsetError.toFixed(3)}`
    );
  });

  await run("opt-in offline metronome clicks follow the tempo map", async () => {
    const map = [
      { beat: 0, bpm: 120, curve: "step" as const },
      { beat: 4, bpm: 60, curve: "step" as const },
    ];
    const st = { ...arrangement([], undefined, 2), tempoMap: map };
    const rendered = await renderArrangementAudio(sourceClipBuffer(), { nodes: [], connections: [] } as any, st, {
      applyMaster: false,
      tailSeconds: 0,
      sampleRate: SR,
      metronome: true,
    });
    const early = rmsOf(rendered.buffer, 1.47, 1.54);
    const late = rmsOf(rendered.buffer, 1.97, 2.04);
    const gap = rmsOf(rendered.buffer, 2.47, 2.54);
    const ok = rendered.buffer.duration > 5.9 && late > 0.01 && early > 0.01 && gap < 0.005;
    record(
      "opt-in offline metronome clicks follow the tempo map",
      ok,
      `dur=${rendered.buffer.duration.toFixed(3)} rms@1.5=${early.toFixed(4)} rms@2=${late.toFixed(
        4
      )} rms@2.5=${gap.toFixed(4)}`
    );
  });
}

function sourceClipBuffer(): AudioBuffer {
  const ctx = new OfflineAudioContext(2, Math.ceil(0.5 * SR), SR);
  const buf = ctx.createBuffer(2, Math.ceil(0.5 * SR), SR);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    for (let i = 0; i < data.length; i++) data[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / SR);
  }
  return buf;
}

main().catch((err) => {
  fetch("/result", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ok: false,
      results: [...results, { name: "harness", ok: false, detail: String(err) }],
    }),
  });
});
