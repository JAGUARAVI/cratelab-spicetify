/**
 * Browser integration tests for the sample library.
 *
 * Bundled by scripts/test-library-browser.mjs and executed inside a real
 * browser (Firefox headless) so IndexedDB, Web Audio decoding, previews, kit
 * loading and imports are exercised end to end. Results are POSTed back to the
 * test runner.
 */
import { LibraryClient, libraryClient } from "../src/library/libraryClient";
import { loadFavoriteIds, loadLibrarySnapshot } from "../src/library/assetStore";
import { drumSampleBank, getActiveDrumKitName, DRUM_LANES } from "../src/audio/DrumSynth";
import { CORE_AUDIO, CORE_ASSET_DEFS } from "../src/library/packs/core/generated";
import { validateSamplePack } from "../src/library/manifest";

interface TestResult {
  name: string;
  ok: boolean;
  error?: string;
  detail?: string;
}

const results: TestResult[] = [];

async function test(name: string, fn: () => Promise<string | void> | string | void) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail: typeof detail === "string" ? detail : undefined });
  } catch (err) {
    results.push({ name, ok: false, error: String((err as Error)?.message || err) });
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEqual<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) {
    throw new Error(`${message} (expected ${String(expected)}, got ${String(actual)})`);
  }
}

function sampleDataUrl(): string {
  const url = CORE_AUDIO["vocals/aah-c3.wav"];
  assert(typeof url === "string" && url.startsWith("data:"), "core audio data URL is available");
  return url;
}

async function main() {
  await test("init registers 5 built-in packs and 126 assets", async () => {
    await libraryClient.init();
    const stats = libraryClient.getStats();
    assertEqual(stats.builtinPackCount, 5, "built-in packs");
    assert(stats.totalAssets >= 126, `assets: ${stats.totalAssets}`);
    assert(stats.totalAudioBytes > 10 * 1024 * 1024, "audio bytes are counted");
    const packs = libraryClient.listPacks();
    assertEqual(packs.length, 5, "pack summaries");
    assert(packs.every((p) => p.builtin), "all built-in packs flagged builtin");
  });

  await test("search and filters work over the full catalog", async () => {
    const rhodes = libraryClient.searchSamples("rhodes");
    assert(rhodes.length >= 1, "rhodes search returns results");
    assert(
      rhodes.some((a) => a.id.includes("rhodes")),
      "search finds the Rhodes asset"
    );
    const kits = libraryClient.listAssets({ category: "kits" });
    assertEqual(kits.length, 6, "kit category");
    const loops = libraryClient.searchSamples("", { category: "loops", bpmMin: 85, bpmMax: 100 });
    assert(loops.length >= 2, "bpm-filtered loops");
    assert(
      loops.every((l) => (l.bpm || 0) >= 85 && (l.bpm || 0) <= 100),
      "bpm filter clamps results"
    );
    const vocal = libraryClient.searchSamples("", { type: "vocal", limit: 3 });
    assert(vocal.length === 3, "limit applies");
    const favs = libraryClient
      .searchSamples("", { favoritesOnly: true });
    assert(Array.isArray(favs), "favorites filter returns an array");
  });

  await test("built-in audio decodes and peaks are available", async () => {
    const id = "core.drums.909-house-kick";
    const buffer = await libraryClient.getAudioBuffer(id);
    assert(buffer.duration > 0.1, `kick duration ${buffer.duration}`);
    assertEqual(buffer.numberOfChannels, 1, "mono asset");
    const peaks = await libraryClient.getPeaks(id, 64);
    assertEqual(peaks.length, 64, "resampled peaks length");
    assert(peaks.some((p) => p > 0.1), "peaks contain signal");
    assertEqual((await libraryClient.getAudioBuffer(id)), buffer, "buffer is cached");
  });

  await test("missing assets fail with readable errors", async () => {
    let threw = false;
    try {
      await libraryClient.getAudioBuffer("core.missing.nope");
    } catch (err) {
      threw = true;
      assert(
        String((err as Error).message).includes("not found"),
        `error mentions not found: ${(err as Error).message}`
      );
    }
    assert(threw, "missing asset throws");
    assertEqual(libraryClient.getAsset("does-not-exist"), undefined, "getAsset miss");
  });

  await test("favorites persist to IndexedDB", async () => {
    const id = "core.instruments.rhodes-c3";
    const next = await libraryClient.toggleFavorite(id);
    assert(next, "favorite toggled on");
    assert(libraryClient.isFavorite(id), "in-memory favorite set");
    const saved = await loadFavoriteIds();
    assert(saved.includes(id), "favorite persisted");
    await libraryClient.toggleFavorite(id);
    assert(!libraryClient.isFavorite(id), "favorite toggled off");
  });

  await test("drum kit asset registers all six live lanes", async () => {
    const result = await libraryClient.loadDrumKit("core.kits.909-house");
    assertEqual(result.loaded, 6, "kit lanes loaded");
    assertEqual(result.missing.length, 0, "no missing lanes");
    for (const lane of DRUM_LANES) {
      assert(drumSampleBank[lane.id], `lane ${lane.id} has a buffer`);
    }
    assertEqual(getActiveDrumKitName(), `CrateLab TR-909 House`, "active kit name");
    const byName = await libraryClient.loadDrumKitByName("CrateLab TR-909 House");
    assert(byName, "kit restores by display name");
    assertEqual(byName.loaded, 6, "kit name restore loads six lanes");
    assertEqual(await libraryClient.loadDrumKitByName("not-a-library-kit"), null, "unknown kit name");
  });

  await test("single drum lane assignment works", async () => {
    const name = await libraryClient.loadDrumLane("core.drums.808-trap-kick", "kick");
    assert(name.length > 0, "lane asset name returned");
    assert(drumSampleBank.kick, "kick lane buffer assigned");
    assertEqual(getActiveDrumKitName(), "custom", "lane assign switches to custom");
  });

  await test("drum kits expose composite peaks and a kit audition", async () => {
    const peaks = libraryClient.getPeaksSync("core.kits.909-house", 96);
    assert(peaks.some((p) => p > 0.1), "composite kit peaks contain signal");
    await libraryClient.preview("core.kits.909-house");
    assertEqual(libraryClient.getPreviewId(), "core.kits.909-house", "kit preview started");
    libraryClient.stopPreview();
    assertEqual(libraryClient.getPreviewId(), null, "kit preview stopped");
  });

  await test("preview starts and stops without throwing", async () => {
    await libraryClient.preview("core.instruments.rhodes-c3", { loop: false });
    assertEqual(libraryClient.getPreviewId(), "core.instruments.rhodes-c3", "preview id set");
    libraryClient.stopPreview();
    assertEqual(libraryClient.getPreviewId(), null, "preview stopped");
  });

  await test("imports an embedded-data-URL pack and plays it", async () => {
    const dataUrl = sampleDataUrl();
    const manifest = JSON.stringify({
      schemaVersion: 1,
      id: "user.browser-embedded-test",
      name: "Browser Embedded Test",
      version: "1.0.0",
      description: "integration test",
      license: "user-import",
      assets: [
        {
          id: "user.browser-embedded-test.aah",
          name: "Test Aah",
          type: "vocal",
          file: "aah.wav",
          tags: ["test", "aah"],
          license: "user-import",
          key: "C3",
        },
      ],
      audio: { "aah.wav": dataUrl },
    });
    const result = await libraryClient.importPackManifest(manifest);
    assertEqual(result.added, 1, "one asset imported");
    assertEqual(result.persisted, true, "pack persisted");
    const imported = libraryClient.getAsset("user.browser-embedded-test.aah");
    assert(imported, "imported asset registered");
    assertEqual(imported.license, "user-import", "license forced to user-import");
    const buffer = await libraryClient.getAudioBuffer(imported.id);
    assert(buffer.duration > 0.1, "imported audio decodes");
    assert(
      libraryClient.searchSamples("aah", { packId: result.pack.id }).length >= 1,
      "imported pack is searchable"
    );
    const exported = JSON.parse(libraryClient.exportPackManifest(result.pack.id));
    assertEqual(exported.assets.length, 1, "manifest export includes assets");
    await libraryClient.deletePack(result.pack.id);
    assertEqual(libraryClient.getAsset(imported.id), undefined, "asset removed after delete");
    assertEqual(libraryClient.getPack(result.pack.id), undefined, "pack removed");
  });

  await test("imports loose files with inferred metadata", async () => {
    const dataUrl = sampleDataUrl();
    const blob = await (await fetch(dataUrl)).blob();
    const file = new File([blob], "test_rhodes_fmin_90.wav", { type: "audio/wav" });
    const result = await libraryClient.importAudioFiles([file]);
    assertEqual(result.added, 1, "file imported");
    const asset = result.pack.assets[0];
    assertEqual(asset.type, "keys", "type inferred");
    assertEqual(asset.bpm, 90, "bpm inferred");
    assertEqual(asset.key, "F Minor", "key inferred");
    const snapshot = await loadLibrarySnapshot();
    assert(
      snapshot.packs.some((p) => p.id === result.pack.id),
      "imported pack is written to IndexedDB"
    );
    assert(
      snapshot.assets.some((a) => a.id === asset.id && a.blob),
      "imported audio blob is stored"
    );
    await libraryClient.deletePack(result.pack.id);
    const after = await loadLibrarySnapshot();
    assert(
      !after.packs.some((p) => p.id === result.pack.id),
      "deleted pack is removed from IndexedDB"
    );
  });

  await test("imports a manifest with companion audio from a folder drop", async () => {
    const dataUrl = sampleDataUrl();
    const audioBlob = await (await fetch(dataUrl)).blob();
    const manifest = {
      schemaVersion: 1,
      id: "user.companion-test",
      name: "Companion Pack",
      version: "1.0.0",
      license: "user-import",
      assets: [
        {
          id: "user.companion-test.kick",
          name: "Companion Kick",
          type: "kick",
          file: "kick.wav",
          tags: ["kick"],
          license: "user-import",
        },
      ],
    };
    const jsonFile = new File([JSON.stringify(manifest)], "pack.json", {
      type: "application/json",
    });
    const audioFile = new File([audioBlob], "kick.wav", { type: "audio/wav" });
    const result = await libraryClient.importFilesOrFolder([jsonFile, audioFile]);
    assertEqual(result.added, 1, "companion asset imported");
    assert(
      libraryClient.getAsset("user.companion-test.kick"),
      "companion asset registered"
    );
    await libraryClient.deletePack(result.pack.id);
  });

  await test("a fresh client rehydrates imports and pack-name search", async () => {
    const dataUrl = sampleDataUrl();
    const manifest = JSON.stringify({
      id: "user.hydration-probe",
      name: "Hydration Probe Pack",
      version: "1.0.0",
      license: "user-import",
      assets: [
        {
          id: "user.hydration-probe.probe",
          name: "Probe Tone",
          type: "fx",
          file: "probe.wav",
          tags: ["probe"],
          license: "user-import",
        },
        {
          id: "user.hydration-probe.kit",
          name: "Hydration Kit",
          type: "drumkit",
          file: "kit",
          tags: ["kit"],
          license: "user-import",
          kitLanes: { perc: "user.hydration-probe.probe" },
        },
      ],
      audio: { "probe.wav": dataUrl },
    });
    const result = await libraryClient.importPackManifest(manifest);
    await libraryClient.toggleFavorite("user.hydration-probe.probe");
    const fresh = new LibraryClient();
    await fresh.init();
    assert(fresh.getAsset("user.hydration-probe.probe"), "asset hydrated");
    assert(
      fresh.searchSamples("Hydration Probe").some((a) => a.packId === result.pack.id),
      "pack name is searchable after hydration"
    );
    assertEqual(fresh.getPack(result.pack.id)?.assets.length, 2, "pack assets hydrated");
    assert(fresh.isFavorite("user.hydration-probe.probe"), "favorites hydrated");
    const kitResult = await fresh.loadDrumKit("user.hydration-probe.kit");
    assertEqual(kitResult.loaded, 1, "imported kit definition hydrates");
    await libraryClient.toggleFavorite("user.hydration-probe.probe");
    await libraryClient.deletePack(result.pack.id);
  });

  await test("imports a pack with a drum-kit definition and remapped lanes", async () => {
    const dataUrl = sampleDataUrl();
    const manifest = JSON.stringify({
      id: "user.browser-kit-test",
      name: "Browser Kit Test",
      version: "1.0.0",
      license: "user-import",
      assets: [
        {
          id: "user.browser-kit-test.kick",
          name: "Kit Kick",
          type: "kick",
          file: "kick.wav",
          tags: ["kick"],
          license: "user-import",
          drumLane: "kick",
        },
        {
          id: "user.browser-kit-test.snare",
          name: "Kit Snare",
          type: "snare",
          file: "snare.wav",
          tags: ["snare"],
          license: "user-import",
          drumLane: "snare",
        },
        {
          id: "user.browser-kit-test.kit",
          name: "Imported Kit",
          type: "drumkit",
          file: "kit",
          tags: ["kit"],
          license: "user-import",
          kitLanes: { kick: "user.browser-kit-test.kick", snare: "user.browser-kit-test.snare" },
        },
      ],
      audio: { "kick.wav": dataUrl, "snare.wav": dataUrl },
    });
    const result = await libraryClient.importPackManifest(manifest);
    assertEqual(result.added, 3, "two samples + kit imported");
    const kit = result.pack.assets.find((a) => a.type === "drumkit");
    assert(kit, "kit asset retained");
    const loaded = await libraryClient.loadDrumKit(kit.id);
    assertEqual(loaded.loaded, 2, "two imported lanes load");
    assertEqual(loaded.missing.length, 4, "missing lanes reported");
    assert(drumSampleBank.kick && drumSampleBank.snare, "imported lanes are live");
    await libraryClient.deletePack(result.pack.id);
  });

  await test("quota failures keep the pack usable with a clear warning", async () => {
    const dataUrl = sampleDataUrl();
    const manifest = JSON.stringify({
      id: "user.quota-test",
      name: "Quota Test",
      version: "1.0.0",
      license: "user-import",
      assets: [
        {
          id: "user.quota-test.tone",
          name: "Quota Tone",
          type: "fx",
          file: "tone.wav",
          tags: ["quota"],
          license: "user-import",
        },
      ],
      audio: { "tone.wav": dataUrl },
    });
    const proto = IDBObjectStore.prototype;
    const originalPut = proto.put;
    let result;
    try {
      proto.put = function () {
        throw new DOMException("simulated full disk", "QuotaExceededError");
      };
      result = await libraryClient.importPackManifest(manifest);
    } finally {
      proto.put = originalPut;
    }
    assertEqual(result.persisted, false, "persistence failure is reported");
    assert(
      result.warnings.some((w) => /storage is full/i.test(w)),
      `friendly quota warning: ${result.warnings.join(" | ")}`
    );
    assert(
      libraryClient.getAsset("user.quota-test.tone"),
      "pack stays available in memory for the session"
    );
    await libraryClient.deletePack(result.pack.id);
  });

  await test("invalid manifests and corrupt audio are rejected cleanly", async () => {
    let threw = false;
    try {
      await libraryClient.importPackManifest("{not json");
    } catch (err) {
      threw = true;
      assert(String((err as Error).message).includes("not valid JSON"), "JSON error message");
    }
    assert(threw, "invalid JSON throws");

    threw = false;
    try {
      await libraryClient.importPackManifest(
        JSON.stringify({ id: "user.nope", name: "Nope", version: "1", license: "user-import", assets: [] })
      );
    } catch (err) {
      threw = true;
      assert(String((err as Error).message).includes("Invalid pack manifest"), "validation message");
    }
    assert(threw, "empty assets manifest throws");

    const bad = validateSamplePack({
      id: "user.bad",
      name: "Bad",
      license: "proprietary",
      assets: [{ id: "x", name: "X", type: "guitar", file: "x.wav", tags: [] }],
    });
    assert(bad.errors.length >= 2, "validation collects multiple errors");
  });

  await test("corrupt embedded audio is skipped, not fatal", async () => {
    const manifest = JSON.stringify({
      id: "user.browser-corrupt-test",
      name: "Corrupt Test",
      version: "1.0.0",
      license: "user-import",
      assets: [
        {
          id: "user.browser-corrupt-test.bad",
          name: "Corrupt",
          type: "fx",
          file: "bad.wav",
          tags: ["corrupt"],
          license: "user-import",
        },
        {
          id: "user.browser-corrupt-test.good",
          name: "Good",
          type: "fx",
          file: "good.wav",
          tags: ["good"],
          license: "user-import",
        },
      ],
      audio: {
        "bad.wav": "data:audio/wav;base64,bm90LWEtd2F2",
        "good.wav": sampleDataUrl(),
      },
    });
    const result = await libraryClient.importPackManifest(manifest);
    assertEqual(result.added, 1, "only the good asset imported");
    assertEqual(result.skipped.length, 1, "corrupt asset reported");
    await libraryClient.deletePack(result.pack.id);
  });

  await test("manifest export/validate round-trip", async () => {
    const json = libraryClient.exportPackManifest("cratelab-core-drums");
    const parsed = JSON.parse(json);
    assertEqual(parsed.assets.length, 42, "core drums assets exported");
    const validation = validateSamplePack(parsed);
    assertEqual(validation.errors.length, 0, `export validates: ${validation.errors.slice(0, 2).join("; ")}`);
    assertEqual(CORE_ASSET_DEFS.length, 120, "generated audio defs");
  });

  await test("search is fast enough for interactive typing", async () => {
    // Warm the index, then time 20 realistic searches over the full catalog.
    libraryClient.searchSamples("rhodes");
    const start = performance.now();
    for (let i = 0; i < 20; i++) {
      libraryClient.searchSamples(i % 2 === 0 ? "rhodes" : "808 kick", { limit: 40 });
    }
    const avg = (performance.now() - start) / 20;
    assert(avg < 50, `average search ${avg.toFixed(2)}ms exceeds 50ms`);
    return `${avg.toFixed(2)} ms average over 20 searches`;
  });

  await test("a cold sample decode is preview-ready quickly", async () => {
    const start = performance.now();
    await libraryClient.getAudioBuffer("core.vocals.riff-amin");
    const elapsed = performance.now() - start;
    assert(elapsed < 750, `cold decode took ${elapsed.toFixed(1)}ms`);
    return `${elapsed.toFixed(1)} ms cold decode`;
  });

  await test("library stats and storage estimate", async () => {
    const stats = libraryClient.getStats();
    assert(stats.totalAssets >= 126, "stats total");
    assert(stats.byType.kick >= 6, "kick count");
    const storage = await libraryClient.getStorageEstimate();
    assert(typeof storage.supported === "boolean", "storage estimate shape");
  });
}

main()
  .catch((err) => {
    results.push({ name: "fatal", ok: false, error: String((err as Error)?.message || err) });
  })
  .finally(async () => {
    const passed = results.filter((r) => r.ok).length;
    const failed = results.length - passed;
    const payload = { passed, failed, results, userAgent: navigator.userAgent };
    try {
      await fetch("/result", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      document.body.textContent = `Failed to report results: ${String(err)}`;
    }
    const pre = document.createElement("pre");
    pre.style.cssText = "position:fixed;inset:0;z-index:99999;background:#0b0c10;color:#ddd;padding:16px;font-size:12px;overflow:auto";
    pre.textContent = results
      .map((r) => `${r.ok ? "PASS" : "FAIL"} ${r.name}${r.error ? `\n    ${r.error}` : ""}`)
      .join("\n");
    document.body.appendChild(pre);
  });
