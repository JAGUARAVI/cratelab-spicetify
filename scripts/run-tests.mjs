#!/usr/bin/env node
/**
 * Zero-extra-dependency test runner.
 *
 * Test sources are TypeScript (unit modules) and plain .mjs (process-level MCP /
 * build integration). esbuild — already a devDependency for the app build —
 * bundles each TS test to a plain ESM file, then Node's built-in test runner
 * executes everything. No Jest/Vitest, no ts-node.
 */
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const testsDir = path.join(root, "tests");
const outDir = path.join(root, ".test-dist");

if (!fs.existsSync(testsDir)) {
  console.error("[test] tests/ directory is missing.");
  process.exit(1);
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const entries = fs
  .readdirSync(testsDir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && /\.test\.(ts|mjs)$/.test(e.name))
  .map((e) => path.join(e.parentPath || e.path, e.name));

if (entries.length === 0) {
  console.error("[test] No tests found under tests/");
  process.exit(1);
}

let bundled = 0;
for (const entry of entries) {
  const rel = path.relative(testsDir, entry);
  const outfile = path.join(outDir, rel.replace(/\.test\.ts$/, ".test.mjs"));
  fs.mkdirSync(path.dirname(outfile), { recursive: true });

  if (entry.endsWith(".mjs")) {
    fs.copyFileSync(entry, outfile);
    continue;
  }

  await esbuild.build({
    absWorkingDir: root,
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    sourcemap: "inline",
    loader: { ".wav": "dataurl", ".css": "text" },
    logLevel: "warning",
    external: ["node:*"],
  });
  bundled++;
}

console.log(`[test] prepared ${entries.length} test file(s) (${bundled} bundled from TypeScript) -> .test-dist/`);

const extra = process.argv.slice(2);
const args = ["--test", "--test-concurrency=1", "--test-reporter=spec", ...extra, outDir];
const child = spawn(process.execPath, args, {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, CRATELAB_TEST: "1" },
});

child.on("exit", (code, signal) => {
  if (signal) {
    console.error(`[test] runner terminated by ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 1);
});
