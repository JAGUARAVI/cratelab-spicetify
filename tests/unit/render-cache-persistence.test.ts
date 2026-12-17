import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeFloat32Wav, decodeFloat32Wav } from "../../src/audio/renderCacheWav";
// @ts-ignore - plain ESM bridge module, tested directly in Node.
import { createRenderCacheStore } from "../../src/bridge/render-cache-store.mjs";

function makeBuffer(channels: number[][], sampleRate = 32000): AudioBuffer {
  const length = channels[0]?.length ?? 0;
  return {
    length,
    numberOfChannels: channels.length,
    sampleRate,
    duration: length / sampleRate,
    getChannelData: (index: number) => Float32Array.from(channels[index] || []),
    copyFromChannel: () => undefined,
    copyToChannel: () => undefined,
  } as unknown as AudioBuffer;
}

test("float32 render-cache WAV round-trips stereo audio at the original sample rate", () => {
  const left = [0.1, -0.25, 0.5, -1, 0.75];
  const right = [-0.1, 0.25, -0.5, 1, -0.75];
  const wav = encodeFloat32Wav(makeBuffer([left, right], 32000));
  assert.ok(wav.byteLength > 44);
  const parsed = decodeFloat32Wav(wav);
  assert.ok(parsed);
  assert.equal(parsed!.sampleRate, 32000);
  assert.equal(parsed!.numberOfChannels, 2);
  assert.equal(parsed!.length, 5);
  assert.equal(parsed!.duration, 5 / 32000);
  for (let i = 0; i < left.length; i++) {
    assert.ok(Math.abs(parsed!.channels[0][i] - left[i]) < 1e-6);
    assert.ok(Math.abs(parsed!.channels[1][i] - right[i]) < 1e-6);
  }
});

test("float32 render-cache WAV handles mono and multichannel buffers", () => {
  const mono = encodeFloat32Wav(makeBuffer([[0.25, -0.5, 0.125]], 48000));
  const parsedMono = decodeFloat32Wav(mono);
  assert.ok(parsedMono);
  assert.equal(parsedMono!.numberOfChannels, 1);
  assert.equal(parsedMono!.sampleRate, 48000);
  assert.ok(Math.abs(parsedMono!.channels[0][1] + 0.5) < 1e-6);

  const multi = encodeFloat32Wav(
    makeBuffer(
      [
        [0.1, 0.2],
        [0.3, 0.4],
        [0.5, 0.6],
        [0.7, 0.8],
      ],
      44100
    )
  );
  const parsedMulti = decodeFloat32Wav(multi);
  assert.ok(parsedMulti);
  assert.equal(parsedMulti!.numberOfChannels, 4);
  assert.ok(Math.abs(parsedMulti!.channels[3][1] - 0.8) < 1e-6);
});

test("float32 render-cache WAV rejects corrupt or non-float payloads", () => {
  assert.equal(decodeFloat32Wav(new ArrayBuffer(0)), null);
  assert.equal(decodeFloat32Wav(new ArrayBuffer(44)), null);
  const wav = encodeFloat32Wav(makeBuffer([[0.1, 0.2]], 48000));
  const corrupt = wav.slice(0);
  const view = new DataView(corrupt);
  view.setUint16(20, 1, true); // PCM instead of IEEE float
  assert.equal(decodeFloat32Wav(corrupt), null);
});

test("persistent render-cache store writes, validates and prunes entries", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-render-cache-store-"));
  try {
    const store = createRenderCacheStore({ getDir: () => dir, maxBytes: 100 });
    const wavA = Buffer.from(encodeFloat32Wav(makeBuffer([[0.1, 0.2, 0.3, 0.4]], 32000)));
    const metaA = {
      version: 1,
      id: "rc_performance_0123456789abcdef",
      kind: "performance",
      fingerprint: "fp-a",
      startBeat: 0,
      endBeat: 4,
      bpm: 120,
      sampleRate: 32000,
      channels: 1,
      durationSec: 4 / 32000,
      bytes: 4 * 4,
      label: "0-4",
      createdAt: 1000,
      lastUsedAt: 1000,
    };
    const putA = store.putEntry(metaA.id, metaA, wavA);
    assert.equal(putA.ok, true);
    assert.equal(store.getEntry(metaA.id)?.fingerprint, "fp-a");
    assert.equal(store.getAudio(metaA.id)?.audio.length, wavA.length);
    assert.equal(store.listEntries().length, 1);

    // A second entry that pushes the budget out evicts the older entry.
    const wavB = Buffer.from(encodeFloat32Wav(makeBuffer([[0.5, 0.6, 0.7, 0.8]], 32000)));
    const metaB = {
      ...metaA,
      id: "rc_performance_fedcba9876543210",
      fingerprint: "fp-b",
      createdAt: 2000,
      lastUsedAt: 2000,
    };
    const putB = store.putEntry(metaB.id, metaB, wavB);
    assert.equal(putB.ok, true);
    assert.equal(store.getEntry(metaB.id)?.fingerprint, "fp-b");
    assert.equal(store.getEntry(metaA.id), null, "oldest entry is evicted over the disk budget");
    assert.equal(store.listEntries().length, 1);

    // Invalid metadata / bad payload / bad id must fail rather than create junk.
    assert.throws(() => store.putEntry("bad/id", metaA, wavA));
    assert.throws(() => store.putEntry("rc_performance_aaaaaaaaaaaaaaaa", { ...metaA, fingerprint: "" }, wavA));
    assert.throws(() => store.putEntry("rc_performance_bbbbbbbbbbbbbbbb", metaA, Buffer.from("nope")));
    const missing = store.getEntry("rc_performance_cccccccccccccccc");
    assert.equal(missing, null);

    const cleared = store.clear();
    assert.equal(cleared.ok, true);
    assert.equal(store.listEntries().length, 0);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});
