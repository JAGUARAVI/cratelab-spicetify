import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import {
  applyFades,
  captureMixSnapshot,
  createDefaultMixState,
  dbToGain,
  defaultChannelStrip,
  defaultMasterStrip,
  describeMix,
  ensureMixState,
  gainToDb,
  measureLoudness,
  normalizeBuffer,
  normalizeChannelStrip,
  normalizeMasterStrip,
  normalizeMixReturn,
  mergeMixSnapshots,
  renderArrangementAudio,
  sanitizeBuffer,
} from "../src/audio/MixerEngine";
import { extractSidechainHits, getActiveTracks, evalModController } from "../src/audio/mixUtils";
import { encodeWav, encodeWavPcm } from "../src/audio/WavExporter";
import { createZip, blobToBytes } from "../src/audio/ZipWriter";
import { ChannelStrip, DawTrack, MixState } from "../src/types";
import type { ArrangementState } from "../src/audio/DawTransport";

function makeBuffer(channels: Float32Array[], sampleRate = 48000): AudioBuffer {
  const length = channels[0]?.length ?? 0;
  return {
    sampleRate,
    length,
    numberOfChannels: channels.length,
    duration: length / sampleRate,
    getChannelData: (ch: number) => channels[ch],
  } as unknown as AudioBuffer;
}

function sineBuffer(seconds: number, amplitude: number, sampleRate = 48000, freq = 997): AudioBuffer {
  const frames = Math.round(seconds * sampleRate);
  const l = new Float32Array(frames);
  const r = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const v = amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate);
    l[i] = v;
    r[i] = v;
  }
  return makeBuffer([l, r], sampleRate);
}

function track(partial: Partial<DawTrack> & { id: string }): DawTrack {
  return {
    name: partial.id,
    type: "sampler",
    color: "#fff",
    volume: 1,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    ...partial,
  } as DawTrack;
}

function stateWith(tracks: DawTrack[], mix?: MixState): ArrangementState {
  return {
    bpm: 94,
    bars: 8,
    slices: [],
    tracks,
    fxBuses: [{ id: "fx-1", name: "Main", color: "#fff", volume: 1, muted: false, graph: { nodes: [], connections: [] } }],
    mix,
  };
}

test("dB <-> gain round-trips", () => {
  for (const db of [-24, -6, 0, 3.5, 12]) {
    assert.ok(Math.abs(gainToDb(dbToGain(db)) - db) < 1e-6);
  }
});

test("K-weighted integrated LUFS matches the dual-mono -20 LUFS / 0.1 amplitude reference", () => {
  // BS.1770 sums channel energies: a 997 Hz sine at amplitude 0.1 in both L/R is
  // -20 dBFS RMS-equivalent per channel -> -20 LUFS integrated (dual mono).
  const report = measureLoudness(sineBuffer(3, 0.1));
  assert.ok(
    Math.abs(report.integratedLufs - -20) < 0.6,
    `expected ~-20 LUFS, got ${report.integratedLufs}`
  );
  assert.ok(Math.abs(report.truePeakDb - -20) < 1.2, `true peak ${report.truePeakDb}`);
  assert.equal(report.clippedSamples, 0);
  assert.ok(report.crestDb > 2.5 && report.crestDb < 3.6);
});

test("sub-400 ms buffers still produce a finite integrated loudness", () => {
  const report = measureLoudness(sineBuffer(0.12, 0.1, 48000));
  assert.ok(Number.isFinite(report.integratedLufs), `got ${report.integratedLufs}`);
  assert.ok(report.integratedLufs > -30 && report.integratedLufs < -10);
});

test("silent buffers report -Infinity gracefully instead of NaN", () => {
  const report = measureLoudness(makeBuffer([new Float32Array(4800), new Float32Array(4800)]));
  assert.equal(report.integratedLufs, -Infinity);
  assert.equal(report.clippedSamples, 0);
  assert.ok(Number.isFinite(report.truePeakDb));
});

test("LUFS normalization hits the target and stays under -1 dBTP", () => {
  const buffer = sineBuffer(3, 0.1);
  const gainDb = normalizeBuffer(buffer, "lufs", -14);
  assert.ok(gainDb > 5.4 && gainDb < 7, `gain ${gainDb}`);
  const after = measureLoudness(buffer);
  assert.ok(Math.abs(after.integratedLufs - -14) < 0.4, `got ${after.integratedLufs}`);
  assert.ok(after.truePeakDb <= -0.9, `true peak ${after.truePeakDb}`);
});

test("peak normalization lands at -1 dBFS", () => {
  const buffer = sineBuffer(1, 0.25);
  const gainDb = normalizeBuffer(buffer, "peak", -14);
  assert.ok(gainDb > 10);
  const after = measureLoudness(buffer);
  assert.ok(Math.abs(after.samplePeakDb - -1) < 0.05, `peak ${after.samplePeakDb}`);
});

test("fades ramp linearly at both ends", () => {
  const data = new Float32Array(1000).fill(0.5);
  const buffer = makeBuffer([data, data.slice()], 1000);
  applyFades(buffer, 0.1, 0.1);
  const d = buffer.getChannelData(0);
  assert.ok(Math.abs(d[0]) < 1e-6);
  assert.ok(Math.abs(d[50] - 0.25) < 0.01);
  assert.ok(Math.abs(d[99] - 0.495) < 0.01);
  assert.ok(Math.abs(d[100] - 0.5) < 1e-6);
  assert.ok(Math.abs(d[999]) < 1e-6);
  assert.ok(Math.abs(d[900] - 0.495) < 0.01);
});

test("sanitizeBuffer replaces NaN/Infinity and clamps ridiculous outliers", () => {
  const data = new Float32Array([0.5, NaN, Infinity, -Infinity, 100, -100]);
  const buffer = makeBuffer([data]);
  const fixed = sanitizeBuffer(buffer);
  const d = buffer.getChannelData(0);
  assert.equal(fixed, 5);
  assert.equal(d[0], 0.5);
  assert.equal(d[1], 0);
  assert.equal(d[2], 0);
  assert.equal(d[3], 0);
  assert.equal(d[4], 16);
  assert.equal(d[5], -16);
});

test("sidechain key extraction: drums use the kick lane, sampler uses clip starts", () => {
  const kick = new Array(16).fill(false);
  kick[0] = true;
  kick[4] = true;
  kick[8] = true;
  kick[12] = true;
  const drums = track({
    id: "drums",
    type: "drums",
    drumGrid: {
      kick,
      sub808: new Array(16).fill(false),
      snare: new Array(16).fill(false),
      hatClosed: new Array(16).fill(false),
      hatOpen: new Array(16).fill(false),
      perc: new Array(16).fill(false),
    },
  });
  assert.deepEqual(extractSidechainHits(drums, 4), [0, 1, 2, 3]);

  const sampler = track({
    id: "sampler",
    events: [
      { id: "b", sliceIndex: 0, beatStart: 3, durationBeats: 1, chromaticOffset: 0, velocity: 1 },
      { id: "a", sliceIndex: 0, beatStart: 1, durationBeats: 1, chromaticOffset: 0, velocity: 1 },
    ],
  });
  assert.deepEqual(extractSidechainHits(sampler, 8), [1, 3]);
});

test("sidechain key extraction: an 808-only drum track keys off sub808", () => {
  const sub = new Array(16).fill(false);
  sub[0] = true;
  sub[8] = true;
  const drums = track({
    id: "drums",
    type: "drums",
    drumGrid: {
      kick: new Array(16).fill(false),
      sub808: sub,
      snare: new Array(16).fill(false),
      hatClosed: new Array(16).fill(false),
      hatOpen: new Array(16).fill(false),
      perc: new Array(16).fill(false),
    },
  });
  assert.deepEqual(extractSidechainHits(drums, 4), [0, 2]);
});

test("channel strip normalization clamps trims and merges nested patches", () => {
  const strip = normalizeChannelStrip(
    {
      inputTrimDb: 100,
      outputTrimDb: -100,
      eq: { low: 6 } as any,
      comp: { threshold: -20, sidechainTrackId: "kick" } as any,
      sends: { reverb: 0.4 } as any,
    },
    "t1"
  );
  assert.equal(strip.inputTrimDb, 12);
  assert.equal(strip.outputTrimDb, -24);
  assert.equal(strip.eq.low, 6);
  assert.equal(strip.eq.high, 0);
  assert.equal(strip.comp.threshold, -20);
  assert.equal(strip.comp.sidechainTrackId, "kick");
  assert.equal(strip.sends.reverb, 0.4);
  assert.equal(strip.sends.delay, 0);
  // Out-of-range EQ/comp/send values are clamped instead of poisoning the graph.
  const clamped = normalizeChannelStrip(
    {
      eq: { low: 99, mid: -99, high: 4, midFreq: 90000 } as any,
      comp: { threshold: 10, ratio: 100, mix: 4, sidechainDepth: 9 } as any,
      sends: { reverb: 4, delay: -3 } as any,
    },
    "t2"
  );
  assert.equal(clamped.eq.low, 18);
  assert.equal(clamped.eq.mid, -18);
  assert.equal(clamped.eq.high, 4);
  assert.equal(clamped.eq.midFreq, 6000);
  assert.equal(clamped.comp.threshold, 0);
  assert.equal(clamped.comp.ratio, 20);
  assert.equal(clamped.comp.mix, 1);
  assert.equal(clamped.comp.sidechainDepth, 0.95);
  assert.equal(clamped.sends.reverb, 1);
  assert.equal(clamped.sends.delay, 0);
});

test("NaN master/return fields fall back instead of poisoning the graph", () => {
  const master = normalizeMasterStrip({
    inputTrimDb: NaN,
    ceilingDb: NaN,
    limiterEnabled: false,
    mono: "yes" as any,
  } as any);
  assert.equal(master.inputTrimDb, 0);
  assert.equal(master.ceilingDb, -1);
  assert.equal(master.limiterEnabled, false);
  assert.equal(master.mono, false);
  const ret = normalizeMixReturn(
    { id: "delay", kind: "delay", level: 99, decay: NaN, feedback: 2 } as any,
    { id: "delay", name: "Tape Delay", kind: "delay", level: 0.8, muted: false, decay: 0.25, tone: 4200, feedback: 0.32 }
  );
  assert.equal(ret.level, 1.4);
  assert.equal(ret.decay, 0.25);
  assert.equal(ret.feedback, 0.85);
});

test("ensureMixState adds/removes strips and keeps custom values", () => {
  const t1 = track({ id: "t1" });
  const t2 = track({ id: "t2" });
  const base = createDefaultMixState([t1]);
  base.strips.t1.eq.low = 4.5;
  base.strips.t1.comp.sidechainTrackId = "gone";
  base.strips.removed = defaultChannelStrip("removed");
  const next = ensureMixState(base, [t1, t2]);
  assert.equal(next.strips.t1.eq.low, 4.5);
  assert.equal(next.strips.t1.comp.sidechainTrackId, null);
  assert.ok(next.strips.t2);
  assert.equal(next.strips.removed, undefined);
  assert.equal(next.returns.length, 2);
});

test("mix snapshots capture faders, strips and master", () => {
  const t1 = track({ id: "t1", volume: 0.7, pan: -0.2, stereoWidth: 1.4, muted: true });
  const mix = ensureMixState(undefined, [t1]);
  mix.strips.t1.eq.mid = -3;
  mix.master.ceilingDb = -2;
  const snap = captureMixSnapshot(mix, [t1], "A");
  assert.equal(snap.name, "A");
  assert.equal(snap.tracks[0].volume, 0.7);
  assert.equal(snap.tracks[0].pan, -0.2);
  assert.equal(snap.tracks[0].stereoWidth, 1.4);
  assert.equal(snap.strips.t1.eq.mid, -3);
  assert.equal(snap.master.ceilingDb, -2);
  assert.equal(snap.returns?.length, 2);
  // Snapshot must be a deep copy: later edits cannot mutate it.
  mix.strips.t1.eq.mid = 9;
  assert.equal(snap.strips.t1.eq.mid, -3);
});

test("A/B snapshots stay pinned while the list is capped", () => {
  const mk = (name: string, savedAt: number) =>
    ({
      id: name,
      name,
      savedAt,
      tracks: [],
      strips: {},
      master: defaultMasterStrip(),
    }) as any;
  let list = [mk("A", 1), mk("B", 2)];
  for (let i = 0; i < 10; i++) {
    list = mergeMixSnapshots(list, mk(`mix-${i}`, 10 + i), 8);
  }
  assert.equal(list.length, 8);
  assert.ok(list.some((s) => s.name === "A"));
  assert.ok(list.some((s) => s.name === "B"));
  assert.ok(list.some((s) => s.name === "mix-9"));
});

test("mix report exposes every track, bus and master setting", () => {
  const t1 = track({ id: "t1", volume: 0.8, pan: 0.3, sendToFx: true });
  const mix = ensureMixState(undefined, [t1]);
  const report = describeMix(stateWith([t1], mix), mix);
  assert.equal(report.tracks.length, 1);
  assert.equal(report.tracks[0].bus, "fx-1");
  assert.equal(report.tracks[0].strip.trackId, "t1");
  assert.equal(report.master.limiterEnabled, defaultMasterStrip().limiterEnabled);
  assert.ok(report.notes.length >= 3);
  assert.equal(report.projectDurationSec, Number((8 * 4 * (60 / 94)).toFixed(2)));
});

test("solo/mute track selection is shared by live and offline paths", () => {
  const a = track({ id: "a" });
  const b = track({ id: "b", muted: true });
  const c = track({ id: "c" });
  assert.deepEqual(getActiveTracks([a, b, c]).map((t) => t.id), ["a", "c"]);
  c.solo = true;
  assert.deepEqual(getActiveTracks([a, b, c]).map((t) => t.id), ["c"]);
});

test("mod controller pump curve ducks at the start of a beat", () => {
  const ctrl = {
    id: "m",
    name: "pump",
    enabled: true,
    wave: "pump" as const,
    rateBeats: 1,
    depth: 1,
    targetTrackId: "t1",
    targetParam: "volume" as const,
  };
  assert.ok(evalModController(ctrl, 0) < 0.05);
  assert.ok(evalModController(ctrl, 0.95) > 0.9);
});

test("pathological render lengths are rejected before allocating an AudioContext", async () => {
  await assert.rejects(
    () =>
      renderArrangementAudio(
        null,
        { nodes: [], connections: [] },
        { bpm: 94, bars: 9999, slices: [], tracks: [], fxBuses: [] } as any,
        {}
      ),
    /too long/i
  );
});

test("WAV encoder writes valid 16-bit and 24-bit PCM headers", async () => {
  const buffer = makeBuffer([new Float32Array([0.5, -0.5, 2, 0]), new Float32Array([0.25, -0.25, -2, 0])], 44100);
  const wav16 = encodeWavPcm(buffer, 16);
  const bytes16 = new DataView(await wav16.arrayBuffer());
  const tag = (offset: number) =>
    String.fromCharCode(
      bytes16.getUint8(offset),
      bytes16.getUint8(offset + 1),
      bytes16.getUint8(offset + 2),
      bytes16.getUint8(offset + 3)
    );
  assert.equal(tag(0), "RIFF");
  assert.equal(tag(8), "WAVE");
  assert.equal(bytes16.getUint16(22, true), 2);
  assert.equal(bytes16.getUint32(24, true), 44100);
  assert.equal(bytes16.getUint16(34, true), 16);
  assert.equal(bytes16.getUint32(40, true), 4 * 2 * 2);
  assert.equal(bytes16.getInt16(44, true), Math.trunc(0.5 * 0x7fff));
  assert.equal(bytes16.getInt16(44 + 4, true), Math.trunc(-0.5 * 0x8000));
  // Clipped input is clamped, never wrapped.
  assert.equal(bytes16.getInt16(44 + 8, true), 0x7fff);
  assert.equal(bytes16.getInt16(44 + 10, true), -0x8000);

  const wav24 = encodeWavPcm(buffer, 24);
  const bytes24 = new DataView(await wav24.arrayBuffer());
  assert.equal(bytes24.getUint16(34, true), 24);
  assert.equal(bytes24.getUint32(40, true), 4 * 2 * 3);
  const first = bytes24.getUint8(44) | (bytes24.getUint8(45) << 8) | (bytes24.getUint8(46) << 16);
  assert.equal(first, Math.round(0.5 * 0x7fffff));

  // encodeWav stays the 16-bit compatibility path.
  assert.equal((await encodeWav(buffer).arrayBuffer()).byteLength, (await wav16.arrayBuffer()).byteLength);
});

test("ZIP writer produces a readable store-mode archive", async () => {
  const entries = [
    { name: "stem_kick.wav", data: new Uint8Array([1, 2, 3, 4]) },
    { name: "stem_bass.wav", data: new Uint8Array([9, 8, 7]) },
  ];
  const blob = createZip(entries, new Date(2026, 0, 2, 3, 4, 6));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  // End-of-central-directory record sits in the last 22 bytes.
  const eocd = bytes.length - 22;
  assert.equal(view.getUint32(eocd, true), 0x06054b50);
  assert.equal(view.getUint16(eocd + 8, true), 2);
  assert.equal(view.getUint16(eocd + 10, true), 2);
  const centralStart = view.getUint32(eocd + 16, true);
  assert.equal(view.getUint32(centralStart, true), 0x02014b50);
  // CRC32 of the first entry's payload, written into the local header.
  assert.equal(view.getUint32(14, true), 0xb63cfbcd);
  const central1 = centralStart + 46 + entries[0].name.length;
  assert.equal(view.getUint32(central1 + 16, true), 0xa62dfd36);
  const expectedLength =
    22 +
    entries.reduce(
      (sum, e) => sum + 30 + e.name.length + e.data.length + 46 + e.name.length,
      0
    );
  assert.equal(bytes.length, expectedLength);
  const roundTrip = await blobToBytes(blob);
  assert.deepEqual(Array.from(roundTrip.slice(0, 4)), [0x50, 0x4b, 0x03, 0x04]);
});

test("default strips and master are musically neutral", () => {
  const strip = defaultChannelStrip("x");
  assert.equal(strip.inputTrimDb, 0);
  assert.equal(strip.outputTrimDb, 0);
  assert.deepEqual(strip.sends, { reverb: 0, delay: 0 });
  assert.equal(strip.comp.enabled, false);
  assert.equal(strip.comp.mix, 1);
  const master = defaultMasterStrip();
  assert.equal(master.limiterEnabled, true);
  assert.ok(master.ceilingDb <= 0 && master.ceilingDb >= -6);
  assert.equal(master.targetLufs, -14);
});


test("MCP server lists the mixer/mastering/delivery tools", async () => {
  const child = spawn(process.execPath, ["src/mcp/cratelab-mcp-server.mjs"], {
    cwd: process.cwd(),
    stdio: ["pipe", "pipe", "pipe"],
  });
  const messages: any[] = [];
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString();
    let idx = buffer.indexOf("\n");
    while (idx >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) {
        try {
          messages.push(JSON.parse(line));
        } catch {}
      }
      idx = buffer.indexOf("\n");
    }
  });

  const send = (msg: Record<string, unknown>) => child.stdin.write(`${JSON.stringify(msg)}\n`);
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });

  const deadline = Date.now() + 5000;
  while (messages.length < 2 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  child.kill();

  const init = messages.find((m) => m.id === 1);
  assert.ok(init?.result?.serverInfo?.name === "cratelab-mcp");
  const list = messages.find((m) => m.id === 2);
  assert.ok(Array.isArray(list?.result?.tools));
  const names = new Set<string>(list.result.tools.map((t: any) => t.name));
  for (const required of [
    "set_channel_strip",
    "set_master_strip",
    "set_send_return",
    "get_mix_report",
    "export_stems",
    "bounce_master",
    "bounce_selection",
    "create_mix_snapshot",
    "recall_mix_snapshot",
  ]) {
    assert.ok(names.has(required), `missing MCP tool ${required}`);
  }
  const setTab = list.result.tools.find((t: any) => t.name === "set_tab");
  assert.ok(setTab.inputSchema.properties.tab.enum.includes("mixer"));
  assert.ok(list.result.tools.length >= 51, `expected at least 51 tools, got ${list.result.tools.length}`);
});
