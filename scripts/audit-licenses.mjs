#!/usr/bin/env node
/**
 * Audio licence audit.
 *
 * Guarantees CrateLab never ships audio without provenance:
 *  1. every asset in the built-in catalogue has license/source/author
 *  2. every audio file in the repo is declared in the catalogue's `files`
 *  3. every declared file exists and is marked redistributable or not
 *  4. kit manifests point at local Hub content (never a commercial pack)
 *
 * Usage: node scripts/audit-licenses.mjs [--json] [--strict]
 * `--strict` treats warnings (non-redistributable documentation audio,
 * user-installed kit provenance) as failures.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const catalogPath = path.join(root, "src/agent/builtin-library.json");
const asJson = process.argv.includes("--json");
const strict = process.argv.includes("--strict");
const AUDIO_EXT = /\.(wav|mp3|ogg|flac|m4a|aiff?|opus)$/i;
const SKIP_DIRS = new Set(["node_modules", ".git", ".test-dist", ".bench", ".ai-venv", ".uv-cache"]);
const ASSET_LICENSES = new Set(["CC0-1.0", "public-domain", "original", "user-import"]);
const FILE_LICENSES = new Set([...ASSET_LICENSES, "documentation-demo"]);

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

let catalog;
try {
  catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
} catch (err) {
  console.error(`[licenses] Cannot read ${rel(catalogPath)}: ${err.message}`);
  process.exit(1);
}

if (!Array.isArray(catalog.packs)) errors.push("catalog.packs must be an array");
if (!Array.isArray(catalog.files)) errors.push("catalog.files must be an array");

const assets = [];
const ids = new Set();
for (const pack of catalog.packs || []) {
  for (const field of ["id", "name", "version", "license", "author"]) {
    if (!pack[field]) errors.push(`pack '${pack.id || "?"}' is missing ${field}`);
  }
  if (!ASSET_LICENSES.has(pack.license)) errors.push(`pack '${pack.id}' has unsupported licence '${pack.license}'`);
  if (!Array.isArray(pack.assets) || pack.assets.length === 0) {
    errors.push(`pack '${pack.id}' has no assets`);
    continue;
  }
  let userImportCount = 0;
  for (const asset of pack.assets) {
    assets.push({ ...asset, packId: pack.id });
    if (!asset.id) errors.push(`pack '${pack.id}' has an asset without id`);
    else if (ids.has(asset.id)) errors.push(`duplicate asset id '${asset.id}'`);
    else ids.add(asset.id);
    for (const field of ["name", "type", "license", "source", "author"]) {
      if (!asset[field]) errors.push(`asset '${asset.id || "?"}' is missing ${field}`);
    }
    if (asset.license && !ASSET_LICENSES.has(asset.license)) {
      errors.push(`asset '${asset.id}' has unsupported licence '${asset.license}'`);
    }
    if (!Array.isArray(asset.tags) || asset.tags.length === 0) {
      warnings.push(`asset '${asset.id}' has no tags`);
    }
    if (asset.license === "user-import") userImportCount++;
  }
  if (userImportCount > 0) {
    info.push(`pack '${pack.id}': ${userImportCount} user-import asset(s) — never bundle or redistribute this content.`);
  }
}

const declaredFiles = new Map();
for (const file of catalog.files || []) {
  if (!file.path) {
    errors.push("catalog.files entry without path");
    continue;
  }
  const normalized = file.path.split(path.sep).join("/");
  if (declaredFiles.has(normalized)) errors.push(`duplicate file declaration '${normalized}'`);
  declaredFiles.set(normalized, file);
  if (!FILE_LICENSES.has(file.license)) errors.push(`file '${normalized}' has unsupported licence '${file.license}'`);
  if (!file.source || !file.author) errors.push(`file '${normalized}' needs source and author`);
  if (file.redistributable !== false) {
    warnings.push(`file '${normalized}' is declared redistributable; documentation demos should set redistributable:false`);
  } else {
    info.push(`file '${normalized}' (${file.license}) is documentation-only and must not be redistributed as sample content.`);
  }
  if (!fs.existsSync(path.join(root, normalized))) {
    errors.push(`declared file '${normalized}' does not exist`);
  }
}

const foundAudio = walk(root);
const undeclared = [];
for (const file of foundAudio) {
  const normalized = rel(file);
  if (!declaredFiles.has(normalized)) undeclared.push(normalized);
}
for (const file of undeclared) {
  // Audio emitted into build output is fine only when it is a copy of a declared
  // source file; otherwise it is an unaudited shipping artefact.
  const base = path.basename(file);
  const sourceMatch = [...declaredFiles.keys()].some((p) => path.basename(p) === base);
  if (file.startsWith("dist/") && sourceMatch) {
    info.push(`build copy '${file}' inherits the declared licence of '${base}'.`);
  } else {
    errors.push(`undeclared audio file: '${file}' — add it to src/agent/builtin-library.json files[] with a licence/source.`);
  }
}

for (const file of declaredFiles.keys()) {
  if (!foundAudio.some((f) => rel(f) === file)) {
    warnings.push(`declared file '${file}' is not present in this checkout (still valid metadata).`);
  }
}

const kits = assets.filter((a) => a.type === "drumkit");
for (const kit of kits) {
  if (!kit.kitId) errors.push(`drumkit asset '${kit.id}' has no kitId`);
  if (!/^[a-z0-9-]+$/.test(kit.kitId || "")) errors.push(`drumkit '${kit.id}' has a non-portable kitId`);
  if (!/local hub|\/kits\//i.test(kit.source || "")) {
    warnings.push(`drumkit '${kit.id}' should document that it is served from the local Hub install`);
  }
}

const summary = {
  generatedAt: new Date().toISOString(),
  catalogVersion: catalog.updatedAt,
  packs: (catalog.packs || []).length,
  assets: assets.length,
  kits: kits.length,
  audioFilesInRepo: foundAudio.length,
  declaredFiles: declaredFiles.size,
  undeclaredFiles: undeclared.length,
  licenses: Array.from(new Set(assets.map((a) => a.license))).sort(),
  fileLicenses: Array.from(
    new Set((catalog.files || []).map((f) => f.license).filter(Boolean))
  ).sort(),
  errors,
  warnings,
  info,
  ok: errors.length === 0 && (!strict || warnings.length === 0),
};

if (asJson) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`\nCrateLab audio licence audit (catalog ${catalog.updatedAt || "?"})\n`);
  console.log(`  packs: ${summary.packs}   assets: ${summary.assets}   kits: ${summary.kits}`);
  console.log(`  audio files in repo: ${summary.audioFilesInRepo}   declared: ${summary.declaredFiles}`);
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
