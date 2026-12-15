#!/usr/bin/env node
/**
 * Zero-dependency test runner.
 *
 * Bundles the TypeScript test suite with esbuild (already a devDependency) and
 * runs it through Node's built-in `node:test` runner. Keeps CI simple while
 * still exercising the mixer DSP math, WAV encoder, ZIP writer and mix model.
 */
import esbuild from "esbuild";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const outDir = path.join(root, ".tmp-tests");
const outfile = path.join(outDir, "mixer.test.mjs");

fs.mkdirSync(outDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "tests", "mixer.test.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  target: ["node20"],
  outfile,
  sourcemap: "inline",
  logLevel: "warning",
});

const child = spawn(process.execPath, ["--test", outfile], {
  stdio: "inherit",
  env: { ...process.env, NODE_OPTIONS: "" },
});

child.on("exit", (code) => {
  try {
    fs.rmSync(outDir, { recursive: true, force: true });
  } catch {}
  process.exit(code ?? 1);
});
