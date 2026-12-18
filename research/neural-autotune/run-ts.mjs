#!/usr/bin/env node
/**
 * Bundles a TypeScript research script with the repo's esbuild and runs it in
 * Node. Keeps research dependencies (`onnxruntime-node`) outside the app
 * bundle and avoids adding a TS runtime to the product.
 *
 * Usage: node research/neural-autotune/run-ts.mjs scripts/bench-f0.ts [args...]
 */
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = process.cwd();
const entries = process.argv.slice(2);
if (entries.length === 0) {
  console.error("usage: node research/neural-autotune/run-ts.mjs <script.ts> [args...]");
  process.exit(1);
}
const entry = path.resolve(root, "research/neural-autotune", entries[0]);
const outDir = path.join(root, "research", "neural-autotune", ".tmp");
fs.mkdirSync(outDir, { recursive: true });
const outfile = path.join(outDir, "script.mjs");
await esbuild.build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: ["node20"],
  external: ["onnxruntime-node"],
  sourcemap: "inline",
  loader: { ".wav": "dataurl", ".css": "text" },
  logLevel: "warning",
});
const result = spawnSync(process.execPath, [outfile, ...entries.slice(1)], {
  stdio: "inherit",
  cwd: root,
});
process.exit(result.status ?? 1);
