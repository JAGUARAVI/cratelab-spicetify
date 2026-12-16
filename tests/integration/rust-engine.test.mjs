import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const root = process.cwd();
const crateDir = path.join(root, "rust", "cratelab-engine");
const distBin = path.join(root, "dist", "cratelab", "server", "cratelab-engine");
const releaseBin = path.join(crateDir, "target", "release", "cratelab-engine");
const hubScript = path.join(root, "src", "bridge", "audio-capture-server.mjs");

const BAND_KEYS = [
  "sub_20_60Hz",
  "bass_60_250Hz",
  "lowMid_250_800Hz",
  "midVocal_800_2500Hz",
  "presence_2500_6000Hz",
  "air_6000_16000Hz",
];

// ---------------------------------------------------------------------------
// Fixture generation (deterministic, no external audio files required)
// ---------------------------------------------------------------------------

function sineFrames({ sampleRate, channels, seconds, freq, amp, rightPhase = 0, rightAmp = amp, frames = null }) {
  const count = frames ?? Math.round(sampleRate * seconds);
  const out = new Float32Array(count * channels);
  for (let i = 0; i < count; i++) {
    const t = i / sampleRate;
    out[i * channels] = amp * Math.sin(2 * Math.PI * freq * t);
    if (channels > 1) {
      out[i * channels + 1] = rightAmp * Math.sin(2 * Math.PI * freq * t + rightPhase);
    }
  }
  return out;
}

/** Encode interleaved f32 samples as a WAV (pcm16 | pcm24 | pcm32 | f32). */
function encodeWav(samples, { sampleRate = 48000, channels = 2, encoding = "pcm16" } = {}) {
  const bytesPerSample = { pcm16: 2, pcm24: 3, pcm32: 4, f32: 4 }[encoding];
  assert.ok(bytesPerSample, `unknown encoding ${encoding}`);
  const dataSize = samples.length * bytesPerSample;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "latin1");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "latin1");
  buf.write("fmt ", 12, "latin1");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(encoding === "f32" ? 3 : 1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * bytesPerSample, 28);
  buf.writeUInt16LE(channels * bytesPerSample, 32);
  buf.writeUInt16LE(bytesPerSample * 8, 34);
  buf.write("data", 36, "latin1");
  buf.writeUInt32LE(dataSize, 40);
  let off = 44;
  for (let i = 0; i < samples.length; i++, off += bytesPerSample) {
    const s = Number.isFinite(samples[i]) ? Math.max(-1, Math.min(1, samples[i])) : 0;
    if (encoding === "pcm16") buf.writeInt16LE(Math.round(s * 32767), off);
    else if (encoding === "pcm24") {
      const v = Math.round(s * 8388607) & 0xffffff;
      buf.writeUIntLE(v, off, 3);
    } else if (encoding === "pcm32") buf.writeInt32LE(Math.round(s * 2147483647), off);
    else buf.writeFloatLE(samples[i], off);
  }
  return buf;
}

// ---------------------------------------------------------------------------
// Shared fixtures / binary / hub
// ---------------------------------------------------------------------------

const skipReason = (() => {
  if (process.env.CRATELAB_ENGINE_BIN && fs.existsSync(process.env.CRATELAB_ENGINE_BIN)) return false;
  if (!fs.existsSync(path.join(crateDir, "Cargo.toml"))) return "Rust crate rust/cratelab-engine is missing";
  // Build (or no-op incrementally) with cargo; --optional exits 0 when cargo is absent/offline.
  spawnSync(process.execPath, [path.join(root, "scripts", "build-rust.mjs"), "--optional", "--quiet"], {
    cwd: root,
    encoding: "utf8",
    timeout: 300000,
  });
  for (const candidate of [distBin, releaseBin]) {
    if (fs.existsSync(candidate)) return false;
  }
  return "cratelab-engine binary unavailable (cargo missing or offline build failed); JS fallback stays green";
})();

let binaryPath = null;
let tmpDir = "";
let stereoWavPath = "";
let stereoWavBuffer = null;
let hub = null;

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function startHub(env = {}) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let logs = "";
  const child = spawn(process.execPath, [hubScript], {
    cwd: root,
    env: { ...process.env, CRATELAB_PORT: String(port), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (c) => (logs += c.toString()));
  child.stderr.on("data", (c) => (logs += c.toString()));
  const deadline = Date.now() + 10000;
  let healthy = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) {
        healthy = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!healthy) {
    try {
      child.kill("SIGKILL");
    } catch {}
    throw new Error(`Hub did not become healthy on ${baseUrl}. Logs:\n${logs}`);
  }
  const stop = async () => {
    if (child.exitCode !== null) return;
    await new Promise((resolve) => {
      const killer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
        resolve();
      }, 3000);
      child.once("exit", () => {
        clearTimeout(killer);
        resolve();
      });
      try {
        child.kill("SIGTERM");
      } catch {
        clearTimeout(killer);
        resolve();
      }
    });
  };
  return { baseUrl, port, child, stop, logs: () => logs };
}

function runEngine(args, opts = {}) {
  return spawnSync(binaryPath, args, { encoding: "utf8", timeout: 30000, ...opts });
}

function runEngineJson(args) {
  const res = runEngine(args);
  assert.equal(res.status, 0, `cratelab-engine ${args.join(" ")} failed (status ${res.status})\n${res.stdout}\n${res.stderr}`);
  assert.doesNotMatch(res.stderr, /panicked/i);
  return JSON.parse(res.stdout);
}

before(async () => {
  if (skipReason) return;
  if (process.env.CRATELAB_ENGINE_BIN && fs.existsSync(process.env.CRATELAB_ENGINE_BIN)) {
    binaryPath = process.env.CRATELAB_ENGINE_BIN;
  } else {
    binaryPath = fs.existsSync(distBin) ? distBin : releaseBin;
  }
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-engine-test-"));
  stereoWavBuffer = encodeWav(
    sineFrames({ sampleRate: 48000, channels: 2, seconds: 1.5, freq: 220, amp: 0.5, rightPhase: 0.6, rightAmp: 0.4 }),
    { sampleRate: 48000, channels: 2, encoding: "pcm16" }
  );
  stereoWavPath = path.join(tmpDir, "stereo-220hz-48k.wav");
  fs.writeFileSync(stereoWavPath, stereoWavBuffer);
  hub = await startHub({
    CRATELAB_ENGINE_BIN: binaryPath,
    CRATELAB_ENGINE_MAX_BYTES: String(2 * 1024 * 1024),
    CRATELAB_ENGINE_TIMEOUT_MS: "20000",
  });
});

after(async () => {
  if (hub) await hub.stop();
  if (tmpDir) {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});

// ---------------------------------------------------------------------------
// CLI: analyze
// ---------------------------------------------------------------------------

test("analyze CLI returns a complete, in-range report for a 220 Hz stereo WAV", { skip: skipReason }, () => {
  const r = runEngineJson(["analyze", stereoWavPath, "--json"]);
  assert.equal(r.engine, "cratelab-engine");
  assert.match(r.engineVersion, /^\d+\.\d+\.\d+$/);
  assert.equal(r.durationSec, 1.5);
  assert.equal(r.sampleRate, 48000);
  assert.equal(r.channels, 2);
  assert.equal(r.bitsPerSample, 16);
  assert.equal(r.sampleFormat, "pcm");
  assert.equal(r.frameCount, 72000);

  // Levels: 220 Hz stereo sine, L amp 0.5 / R amp 0.4 -> sample peak -6.02 dBFS.
  assert.ok(r.peakDbfs >= -6.2 && r.peakDbfs <= -5.9, `peakDbfs ${r.peakDbfs}`);
  assert.equal(r.samplePeakDb, r.peakDbfs);
  assert.ok(r.rmsDbfs >= -12 && r.rmsDbfs <= -6.5, `rmsDbfs ${r.rmsDbfs}`);
  assert.ok(r.crestFactorDb > 0 && r.crestFactorDb < 8, `crestFactorDb ${r.crestFactorDb}`);
  assert.ok(Math.abs(r.crestFactorDb - (r.peakDbfs - r.rmsDbfs)) <= 0.11, "crest == peak - rms");
  assert.ok(r.truePeakDb >= r.samplePeakDb - 0.05, `truePeakDb ${r.truePeakDb} vs sample ${r.samplePeakDb}`);
  assert.ok(r.truePeakDb <= r.samplePeakDb + 0.6, `truePeakDb ${r.truePeakDb} vs sample ${r.samplePeakDb}`);
  assert.equal(typeof r.truePeakMethod, "string");
  assert.ok(r.truePeakMethod.includes("4x"));
  assert.ok(Number.isFinite(r.integratedLufs) && r.integratedLufs < -6 && r.integratedLufs > -18, `integratedLufs ${r.integratedLufs}`);
  assert.equal(r.clippedSamples, 0);
  assert.equal(r.isClipping, false);
  assert.equal(r.isSilent, false);

  // Stereo image: phase-offset right channel -> width between mono and fully side.
  assert.ok(r.stereoWidthPct > 10 && r.stereoWidthPct < 60, `stereoWidthPct ${r.stereoWidthPct}`);

  // Spectrum: 220 Hz pure tone -> bass band dominates (some 1024-point Hann
  // main-lobe leakage lands in low-mid, same as the JS probe analyzer), and the
  // centroid sits near 220 Hz.
  assert.deepEqual(Object.keys(r.spectralBandsPct).sort(), [...BAND_KEYS].sort());
  const bands = r.spectralBandsPct;
  for (const k of BAND_KEYS) assert.ok(bands[k] >= 0 && bands[k] <= 100, `band ${k}=${bands[k]}`);
  const bandSum = BAND_KEYS.reduce((a, k) => a + bands[k], 0);
  assert.ok(Math.abs(bandSum - 100) <= 0.3, `band sum ${bandSum}`);
  assert.ok(bands.bass_60_250Hz > 70, `bass band ${bands.bass_60_250Hz}`);
  assert.ok(bands.bass_60_250Hz > bands.lowMid_250_800Hz, "bass must dominate low-mid for 220 Hz");
  assert.ok(r.spectralCentroidHz > 205 && r.spectralCentroidHz < 235, `centroid ${r.spectralCentroidHz}`);

  // Pitch: 220 Hz = A3.
  assert.equal(r.estimatedPitch, "A3");
  assert.ok(Math.abs(r.estimatedPitchHz - 220) < 1.5, `pitch ${r.estimatedPitchHz}`);

  assert.equal(typeof r.tonalSummary, "string");
  assert.ok(Array.isArray(r.mixNotes) && r.mixNotes.length >= 1);
  for (const value of Object.values(r)) {
    if (typeof value === "number") assert.ok(Number.isFinite(value), "JSON numbers must be finite");
  }
});

test("analyze CLI decodes 24-bit, 32-bit int, 32-bit float, mono and odd sample rates", { skip: skipReason }, () => {
  const cases = [
    { encoding: "pcm24", bits: 24, format: "pcm", channels: 1, sampleRate: 44100, freq: 440, note: "A4", seconds: 0.5 },
    { encoding: "pcm32", bits: 32, format: "pcm", channels: 2, sampleRate: 96000, freq: 440, note: "A4", seconds: 0.4 },
    { encoding: "f32", bits: 32, format: "float", channels: 1, sampleRate: 32000, freq: 440, note: "A4", seconds: 0.5 },
  ];
  for (const c of cases) {
    const samples = sineFrames({
      sampleRate: c.sampleRate,
      channels: c.channels,
      seconds: c.seconds,
      freq: c.freq,
      amp: 0.25,
    });
    const file = path.join(tmpDir, `${c.encoding}-${c.sampleRate}.wav`);
    fs.writeFileSync(file, encodeWav(samples, { sampleRate: c.sampleRate, channels: c.channels, encoding: c.encoding }));
    const r = runEngineJson(["analyze", file, "--json"]);
    assert.equal(r.sampleRate, c.sampleRate, c.encoding);
    assert.equal(r.channels, c.channels, c.encoding);
    assert.equal(r.bitsPerSample, c.bits, c.encoding);
    assert.equal(r.sampleFormat, c.format, c.encoding);
    assert.equal(r.durationSec, c.seconds, c.encoding);
    assert.equal(r.estimatedPitch, c.note, c.encoding);
    // amp 0.25 -> -12.04 dBFS
    assert.ok(Math.abs(r.peakDbfs + 12.04) < 0.15, `${c.encoding} peak ${r.peakDbfs}`);
    assert.equal(r.isClipping, false, c.encoding);
    assert.equal(r.stereoWidthPct, 0, `${c.encoding} mono or identical stereo -> 0 width`);
    const bandSum = BAND_KEYS.reduce((a, k) => a + r.spectralBandsPct[k], 0);
    assert.ok(Math.abs(bandSum - 100) <= 0.3, `${c.encoding} band sum ${bandSum}`);
    // 440 Hz is in lowMid; 1 kHz-ish K-weighting still puts loudness in a sane range.
    assert.ok(Number.isFinite(r.integratedLufs) && r.integratedLufs < -10 && r.integratedLufs > -30, `${c.encoding} lufs ${r.integratedLufs}`);
  }
});

test("analyze CLI flags clipping in float WAVs and reports silence correctly", { skip: skipReason }, () => {
  const clipped = sineFrames({ sampleRate: 48000, channels: 1, seconds: 0.3, freq: 1000, amp: 0.5 });
  clipped[100] = 1.25;
  clipped[200] = -1.5;
  const clippedFile = path.join(tmpDir, "clipped-float.wav");
  fs.writeFileSync(clippedFile, encodeWav(clipped, { sampleRate: 48000, channels: 1, encoding: "f32" }));
  const rc = runEngineJson(["analyze", clippedFile, "--json"]);
  assert.equal(rc.clippedSamples, 2);
  assert.equal(rc.isClipping, true);
  assert.ok(rc.truePeakDb > 0.5, `truePeakDb ${rc.truePeakDb}`);
  assert.ok(rc.peakDbfs > 3.0, `peakDbfs ${rc.peakDbfs}`);
  assert.ok(rc.mixNotes.some((n) => /Clipping/i.test(n)));

  const silentFile = path.join(tmpDir, "silence.wav");
  fs.writeFileSync(silentFile, encodeWav(new Float32Array(48000 * 2), { sampleRate: 48000, channels: 2 }));
  const rs = runEngineJson(["analyze", silentFile, "--json"]);
  assert.equal(rs.isSilent, true);
  assert.equal(rs.isClipping, false);
  assert.equal(rs.peakDbfs, -96);
  assert.equal(rs.rmsDbfs, -96);
  assert.equal(rs.integratedLufs, -70);
  assert.equal(rs.estimatedPitch, null);
  assert.equal(rs.estimatedPitchHz ?? null, null);
  assert.deepEqual(rs.spectralBandsPct, Object.fromEntries(BAND_KEYS.map((k) => [k, 0])));
});

test("analyze human-readable output (no --json) prints key metrics", { skip: skipReason }, () => {
  const res = runEngine(["analyze", stereoWavPath]);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /integratedLufs:\s+-?\d+\.\d+ LUFS/);
  assert.match(res.stdout, /truePeakDb:\s+-?\d+\.\d+ dBTP/);
  assert.match(res.stdout, /estimatedPitch:\s+A3/);
});

// ---------------------------------------------------------------------------
// CLI: peaks
// ---------------------------------------------------------------------------

test("peaks CLI returns the requested number of buckets in 0..1", { skip: skipReason }, () => {
  const r = runEngineJson(["peaks", stereoWavPath, "--buckets", "64", "--json"]);
  assert.equal(r.engine, "cratelab-engine");
  assert.equal(r.bucketCount, 64);
  assert.equal(r.buckets.length, 64);
  assert.equal(r.sampleRate, 48000);
  assert.equal(r.channels, 2);
  assert.equal(r.durationSec, 1.5);
  assert.equal(r.frameCount, 72000);
  for (const v of r.buckets) assert.ok(Number.isFinite(v) && v >= 0 && v <= 1, `bucket ${v}`);
  const max = Math.max(...r.buckets);
  assert.ok(Math.abs(max - 0.5) < 0.03, `peak bucket ${max} should approach left-channel amp 0.5`);

  // Larger bucket count and --buckets=N form.
  const many = runEngineJson(["peaks", stereoWavPath, "--buckets=2000", "--json"]);
  assert.equal(many.buckets.length, 2000);
  assert.ok(Math.max(...many.buckets) > 0.45);

  // Human-readable mode: comma-separated values.
  const human = runEngine(["peaks", stereoWavPath, "--buckets", "8"]);
  assert.equal(human.status, 0);
  const values = human.stdout.trim().split(",").map(Number);
  assert.equal(values.length, 8);
  assert.ok(values.every((v) => Number.isFinite(v) && v >= 0 && v <= 1));
});

// ---------------------------------------------------------------------------
// CLI: errors, help, version
// ---------------------------------------------------------------------------

test("CLI reports structured errors and never panics on bad input", { skip: skipReason }, () => {
  const missing = runEngine(["analyze", path.join(tmpDir, "does-not-exist.wav"), "--json"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /error \[IO_ERROR\]/);
  assert.equal(missing.stdout.trim(), "");

  const notWav = path.join(tmpDir, "not-a.wav");
  fs.writeFileSync(notWav, "this is definitely not a wave file");
  const bad = runEngine(["analyze", notWav, "--json"]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /error \[INVALID_WAV\]/);
  assert.doesNotMatch(bad.stderr, /panicked/i);

  // Valid RIFF/WAVE magic with a corrupt body: decodes as far as possible, then fails cleanly.
  const corrupt = path.join(tmpDir, "corrupt.wav");
  fs.writeFileSync(corrupt, Buffer.concat([Buffer.from("RIFF"), Buffer.from([0xff, 0xff, 0xff, 0xff]), Buffer.from("WAVEjunk")]));
  const bad2 = runEngine(["analyze", corrupt, "--json"]);
  assert.equal(bad2.status, 1);
  assert.match(bad2.stderr, /error \[(INVALID_WAV|UNSUPPORTED_WAV)\]/);
  assert.doesNotMatch(bad2.stderr, /panicked/i);

  // Peaks on a corrupt file also fails cleanly.
  const badPeaks = runEngine(["peaks", notWav, "--buckets", "10", "--json"]);
  assert.equal(badPeaks.status, 1);
  assert.match(badPeaks.stderr, /error \[INVALID_WAV\]/);

  // Directory instead of a file.
  const dirRes = runEngine(["analyze", tmpDir, "--json"]);
  assert.equal(dirRes.status, 1);
  assert.match(dirRes.stderr, /IO_ERROR/);

  // Usage errors exit 2.
  assert.equal(runEngine([]).status, 2);
  assert.equal(runEngine(["bogus"]).status, 2);
  assert.equal(runEngine(["analyze"]).status, 2);
  assert.equal(runEngine(["peaks", stereoWavPath]).status, 2);
  assert.equal(runEngine(["peaks", stereoWavPath, "--buckets", "0"]).status, 2);
  assert.equal(runEngine(["peaks", stereoWavPath, "--buckets", "200001"]).status, 2);
  assert.equal(runEngine(["analyze", stereoWavPath, "--nope"]).status, 2);

  // Help & version.
  const help = runEngine(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /USAGE:/);
  assert.match(help.stdout, /peaks <audio-file> --buckets <N>/);
  const version = runEngine(["--version"]);
  assert.equal(version.status, 0);
  assert.match(version.stdout.trim(), /^cratelab-engine \d+\.\d+\.\d+$/);
});

test("CLI validate-wav and encode-wav round trip", { skip: skipReason }, () => {
  const v = runEngineJson(["validate-wav", stereoWavPath, "--json"]);
  assert.equal(v.valid, true);
  assert.equal(v.sampleRate, 48000);
  assert.equal(v.channels, 2);
  assert.equal(v.frameCount, 72000);

  // Raw f32le (as rendered by Web Audio OfflineAudioContext) -> 16-bit PCM WAV.
  const frames = 4800;
  const raw = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++) raw.writeFloatLE(0.5 * Math.sin((2 * Math.PI * 440 * i) / 48000), i * 4);
  const rawPath = path.join(tmpDir, "raw-f32le.pcm");
  fs.writeFileSync(rawPath, raw);
  const outPath = path.join(tmpDir, "encoded", "out.wav");
  const enc = runEngineJson([
    "encode-wav",
    rawPath,
    "--out",
    outPath,
    "--sample-rate",
    "48000",
    "--channels",
    "1",
    "--json",
  ]);
  assert.equal(enc.frameCount, frames);
  assert.equal(enc.sampleRate, 48000);
  assert.equal(enc.channels, 1);
  assert.equal(enc.bitsPerSample, 16);
  assert.ok(fs.existsSync(outPath));
  const decoded = runEngineJson(["analyze", outPath, "--json"]);
  assert.equal(decoded.durationSec, 0.1);
  assert.equal(decoded.sampleRate, 48000);
  assert.equal(decoded.estimatedPitch, "A4");
  assert.ok(Math.abs(decoded.peakDbfs + 6.02) < 0.15);

  // encode-wav validation errors.
  assert.equal(runEngine(["encode-wav", rawPath, "--out", outPath]).status, 2);
  fs.writeFileSync(rawPath, Buffer.alloc(7));
  const badRaw = runEngine(["encode-wav", rawPath, "--out", outPath, "--sample-rate", "48000", "--channels", "1"]);
  assert.equal(badRaw.status, 1);
  assert.match(badRaw.stderr, /INVALID_WAV/);
});

// ---------------------------------------------------------------------------
// Hub endpoints
// ---------------------------------------------------------------------------

test("hub /engine endpoints return real Rust results (base64 and path inputs)", { skip: skipReason, timeout: 60000 }, async () => {
  const health = await (await fetch(`${hub.baseUrl}/health`)).json();
  assert.equal(health.ok, true);
  assert.equal(health.rustEngine, true);
  assert.ok("audioCaptureAvailable" in health);

  const status = await (await fetch(`${hub.baseUrl}/engine/status`)).json();
  assert.equal(status.ok, true);
  assert.equal(status.available, true);
  assert.equal(status.engine, "rust");
  assert.equal(status.fallback, null);
  assert.match(status.version, /^\d+\.\d+\.\d+$/);
  assert.equal(status.limits.maxBuckets, 200000);

  // Analyze via base64 WAV.
  const analyzeRes = await fetch(`${hub.baseUrl}/engine/analyze`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wavBase64: stereoWavBuffer.toString("base64") }),
  });
  assert.equal(analyzeRes.status, 200);
  const a = await analyzeRes.json();
  assert.equal(a.ok, true);
  assert.equal(a.engine, "rust");
  assert.match(a.engineVersion, /^\d+\.\d+\.\d+$/);
  assert.equal(typeof a.elapsedMs, "number");
  assert.equal(a.sampleRate, 48000);
  assert.equal(a.channels, 2);
  assert.equal(a.durationSec, 1.5);
  assert.equal(a.estimatedPitch, "A3");
  assert.equal(a.isClipping, false);
  assert.ok(a.spectralBandsPct.bass_60_250Hz > 70);
  assert.ok(a.spectralBandsPct.bass_60_250Hz > a.spectralBandsPct.lowMid_250_800Hz);
  assert.ok(a.integratedLufs < -6 && a.integratedLufs > -18);
  assert.ok(a.peakDbfs >= -6.2 && a.peakDbfs <= -5.9);

  // data: URL prefix is accepted too.
  const dataUrl = `data:audio/wav;base64,${stereoWavBuffer.toString("base64")}`;
  const viaDataUrl = await (
    await fetch(`${hub.baseUrl}/engine/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wavBase64: dataUrl }),
    })
  ).json();
  assert.equal(viaDataUrl.ok, true);
  assert.equal(viaDataUrl.engine, "rust");
  assert.equal(viaDataUrl.estimatedPitch, "A3");

  // Analyze via path inside the allowed temp directory.
  const viaPath = await (
    await fetch(`${hub.baseUrl}/engine/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: stereoWavPath }),
    })
  ).json();
  assert.equal(viaPath.ok, true);
  assert.equal(viaPath.engine, "rust");
  assert.equal(viaPath.sampleRate, 48000);

  // Peaks via base64.
  const peaksRes = await fetch(`${hub.baseUrl}/engine/peaks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wavBase64: stereoWavBuffer.toString("base64"), buckets: 128 }),
  });
  assert.equal(peaksRes.status, 200);
  const p = await peaksRes.json();
  assert.equal(p.ok, true);
  assert.equal(p.engine, "rust");
  assert.equal(p.bucketCount, 128);
  assert.equal(p.buckets.length, 128);
  for (const v of p.buckets) assert.ok(v >= 0 && v <= 1);
  assert.ok(Math.max(...p.buckets) > 0.45);

  // Peaks via path.
  const peaksPath = await (
    await fetch(`${hub.baseUrl}/engine/peaks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: stereoWavPath, buckets: 32 }),
    })
  ).json();
  assert.equal(peaksPath.ok, true);
  assert.equal(peaksPath.buckets.length, 32);

  // Existing hub behaviour is untouched.
  const notFound = await fetch(`${hub.baseUrl}/definitely-not-a-route`);
  assert.equal(notFound.status, 404);
  assert.equal(await notFound.text(), "Not Found");
});

test("hub /engine validates inputs, rejects path escapes and enforces size limits", { skip: skipReason, timeout: 60000 }, async () => {
  const post = (pathname, body, rawBody = null) =>
    fetch(`${hub.baseUrl}${pathname}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: rawBody ?? JSON.stringify(body),
    });

  // Method guard.
  const wrongMethod = await fetch(`${hub.baseUrl}/engine/analyze`);
  assert.equal(wrongMethod.status, 405);
  assert.equal((await wrongMethod.json()).code, "METHOD_NOT_ALLOWED");

  // Bad JSON / shape.
  let res = await post("/engine/analyze", null, "{not json");
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "INVALID_JSON");

  res = await post("/engine/analyze", [1, 2, 3]);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "INVALID_JSON");

  // Missing input.
  res = await post("/engine/analyze", {});
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "INVALID_INPUT");

  // Invalid base64.
  res = await post("/engine/analyze", { wavBase64: "@@@not-base64@@@" });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "INVALID_BASE64");

  // Valid base64 that is not a WAV.
  res = await post("/engine/analyze", { wavBase64: Buffer.from("hello, this is not audio data at all").toString("base64") });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "INVALID_AUDIO");

  // RIFF/WAVE magic but corrupt body -> engine reports a decode failure with JS fallback hint.
  const corrupt = Buffer.concat([Buffer.from("RIFF"), Buffer.from([0xff, 0xff, 0xff, 0xff]), Buffer.from("WAVEjunk")]);
  res = await post("/engine/analyze", { wavBase64: corrupt.toString("base64") });
  assert.equal(res.status, 422);
  let body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.code, "ENGINE_FAILED");
  assert.equal(body.fallback, "js");
  assert.equal(body.engineCode, "INVALID_WAV");
  assert.match(body.error, /WAV/i);

  // Bucket validation (checked after the input resolves).
  res = await post("/engine/peaks", { path: stereoWavPath, buckets: 0 });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "INVALID_BUCKETS");
  res = await post("/engine/peaks", { path: stereoWavPath, buckets: 1.5 });
  assert.equal(res.status, 400);
  res = await post("/engine/peaks", { path: stereoWavPath, buckets: 200001 });
  assert.equal(res.status, 400);
  res = await post("/engine/peaks", { path: stereoWavPath });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "INVALID_BUCKETS");

  // Path validation: non-wav, traversal, missing, symlink escape.
  res = await post("/engine/analyze", { path: path.join(root, "package.json") });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "INVALID_PATH");

  res = await post("/engine/analyze", { path: path.join(tmpDir, "..", "..", "..", "etc", "passwd") });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "INVALID_PATH");

  res = await post("/engine/analyze", { path: path.join(tmpDir, "missing.wav") });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "INVALID_PATH");

  res = await post("/engine/analyze", { path: `${tmpDir}/bad\0.wav` });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "INVALID_PATH");

  // Symlink inside the temp dir pointing at /etc/passwd must be rejected after realpath.
  const linkPath = path.join(tmpDir, "escape.wav");
  try {
    fs.symlinkSync("/etc/passwd", linkPath);
    res = await post("/engine/analyze", { path: linkPath });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "INVALID_PATH");
  } catch {
    // Symlinks unavailable on this filesystem; other path checks already ran.
  }

  // Oversized body -> 413 PAYLOAD_TOO_LARGE (hub limit configured to 2 MiB).
  const big = JSON.stringify({ wavBase64: "A".repeat(3 * 1024 * 1024) });
  res = await post("/engine/analyze", null, big);
  assert.equal(res.status, 413);
  body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.code, "PAYLOAD_TOO_LARGE");
  assert.equal(body.fallback, "js");

  // Hub is still healthy after all the rejected requests.
  const health = await (await fetch(`${hub.baseUrl}/health`)).json();
  assert.equal(health.ok, true);
});

// ---------------------------------------------------------------------------
// Graceful unavailability (no binary) + browser client module
// ---------------------------------------------------------------------------

test("hub returns 503 ENGINE_UNAVAILABLE with JS fallback when the binary is absent", { timeout: 30000 }, async () => {
  const offline = await startHub({ CRATELAB_ENGINE_BIN: path.join(os.tmpdir(), "cratelab-no-such-engine-bin") });
  try {
    const health = await (await fetch(`${offline.baseUrl}/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.rustEngine, false);

    const status = await (await fetch(`${offline.baseUrl}/engine/status`)).json();
    assert.equal(status.ok, true);
    assert.equal(status.available, false);
    assert.equal(status.engine, "js");
    assert.equal(status.fallback, "js");
    assert.equal(status.version, null);

    const wavBase64 = Buffer.from("RIFF\u0000\u0000\u0000\u0000WAVE", "latin1").toString("base64");
    for (const [endpoint, extra] of [
      ["/engine/analyze", {}],
      ["/engine/peaks", { buckets: 16 }],
    ]) {
      const res = await fetch(`${offline.baseUrl}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wavBase64, ...extra }),
      });
      assert.equal(res.status, 503);
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.equal(body.code, "ENGINE_UNAVAILABLE");
      assert.equal(body.fallback, "js");
    }

    // Existing endpoints still work without the Rust binary.
    const healthAgain = await fetch(`${offline.baseUrl}/health`);
    assert.equal(healthAgain.status, 200);
    const state = await (await fetch(`${offline.baseUrl}/agent/state`)).json();
    assert.equal(state.uiConnected, false);
  } finally {
    await offline.stop();
  }
});

test("rustEngineClient.ts is browser-safe and falls back to null when unavailable", { skip: skipReason, timeout: 60000 }, async () => {
  const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-client-test-"));
  const outfile = path.join(bundleDir, "client.mjs");
  await esbuild.build({
    absWorkingDir: root,
    entryPoints: [path.join(root, "src", "engine", "rustEngineClient.ts")],
    outfile,
    bundle: true,
    platform: "browser",
    format: "esm",
    target: "es2020",
    logLevel: "silent",
  });
  try {
    const client = await import(pathToFileURL(outfile).href);
    assert.equal(typeof client.analyzeWavWithRust, "function");
    assert.equal(typeof client.peaksWithRust, "function");
    assert.equal(typeof client.isRustEngineAvailable, "function");

    // Blob input against the live hub.
    const blob = new Blob([stereoWavBuffer], { type: "audio/wav" });
    const result = await client.analyzeWavWithRust(blob, { baseUrl: hub.baseUrl, timeoutMs: 15000 });
    assert.ok(result, "expected Rust analysis result");
    assert.equal(result.ok, true);
    assert.equal(result.engine, "rust");
    assert.equal(result.estimatedPitch, "A3");
    assert.equal(result.spectralBandsPct.bass_60_250Hz, (await runEngineJson(["analyze", stereoWavPath, "--json"])).spectralBandsPct.bass_60_250Hz);

    // Base64 string input + peaks.
    const peaks = await client.peaksWithRust(stereoWavBuffer.toString("base64"), 48, { baseUrl: hub.baseUrl, timeoutMs: 15000 });
    assert.ok(peaks);
    assert.equal(peaks.buckets.length, 48);
    assert.equal(peaks.bucketCount, 48);

    assert.equal(await client.isRustEngineAvailable({ baseUrl: hub.baseUrl }), true);

    // Non-availability outcomes return null so callers can use the JS analyzer.
    assert.equal(await client.analyzeWavWithRust(stereoWavBuffer, { baseUrl: "http://127.0.0.1:1", timeoutMs: 1500 }), null);
    const offline = await startHub({ CRATELAB_ENGINE_BIN: "none" });
    try {
      assert.equal(await client.isRustEngineAvailable({ baseUrl: offline.baseUrl }), false);
      assert.equal(await client.analyzeWavWithRust(blob, { baseUrl: offline.baseUrl }), null);
      assert.equal(await client.peaksWithRust(blob, 16, { baseUrl: offline.baseUrl }), null);
    } finally {
      await offline.stop();
    }

    // Invalid input surfaces as RustEngineError (not null).
    await assert.rejects(
      () => client.peaksWithRust(stereoWavBuffer, 0, { baseUrl: hub.baseUrl }),
      (err) => err.name === "RustEngineError" && err.code === "INVALID_BUCKETS"
    );
    await assert.rejects(
      () => client.analyzeWavWithRust(Buffer.from("not a wave file at all").toString("base64"), { baseUrl: hub.baseUrl }),
      (err) => err.name === "RustEngineError" && err.code === "INVALID_AUDIO"
    );

    // Caller abort rejects with AbortError rather than silently falling back.
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () => client.analyzeWavWithRust(blob, { baseUrl: hub.baseUrl, signal: controller.signal }),
      (err) => err.name === "AbortError"
    );
  } finally {
    try {
      fs.rmSync(bundleDir, { recursive: true, force: true });
    } catch {}
  }
});
