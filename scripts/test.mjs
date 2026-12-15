#!/usr/bin/env node
/**
 * Zero-dependency test runner.
 *
 * Bundles every test file under src/ with the project's existing esbuild
 * devDependency (Node platform, ESM) into `dist/test/`, then runs the files
 * with Node's built-in test runner. This keeps the DAW itself dependency-free
 * while giving the arrangement/MIDI/automation core real unit coverage.
 */
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const rootDir = process.cwd();
const outDir = path.join(rootDir, "dist", "test");
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const testFiles = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && /\.test\.tsx?$/.test(entry.name)) testFiles.push(full);
  }
}
walk(path.join(rootDir, "src"));
walk(path.join(rootDir, "tests"));

if (testFiles.length === 0) {
  console.error("[CrateLab Tests] No *.test.ts files found.");
  process.exit(1);
}

await esbuild.build({
  entryPoints: testFiles,
  outdir: outDir,
  bundle: true,
  platform: "node",
  format: "esm",
  target: ["node18"],
  jsx: "automatic",
  loader: { ".wav": "dataurl", ".css": "text" },
  sourcemap: "inline",
  logLevel: "warning",
  // React is CJS; keep it external so Node's loader handles the interop instead
  // of esbuild inlining `require("stream")` into an ESM bundle.
  external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"],
});

// esbuild preserves subdirectories relative to the common base ("src"), so the
// bundled tests land in dist/test/<dir>/<name>.test.js.
const bundled = [];
function collect(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collect(full);
    else if (entry.isFile() && entry.name.endsWith(".test.js")) bundled.push(full);
  }
}
collect(outDir);

console.log(`[CrateLab Tests] Running ${bundled.length} bundled test file(s)...`);
const result = spawnSync(process.execPath, ["--test", ...bundled], {
  stdio: "inherit",
  cwd: rootDir,
});
process.exit(result.status ?? 1);
