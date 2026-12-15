import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = process.cwd();
const dist = path.join(root, "dist");

function run(cmd, args) {
  const res = spawnSync(cmd, args, { cwd: root, encoding: "utf8", timeout: 120000 });
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed (${res.status})\n${res.stdout}\n${res.stderr}`);
  }
  return res;
}

test("npm run build produces every distributable and the manifest is valid", () => {
  fs.rmSync(dist, { recursive: true, force: true });
  run(process.execPath, ["scripts/build.mjs"]);

  const appDir = path.join(dist, "cratelab");
  const manifestPath = path.join(appDir, "manifest.json");
  const appJs = path.join(appDir, "index.js");
  const extJs = path.join(dist, "extensions", "cratelab-ext.js");
  const devJs = path.join(dist, "dev", "dev-bundle.js");
  const popoutHtml = path.join(appDir, "app", "index.html");
  const popoutJs = path.join(appDir, "app", "dev-bundle.js");
  const hub = path.join(appDir, "server", "audio-capture-server.mjs");
  const mcp = path.join(appDir, "server", "cratelab-mcp-server.mjs");

  for (const file of [manifestPath, appJs, extJs, devJs, popoutHtml, popoutJs, hub, mcp]) {
    assert.ok(fs.existsSync(file), `missing build artifact: ${path.relative(root, file)}`);
    assert.ok(fs.statSync(file).size > 0, `empty build artifact: ${file}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.name, "CrateLab");
  assert.ok(manifest.icon.includes("<svg"));
  assert.ok(manifest["active-icon"].includes("#1db954"));

  const html = fs.readFileSync(popoutHtml, "utf8");
  assert.match(html, /CrateLab Studio/);
  assert.match(html, /\/app\/dev-bundle\.js/);

  // Bundled servers must stay syntactically valid in dist.
  run(process.execPath, ["--check", hub]);
  run(process.execPath, ["--check", mcp]);

  const mcpSrc = fs.readFileSync(mcp, "utf8");
  const start = mcpSrc.indexOf("const TOOLS = [");
  const end = mcpSrc.indexOf("\n];", start);
  const toolCount = [...mcpSrc.slice(start, end).matchAll(/\n    name: "([^"]+)"/g)].length;
  assert.ok(toolCount >= 70, `dist MCP server must ship every tool (got ${toolCount})`);

  // The app is bundled for Spotify's Chromium and must not ship node builtins.
  const appBundle = fs.readFileSync(appJs, "utf8");
  assert.ok(appBundle.length > 10000);
  assert.doesNotMatch(appBundle, /require\(["']node:/);

  // Zero runtime dependencies: the build must be self-contained.
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.deepEqual(pkg.dependencies || {}, {});
});
