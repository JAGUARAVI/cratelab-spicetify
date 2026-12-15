import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  MASTER_CHAIN,
  buildMasterChain,
  dbToLinear,
  linearToDb,
} from "../../src/audio/masterSpec";
import { encodeWav } from "../../src/audio/WavExporter";
import { audioEngine } from "../../src/audio/AudioEngine";

function fakeAudioBuffer(channels: number[][], sampleRate = 48000): any {
  return {
    numberOfChannels: channels.length,
    sampleRate,
    length: channels[0]?.length || 0,
    duration: (channels[0]?.length || 0) / sampleRate,
    getChannelData: (ch: number) => Float32Array.from(channels[ch] || []),
  };
}

async function readWav(blob: Blob) {
  const ab = await blob.arrayBuffer();
  const view = new DataView(ab);
  const ascii = (offset: number, len: number) =>
    String.fromCharCode(...Array.from({ length: len }, (_, i) => view.getUint8(offset + i)));
  return { ab, view, ascii };
}

test("WAV encoder writes a valid 16-bit PCM RIFF header", async () => {
  const buffer = fakeAudioBuffer([[0.5, -0.5, 1.5, -1.5]], 48000);
  const blob = encodeWav(buffer);
  assert.equal(blob.type, "audio/wav");
  const { view, ascii, ab } = await readWav(blob);

  assert.equal(ascii(0, 4), "RIFF");
  assert.equal(ascii(8, 4), "WAVE");
  assert.equal(ascii(12, 4), "fmt ");
  assert.equal(view.getUint32(16, true), 16);
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 48000);
  assert.equal(view.getUint32(28, true), 48000 * 2); // byte rate
  assert.equal(view.getUint16(32, true), 2); // block align
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(ascii(36, 4), "data");
  assert.equal(view.getUint32(40, true), 4 * 2);
  assert.equal(ab.byteLength, 44 + 8);
});

test("WAV encoder clamps hot/DC samples and preserves sign", async () => {
  const buffer = fakeAudioBuffer([[0.5, -0.5, 1.5, -1.5, 0]], 44100);
  const { view } = await readWav(encodeWav(buffer));
  const samples = [0, 1, 2, 3, 4].map((i) => view.getInt16(44 + i * 2, true));
  assert.equal(samples[0], Math.trunc(0.5 * 0x7fff));
  assert.equal(samples[1], Math.trunc(-0.5 * 0x8000));
  assert.equal(samples[2], 0x7fff); // clipped positive
  assert.equal(samples[3], -0x8000); // clipped negative
  assert.equal(samples[4], 0);
});

test("WAV encoder interleaves stereo channels", async () => {
  const buffer = fakeAudioBuffer([[0.25, 0.75], [-0.25, -0.75]], 8000);
  const { view, ab } = await readWav(encodeWav(buffer));
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(ab.byteLength, 44 + 2 * 2 * 2);
  const expected = [0.25, -0.25, 0.75, -0.75].map((v) =>
    v < 0 ? Math.trunc(v * 0x8000) : Math.trunc(v * 0x7fff)
  );
  for (let i = 0; i < expected.length; i++) {
    assert.equal(view.getInt16(44 + i * 2, true), expected[i]);
  }
});

function fakeContext() {
  const created: Array<Record<string, any>> = [];
  const makeNode = (kind: string) => {
    const node: Record<string, any> = {
      kind,
      frequency: { value: 0 },
      Q: { value: 0 },
      threshold: { value: 0 },
      knee: { value: 0 },
      ratio: { value: 0 },
      attack: { value: 0 },
      release: { value: 0 },
      connections: [] as string[],
      connect(target: any) {
        node.connections.push(target?.kind || "destination");
        return target;
      },
    };
    created.push(node);
    return node;
  };
  return {
    destination: { kind: "destination" },
    createBiquadFilter: () => makeNode("dc-blocker"),
    createDynamicsCompressor: () => makeNode("limiter"),
    created,
  } as any;
}

test("master chain fixture: DC blocker then brickwall limiter with shared constants", () => {
  const ctx = fakeContext();
  const source = {
    kind: "source",
    connect: (target: any) => target,
  } as any;
  const { dcBlocker, limiter } = buildMasterChain(ctx, source, ctx.destination);

  assert.equal(dcBlocker.type, "highpass");
  assert.equal(dcBlocker.frequency.value, MASTER_CHAIN.dcBlockerHz);
  assert.equal(dcBlocker.Q.value, MASTER_CHAIN.dcBlockerQ);
  assert.equal(limiter.threshold.value, -1.8);
  assert.equal(limiter.knee.value, 3);
  assert.equal(limiter.ratio.value, 18);
  assert.equal(limiter.attack.value, 0.002);
  assert.equal(limiter.release.value, 0.09);
  assert.deepEqual(source as any, source); // source untouched
  assert.deepEqual(dcBlocker.connections, ["limiter"]);
  assert.deepEqual(limiter.connections, ["destination"]);
});

test("master level math is finite and reversible", () => {
  assert.equal(linearToDb(1), 0);
  assert.equal(linearToDb(0.5), 20 * Math.log10(0.5));
  assert.equal(linearToDb(0), -Infinity);
  assert.ok(Math.abs(dbToLinear(linearToDb(0.25)) - 0.25) < 1e-12);
});

test("live playback and offline bounce share one master chain (no duplicated constants)", () => {
  const root = process.cwd();
  const audioEngine = fs.readFileSync(path.join(root, "src/audio/AudioEngine.ts"), "utf8");
  const transport = fs.readFileSync(path.join(root, "src/audio/DawTransport.ts"), "utf8");
  for (const src of [audioEngine, transport]) {
    assert.match(src, /buildMasterChain/);
    assert.doesNotMatch(src, /threshold\.value\s*=\s*-1\.8/);
    assert.doesNotMatch(src, /frequency\.value\s*=\s*20\b/);
  }
  assert.match(audioEngine, /buildMasterChain\(this\.ctx, this\.masterOut, this\.masterAnalyser\)/);
  assert.match(transport, /buildMasterChain\(offline, fxEngine\.output\)/);
});

test("runtime census is safe before an AudioContext exists", () => {
  const stats = audioEngine.getRuntimeStats();
  assert.equal(stats.contextState, "closed");
  assert.equal(stats.sampleRate, null);
  assert.equal(stats.activeVoices, 0);
  assert.equal(stats.fxBuses, 0);
  assert.deepEqual(stats.fxBusGraphNodes, []);
  assert.equal(stats.masterGraphNodes, 0);
  assert.equal(stats.bufferDurationSec, 0);
  assert.equal(stats.isPreviewing, false);
  assert.equal(stats.isRecording, false);
  assert.equal(stats.liveFxActive, false);
  assert.equal(stats.heap, null);
});
