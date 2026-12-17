import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {
  NativeSampleStreamClient,
  NativeSampleStreamError,
  deinterleaveF32,
  shouldStreamSample,
} from "./nativeStream";

interface Fixture {
  sampleRate: number;
  channels: number;
  frames: number;
  pcm: Float32Array;
}

function startBridge(fixture: Fixture) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/native/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.pathname === "/native/sample/info") {
      if (url.searchParams.get("path") !== "/samples/kick.wav") {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Sample not found" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          sampleRate: fixture.sampleRate,
          channels: fixture.channels,
          frames: fixture.frames,
          format: "f32le",
        })
      );
      return;
    }
    if (url.pathname === "/native/sample/stream") {
      const start = Number(url.searchParams.get("startFrame") || 0);
      const count = Number(url.searchParams.get("frames") || 0);
      if (!Number.isFinite(start) || !Number.isFinite(count) || count <= 0) {
        res.writeHead(400);
        res.end();
        return;
      }
      const slice = fixture.pcm.slice(
        start * fixture.channels,
        (start + count) * fixture.channels
      );
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "x-cratelab-sample-rate": String(fixture.sampleRate),
      });
      res.end(Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise<{ server: http.Server; port: number }>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: (server.address() as { port: number }).port });
    });
  });
}

function fixtureData(): Fixture {
  const sampleRate = 1000;
  const channels = 2;
  const frames = 2500;
  const pcm = new Float32Array(frames * channels);
  for (let i = 0; i < frames; i++) {
    pcm[i * 2] = i / frames; // left ramp
    pcm[i * 2 + 1] = -(i / frames); // right ramp
  }
  return { sampleRate, channels, frames, pcm };
}

test("native stream client reads metadata and planar PCM in windows", async () => {
  const fixture = fixtureData();
  const { server, port } = await startBridge(fixture);
  try {
    const client = new NativeSampleStreamClient({ baseUrl: `http://127.0.0.1:${port}` });
    assert.equal(await client.isAvailable(), true);
    const info = await client.getInfo("/samples/kick.wav");
    assert.deepEqual(
      [info.sampleRate, info.channels, info.frames, info.durationSec],
      [1000, 2, 2500, 2.5]
    );
    const all = await client.readAll("/samples/kick.wav", { windowFrames: 600 });
    assert.equal(all.frames, 2500);
    assert.equal(all.channels.length, 2);
    assert.ok(Math.abs(all.channels[0][0] - 0) < 1e-6);
    assert.ok(Math.abs(all.channels[0][2499] - 2499 / 2500) < 1e-6);
    assert.ok(Math.abs(all.channels[1][100] + 100 / 2500) < 1e-6);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("native stream client throws typed errors when the bridge is missing or the sample is unknown", async () => {
  const fixture = fixtureData();
  const { server, port } = await startBridge(fixture);
  try {
    const client = new NativeSampleStreamClient({ baseUrl: `http://127.0.0.1:${port}` });
    await assert.rejects(
      client.getInfo("/samples/missing.wav"),
      (err: unknown) =>
        err instanceof NativeSampleStreamError && err.code === "SAMPLE_NOT_FOUND" && err.status === 404
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const offline = new NativeSampleStreamClient({
    baseUrl: "http://127.0.0.1:1",
    timeoutMs: 1000,
  });
  await assert.rejects(
    offline.getInfo("/samples/kick.wav"),
    (err: unknown) =>
      err instanceof NativeSampleStreamError && err.code === "NATIVE_UNAVAILABLE"
  );
});

test("deinterleaveF32 validates truncated windows and reads frame-major data", () => {
  const bytes = new Uint8Array(4 * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < 4; i++) view.setFloat32(i * 4, i + 1, true);
  const planar = deinterleaveF32(bytes, 2, 2);
  assert.deepEqual(Array.from(planar[0]), [1, 3]);
  assert.deepEqual(Array.from(planar[1]), [2, 4]);
  assert.throws(
    () => deinterleaveF32(new Uint8Array(4), 2, 2),
    (err: unknown) => err instanceof NativeSampleStreamError && err.code === "INVALID_RESPONSE"
  );
});

test("streaming threshold flags only genuinely large samples", () => {
  assert.equal(shouldStreamSample(20), false);
  assert.equal(shouldStreamSample(120), true);
  assert.equal(shouldStreamSample(600), true);
});
