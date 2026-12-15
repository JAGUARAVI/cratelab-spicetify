#!/usr/bin/env node
/**
 * Runs the multi-sample verification harness:
 *   1. bundle the TypeScript harness (shared scheduling code) with esbuild,
 *   2. execute it in Node (no Web Audio needed).
 *
 * `npm test` / `npm run test:multisample`.
 */

import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outfile = path.join(root, "tests", ".tmp", "multisample-harness.mjs");

fs.mkdirSync(path.dirname(outfile), { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "tests", "multisample", "harness.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: ["node18"],
  outfile,
  logLevel: "warning",
});

const run = spawnSync(process.execPath, [outfile], {
  cwd: root,
  stdio: "inherit",
});

if (run.error) {
  console.error(run.error);
  process.exit(1);
}
process.exit(run.status ?? 1);
