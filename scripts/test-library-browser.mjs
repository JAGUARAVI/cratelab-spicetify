/**
 * Runs the library browser integration suite in headless Firefox.
 *
 * - bundles scripts/library-browser-test.ts with esbuild
 * - serves it from a temporary HTTP server on an ephemeral port
 * - launches Firefox with a throwaway profile
 * - collects the JSON result POSTed by the page
 *
 * Skips (exit 0) when Firefox is not installed so `npm test` stays portable.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const workDir = path.join("/tmp/opencode", `cratelab-browser-test-${Date.now()}`);
fs.mkdirSync(workDir, { recursive: true });

const firefoxCheck = spawnSync("which", ["firefox"], { encoding: "utf8" });
if (firefoxCheck.status !== 0 || !firefoxCheck.stdout.trim()) {
  console.log("SKIP: Firefox is not installed; skipping browser integration tests.");
  process.exit(0);
}
const firefoxBin = firefoxCheck.stdout.trim();

await esbuild.build({
  entryPoints: [path.join(__dirname, "library-browser-test.ts")],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["firefox115"],
  loader: { ".wav": "dataurl" },
  outfile: path.join(workDir, "bundle.mjs"),
  logLevel: "error",
});

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>CrateLab library browser tests</title>
<style>html,body{margin:0;background:#0b0c10;color:#ddd;font-family:system-ui,sans-serif}</style>
</head><body>
<script type="module" src="/bundle.mjs"></script>
</body></html>`;
fs.writeFileSync(path.join(workDir, "index.html"), html);

let resolveResult;
const resultPromise = new Promise((resolve) => {
  resolveResult = resolve;
});

const server = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/result") {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 5 * 1024 * 1024) req.destroy();
    });
    req.on("end", () => {
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        parsed = { passed: 0, failed: 1, results: [{ name: "report", ok: false, error: "bad JSON" }] };
      }
      fs.writeFileSync(path.join(workDir, "result.json"), JSON.stringify(parsed, null, 2));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
      resolveResult(parsed);
    });
    return;
  }
  if (req.url === "/" || req.url === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(html);
    return;
  }
  if (req.url === "/bundle.mjs") {
    res.writeHead(200, { "Content-Type": "text/javascript" });
    fs.createReadStream(path.join(workDir, "bundle.mjs")).pipe(res);
    return;
  }
  res.writeHead(404);
  res.end("not found");
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const url = `http://127.0.0.1:${port}/`;
console.log(`Running library browser tests at ${url}`);

const profileDir = path.join(workDir, "firefox-profile");
fs.mkdirSync(profileDir, { recursive: true });
const firefox = spawn(
  firefoxBin,
  ["--headless", "--no-remote", "--profile", profileDir, "--window-size=1280,900", url],
  { stdio: ["ignore", "ignore", "ignore"] }
);

const timeout = new Promise((_, reject) =>
  setTimeout(() => reject(new Error("Timed out waiting for browser test results (90s).")), 90000)
);

let exitCode = 0;
try {
  const result = await Promise.race([resultPromise, timeout]);
  console.log("");
  for (const r of result.results) {
    console.log(
      `  ${r.ok ? "✓" : "✗"} ${r.name}${r.detail ? ` (${r.detail})` : ""}${
        r.error ? `\n      ${r.error}` : ""
      }`
    );
  }
  console.log(`\n${result.passed} passed, ${result.failed} failed.`);
  if (result.failed > 0) exitCode = 1;
} catch (err) {
  console.error(String(err?.message || err));
  exitCode = 1;
} finally {
  try {
    firefox.kill("SIGKILL");
  } catch {}
  server.close();
}

process.exit(exitCode);
