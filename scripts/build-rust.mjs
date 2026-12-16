#!/usr/bin/env node
/**
 * Builds the optional CrateLab Rust audio-engine sidecar and installs it next to
 * the bundled hub server (`dist/cratelab/server/cratelab-engine`).
 *
 * Desired package.json script (package.json is intentionally not edited by the
 * Rust workstream):
 *
 *   "build:rust": "node scripts/build-rust.mjs"
 *
 * Flags:
 *   --optional   Exit 0 with a warning when cargo is missing or the build fails
 *                (used by tests/install paths that must not break without a
 *                Rust toolchain; the JS analyzer fallback stays active).
 *   --offline    Pass --offline to cargo (no network access).
 *   --quiet      Silence cargo's progress output.
 *
 * Environment:
 *   CRATELAB_RUST_OPTIONAL=1   Same as --optional.
 *   CARGO                      Cargo executable to use (default: cargo).
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const crateDir = path.join(root, "rust", "cratelab-engine");
const manifest = path.join(crateDir, "Cargo.toml");
const outDir = path.join(root, "dist", "cratelab", "server");
const exeName = process.platform === "win32" ? "cratelab-engine.exe" : "cratelab-engine";
const outPath = path.join(outDir, exeName);
const builtPath = path.join(crateDir, "target", "release", exeName);

const flags = new Set(process.argv.slice(2));
const optional = flags.has("--optional") || process.env.CRATELAB_RUST_OPTIONAL === "1";
const offline = flags.has("--offline");
const quiet = flags.has("--quiet");
const cargo = process.env.CARGO || "cargo";

function skip(message) {
  console.log(`[build:rust] ${message}`);
  process.exit(0);
}

function fail(message, code = 1) {
  if (optional) {
    console.warn(`[build:rust] ${message}`);
    console.warn("[build:rust] Optional build: continuing without the Rust engine (JS fallback stays active).");
    process.exit(0);
  }
  console.error(`[build:rust] ${message}`);
  process.exit(code);
}

if (!fs.existsSync(manifest)) {
  fail(`Cargo manifest not found at ${path.relative(root, manifest)}`, 1);
}

const probe = spawnSync(cargo, ["--version"], { encoding: "utf8" });
if (probe.error || probe.status !== 0) {
  skip(`cargo not found (${probe.error?.code || `exit ${probe.status}`}) — skipping Rust engine build. JS fallback stays active.`);
}
const cargoVersion = (probe.stdout || "").trim().split("\n")[0];

const buildArgs = ["build", "--release", "--locked", "--manifest-path", manifest];
if (offline) buildArgs.push("--offline");

if (!quiet) console.log(`[build:rust] ${cargoVersion}: building cratelab-engine (release)...`);
const build = spawnSync(cargo, buildArgs, {
  cwd: crateDir,
  stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
  encoding: "utf8",
});
if (build.error || build.status !== 0) {
  const detail = quiet && build.stderr ? `\n${String(build.stderr).trim().slice(-1500)}` : "";
  fail(
    `cargo build failed (${build.error?.message || `exit ${build.status}`})${detail}\n` +
      "[build:rust] The Rust engine is optional; JS analyzer fallback still works. Retry with network access or use --optional to skip."
  );
}

if (!fs.existsSync(builtPath)) {
  fail(`cargo reported success but ${path.relative(root, builtPath)} is missing.`);
}

fs.mkdirSync(outDir, { recursive: true });
fs.copyFileSync(builtPath, outPath);
try {
  fs.chmodSync(outPath, 0o755);
} catch {}

const versionProbe = spawnSync(outPath, ["--version"], { encoding: "utf8", timeout: 5000 });
const version = versionProbe.status === 0 ? (versionProbe.stdout || "").trim() : "cratelab-engine";
const sizeMb = (fs.statSync(outPath).size / (1024 * 1024)).toFixed(2);
console.log(
  `[build:rust] Installed ${version} -> ${path.relative(root, outPath)} (${sizeMb} MB, executable)`
);
