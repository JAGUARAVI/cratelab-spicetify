#!/usr/bin/env node
/**
 * Audio licence audit.
 *
 * Guarantees DAWgify never ships audio without provenance:
 *  1. every asset in every built-in pack declares license/source/author
 *  2. every bundled audio file in the repo belongs to a declared asset
 *  3. non-pack audio (demos, test fixtures) is declared in docs/audio-manifest.json
 *  4. drum kits only reference known lanes and generated one-shots
 *
 * Usage: node scripts/audit-licenses.mjs [--json] [--strict]
 * `--strict` treats warnings as failures.
 */
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const asJson = process.argv.includes("--json");
const strict = process.argv.includes("--strict");
const AUDIO_EXT = /\.(wav|mp3|ogg|flac|m4a|aiff?|opus)$/i;
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  ".test-dist",
  ".bench",
  ".ai-venv",
  ".uv-cache",
  ".firecrawl",
  ".cache",
  "renders",
  // `samples/` is licence-review staging for real recordings. It is audited
  // separately (samples/incoming/AUDIT.md) and only accepted files are copied
  // into src/library/packs/*/audio, which this script does validate.
  "samples",
]);
const ASSET_LICENSES = new Set([
  "CC0-1.0",
  "public-domain",
  "CC-BY-3.0",
  "CC-BY-4.0",
  "mixed",
  "original",
  "user-import",
]);
const FILE_LICENSES = new Set([...ASSET_LICENSES, "MIT", "documentation-demo"]);
const DRUM_LANES = new Set(["kick", "sub808", "snare", "hatClosed", "hatOpen", "perc"]);

const errors = [];
const warnings = [];
const info = [];

function rel(p) {
  return path.relative(root, p).split(path.sep).join("/");
}

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, files);
    } else if (entry.isFile() && AUDIO_EXT.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

// Build the catalogue exactly as the app sees it (asset table + pack metadata).
const outDir = path.join(root, ".bench");
fs.mkdirSync(outDir, { recursive: true });
const bundlePath = path.join(outDir, "audit-entry.mjs");
await esbuild.build({
  absWorkingDir: root,
  entryPoints: [path.join(root, "scripts", "audit-entry.ts")],
  outfile: bundlePath,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  logLevel: "warning",
  loader: { ".wav": "dataurl" },
  external: ["node:*"],
});
const { CORE_PACKS } = await import(pathToFileURL(bundlePath).href);

if (!Array.isArray(CORE_PACKS) || CORE_PACKS.length === 0) {
  console.error("[licenses] No built-in packs were produced by the catalogue build.");
  process.exit(1);
}

const assets = [];
const ids = new Set();
const idByPack = new Map();
for (const pack of CORE_PACKS) {
  if (!pack.builtin) errors.push(`pack '${pack.id || "?"}' is not marked builtin`);
  for (const field of ["id", "name", "version", "license", "author"]) {
    if (!pack[field]) errors.push(`pack '${pack.id || "?"}' is missing ${field}`);
  }
  if (!ASSET_LICENSES.has(pack.license)) {
    errors.push(`pack '${pack.id}' has unsupported licence '${pack.license}'`);
  }
  if (!Array.isArray(pack.assets) || pack.assets.length === 0) {
    errors.push(`pack '${pack.id}' has no assets`);
    continue;
  }
  const packIds = new Set();
  for (const asset of pack.assets) {
    assets.push({ ...asset, packId: pack.id });
    if (!asset.id) errors.push(`pack '${pack.id}' has an asset without id`);
    else if (ids.has(asset.id)) errors.push(`duplicate asset id '${asset.id}'`);
    else {
      ids.add(asset.id);
      packIds.add(asset.id);
    }
    for (const field of ["name", "type", "license", "source", "author"]) {
      if (!asset[field]) errors.push(`asset '${asset.id || "?"}' is missing ${field}`);
    }
    if (asset.license && !ASSET_LICENSES.has(asset.license)) {
      errors.push(`asset '${asset.id}' has unsupported licence '${asset.license}'`);
    }
    if (asset.license === "CC-BY-3.0" || asset.license === "CC-BY-4.0") {
      if (!asset.attribution) {
        errors.push(`CC-BY asset '${asset.id}' needs an attribution line`);
      }
      if (!asset.licenseUrl) {
        errors.push(`CC-BY asset '${asset.id}' needs a licenseUrl`);
      }
    }
    if (!Array.isArray(asset.tags) || asset.tags.length === 0) {
      warnings.push(`asset '${asset.id}' has no tags`);
    }
    if (asset.license === "user-import") {
      info.push(`asset '${asset.id}' is user-imported — never bundle or redistribute it.`);
    }
    if (asset.type === "drumkit") {
      if (!asset.kitLanes || Object.keys(asset.kitLanes).length === 0) {
        errors.push(`drumkit asset '${asset.id}' has no lane map`);
      } else {
        for (const lane of Object.keys(asset.kitLanes)) {
          if (!DRUM_LANES.has(lane)) errors.push(`drumkit '${asset.id}' has unknown lane '${lane}'`);
          if (!packIds.has(asset.kitLanes[lane])) {
            errors.push(`drumkit '${asset.id}' lane '${lane}' points at an asset outside its pack`);
          }
        }
      }
    }
  }
  idByPack.set(pack.id, packIds);
}

// Pack audio is stored beside each pack manifest. Resolve the on-disk location
// from the pack's `audio` table instead of trusting a hand-maintained list.
const packAudioDir = path.join(root, "src", "library", "packs");
const assetsByPackFile = new Map();
for (const pack of CORE_PACKS) {
  const byFile = new Map();
  for (const asset of pack.assets) {
    if (asset.type !== "drumkit" && asset.file) byFile.set(asset.file, asset);
  }
  assetsByPackFile.set(pack.id, byFile);
}
const declaredFiles = new Map();
let packFileCount = 0;
for (const pack of CORE_PACKS) {
  if (!pack.audio || typeof pack.audio !== "object") continue;
  for (const key of Object.keys(pack.audio)) {
    const normalized = key.split(path.sep).join("/");
    const candidates = fs
      .readdirSync(packAudioDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => path.join(packAudioDir, e.name, "audio", normalized));
    const found = candidates.find((candidate) => fs.existsSync(candidate));
    if (!found) {
      errors.push(`pack '${pack.id}' declares audio '${normalized}' but no file exists under src/library/packs/*/audio`);
      continue;
    }
    const relative = rel(found);
    if (declaredFiles.has(relative)) {
      errors.push(`audio file '${relative}' is declared by more than one pack`);
      continue;
    }
    const asset = assetsByPackFile.get(pack.id)?.get(normalized);
    const license = asset?.license ?? pack.license;
    declaredFiles.set(relative, {
      license,
      source: asset?.source ?? pack.author,
      author: asset?.author ?? pack.author,
      attribution: asset?.attribution,
      licenseUrl: asset?.licenseUrl,
      redistributable: true,
      pack: pack.id,
      assetId: asset?.id,
    });
    if (license === "CC-BY-3.0" || license === "CC-BY-4.0") {
      if (!asset?.attribution) errors.push(`CC-BY audio '${relative}' needs an attribution line`);
      if (!asset?.licenseUrl) errors.push(`CC-BY audio '${relative}' needs a licenseUrl`);
    }
    packFileCount++;
  }
}

const manifestPath = path.join(root, "docs", "audio-manifest.json");
let manifest = { files: [] };
try {
  manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
} catch (err) {
  errors.push(`Cannot read docs/audio-manifest.json: ${err.message}`);
}
for (const file of manifest.files || []) {
  if (!file.path) {
    errors.push("audio-manifest files entry without path");
    continue;
  }
  const normalized = file.path.split(path.sep).join("/");
  if (declaredFiles.has(normalized)) errors.push(`duplicate file declaration '${normalized}'`);
  declaredFiles.set(normalized, file);
  if (!FILE_LICENSES.has(file.license)) {
    errors.push(`file '${normalized}' has unsupported licence '${file.license}'`);
  }
  if (!file.source || !file.author) errors.push(`file '${normalized}' needs source and author`);
  if (file.redistributable !== false) {
    info.push(`file '${normalized}' is redistributable.`);
  } else {
    info.push(`file '${normalized}' (${file.license}) is documentation-only — not sample content.`);
  }
  if (!fs.existsSync(path.join(root, normalized))) {
    if (file.optional) {
      info.push(`optional file '${normalized}' is not present in this checkout.`);
    } else {
      errors.push(`declared file '${normalized}' does not exist`);
    }
  }
}

const foundAudio = walk(root);
const undeclared = [];
for (const file of foundAudio) {
  const normalized = rel(file);
  if (!declaredFiles.has(normalized)) undeclared.push(normalized);
}
for (const file of undeclared) {
  errors.push(`undeclared audio file: '${file}' — declare it in a pack or docs/audio-manifest.json`);
}

for (const [file, meta] of declaredFiles.entries()) {
  if (!foundAudio.some((f) => rel(f) === file)) {
    if (!meta.optional) {
      warnings.push(`declared file '${file}' is not present in this checkout (still valid metadata).`);
    }
  }
}

const kits = assets.filter((a) => a.type === "drumkit");
const summary = {
  generatedAt: new Date().toISOString(),
  catalogVersion: manifest.updatedAt,
  packs: CORE_PACKS.length,
  assets: assets.length,
  kits: kits.length,
  audioFilesInRepo: foundAudio.length,
  packFiles: packFileCount,
  declaredFiles: declaredFiles.size,
  undeclaredFiles: undeclared.length,
  licenses: Array.from(new Set(assets.map((a) => a.license))).sort(),
  fileLicenses: Array.from(
    new Set((manifest.files || []).map((f) => f.license).filter(Boolean))
  ).sort(),
  errors,
  warnings,
  info,
  ok: errors.length === 0 && (!strict || warnings.length === 0),
};

if (asJson) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`\nDAWgify audio licence audit\n`);
  console.log(`  packs: ${summary.packs}   assets: ${summary.assets}   kits: ${summary.kits}`);
  console.log(
    `  audio files in repo: ${summary.audioFilesInRepo}   declared: ${summary.declaredFiles} (${summary.packFiles} pack files)`
  );
  console.log(`  asset licences: ${summary.licenses.join(", ")}`);
  console.log(`  file licences:  ${summary.fileLicenses.join(", ") || "none"}`);
  for (const line of info) console.log(`  note: ${line}`);
  for (const w of warnings) console.log(`  WARN: ${w}`);
  for (const e of errors) console.log(`  FAIL: ${e}`);
  console.log(
    `\n  ${summary.ok ? "PASS" : "FAIL"} — ${errors.length} error(s), ${warnings.length} warning(s)` +
      (strict ? " (strict)" : "") +
      "\n"
  );
}

if (!summary.ok) process.exit(1);
