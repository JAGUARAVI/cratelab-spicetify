#!/usr/bin/env node
/**
 * CrateLab Rust engine benchmark & parity check.
 *
 * Generates a deterministic 30-second stereo 48 kHz 16-bit WAV, then measures:
 *   - Rust `analyze` (whole process: spawn + WAV decode + full report)
 *   - Rust `peaks`   (whole process, 2000 buckets)
 *   - JS analyzer    (the same Goertzel/autocorrelation math as
 *                     src/audio/AudioAnalyzer.ts, running on decoded Float32
 *                     arrays exactly like the in-app Web Audio path)
 *   - JS peak buckets over the same decoded arrays
 *
 * Usage:
 *   node scripts/bench-rust-engine.mjs [--json] [--seconds 30] [--buckets 2000] [--runs 3]
 *
 * The script is informational (always exits 0 unless arguments are invalid); it
 * prints a metric parity table so drift between the JS and Rust analyzers is
 * visible. It is not wired into package.json by the Rust workstream; suggested
 * script name: "bench:rust": "node scripts/bench-rust-engine.mjs".
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  if (i >= 0 && i + 1 < args.length) return Number(args[i + 1]);
  const eq = args.find((a) => a.startsWith(`${name}=`));
  if (eq) return Number(eq.slice(name.length + 1));
  return fallback;
};

const SECONDS = Math.max(1, Math.min(300, option("--seconds", 30)));
const BUCKETS = Math.max(1, Math.min(200000, Math.floor(option("--buckets", 2000))));
const RUNS = Math.max(1, Math.min(20, Math.floor(option("--runs", 3))));
const JSON_OUT = flag("--json");

// ---------------------------------------------------------------------------
// Binary resolution
// ---------------------------------------------------------------------------
function resolveBinary() {
  const exe = process.platform === "win32" ? "cratelab-engine.exe" : "cratelab-engine";
  const candidates = [];
  if (process.env.CRATELAB_ENGINE_BIN) {
    if (["none", "off", "0"].includes(process.env.CRATELAB_ENGINE_BIN.toLowerCase())) return null;
    candidates.push(process.env.CRATELAB_ENGINE_BIN);
  }
  candidates.push(
    path.join(root, "dist", "cratelab", "server", exe),
    path.join(root, "rust", "cratelab-engine", "target", "release", exe)
  );
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  // Try building once (optional: exits 0 silently when cargo/network is missing).
  spawnSync(process.execPath, [path.join(root, "scripts", "build-rust.mjs"), "--optional", "--quiet"], {
    cwd: root,
    encoding: "utf8",
    timeout: 300000,
  });
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Deterministic 30s stereo music-like test signal + WAV encoding
// ---------------------------------------------------------------------------
function makeTestStereo(sampleRate, seconds) {
  const frames = sampleRate * seconds;
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  let seed = 0x1234567;
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000 * 2 - 1;
  };
  const twoPi = Math.PI * 2;
  for (let i = 0; i < frames; i++) {
    const t = i / sampleRate;
    const beat = Math.floor(t * 2) % 4; // pseudo 120 BPM pattern
    const kickEnv = Math.exp(-((t * 2) % 1) * 9);
    const kick = 0.42 * kickEnv * Math.sin(twoPi * (48 + 70 * kickEnv) * t);
    const bassGate = beat === 0 || beat === 2 ? 1 : 0.55;
    const bass = 0.26 * bassGate * Math.sin(twoPi * 55 * t);
    const padL = 0.11 * Math.sin(twoPi * 220 * t) + 0.07 * Math.sin(twoPi * 329.63 * t + 0.4);
    const padR = 0.11 * Math.sin(twoPi * 220 * t + 0.9) + 0.07 * Math.sin(twoPi * 440 * t + 0.2);
    const leadEnv = 0.5 + 0.5 * Math.sin(twoPi * 0.25 * t);
    const lead = 0.09 * leadEnv * (Math.sin(twoPi * 880 * t) + 0.4 * Math.sin(twoPi * 1760 * t));
    const hat = (Math.floor(t * 8) % 2 === 0 ? 0.045 : 0.0) * Math.exp(-((t * 8) % 1) * 30) * noise();
    let l = kick + bass + padL + lead + hat + 0.006 * noise();
    let r = kick * 0.95 + bass + padR + lead * 0.9 - hat + 0.006 * noise();
    // Soft clip to stay below 0 dBFS (keeps the fixture clean).
    left[i] = Math.tanh(l * 1.05) * 0.92;
    right[i] = Math.tanh(r * 1.05) * 0.92;
  }
  return { left, right };
}

function encodePcm16Wav(left, right, sampleRate) {
  const frames = left.length;
  const channels = 2;
  const dataSize = frames * channels * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "latin1");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "latin1");
  buf.write("fmt ", 12, "latin1");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "latin1");
  buf.writeUInt32LE(dataSize, 40);
  let off = 44;
  for (let i = 0; i < frames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buf.writeInt16LE(Math.round(l * 32767), off);
    buf.writeInt16LE(Math.round(r * 32767), off + 2);
    off += 4;
  }
  return buf;
}

// ---------------------------------------------------------------------------
// JS reference: decode PCM16 stereo WAV into Float32 channels
// ---------------------------------------------------------------------------
function decodePcm16StereoWav(buf) {
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  let off = 12;
  let dataOff = -1;
  let dataLen = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString("latin1", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "data") {
      dataOff = off + 8;
      dataLen = Math.min(size, buf.length - dataOff);
      break;
    }
    off += 8 + size + (size & 1);
  }
  const frames = Math.floor(dataLen / (channels * 2));
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0, p = dataOff; i < frames; i++, p += 4) {
    left[i] = buf.readInt16LE(p) / 32768;
    right[i] = buf.readInt16LE(p + 2) / 32768;
  }
  return { sampleRate, channels, left, right };
}

// ---------------------------------------------------------------------------
// JS reference analyzer (mirrors src/audio/AudioAnalyzer.ts)
// ---------------------------------------------------------------------------
const NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
function freqToNoteName(freq) {
  if (freq < 55 || freq > 2200) return null;
  const midi = Math.round(69 + 12 * Math.log2(freq / 440));
  const note = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${note}${octave}`;
}

function estimatePitchJs(samples, sampleRate) {
  const maxSamples = Math.min(samples.length, 4096);
  if (maxSamples < 512) return null;
  let rms = 0;
  for (let i = 0; i < maxSamples; i++) rms += samples[i] * samples[i];
  rms = Math.sqrt(rms / maxSamples);
  if (rms < 0.015) return null;
  const minLag = Math.floor(sampleRate / 1200);
  const maxLag = Math.min(Math.floor(sampleRate / 65), Math.floor(maxSamples / 2));
  let bestLag = -1;
  let bestCorr = 0;
  for (let lag = minLag; lag < maxLag; lag++) {
    let corr = 0;
    let normA = 0;
    let normB = 0;
    const len = maxSamples - lag;
    for (let i = 0; i < len; i += 2) {
      const a = samples[i];
      const b = samples[i + lag];
      corr += a * b;
      normA += a * a;
      normB += b * b;
    }
    const denom = Math.sqrt(normA * normB);
    const score = denom > 0 ? corr / denom : 0;
    if (score > bestCorr) {
      bestCorr = score;
      bestLag = lag;
    }
  }
  if (bestLag <= 0 || bestCorr < 0.45) return null;
  return sampleRate / bestLag;
}

const BAND_DEFS = [
  { name: "sub_20_60Hz", min: 20, max: 60 },
  { name: "bass_60_250Hz", min: 60, max: 250 },
  { name: "lowMid_250_800Hz", min: 250, max: 800 },
  { name: "midVocal_800_2500Hz", min: 800, max: 2500 },
  { name: "presence_2500_6000Hz", min: 2500, max: 6000 },
  { name: "air_6000_16000Hz", min: 6000, max: 16000 },
];

function computeSpectralProfileJs(data, sampleRate) {
  const fftSize = 1024;
  const windowCount = Math.min(12, Math.max(1, Math.floor(data.length / fftSize)));
  const stride = Math.max(fftSize, Math.floor((data.length - fftSize) / Math.max(1, windowCount)));
  const bandEnergy = new Float64Array(BAND_DEFS.length);
  let weightedFreqSum = 0;
  let totalMagSum = 0;
  const testFreqs = [];
  BAND_DEFS.forEach((b, bandIdx) => {
    for (let s = 0; s < 8; s++) {
      const ratio = (s + 0.5) / 8;
      const freq = b.min * Math.pow(b.max / b.min, ratio);
      if (freq < sampleRate * 0.48) testFreqs.push({ freq, bandIdx });
    }
  });
  const hann = new Float64Array(fftSize);
  for (let n = 0; n < fftSize; n++) hann[n] = 0.5 * (1 - Math.cos((2 * Math.PI * n) / fftSize));
  for (let w = 0; w < windowCount; w++) {
    const offset = Math.min(data.length - fftSize, w * stride);
    if (offset < 0) break;
    for (const tf of testFreqs) {
      const omega = (2 * Math.PI * tf.freq) / sampleRate;
      let re = 0;
      let im = 0;
      for (let n = 0; n < fftSize; n += 2) {
        const sample = data[offset + n] * hann[n];
        const angle = omega * n;
        re += sample * Math.cos(angle);
        im -= sample * Math.sin(angle);
      }
      const mag = Math.sqrt(re * re + im * im) / (fftSize / 2);
      bandEnergy[tf.bandIdx] += mag;
      weightedFreqSum += tf.freq * mag;
      totalMagSum += mag;
    }
  }
  const totalBand = Array.from(bandEnergy).reduce((a, b) => a + b, 0) || 1;
  const bands = {};
  BAND_DEFS.forEach((b, i) => (bands[b.name] = Number(((bandEnergy[i] / totalBand) * 100).toFixed(1))));
  const spectralCentroidHz = totalMagSum > 0 ? Math.round(weightedFreqSum / totalMagSum) : 0;
  return { bands, spectralCentroidHz };
}

function analyzeJs(left, right, sampleRate) {
  const len = left.length;
  let peak = 0;
  let sumSq = 0;
  let midSq = 0;
  let sideSq = 0;
  for (let i = 0; i < len; i++) {
    const l = left[i];
    const r = right[i];
    const abs = Math.max(Math.abs(l), Math.abs(r));
    if (abs > peak) peak = abs;
    sumSq += (l * l + r * r) * 0.5;
    const m = (l + r) * 0.5;
    const s = (l - r) * 0.5;
    midSq += m * m;
    sideSq += s * s;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, len));
  const peakDbfs = peak > 1e-6 ? Number((20 * Math.log10(peak)).toFixed(1)) : -96;
  const rmsDbfs = rms > 1e-6 ? Number((20 * Math.log10(rms)).toFixed(1)) : -96;
  const crestFactorDb = Number(Math.max(0, peakDbfs - rmsDbfs).toFixed(1));
  const stereoWidthPct = Number(
    Math.min(100, (Math.sqrt(sideSq) / (Math.sqrt(midSq) + Math.sqrt(sideSq) + 1e-6)) * 200).toFixed(1)
  );
  const { bands, spectralCentroidHz } = computeSpectralProfileJs(left, sampleRate);
  const pitchHz = estimatePitchJs(left, sampleRate);
  const estimatedPitch = pitchHz ? freqToNoteName(pitchHz) : null;
  return {
    durationSec: Number((len / sampleRate).toFixed(2)),
    sampleRate,
    peakDbfs,
    rmsDbfs,
    crestFactorDb,
    stereoWidthPct,
    spectralCentroidHz,
    spectralBandsPct: bands,
    estimatedPitch,
  };
}

function peaksJs(left, right, buckets) {
  const frames = left.length;
  const out = new Array(buckets);
  for (let b = 0; b < buckets; b++) {
    const start = Math.floor((b * frames) / buckets);
    const end = Math.max(start + 1, Math.floor(((b + 1) * frames) / buckets));
    let peak = 0;
    for (let i = start; i < Math.min(end, frames); i++) {
      const a = Math.abs(left[i]);
      const c = Math.abs(right[i]);
      if (a > peak) peak = a;
      if (c > peak) peak = c;
    }
    out[b] = Math.round(Math.min(1, peak) * 10000) / 10000;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Timing helpers
// ---------------------------------------------------------------------------
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function timeJs(fn) {
  fn(); // warm up JIT
  const samples = [];
  let result;
  for (let i = 0; i < RUNS; i++) {
    const t0 = performance.now();
    result = fn();
    samples.push(performance.now() - t0);
  }
  return { medianMs: median(samples), minMs: Math.min(...samples), result };
}

function timeRust(binary, args) {
  const runOnce = () => {
    const t0 = performance.now();
    const res = spawnSync(binary, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120000 });
    const elapsed = performance.now() - t0;
    if (res.status !== 0) {
      throw new Error(`cratelab-engine ${args[0]} failed (status ${res.status}): ${res.stderr || res.error}`);
    }
    return { elapsed, parsed: JSON.parse(res.stdout) };
  };
  const warm = runOnce();
  const samples = [];
  let parsed = warm.parsed;
  for (let i = 0; i < RUNS; i++) {
    const r = runOnce();
    samples.push(r.elapsed);
    parsed = r.parsed;
  }
  return { medianMs: median(samples), minMs: Math.min(...samples), result: parsed };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function main() {
  const binary = resolveBinary();
  if (!binary) {
    const msg = "cratelab-engine binary not available (cargo missing or offline build failed) — benchmark skipped.";
    if (JSON_OUT) console.log(JSON.stringify({ ok: false, skipped: true, reason: msg }, null, 2));
    else console.log(`[bench:rust] ${msg}`);
    return;
  }

  const sampleRate = 48000;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-bench-"));
  const wavPath = path.join(tmpDir, `bench-${SECONDS}s.wav`);
  try {
    const tGen0 = performance.now();
    const { left, right } = makeTestStereo(sampleRate, SECONDS);
    const wav = encodePcm16Wav(left, right, sampleRate);
    fs.writeFileSync(wavPath, wav);
    const genMs = performance.now() - tGen0;

    // JS: decode timing is reported separately; analysis parity runs on the
    // same quantised samples the Rust sidecar decodes from the WAV.
    const tDec0 = performance.now();
    const decoded = decodePcm16StereoWav(wav);
    const jsDecodeMs = performance.now() - tDec0;

    const jsAnalyze = timeJs(() => analyzeJs(decoded.left, decoded.right, decoded.sampleRate));
    const jsPeaks = timeJs(() => peaksJs(decoded.left, decoded.right, BUCKETS));
    const rustAnalyze = timeRust(binary, ["analyze", wavPath, "--json"]);
    const rustPeaks = timeRust(binary, ["peaks", wavPath, "--buckets", String(BUCKETS), "--json"]);

    const r = rustAnalyze.result;
    const j = jsAnalyze.result;

    const parity = [
      { metric: "peakDbfs", js: j.peakDbfs, rust: r.peakDbfs, diff: +(r.peakDbfs - j.peakDbfs).toFixed(2) },
      { metric: "rmsDbfs", js: j.rmsDbfs, rust: r.rmsDbfs, diff: +(r.rmsDbfs - j.rmsDbfs).toFixed(2) },
      { metric: "crestFactorDb", js: j.crestFactorDb, rust: r.crestFactorDb, diff: +(r.crestFactorDb - j.crestFactorDb).toFixed(2) },
      { metric: "stereoWidthPct", js: j.stereoWidthPct, rust: r.stereoWidthPct, diff: +(r.stereoWidthPct - j.stereoWidthPct).toFixed(1) },
      { metric: "spectralCentroidHz", js: j.spectralCentroidHz, rust: r.spectralCentroidHz, diff: r.spectralCentroidHz - j.spectralCentroidHz },
      ...BAND_DEFS.map((b) => ({
        metric: `${b.name}%`,
        js: j.spectralBandsPct[b.name],
        rust: r.spectralBandsPct[b.name],
        diff: +(r.spectralBandsPct[b.name] - j.spectralBandsPct[b.name]).toFixed(1),
      })),
      { metric: "estimatedPitch", js: j.estimatedPitch, rust: r.estimatedPitch, diff: j.estimatedPitch === r.estimatedPitch ? 0 : "mismatch" },
      { metric: "integratedLufs", js: "n/a (JS analyzer has no LUFS)", rust: r.integratedLufs, diff: null },
      { metric: "truePeakDb", js: "n/a (JS analyzer has no true peak)", rust: r.truePeakDb, diff: null },
    ];

    const speedupAnalyze = jsAnalyze.medianMs / rustAnalyze.medianMs;
    const speedupPeaks = jsPeaks.medianMs / rustPeaks.medianMs;

    const report = {
      ok: true,
      binary,
      fixture: {
        seconds: SECONDS,
        sampleRate,
        channels: 2,
        bytes: wav.length,
        generationMs: +genMs.toFixed(2),
        jsDecodeMs: +jsDecodeMs.toFixed(2),
      },
      runs: RUNS,
      buckets: BUCKETS,
      timingsMs: {
        rustAnalyze: { median: +rustAnalyze.medianMs.toFixed(2), min: +rustAnalyze.minMs.toFixed(2) },
        jsAnalyze: { median: +jsAnalyze.medianMs.toFixed(2), min: +jsAnalyze.minMs.toFixed(2) },
        rustPeaks: { median: +rustPeaks.medianMs.toFixed(2), min: +rustPeaks.minMs.toFixed(2) },
        jsPeaks: { median: +jsPeaks.medianMs.toFixed(2), min: +jsPeaks.minMs.toFixed(2) },
      },
      speedup: {
        analyze: +speedupAnalyze.toFixed(2),
        peaks: +speedupPeaks.toFixed(2),
      },
      rustAnalyzeElapsedMsReported: r.elapsedMs ?? null,
      parity,
      rustPeaksSummary: {
        bucketCount: rustPeaks.result.bucketCount,
        maxBucket: Math.max(...rustPeaks.result.buckets),
        jsMaxBucket: Math.max(...jsPeaks.result),
      },
    };

    if (JSON_OUT) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    console.log(`[bench:rust] Fixture: ${SECONDS}s stereo ${sampleRate} Hz 16-bit WAV (${(wav.length / 1048576).toFixed(2)} MiB), ${RUNS} timed runs`);
    console.log(`[bench:rust] Binary:  ${binary}`);
    console.log("");
    console.log("Operation                     JS median      Rust median    Rust speedup");
    console.log("----------------------------  -------------  -------------  ------------");
    const row = (label, jsMs, rustMs, speedup) =>
      console.log(
        `${label.padEnd(28)}  ${(jsMs.toFixed(2) + " ms").padStart(11)}  ${(rustMs.toFixed(2) + " ms").padStart(11)}  ${(speedup.toFixed(2) + "x").padStart(11)}`
      );
    row(`analyze (${Object.keys(j).length + 2} metrics)`, jsAnalyze.medianMs, rustAnalyze.medianMs, speedupAnalyze);
    row(`peaks (${BUCKETS} buckets)`, jsPeaks.medianMs, rustPeaks.medianMs, speedupPeaks);
    console.log("");
    console.log("Notes:");
    console.log(`  - Rust analyze/peaks timings include process spawn, WAV decode and JSON output (wall clock).`);
    console.log(`  - JS timings are analysis-only on already-decoded Float32Arrays (like Web Audio AudioBuffer);`);
    console.log(`    JS PCM16 decode of the fixture took ${jsDecodeMs.toFixed(2)} ms (Chromium's decodeAudioData is native).`);
    console.log(`  - Rust analyze additionally computes 4x true peak (${r.truePeakMethod}) and BS.1770 LUFS,`);
    console.log(`    which the JS analyzer does not provide. Rust peaks returns ${BUCKETS} buckets vs JS ${BUCKETS}.`);
    console.log("");
    console.log("Metric parity (Rust vs JS reference analyzer):");
    console.log("Metric                      JS reference                 Rust             Diff");
    console.log("--------------------------  ---------------------------  ---------------  --------");
    for (const p of parity) {
      console.log(
        `${p.metric.padEnd(26)}  ${String(p.js).padEnd(27)}  ${String(p.rust).padEnd(15)}  ${p.diff === null ? "" : p.diff > 0 && typeof p.diff === "number" ? `+${p.diff}` : p.diff}`
      );
    }
    console.log("");
    console.log(
      `[bench:rust] Peak bucket check: rust max ${report.rustPeaksSummary.maxBucket}, js max ${report.rustPeaksSummary.jsMaxBucket}`
    );
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

try {
  main();
} catch (err) {
  console.error(`[bench:rust] ${err?.stack || err}`);
  process.exit(1);
}
