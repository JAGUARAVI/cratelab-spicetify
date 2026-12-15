#!/usr/bin/env node
/**
 * UX test runner.
 *
 * The project is intentionally dependency-light (no test framework), so the
 * TypeScript test entries are bundled with the existing esbuild devDependency
 * and executed with Node's built-in test runner. `node:test` gives TAP output
 * and a non-zero exit code on failure.
 */

import esbuild from "esbuild";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const rootDir = process.cwd();
const outDir = path.join(rootDir, "dist", "test");
fs.mkdirSync(outDir, { recursive: true });

const entries = ["tests/ux.test.ts", "tests/render.test.tsx", "tests/overlays.test.tsx"];

for (const entry of entries) {
  const outfile = path.join(outDir, `${path.basename(entry).replace(/\.tsx?$/, "")}.mjs`);
  await esbuild.build({
    entryPoints: [path.join(rootDir, entry)],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node18",
    outfile,
    jsx: "automatic",
    loader: { ".css": "text", ".wav": "dataurl" },
    // react-dom/server uses node builtins, so let Node resolve React itself.
    external: ["react", "react-dom", "react-dom/server", "react/jsx-runtime"],
    logLevel: "warning",
    define: { "process.env.NODE_ENV": '"test"' },
  });

  const result = spawnSync(process.execPath, ["--test", outfile], { stdio: "inherit" });
  if ((result.status ?? 1) !== 0) process.exit(result.status ?? 1);
}
