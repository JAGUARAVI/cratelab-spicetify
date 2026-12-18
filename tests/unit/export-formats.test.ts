import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeWav, type AudioData } from "../../src/analysis/audio";
import { encodeWav, parseWavHeader } from "../../src/audio/export/wav";
import { encodeFlac } from "../../src/audio/export/flac";
import { quantizePcm } from "../../src/audio/export/dither";
import { limitTruePeak, measureTruePeak } from "../../src/audio/export/truepeak";
import { measureLoudness, normalizeToLufs, normalizeToPeak } from "../../src/audio/export/loudness";
import { exportAudio, exportBatch } from "../../src/audio/export/exportAudio";
import { probeCapabilities, MP3_BLOCKER } from "../../src/audio/export/codecs";
import { muxAdts, muxOggOpus } from "../../src/audio/export/containers";
import { EXPORT_PRESETS, batchFilenames, findExportPreset, formatFilename, sanitizeFilename } from "../../src/audio/export/presets";

function hasBinary(name: string): boolean {
  const result = spawnSync(name, ["--version"], { stdio: "ignore" });
  return result.status === 0 || Boolean(result.stdout && String(result.stdout).length > 0);
}

function tone(freq: number, seconds: number, sr = 44100, amplitude = 0.5): AudioData {
  const n = Math.floor(seconds * sr);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    left[i] = Math.sin((2 * Math.PI * freq * i) / sr) * amplitude;
    right[i] = Math.sin((2 * Math.PI * freq * 0.5 * i) / sr) * amplitude * 0.8;
  }
  return { sampleRate: sr, channels: [left, right] };
}

function quantizeReference(audio: AudioData, bitDepth: 16 | 24): Int32Array[] {
  const scale = Math.pow(2, bitDepth - 1);
  const max = scale - 1;
  const min = -scale;
  return audio.channels.map((channel) => {
    const out = new Int32Array(channel.length);
    for (let i = 0; i < channel.length; i++) {
      const v = Math.max(-1, Math.min(1, channel[i]));
      out[i] = Math.max(min, Math.min(max, Math.round(v * scale)));
    }
    return out;
  });
}

test("WAV 16-bit: header, metadata chunk, loop chunk and bit-exact PCM round trip", () => {
  const audio = tone(440, 0.25);
  const result = encodeWav(audio.channels, audio.sampleRate, {
    bitDepth: 16,
    dither: { mode: "none" },
    metadata: { title: "Test Tone", artist: "CrateLab", album: "Fixture", comment: "unit test", date: "2026-01-01", genre: "Test", trackNumber: "1", copyright: "© CrateLab" },
    loop: { start: 100, end: 5000 },
  });
  assert.equal(result.format, "pcm");
  assert.equal(result.bitDepth, 16);
  assert.equal(result.bytesPerSample, 2);
  const header = parseWavHeader(result.bytes);
  assert.equal(header.formatTag, 1);
  assert.equal(header.channels, 2);
  assert.equal(header.sampleRate, 44100);
  assert.equal(header.bitDepth, 16);
  assert.equal(header.frames, audio.channels[0].length);
  assert.equal(header.metadata.INAM, "Test Tone");
  assert.equal(header.metadata.IART, "CrateLab");
  assert.equal(header.metadata.IPRD, "Fixture");
  assert.equal(header.metadata.ICMT, "unit test");
  assert.equal(header.metadata.ICRD, "2026-01-01");
  assert.equal(header.metadata.ISFT, "CrateLab");
  assert.deepEqual(header.loop, { start: 100, end: 5000 });

  const decoded = decodeWav(result.bytes);
  assert.deepEqual(decoded.metadata.INAM, "Test Tone");
  assert.equal(decoded.loopStart, 100);
  assert.equal(decoded.loopEnd, 5000);
  const reference = quantizeReference(audio, 16);
  const scale = 32768;
  for (let ch = 0; ch < 2; ch++) {
    for (let i = 0; i < audio.channels[ch].length; i++) {
      assert.equal(Math.round(decoded.channels[ch][i] * scale), reference[ch][i], `sample ${ch}:${i}`);
    }
  }
});

test("WAV 24-bit and 32-bit float: exact parity with the reference quantiser", () => {
  const audio = tone(330, 0.2);
  const wav24 = encodeWav(audio.channels, audio.sampleRate, { bitDepth: 24, dither: { mode: "none" } });
  const header24 = parseWavHeader(wav24.bytes);
  assert.equal(header24.bitDepth, 24);
  assert.equal(header24.formatTag, 1);
  const decoded24 = decodeWav(wav24.bytes);
  const reference = quantizeReference(audio, 24);
  const scale = 8388608;
  let maxErr = 0;
  for (let ch = 0; ch < 2; ch++) {
    for (let i = 0; i < audio.channels[ch].length; i++) {
      const diff = Math.abs(Math.round(decoded24.channels[ch][i] * scale) - reference[ch][i]);
      // decodeWav divides by 8388608 and 24-bit PCM is stored in 3 bytes; this
      // must be an exact integer round trip.
      if (diff > maxErr) maxErr = diff;
    }
  }
  assert.equal(maxErr, 0);

  const wav32 = encodeWav(audio.channels, audio.sampleRate, { bitDepth: 32, float: true });
  const header32 = parseWavHeader(wav32.bytes);
  assert.equal(header32.formatTag, 3, "IEEE float format tag");
  assert.equal(header32.bitDepth, 32);
  const decoded32 = decodeWav(wav32.bytes);
  for (let ch = 0; ch < 2; ch++) {
    for (let i = 0; i < audio.channels[ch].length; i += 97) {
      assert.equal(decoded32.channels[ch][i], audio.channels[ch][i], "32-bit float must be lossless");
    }
  }
});

test("dither: TPDF removes quantisation correlation and stays within 2 LSB; noise shaping pushes error to HF", () => {
  // A constant 0.5-LSB signal would quantise to a flat DC without dither.
  const sr = 44100;
  const length = 4096;
  const quiet = new Float32Array(length);
  const level = 0.5 / 32768; // exactly half an LSB at 16-bit
  for (let i = 0; i < length; i++) quiet[i] = level;

  const undithered = quantizePcm([quiet], 16, { mode: "none" });
  const tpdf = quantizePcm([quiet], 16, { mode: "tpdf", seed: 1234 });
  const shaped = quantizePcm([quiet], 16, { mode: "shaped", seed: 1234 });
  assert.equal(undithered.pcm[0].every((v) => v === 1), true, "without dither a half-LSB signal is constant");
  let zeros = 0;
  let ones = 0;
  let nonBinary = 0;
  for (const v of tpdf.pcm[0]) {
    if (v === 0) zeros++;
    else if (v === 1) ones++;
    if (v < 0 || v > 1) nonBinary++;
  }
  assert.equal(nonBinary, 0, "TPDF error stays within ±1 LSB");
  assert.ok(zeros > length * 0.2 && ones > length * 0.2, `TPDF should produce a mix of 0s and 1s (${zeros}/${ones})`);
  // Deterministic for a given seed.
  const tpdfAgain = quantizePcm([quiet], 16, { mode: "tpdf", seed: 1234 });
  assert.deepEqual(Array.from(tpdf.pcm[0].slice(0, 64)), Array.from(tpdfAgain.pcm[0].slice(0, 64)));
  // The shaped quantiser also stays bounded and differs from TPDF.
  assert.notDeepEqual(Array.from(shaped.pcm[0].slice(0, 32)), Array.from(tpdf.pcm[0].slice(0, 32)));

  // Error spectrum: shaped dither must have less low-frequency error energy
  // than flat TPDF for a low-frequency tone.
  // Measure the dither error spectrum on a silent input: the shaped noise
  // should have less low-frequency energy than flat TPDF.
  const signal = new Float32Array(16384);
  const err = (mode: "tpdf" | "shaped") => {
    const q = quantizePcm([signal], 16, { mode, seed: 99 });
    return Array.from(q.pcm[0], (v, i) => v / 32768 - signal[i]);
  };
  const lowBandEnergy = (error: number[]) => {
    // 8-point block averaging approximates a low-pass filter.
    let sum = 0;
    for (let i = 0; i + 8 <= error.length; i += 8) {
      let mean = 0;
      for (let k = 0; k < 8; k++) mean += error[i + k];
      mean /= 8;
      sum += mean * mean;
    }
    return sum;
  };
  const tpdfLow = lowBandEnergy(err("tpdf"));
  const shapedLow = lowBandEnergy(err("shaped"));
  assert.ok(shapedLow < tpdfLow * 0.7, `shaped low-band error ${shapedLow} should be below TPDF ${tpdfLow}`);
});

const FLAC_AVAILABLE = hasBinary("flac");
const METAFLAC_AVAILABLE = hasBinary("metaflac");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-flac-test-"));

test("FLAC 16/24-bit: reference decoder round trip, MD5 and VORBIS_COMMENT metadata", { skip: !FLAC_AVAILABLE && "flac CLI not installed" }, () => {
  const audio = tone(440, 0.5);
  for (const bitDepth of [16, 24] as const) {
    const result = encodeFlac(audio.channels, audio.sampleRate, {
      bitDepth,
      metadata: { title: "FLAC Fixture", artist: "CrateLab", album: "Tests", comment: "round trip", date: "2026", genre: "Test" },
    });
    assert.ok(result.bytes.length < result.pcmBytes, "FLAC should compress tonal material");
    const file = path.join(tmpDir, `fixture-${bitDepth}.flac`);
    fs.writeFileSync(file, result.bytes);

    const check = spawnSync("flac", ["-t", file], { encoding: "utf8" });
    assert.equal(check.status, 0, `flac -t failed: ${check.stderr}`);

    const decode = spawnSync("flac", ["-d", "-f", "--stdout", file], { maxBuffer: 64 * 1024 * 1024 });
    assert.equal(decode.status, 0, `flac -d failed: ${decode.stderr}`);
    const decoded = decodeWav(new Uint8Array(decode.stdout.buffer, decode.stdout.byteOffset, decode.stdout.length));
    assert.equal(decoded.sampleRate, audio.sampleRate);
    assert.equal(decoded.format, "pcm");
    assert.equal(decoded.channels.length, 2);
    const scale = Math.pow(2, bitDepth - 1);
    const reference = quantizeReference(audio, bitDepth);
    let maxError = 0;
    for (let ch = 0; ch < 2; ch++) {
      assert.equal(decoded.channels[ch].length, audio.channels[ch].length, "frame count parity");
      for (let i = 0; i < audio.channels[ch].length; i++) {
        const decodedInt = Math.round(decoded.channels[ch][i] * scale);
        const diff = Math.abs(decodedInt - reference[ch][i]);
        if (diff > maxError) maxError = diff;
      }
    }
    assert.equal(maxError, 0, `${bitDepth}-bit FLAC decode must be bit-exact`);

    if (METAFLAC_AVAILABLE) {
      const tags = spawnSync("metaflac", ["--show-tag=TITLE", "--show-tag=ARTIST", "--show-tag=ALBUM", file], { encoding: "utf8" });
      assert.equal(tags.status, 0, `metaflac failed: ${tags.stderr}`);
      assert.match(tags.stdout, /TITLE=FLAC Fixture/);
      assert.match(tags.stdout, /ARTIST=CrateLab/);
      assert.match(tags.stdout, /ALBUM=Tests/);
    }
  }
});

test("FLAC: structure is valid even without the reference tools (STREAMINFO + MD5 layout)", () => {
  const audio = tone(220, 0.1);
  const result = encodeFlac(audio.channels, audio.sampleRate, { bitDepth: 16, paddingBytes: 64 });
  const bytes = result.bytes;
  assert.equal(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]), "fLaC");
  // STREAMINFO block header: type 0, length 34.
  assert.equal(bytes[4] & 0x7f, 0);
  assert.equal((bytes[5] << 16) | (bytes[6] << 8) | bytes[7], 34);
  const minBlock = (bytes[8] << 8) | bytes[9];
  const maxBlock = (bytes[10] << 8) | bytes[11];
  assert.equal(minBlock, 4096);
  assert.equal(maxBlock, 4096);
  // Sample rate (20 bits) + channels-1 (3) + bits-1 (5) + total samples (36).
  const sampleRate = (bytes[18] << 12) | (bytes[19] << 4) | (bytes[20] >> 4);
  const channels = ((bytes[20] >> 1) & 0x07) + 1;
  const bits = (((bytes[20] & 0x01) << 4) | (bytes[21] >> 4)) + 1;
  assert.equal(sampleRate, audio.sampleRate);
  assert.equal(channels, 2);
  assert.equal(bits, 16);
  const total = ((bytes[21] & 0x0f) * 2 ** 32) + (bytes[22] * 2 ** 24) + (bytes[23] << 16) + (bytes[24] << 8) + bytes[25];
  assert.equal(total, audio.channels[0].length);
  // MD5 stored in the last 16 bytes of STREAMINFO matches the encoder result.
  assert.deepEqual(Array.from(bytes.subarray(26, 42)), Array.from(result.md5));
  // Find the last metadata block header.
  let offset = 4;
  let lastHeader = -1;
  while (offset + 4 <= bytes.length) {
    const header = bytes[offset];
    const size = (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3];
    lastHeader = header;
    offset += 4 + size;
    if ((header & 0x80) !== 0) break;
  }
  assert.equal(lastHeader & 0x7f, 1, "padding block is last");
  assert.equal(lastHeader & 0x80, 0x80, "last-metadata flag set");
  // First frame starts with the 14-bit sync code 0x3FFE.
  assert.equal((bytes[offset] << 6) | (bytes[offset + 1] >> 2), 0x3ffe);
});

test("true peak: inter-sample overshoot detection and look-ahead limiter ceiling", () => {
  // fs/4 sine at 45° phase: every sample is ±0.707, but the true peak is 1.0.
  const sr = 44100;
  const length = sr;
  const overs = new Float32Array(length);
  const amplitude = 0.8;
  for (let i = 0; i < length; i++) {
    overs[i] = Math.sin((2 * Math.PI * (sr / 4) * i) / sr + Math.PI / 4) * amplitude;
  }
  let samplePeak = 0;
  for (const v of overs) samplePeak = Math.max(samplePeak, Math.abs(v));
  assert.ok(Math.abs(samplePeak - amplitude * Math.SQRT1_2) < 0.01, "sample peak is 0.707 x amplitude");
  const measured = measureTruePeak([overs]);
  const expectedTrueDb = 20 * Math.log10(amplitude);
  assert.ok(
    Math.abs(measured.truePeakDb - expectedTrueDb) < 0.15,
    `true peak ${measured.truePeakDb.toFixed(2)} dB should match ${expectedTrueDb.toFixed(2)} dB (sample peak was ${measured.samplePeakDb.toFixed(2)} dB)`
  );
  assert.ok(measured.truePeakDb > measured.samplePeakDb + 2, "true peak must exceed sample peak by ~3 dB");

  const limited = limitTruePeak([Float32Array.from(overs)], sr, -3);
  assert.ok(limited.maxGainReductionDb > 0, "limiter must reduce gain");
  assert.ok(
    limited.after.truePeakDb <= -2.95,
    `limited true peak ${limited.after.truePeakDb.toFixed(2)} dBTP must respect the -3 dBTP ceiling`
  );
  assert.equal(limited.after.oversAbove, 0, "no overs left above full scale");

  // A signal already below the ceiling is returned untouched.
  const quiet = measureTruePeak(limitTruePeak([new Float32Array(1024).fill(0.1)], sr, -1).channels);
  assert.ok(quiet.truePeakDb <= -1);
});

test("loudness: BS.1770 integration, LUFS normalisation and peak normalisation", () => {
  const sr = 48000;
  const length = sr * 2;
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  // Two-channel 1 kHz sine at -20 dBFS (amplitude 0.1) -> about -20 LUFS.
  for (let i = 0; i < length; i++) {
    const v = Math.sin((2 * Math.PI * 1000 * i) / sr) * 0.1;
    left[i] = v;
    right[i] = v;
  }
  const measured = measureLoudness([left, right], sr);
  assert.ok(Math.abs(measured.integratedLufs + 20) < 0.6, `expected ~-20 LUFS, got ${measured.integratedLufs.toFixed(2)}`);
  assert.ok(measured.loudnessRangeLu < 0.1, "steady tone has no loudness range");

  const normalized = normalizeToLufs([left, right], sr, -14);
  assert.ok(Math.abs(normalized.measured.integratedLufs + 20) < 0.6);
  assert.ok(Math.abs(normalized.appliedGainDb - 6) < 0.6, `gain ${normalized.appliedGainDb.toFixed(2)} dB`);
  const after = measureLoudness(normalized.channels, sr);
  assert.ok(Math.abs(after.integratedLufs + 14) < 0.15, `normalised ${after.integratedLufs.toFixed(2)} LUFS`);

  const peakNorm = normalizeToPeak([left, right], -1);
  assert.ok(Math.abs(peakNorm.peakDb + 20) < 0.01);
  assert.ok(Math.abs(peakNorm.appliedGainDb - 19) < 0.01);
  let peak = 0;
  for (const channel of peakNorm.channels) for (const v of channel) peak = Math.max(peak, Math.abs(v));
  assert.ok(Math.abs(20 * Math.log10(peak) + 1) < 0.01);
});

test("exportAudio: FLAC/WAV delivery with normalisation, true-peak limiter, metadata and report", async () => {
  const audio = tone(330, 0.5, 44100, 0.9);
  const flac = await exportAudio(audio.channels, audio.sampleRate, {
    format: "flac16",
    normalize: "lufs",
    targetLufs: -16,
    truePeakDb: -1,
    dither: "shaped",
    metadata: { title: "Export Fixture", artist: "CrateLab" },
    filenameTemplate: "{project}_{bpm}bpm_{format}",
    naming: { project: "CrateLab Test", bpm: 100 },
  });
  assert.match(flac.filename, /^CrateLab Test_100bpm_flac16\.flac$/);
  assert.equal(flac.mimeType, "audio/flac");
  assert.equal(flac.report.format, "flac16");
  assert.equal(flac.report.encoder, "native");
  assert.ok(flac.report.truePeakDb <= -0.95, `true peak ${flac.report.truePeakDb}`);
  assert.ok(Math.abs(flac.report.integratedLufs + 16) < 0.6, `loudness ${flac.report.integratedLufs}`);
  assert.ok(flac.report.notes.length > 0);
  assert.equal(flac.bytes[0], 0x66); // "fLaC"

  const wav = await exportAudio(audio.channels, audio.sampleRate, {
    format: "wav16",
    dither: "tpdf",
    metadata: { title: "WAV Fixture" },
    naming: { project: "Test", bpm: 120 },
  });
  assert.match(wav.filename, /\.wav$/);
  const header = parseWavHeader(wav.bytes);
  assert.equal(header.metadata.INAM, "WAV Fixture");
  assert.equal(wav.report.dither, "tpdf");
  assert.equal(wav.report.clipped, false);

  // MP3 fails closed with a clear, non-misleading error (never a renamed WAV).
  await assert.rejects(
    () => exportAudio(audio.channels, audio.sampleRate, { format: "mp3" }),
    /MP3 export is not available/
  );

  // Batch naming: unique sequential names, metadata title per item.
  const batch = await exportBatch(
    [
      { name: "Kick", channels: audio.channels, sampleRate: audio.sampleRate, metadata: { title: "Kick" } },
      { name: "Snare", channels: audio.channels, sampleRate: audio.sampleRate, metadata: { title: "Snare" } },
      { name: "Snare", channels: audio.channels, sampleRate: audio.sampleRate, metadata: { title: "Snare" } },
    ],
    {
      format: "wav24",
      dither: "tpdf",
      truePeakDb: -1,
      filenameTemplate: "{project}_{index}_{name}",
      naming: { project: "Pack", bpm: 100 },
    }
  );
  assert.equal(batch.results.length, 3);
  assert.equal(batch.errors.length, 0);
  assert.deepEqual(
    batch.results.map((r) => r.filename),
    ["Pack_1_Kick.wav", "Pack_2_Snare.wav", "Pack_3_Snare.wav"]
  );
  assert.ok(batch.totalBytes > 0);
});

test("presets and naming: presets are complete recipes, templates sanitise every token", () => {
  assert.ok(EXPORT_PRESETS.length >= 6);
  for (const preset of EXPORT_PRESETS) {
    assert.ok(preset.name && preset.description && preset.filenameTemplate);
    assert.ok(["off", "peak", "lufs"].includes(preset.normalize));
    assert.ok(["none", "tpdf", "shaped"].includes(preset.dither));
    assert.ok(preset.truePeakDb <= 0);
    assert.ok(findExportPreset(preset.id) === preset);
  }
  const streaming = findExportPreset("streaming")!;
  assert.equal(streaming.format, "flac16");
  assert.equal(streaming.targetLufs, -14);

  assert.equal(
    formatFilename("{project}_{bpm}bpm_{date}", { project: "My: Song?", bpm: 92, date: "2026-12-18" }),
    "My- Song-_92bpm_2026-12-18"
  );
  assert.equal(formatFilename("{project}_{missing_token}", { project: "X" }), "X_");
  assert.equal(sanitizeFilename("CON"), "CON_");
  assert.equal(sanitizeFilename("  ..//a\\b:c*?\"<>|  "), "a-b-c");
  assert.equal(sanitizeFilename(""), "CrateLab_Export");

  const names = batchFilenames({
    template: "{project}_{bpm}bpm_{index}of{total}_{name}.wav",
    context: { project: "Demo", bpm: 120, name: "stem" },
    extension: ".wav",
    count: 3,
  });
  assert.deepEqual(names, ["Demo_120bpm_1of3_stem.wav", "Demo_120bpm_2of3_stem.wav", "Demo_120bpm_3of3_stem.wav"]);

  const deduped = batchFilenames({
    template: "{project}",
    context: { project: "Same" },
    extension: ".flac",
    count: 3,
  });
  assert.deepEqual(deduped, ["Same.flac", "Same_2.flac", "Same_3.flac"]);
});

test("codec capabilities: native formats are available; unavailable codecs carry the exact blocker", async () => {
  const report = await probeCapabilities(48000);
  const byFormat = new Map(report.capabilities.map((cap) => [cap.format, cap]));
  for (const format of ["wav16", "wav24", "wav32f", "flac16", "flac24"] as const) {
    const cap = byFormat.get(format)!;
    assert.equal(cap.available, true, `${format} native`);
    assert.equal(cap.kind, "native");
    assert.equal(cap.realtime, false);
  }
  const mp3 = byFormat.get("mp3")!;
  assert.equal(mp3.available, false);
  assert.equal(mp3.kind, "unavailable");
  assert.match(mp3.reason || "", /LGPL/);
  assert.equal(report.mp3Blocker, MP3_BLOCKER);
  // Node has no WebCodecs/MediaRecorder: compressed formats must fail closed
  // with a real reason instead of pretending to encode.
  for (const format of ["ogg", "aac"] as const) {
    const cap = byFormat.get(format)!;
    assert.equal(cap.available, false);
    assert.ok((cap.reason || "").length > 10);
  }
  await assert.rejects(
    () => exportAudio(tone(440, 0.1).channels, 44100, { format: "ogg" }),
    /unavailable|not available/i
  );
});

test("Ogg Opus muxer: valid pages with CRC, OpusHead/OpusTags and EOS flag", () => {
  // Synthesise 5 packets of 20 ms (960 samples at 48 kHz).
  const packets = Array.from({ length: 5 }, (_, i) => ({
    data: new Uint8Array(40).fill(i + 1),
    durationSamples: 960,
  }));
  const bytes = muxOggOpus(packets, {
    sampleRate: 48000,
    channels: 2,
    inputSampleRate: 44100,
    bitrate: 192000,
    title: "Ogg Test",
    artist: "CrateLab",
  });

  // Page 0: BOS, OpusHead
  assert.equal(String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]), "OggS");
  assert.equal(bytes[5] & 0x02, 0x02, "BOS flag on first page");
  const segments0 = bytes[26];
  let offset = 27 + segments0;
  assert.equal(String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3], bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]), "OpusHead");
  assert.equal(bytes[offset + 8], 1, "OpusHead version");
  assert.equal(bytes[offset + 9], 2, "channel count");
  const inputRate = bytes[offset + 12] | (bytes[offset + 13] << 8) | (bytes[offset + 14] << 16) | (bytes[offset + 15] << 24);
  assert.equal(inputRate, 44100);

  // Walk all pages, validate CRC and find EOS.
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = i << 24;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x80000000 ? ((crc << 1) ^ 0x04c11db7) >>> 0 : (crc << 1) >>> 0;
    crcTable[i] = crc >>> 0;
  }
  const computeCrc = (page: Uint8Array) => {
    let crc = 0;
    for (let i = 0; i < page.length; i++) crc = ((crc << 8) ^ crcTable[((crc >>> 24) ^ page[i]) & 0xff]) >>> 0;
    return crc >>> 0;
  };
  let cursor = 0;
  let pages = 0;
  let lastHeaderType = 0;
  let tagsSeen = false;
  while (cursor < bytes.length) {
    assert.equal(String.fromCharCode(bytes[cursor], bytes[cursor + 1], bytes[cursor + 2], bytes[cursor + 3]), "OggS");
    const headerType = bytes[cursor + 5];
    const segCount = bytes[cursor + 26];
    let payload = 0;
    for (let i = 0; i < segCount; i++) payload += bytes[cursor + 27 + i];
    const pageLength = 27 + segCount + payload;
    const page = bytes.subarray(cursor, cursor + pageLength);
    const storedCrc = (page[22] | (page[23] << 8) | (page[24] << 16) | (page[25] << 24)) >>> 0;
    const copy = Uint8Array.from(page);
    copy[22] = copy[23] = copy[24] = copy[25] = 0;
    assert.equal(computeCrc(copy), storedCrc, `page ${pages} CRC`);
    if (pages === 1) {
      const payloadStart = 27 + segCount;
      tagsSeen = String.fromCharCode(...bytes.subarray(cursor + payloadStart, cursor + payloadStart + 8)) === "OpusTags";
    }
    lastHeaderType = headerType;
    cursor += pageLength;
    pages++;
  }
  assert.equal(cursor, bytes.length, "pages tile the file exactly");
  assert.ok(pages >= 3, `expected head + tags + audio pages, got ${pages}`);
  assert.equal(tagsSeen, true, "second page carries OpusTags");
  assert.equal(lastHeaderType & 0x04, 0x04, "EOS flag on the last page");
});

test("ADTS muxer: frame sync, length fields and sample-rate index are consistent", () => {
  const packets = [new Uint8Array(100).fill(1), new Uint8Array(150).fill(2), new Uint8Array(215).fill(3)];
  const bytes = muxAdts(packets, { sampleRate: 44100, channels: 2 });
  let cursor = 0;
  let frames = 0;
  while (cursor < bytes.length) {
    assert.equal(bytes[cursor], 0xff);
    assert.equal(bytes[cursor + 1] & 0xf0, 0xf0, "ADTS syncword");
    assert.equal((bytes[cursor + 1] & 0x01), 1, "MPEG-4 without CRC");
    const profile = (bytes[cursor + 2] >> 6) & 0x03;
    const sfIndex = (bytes[cursor + 2] >> 2) & 0x0f;
    const channelConfig = ((bytes[cursor + 2] & 0x01) << 2) | ((bytes[cursor + 3] >> 6) & 0x03);
    const frameLength =
      ((bytes[cursor + 3] & 0x03) << 11) | (bytes[cursor + 4] << 3) | ((bytes[cursor + 5] >> 5) & 0x07);
    assert.equal(profile, 1, "AAC-LC");
    assert.equal(sfIndex, 4, "44100 Hz index");
    assert.equal(channelConfig, 2);
    assert.equal(frameLength, packets[frames].length + 7, "ADTS frame length covers header + payload");
    cursor += frameLength;
    frames++;
  }
  assert.equal(frames, 3);
  assert.equal(cursor, bytes.length);
});
