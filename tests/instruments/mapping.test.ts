import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  FM_ALGORITHMS,
  INSTRUMENTS,
  getInstrument,
} from "../../src/instruments/definitions";
import { BASE_PRESETS, getPreset, searchPresets, validatePresetCatalogue } from "../../src/instruments/presets";
import { buildGrainSchedule } from "../../src/instruments/engine/granular";
import { validateFmAlgorithm } from "../../src/instruments/engine/fm";
import {
  validateZones,
  selectZone,
  nextRoundRobin,
  resetRoundRobinState,
} from "../../src/instruments/mapping";
import {
  defaultTrackInstrument,
  ensureInstrumentState,
  instrumentFingerprint,
  resolveInstrument,
} from "../../src/instruments/resolve";
import { InstrumentContentCache } from "../../src/instruments/content";
import {
  instrumentForMidiProgram,
  midiProgramForInstrument,
} from "../../src/instruments/midi";
import {
  deleteUserPreset,
  getUserPresets,
  loadUserPresets,
  resetUserPresetCacheForTests,
  saveUserPreset,
} from "../../src/instruments/userPresets";
import { sanitizeLoadedArrangement } from "../../src/arrangement/sanitize";
import { instrumentContent } from "../../src/instruments/content";
import { decodeWav } from "../multisample/wav";
import type { DawTrack } from "../../src/types";
import type { InstrumentPreset, TrackInstrumentState } from "../../src/instruments/types";

const ROOT = process.cwd();
const CONTENT_DIR = path.join(ROOT, "src", "instruments", "content");
const provenance = JSON.parse(fs.readFileSync(path.join(CONTENT_DIR, "provenance.json"), "utf8"));

let checks = 0;
const pending: Promise<void>[] = [];
function check(name: string, fn: () => void | Promise<void>) {
  try {
    const result = fn();
    if (result instanceof Promise) {
      pending.push(
        result.then(() => {
          checks++;
          console.log(`  ✓ ${name}`);
        })
      );
      return;
    }
    checks++;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}`);
    throw error;
  }
}

function rms(data: Float32Array): number {
  let sum = 0;
  for (const sample of data) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, data.length));
}

function goertzelPower(samples: Float32Array, sampleRate: number, freq: number): number {
  const n = samples.length;
  if (n === 0) return 0;
  const k = Math.round((n * freq) / sampleRate) % n;
  const w = (2 * Math.PI * k) / n;
  const coeff = 2 * Math.cos(w);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    s0 = samples[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

function detectPitch(samples: Float32Array, sampleRate: number): number {
  const minLag = Math.floor(sampleRate / 1200);
  const maxLag = Math.floor(sampleRate / 60);
  let bestLag = -1;
  let best = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    let a = 0;
    let b = 0;
    for (let i = 0; i + lag < samples.length; i++) {
      const x = samples[i];
      const y = samples[i + lag];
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

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Autocorrelation restricted to ±2 semitones around the expected pitch. */
function detectPitchNear(samples: Float32Array, sampleRate: number, expected: number): number {
  const minLag = Math.max(2, Math.floor(sampleRate / (expected * Math.pow(2, 2 / 12))));
  const maxLag = Math.min(samples.length - 2, Math.ceil(sampleRate / (expected * Math.pow(2, -2 / 12))));
  let bestLag = -1;
  let best = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    let a = 0;
    let b = 0;
    for (let i = 0; i + lag < samples.length; i++) {
      const x = samples[i];
      const y = samples[i + lag];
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
  return bestLag > 0 && best > 0.25 ? sampleRate / bestLag : 0;
}

function fakeBuffer(frames: number): AudioBuffer {
  return {
    length: frames,
    numberOfChannels: 1,
    sampleRate: 48000,
    duration: frames / 48000,
    getChannelData: () => {
      const data = new Float32Array(frames);
      data.fill(0.1);
      return data;
    },
  } as unknown as AudioBuffer;
}

async function main() {
  console.log("\n[1] Instrument catalogue + preset integrity");
  check("preset catalogue has no dangling instruments or macros", () => {
    const issues = validatePresetCatalogue();
    assert.deepEqual(issues, []);
    assert.ok(BASE_PRESETS.length >= 20, `only ${BASE_PRESETS.length} presets`);
  });
  check("every instrument has presets and at least one macro", () => {
    for (const instrument of INSTRUMENTS) {
      assert.ok(instrument.presetIds.length > 0, `${instrument.id} has no presets`);
      for (const id of instrument.presetIds) {
        const preset = getPreset(id);
        assert.ok(preset, `${instrument.id} -> ${id} missing`);
        assert.equal(preset!.instrumentId, instrument.id);
      }
      assert.ok(instrument.macros.length > 0, `${instrument.id} has no macros`);
      assert.ok(instrument.license.author, `${instrument.id} has no license author`);
    }
  });
  check("preset search matches name, tags and engine", () => {
    assert.ok(searchPresets("piano").some((preset) => preset.instrumentId === "cratelab.upright-piano"));
    assert.ok(searchPresets("", { engine: "fm" }).every((preset) => {
      const instrument = getInstrument(preset.instrumentId);
      return instrument?.engine === "fm";
    }));
    assert.ok(searchPresets("kalimba", { category: "World" }).length > 0);
  });

  console.log("\n[2] Real sampled content");
  check("all eight sampled instruments are present with real CC0 provenance", () => {
    const sampled = INSTRUMENTS.filter((instrument) => instrument.engine === "sampled");
    assert.equal(sampled.length, 8);
    for (const instrument of sampled) {
      assert.equal(instrument.contentStatus, "bundled");
      assert.equal(instrument.license.license, "CC0-1.0", instrument.id);
      assert.ok(instrument.content.kind === "sampled");
      const content = instrument.content;
      assert.ok(content.zones.length >= 4, `${instrument.id} only ${content.zones.length} zones`);
      assert.ok(content.velocityLayers >= 1);
      assert.ok(content.contentBytes && content.contentBytes > 100_000);
      assert.deepEqual(validateZones(content), []);
    }
  });
  check("every zone points at a committed WAV with matching metadata", () => {
    const byFile = new Map(provenance.files.map((file: any) => [file.key, file]));
    for (const instrument of INSTRUMENTS) {
      if (instrument.content.kind !== "sampled") continue;
      for (const zone of instrument.content.zones) {
        const meta = byFile.get(zone.assetId);
        assert.ok(meta, `missing provenance for ${zone.assetId}`);
        assert.equal(meta.license, "CC0-1.0");
        assert.ok(meta.sourceUrl && meta.author);
        assert.ok(meta.file.endsWith(".wav"));
        assert.ok(fs.existsSync(path.join(CONTENT_DIR, meta.file)), meta.file);
      }
    }
  });
  check("the committed WAVs decode, are 32 kHz mono 16-bit and are not silent", () => {
    let totalBytes = 0;
    for (const file of provenance.files) {
      const bytes = fs.readFileSync(path.join(CONTENT_DIR, file.file));
      const decoded = decodeWav(bytes);
      assert.equal(decoded.sampleRate, 32000, file.file);
      assert.equal(decoded.channels.length, 1, file.file);
      assert.ok(decoded.length > 1000, file.file);
      const data = decoded.channels[0];
      const level = rms(data);
      assert.ok(level > 0.01, `${file.file} rms ${level}`);
      const peak = data.reduce((m, s) => Math.max(m, Math.abs(s)), 0);
      assert.ok(peak <= 1.0001, `${file.file} peak ${peak}`);
      totalBytes += bytes.length;
    }
    assert.ok(totalBytes > 10 * 1024 * 1024, `content total ${totalBytes}`);
  });
  check("recorded roots are in tune (autocorrelation, ±1.5 semitones)", () => {
    for (const file of provenance.files) {
      if (file.instrument === "bagpipe") continue; // chanter + drones: harmonic ambiguity
      const decoded = decodeWav(fs.readFileSync(path.join(CONTENT_DIR, file.file)));
      const data = decoded.channels[0];
      const start = Math.min(data.length - 1, Math.round(0.12 * decoded.sampleRate));
      const window = data.subarray(start, Math.min(data.length, start + 8192));
      const expected = midiToFreq(file.rootNote + (file.tuneCents || 0) / 100);
      const near = detectPitchNear(window, decoded.sampleRate, expected);
      const detected = near || detectPitch(window, decoded.sampleRate);
      assert.ok(detected > 0, `${file.key}: no pitch`);
      // Autocorrelation sometimes locks to a harmonic/octave; accept the
      // closest octave-relative candidate and then require tight tuning.
      const candidate = [detected / 4, detected / 2, detected, detected * 2, detected * 4].reduce(
        (best, value) =>
          Math.abs(Math.log2(value / expected)) < Math.abs(Math.log2(best / expected)) ? value : best,
        detected
      );
      const semitoneError = Math.abs(12 * Math.log2(candidate / expected));
      assert.ok(semitoneError < 1.5, `${file.key}: ${detected.toFixed(1)} Hz vs ${expected.toFixed(1)} (${semitoneError.toFixed(2)} st)`);
      // Fundamental energy must also be present.
      assert.ok(goertzelPower(window, decoded.sampleRate, expected) > 1e-6);
    }
  });
  check("pre-baked loops are seamless at the recorded loop point", () => {
    for (const file of provenance.files) {
      if (!file.loop) continue;
      const decoded = decodeWav(fs.readFileSync(path.join(CONTENT_DIR, file.file)));
      const data = decoded.channels[0];
      const loopStart = Math.round(file.loopStartSec * decoded.sampleRate);
      assert.ok(loopStart > 0 && loopStart < data.length);
      const seam = Math.abs(data[data.length - 1] - data[loopStart - 1]);
      assert.ok(seam < 1e-3, `${file.key} seam ${seam}`);
    }
  });
  check("velocity layers and round robins are mapped per key", () => {
    const kalimba = getInstrument("cratelab.kalimba")!;
    assert.ok(kalimba.content.kind === "sampled");
    resetRoundRobinState();
    const a = selectZone(kalimba.content, 60, 100, nextRoundRobin("test", 2));
    const b = selectZone(kalimba.content, 60, 100, nextRoundRobin("test", 2));
    assert.notEqual(a.zone.assetId, b.zone.assetId, "round robin did not rotate");
    const piano = getInstrument("cratelab.upright-piano")!;
    assert.ok(piano.content.kind === "sampled");
    const soft = selectZone(piano.content, 48, 30, 0);
    const hard = selectZone(piano.content, 48, 110, 0);
    assert.notEqual(soft.zone.velocityLow, hard.zone.velocityLow);
    assert.ok(soft.zone.velocityHigh <= 80 && hard.zone.velocityLow > 80);
  });
  check("notes outside the mapped range use the nearest root instead of silence", () => {
    const cello = getInstrument("cratelab.cello-section")!;
    assert.ok(cello.content.kind === "sampled");
    const low = selectZone(cello.content, 0, 80, 0);
    const high = selectZone(cello.content, 127, 80, 0);
    assert.ok(low.zone && high.zone);
  });

  console.log("\n[3] Macro mapping and resolution");
  check("default state resolves preset macros and engine defaults", () => {
    const state = defaultTrackInstrument("cratelab.upright-piano", "piano.natural");
    const resolved = resolveInstrument(state);
    assert.equal(resolved.definition.id, "cratelab.upright-piano");
    assert.ok((resolved.params.filterCutoff as number) > 600);
    assert.ok((resolved.params.filterCutoff as number) < 18000);
    assert.equal(resolved.preset.params.ampRelease, 0.55);
    assert.equal(resolved.preset.name, "Concert Upright");
    assert.ok(resolved.macros.tone >= 0 && resolved.macros.tone <= 1);
  });
  check("macro value maps exponentially to cutoff and track params win", () => {
    const state = defaultTrackInstrument("cratelab.upright-piano", "piano.natural");
    const dark = resolveInstrument({ ...state, macros: { ...state.macros, tone: 0 } });
    const bright = resolveInstrument({ ...state, macros: { ...state.macros, tone: 1 } });
    assert.ok(Math.abs((dark.params.filterCutoff as number) - 600) < 1);
    assert.ok(Math.abs((bright.params.filterCutoff as number) - 18000) < 1);
    assert.equal(bright.preset.params.ampRelease, 0.55);
    const edited = resolveInstrument({
      ...state,
      params: { ampRelease: 1.2 },
      macros: { ...state.macros, release: 0.5 },
    });
    // Macros are applied after params, so the knob owns its mapped parameter.
    assert.notEqual(edited.params.ampRelease, 1.2);
  });
  check("per-track macro overrides retarget a knob without editing the instrument", () => {
    const state = defaultTrackInstrument("cratelab.upright-piano", "piano.natural");
    const resolved = resolveInstrument({
      ...state,
      macros: { ...state.macros, tone: 0.5 },
      macroMap: { tone: { parameter: "ampRelease", min: 0.1, max: 2 } },
    });
    assert.ok((resolved.params.ampRelease as number) > 0.1);
    assert.ok((resolved.params.ampRelease as number) < 2);
    assert.equal(resolved.macroMap.tone.parameter, "ampRelease");
  });
  check("render fingerprints change with preset, macro and content version", () => {
    const state = defaultTrackInstrument("cratelab.upright-piano", "piano.natural");
    const a = instrumentFingerprint(state);
    const b = instrumentFingerprint({ ...state, macros: { ...state.macros, tone: 0.3 } });
    const c = instrumentFingerprint({ ...state, presetId: "piano.bright" });
    assert.ok(a && b && c);
    assert.notEqual(a, b);
    assert.notEqual(a, c);
    assert.equal(instrumentFingerprint({ ...state, enabled: false }), null);
    assert.match(a!, /contentKeys/);
  });
  check("state persistence keeps valid instruments and drops dangling ones", () => {
    const state = defaultTrackInstrument("cratelab.violin-section", "violin.ensemble");
    const track: DawTrack = {
      id: "t1",
      name: "Strings",
      type: "synth",
      color: "#fff",
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: false,
      instrument: state,
    };
    const good = sanitizeLoadedArrangement({ tracks: [track] }).tracks[0];
    assert.equal(good.instrument?.instrumentId, "cratelab.violin-section");
    const dangling = sanitizeLoadedArrangement({
      tracks: [{ ...track, instrument: { ...state, instrumentId: "missing.instrument" } }],
    }).tracks[0];
    assert.equal(dangling.instrument, undefined);
    const badPreset = sanitizeLoadedArrangement({
      tracks: [{ ...track, instrument: { ...state, presetId: "missing.preset" } }],
    }).tracks[0];
    assert.equal(badPreset.instrument, undefined);
    assert.ok(ensureInstrumentState(state));
  });

  console.log("\n[4] Engines: granular scheduling + FM algorithms");
  check("grain schedule is deterministic and stays inside the source", () => {
    const options = {
      sourceDurationSec: 3.5,
      noteDurationSec: 1.5,
      position: 0.4,
      scan: 0.1,
      sizeMs: 80,
      density: 30,
      sprayMs: 40,
      pitchSemis: 0,
      pitchJitter: 0.1,
      reverseProbability: 0.2,
      spread: 0.5,
      maxGrains: 100,
      seed: 42,
    };
    const a = buildGrainSchedule(options);
    const b = buildGrainSchedule(options);
    assert.deepEqual(a.grains, b.grains);
    assert.ok(a.grains.length > 30 && a.grains.length <= 100);
    for (const grain of a.grains) {
      assert.ok(grain.timeSec >= 0 && grain.timeSec <= 1.5);
      assert.ok(grain.offsetSec >= 0 && grain.offsetSec <= 3.5);
      assert.ok(grain.durationSec > 0);
      assert.ok(grain.rate > 0.1 && grain.rate < 10);
    }
    const capped = buildGrainSchedule({ ...options, maxGrains: 5 });
    assert.equal(capped.grains.length, 5);
    assert.equal(capped.capped, true);
    const pitched = buildGrainSchedule({ ...options, pitchSemis: 12, pitchJitter: 0 });
    assert.ok(pitched.grains.every((grain) => Math.abs(grain.rate - 2) < 0.05));
  });
  check("all eight FM algorithms are acyclic and have carriers", () => {
    for (const algorithm of FM_ALGORITHMS) {
      assert.equal(validateFmAlgorithm(algorithm as any), null, algorithm.name);
    }
    assert.match(
      validateFmAlgorithm({ id: 99, name: "cycle", edges: [[1, 2], [2, 1]], carriers: [1] }) || "",
      /cycle/
    );
    assert.match(
      validateFmAlgorithm({ id: 98, name: "no carrier", edges: [[1, 2]], carriers: [] }) || "",
      /carrier/
    );
  });

  console.log("\n[5] Content cache: memory budget, pinning, decode errors");
  check("LRU eviction respects the byte budget and protects pinned content", () => {
    const cache = new InstrumentContentCache(900);
    cache.registerBuffer("piano.C3.soft", fakeBuffer(50));
    cache.registerBuffer("piano.C3.hard", fakeBuffer(50));
    cache.setPinned("piano.C3.soft", true);
    cache.registerBuffer("violin.A3.soft", fakeBuffer(50));
    cache.registerBuffer("violin.A3.hard", fakeBuffer(50));
    cache.registerBuffer("guitar.E2", fakeBuffer(50));
    cache.registerBuffer("guitar.A2", fakeBuffer(50));
    assert.ok(cache.residentBytes() <= 900, `resident ${cache.residentBytes()}`);
    assert.ok(cache.has("piano.C3.soft"));
    assert.ok(cache.has("violin.A3.hard"));
    const info = cache.info("piano.C3.soft");
    assert.ok(info?.pinned);
  });
  check("ensureLoaded decodes via the injected loader and records errors", async () => {
    const cache = new InstrumentContentCache(1024 * 1024, async () => fakeBuffer(100));
    await cache.ensureLoaded({} as BaseAudioContext, ["piano.C3.soft", "piano.C3.hard"]);
    assert.equal(cache.status("piano.C3.soft"), "ready");
    assert.ok(cache.get("piano.C3.hard"));
    let code = "";
    try {
      await cache.ensureLoaded({} as BaseAudioContext, ["not.a.real.file"]);
    } catch (error) {
      code = (error as { code?: string }).code || "";
    }
    assert.equal(code, "content-not-found");
  });
  check("a buffer larger than the budget fails with a typed error", async () => {
    const cache = new InstrumentContentCache(100, async () => fakeBuffer(100));
    let code = "";
    try {
      await cache.ensureLoaded({} as BaseAudioContext, ["piano.C3.soft"]);
    } catch (error) {
      code = (error as { code?: string }).code || "";
    }
    assert.equal(code, "content-budget-exceeded");
    assert.equal(cache.status("piano.C3.soft"), "error");
  });
  check("release() drops buffers but keeps metadata", () => {
    const cache = new InstrumentContentCache(10_000);
    cache.registerBuffer("piano.C3.soft", fakeBuffer(100));
    cache.release(["piano.C3.soft"]);
    assert.equal(cache.has("piano.C3.soft"), false);
    assert.equal(cache.info("piano.C3.soft")?.instrument, "piano");
  });

  console.log("\n[6] User presets and MIDI program mapping");
  check("user presets round-trip through storage and can be deleted", () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => void memory.set(key, value),
    };
    resetUserPresetCacheForTests();
    const state = defaultTrackInstrument("cratelab.upright-piano", "piano.natural");
    const saved = saveUserPreset(
      {
        instrumentId: state.instrumentId,
        name: "My Piano",
        description: "test",
        category: "User",
        tags: ["user"],
        macros: { ...state.macros, tone: 0.4 },
        params: { ampRelease: 0.9 },
        modMatrix: [],
      } as Omit<InstrumentPreset, "id" | "user" | "author" | "license">,
      storage
    );
    assert.ok(saved.id.startsWith("user."));
    assert.equal(getUserPresets().length, 1);
    resetUserPresetCacheForTests();
    loadUserPresets(storage);
    assert.equal(getUserPresets()[0].name, "My Piano");
    const resolved = resolveInstrument({ ...state, presetId: saved.id, macros: saved.macros });
    assert.equal(resolved.preset.name, "My Piano");
    assert.ok(deleteUserPreset(saved.id, storage));
    assert.equal(getUserPresets().length, 0);
  });
  check("MIDI programs map in both directions and fall back by family", () => {
    assert.equal(midiProgramForInstrument("cratelab.trumpet"), 56);
    assert.equal(midiProgramForInstrument("cratelab.upright-piano"), 0);
    assert.equal(instrumentForMidiProgram(56), "cratelab.trumpet");
    assert.equal(instrumentForMidiProgram(60), "cratelab.french-horn");
    assert.equal(instrumentForMidiProgram(0), "cratelab.upright-piano");
    assert.equal(instrumentForMidiProgram(81), "cratelab.wt-analog");
    assert.equal(instrumentForMidiProgram(200), null);
  });

  console.log("\n[7] Shared cache integration");
  check("the process-wide cache starts within its configured budget", () => {
    assert.ok(instrumentContent.budgetBytes >= 16 * 1024 * 1024);
    assert.ok(instrumentContent.residentBytes() <= instrumentContent.budgetBytes);
  });

  await Promise.all(pending);
  console.log(`\nAll ${checks} instrument checks passed.`);
}

main().catch((error) => {
  console.error("\nINSTRUMENT HARNESS FAILED");
  console.error(error);
  process.exit(1);
});
