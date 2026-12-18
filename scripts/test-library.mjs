/**
 * Node smoke tests for the asset platform (no browser required).
 *
 * Bundles the TypeScript manifest modules with esbuild (using the same `.wav`
 * data-url loader as the app) and asserts the built-in pack is complete,
 * licensed, referentially sound and within budget. Run with:
 *   npm run test:library
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const outfile = path.join("/tmp/opencode", `dawgify-library-test-${Date.now()}.mjs`);

await esbuild.build({
  entryPoints: [path.join(__dirname, "library-smoke-entry.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  target: ["node20"],
  loader: { ".wav": "dataurl" },
  outfile,
  logLevel: "error",
});

const mod = await import(pathToFileURL(outfile).href);
const {
  CORE_PACKS,
  CORE_STATS,
  CORE_KITS,
  CORE_AUDIO,
  CORE_ASSET_DEFS,
  categoryOf,
  validateSamplePack,
  inferAssetTypeFromName,
  inferBpmFromName,
  inferKeyFromName,
  slugify,
  ASSET_TYPES,
  DRUM_LANE_IDS,
  licenseLabel,
} = mod;

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

const allAssets = CORE_PACKS.flatMap((p) => p.assets);
const audioAssets = allAssets.filter((a) => a.type !== "drumkit");
const byType = (t) => allAssets.filter((a) => a.type === t).length;

console.log("DAWgify library smoke tests");

test("five built-in packs ship", () => {
  assert.equal(CORE_PACKS.length, 5);
  assert.equal(CORE_STATS.packs, 5);
});

test("6 drum kits with all 6 lanes", () => {
  assert.equal(CORE_KITS.length, 6);
  const kits = allAssets.filter((a) => a.type === "drumkit");
  assert.equal(kits.length, 6);
  for (const kit of kits) {
    assert.ok(kit.kitLanes, `${kit.name} has kitLanes`);
    for (const lane of DRUM_LANE_IDS) {
      assert.ok(kit.kitLanes[lane], `${kit.name} has lane ${lane}`);
    }
  }
});

test("roadmap content targets are met", () => {
  assert.ok(byType("drumkit") >= 6, `kits: ${byType("drumkit")}`);
  const oneShots = allAssets.filter((a) =>
    ["bass", "keys", "pluck", "pad", "brass"].includes(a.type)
  ).length;
  assert.ok(oneShots >= 40, `one-shots: ${oneShots}`);
  assert.ok(byType("loop") >= 12, `loops: ${byType("loop")}`);
  assert.ok(byType("fx") >= 16, `fx: ${byType("fx")}`);
  assert.ok(byType("vocal") >= 12, `vocals: ${byType("vocal")}`);
  const drums = allAssets.filter((a) =>
    ["kick", "snare", "hat", "perc", "808"].includes(a.type)
  ).length;
  assert.equal(drums, 36, "6 kits x 6 lanes of drum one-shots");
  console.log(
    `    totals: ${allAssets.length} assets (${audioAssets.length} audio), ${
      CORE_STATS.audioBytes / 1024 / 1024
    } MB`
  );
});

test("committed audio stays under the 30 MB budget", () => {
  assert.ok(CORE_STATS.audioBytes > 0);
  assert.ok(
    CORE_STATS.audioBytes < 30 * 1024 * 1024,
    `audio is ${(CORE_STATS.audioBytes / 1024 / 1024).toFixed(2)} MB`
  );
});

test("every asset has complete licence provenance", () => {
  const allowed = new Set(["original", "CC0-1.0", "public-domain", "CC-BY-3.0", "CC-BY-4.0", "mixed"]);
  for (const asset of allAssets) {
    assert.ok(allowed.has(asset.license), `${asset.id} licence ${asset.license}`);
    assert.ok(asset.author, `${asset.id} author`);
    assert.ok(asset.source && asset.source.length > 10, asset.id);
    if (asset.license === "original") {
      assert.equal(asset.author, "DAWgify", asset.id);
      assert.ok(asset.source.includes("synthes"), `${asset.id} source`);
    }
    if (asset.license === "CC-BY-3.0" || asset.license === "CC-BY-4.0") {
      assert.ok(asset.attribution, `${asset.id} attribution`);
      assert.ok(asset.licenseUrl, `${asset.id} licence URL`);
    }
    assert.ok(asset.tags.length > 0, `${asset.id} tags`);
    assert.ok(ASSET_TYPES.includes(asset.type), `${asset.id} type`);
  }
});

test("asset ids and files are unique", () => {
  const ids = new Set();
  const files = new Set();
  for (const asset of allAssets) {
    assert.ok(!ids.has(asset.id), `duplicate id ${asset.id}`);
    ids.add(asset.id);
    if (asset.type !== "drumkit") {
      assert.ok(!files.has(asset.file), `duplicate file ${asset.file}`);
      files.add(asset.file);
    }
  }
});

test("drum kits reference existing lane samples", () => {
  const ids = new Set(allAssets.map((a) => a.id));
  for (const kit of allAssets.filter((a) => a.type === "drumkit")) {
    for (const lane of DRUM_LANE_IDS) {
      assert.ok(ids.has(kit.kitLanes[lane]), `${kit.id}/${lane} -> ${kit.kitLanes[lane]}`);
    }
  }
});

test("peaks are normalized 96-bucket arrays", () => {
  for (const asset of audioAssets) {
    assert.ok(Array.isArray(asset.waveformPeaks), `${asset.id} peaks`);
    assert.equal(asset.waveformPeaks.length, 96, `${asset.id} buckets`);
    for (const p of asset.waveformPeaks) {
      assert.ok(Number.isFinite(p) && p >= 0 && p <= 1, `${asset.id} peak ${p}`);
    }
  }
});

function parseWavChunks(buffer, file) {
  assert.equal(buffer.toString("ascii", 0, 4), "RIFF", `${file} magic ${buffer.toString("ascii", 0, 4)}`);
  assert.equal(buffer.toString("ascii", 8, 12), "WAVE", `${file} wave ${buffer.toString("ascii", 8, 12)}`);
  let offset = 12;
  let fmt = null;
  let data = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") fmt = { offset: body, size };
    if (id === "data") data = { offset: body, size };
    offset = body + size + (size & 1);
  }
  assert.ok(fmt, `${file} has fmt chunk`);
  assert.ok(data, `${file} has data chunk`);
  return { fmt, data };
}

test("every WAV is valid PCM audio with real signal", () => {
  assert.equal(Object.keys(CORE_AUDIO).length, 120, "embedded audio file count");
  let decodedBytes = 0;
  for (const asset of audioAssets) {
    const url = CORE_AUDIO[asset.file];
    assert.ok(typeof url === "string" && url.startsWith("data:audio/"), asset.file);
    const buffer = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
    decodedBytes += buffer.length;
    assert.equal(buffer.length, asset.sizeBytes, `${asset.file} byte size ${buffer.length} vs ${asset.sizeBytes}`);
    const { fmt, data } = parseWavChunks(buffer, asset.file);
    const formatTag = buffer.readUInt16LE(fmt.offset);
    const channels = buffer.readUInt16LE(fmt.offset + 2);
    const sampleRate = buffer.readUInt32LE(fmt.offset + 4);
    const blockAlign = buffer.readUInt16LE(fmt.offset + 12);
    const bits = buffer.readUInt16LE(fmt.offset + 14);
    const isPcm = formatTag === 1 || (formatTag === 0xfffe && buffer.readUInt16LE(fmt.offset + 24) === 1);
    assert.ok(isPcm, `${asset.file} PCM format ${formatTag}`);
    assert.ok([1, 2].includes(channels), `${asset.file} channels ${channels}`);
    assert.ok([44100, 48000].includes(sampleRate), `${asset.file} sample rate ${sampleRate}`);
    assert.ok([16, 24].includes(bits), `${asset.file} bit depth ${bits}`);
    assert.equal(blockAlign, channels * (bits / 8), `${asset.file} block align ${blockAlign}`);
    const frames = data.size / blockAlign;
    const duration = frames / sampleRate;
    assert.ok(Math.abs(duration - asset.durationSec) < 0.01, `${asset.file} duration ${duration} vs ${asset.durationSec}`);
    let peak = 0;
    let sum = 0;
    let sumSq = 0;
    let clipped = 0;
    const sampleAt = (frame, channel) => {
      const at = data.offset + frame * blockAlign + channel * (bits / 8);
      if (bits === 16) return buffer.readInt16LE(at) / 32768;
      return buffer.readIntLE(at, 3) / 8388608;
    };
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < channels; c++) {
        const v = sampleAt(i, c);
        const av = Math.abs(v);
        if (av > peak) peak = av;
        if (av >= 0.9999) clipped++;
        sum += v;
        sumSq += v * v;
      }
    }
    const sampleCount = frames * channels;
    const rms = Math.sqrt(sumSq / sampleCount);
    const dc = Math.abs(sum / sampleCount);
    // Texture loops and room tones can sit well below a one-shot's peak; the
    // gate is "audible signal", not "normalised to -1 dBFS".
    assert.ok(peak > 0.05, `${asset.file} peak ${peak}`);
    assert.ok(peak <= 0.9999, `${asset.file} headroom`);
    if (rms <= 0.015 || dc >= 0.01 || clipped >= sampleCount * 0.001 || peak <= 0.05 || peak > 0.9999) {
      console.error("STATS", asset.file, { peak, rms, dc, clipped, frames });
    }
    assert.ok(rms > 0.015, `${asset.file} rms ${rms}`);
    assert.ok(dc < 0.01, `${asset.file} dc ${dc}`);
    assert.ok(clipped < sampleCount * 0.001, `${asset.file} clipped samples ${clipped}`);
  }
  assert.equal(decodedBytes, CORE_STATS.audioBytes, "total decoded bytes");
  assert.equal(CORE_ASSET_DEFS.length, 120, "generated defs");
});

test("library MCP tools are declared and handled", () => {
  const mcp = fs.readFileSync(path.join(root, "src/mcp/dawgify-mcp-server.mjs"), "utf8");
  const app = fs.readFileSync(path.join(root, "src/ui/AppShell.tsx"), "utf8");
  const tools = [
    "list_sample_packs",
    "search_samples",
    "get_sample_info",
    "load_sample",
    "get_library_stats",
  ];
  for (const tool of tools) {
    assert.ok(mcp.includes(`name: "${tool}"`), `${tool} declared in MCP server`);
    assert.ok(app.includes(`case "${tool}"`), `${tool} handled by the UI bridge`);
  }
});

test("loop metadata has BPM and, for pitched loops, key", () => {
  for (const loop of allAssets.filter((a) => a.type === "loop")) {
    assert.ok(loop.bpm >= 40 && loop.bpm <= 300, `${loop.id} bpm`);
    // Real acoustic drum loops are unpitched; melodic/bass loops keep a key.
    if (!loop.id.includes("drum-loop")) assert.ok(loop.key, `${loop.id} key`);
    assert.ok(loop.durationSec > 1, `${loop.id} duration`);
  }
});

test("built-in packs pass manifest validation", () => {
  for (const pack of CORE_PACKS) {
    const result = validateSamplePack(pack);
    assert.deepEqual(result.errors, [], `${pack.id}: ${result.errors.join("; ")}`);
    assert.ok(result.pack, `${pack.id} normalized`);
    assert.equal(result.pack.assets.length, pack.assets.length);
  }
});

test("manifest validation rejects duplicate ids", () => {
  const result = validateSamplePack({
    id: "user.test",
    name: "Test",
    version: "1.0.0",
    license: "user-import",
    assets: [
      { id: "a", name: "A", type: "kick", file: "a.wav", tags: [] },
      { id: "a", name: "B", type: "snare", file: "b.wav", tags: [] },
    ],
  });
  assert.ok(result.errors.some((e) => /Duplicate asset id/.test(e)));
  assert.equal(result.pack, undefined);
});

test("manifest validation rejects unknown type/license and missing file", () => {
  const result = validateSamplePack({
    id: "user.bad",
    name: "Bad",
    version: "1.0.0",
    license: "commercial",
    assets: [{ id: "x", name: "X", type: "kazoo", tags: [] }],
  });
  assert.ok(result.errors.some((e) => /Unsupported pack license/.test(e)));
  assert.ok(result.errors.some((e) => /unsupported type/.test(e)));
  assert.ok(result.errors.some((e) => /missing a string `file`/.test(e)));
});

test("manifest validation flags broken kit lane references", () => {
  const result = validateSamplePack({
    id: "user.kit",
    name: "Kit",
    version: "1.0.0",
    license: "user-import",
    assets: [
      {
        id: "kit",
        name: "Kit",
        type: "drumkit",
        file: "kit",
        tags: ["kit"],
        kitLanes: { kick: "missing" },
      },
    ],
  });
  assert.ok(result.errors.some((e) => /references missing asset id/.test(e)));
});

test("manifest validation warns (not fails) on bad peaks / tags", () => {
  const result = validateSamplePack({
    id: "user.partial",
    name: "Partial",
    version: "1.0.0",
    license: "user-import",
    assets: [
      { id: "x", name: "X", type: "kick", file: "x.wav", tags: [], waveformPeaks: [1, 2, 3] },
    ],
  });
  assert.ok(result.pack, result.errors.join("; "));
  assert.ok(result.warnings.some((w) => /waveformPeaks/.test(w)));
  assert.ok(result.warnings.some((w) => /no tags/.test(w)));
});

test("manifest normalizer drops invalid peaks and clamps fields", () => {
  const result = validateSamplePack({
    id: "user.partial",
    name: "Partial",
    version: "1.0.0",
    license: "user-import",
    assets: [
      {
        id: "x",
        name: "X",
        type: "kick",
        file: "x.wav",
        tags: ["kick"],
        bpm: 900,
        waveformPeaks: Array.from({ length: 96 }, () => 0.5),
      },
    ],
  });
  assert.ok(result.pack);
  assert.equal(result.pack.assets[0].bpm, undefined);
  assert.equal(result.pack.assets[0].waveformPeaks.length, 96);
});

test("documented manifest examples are valid", () => {
  const userPack = JSON.parse(
    fs.readFileSync(path.join(root, "docs/manifests/user-pack.example.json"), "utf8")
  );
  const userResult = validateSamplePack(userPack);
  assert.deepEqual(userResult.errors, [], userResult.errors.join("; "));
  assert.equal(userResult.pack.assets.length, 3);
  assert.equal(userResult.pack.assets[0].drumLane, "kick");

  const embedded = JSON.parse(
    fs.readFileSync(path.join(root, "docs/manifests/embedded-pack.example.json"), "utf8")
  );
  const embeddedResult = validateSamplePack(embedded);
  assert.deepEqual(embeddedResult.errors, [], embeddedResult.errors.join("; "));
  assert.equal(embeddedResult.pack.assets.length, 1);
  assert.ok(
    Object.values(embeddedResult.pack.audio || {})[0].startsWith("data:audio/"),
    "embedded example carries audio"
  );
});

test("filename inference", () => {
  assert.equal(inferAssetTypeFromName("808_kick_dark.wav"), "kick");
  assert.equal(inferAssetTypeFromName("open_hat_909.wav"), "hat");
  assert.equal(inferAssetTypeFromName("sub_bass_f1.wav"), "808");
  assert.equal(inferAssetTypeFromName("rhodes_cmaj7.wav"), "keys");
  assert.equal(inferAssetTypeFromName("riser_noise.wav"), "fx");
  assert.equal(inferAssetTypeFromName("vocal_ooh_stack.wav"), "vocal");
  assert.equal(inferAssetTypeFromName("drum_loop_90.wav"), "loop");
  assert.equal(inferBpmFromName("piano_loop_90bpm.wav"), 90);
  assert.equal(inferBpmFromName("piano_loop_90_bpm.wav"), 90);
  assert.equal(inferBpmFromName("piano.wav"), undefined);
  assert.equal(inferKeyFromName("rhodes_fmin_90.wav"), "F Minor");
  assert.equal(inferKeyFromName("bass_c2.wav"), "C2");
  assert.equal(inferKeyFromName("random_thing.wav"), undefined);
  assert.equal(slugify("Hello World! 123"), "hello-world-123");
  assert.equal(categoryOf("kick"), "drums");
  assert.equal(categoryOf("drumkit"), "kits");
  assert.equal(categoryOf("keys"), "melodic");
  assert.equal(licenseLabel("user-import"), "Local Import");
});

test("invalid JSON shapes never throw", () => {
  for (const value of [null, 42, "x", [], { assets: "nope" }]) {
    const result = validateSamplePack(value);
    assert.ok(Array.isArray(result.errors));
  }
});

if (failures.length > 0) {
  console.error(`\n${failures.length} test(s) failed, ${passed} passed.`);
  process.exit(1);
}
console.log(`\nAll ${passed} library tests passed.`);
