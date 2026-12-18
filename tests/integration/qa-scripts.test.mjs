import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = process.cwd();

function run(script, args = []) {
  const res = spawnSync(process.execPath, [path.join(root, "scripts", script), ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 120000,
  });
  assert.equal(res.status, 0, `${script} failed\n${res.stdout}\n${res.stderr}`);
  return res.stdout;
}

test("licence audit passes and reports every catalogue asset/file", () => {
  const report = JSON.parse(run("audit-licenses.mjs", ["--json"]));
  assert.equal(report.ok, true);
  assert.equal(report.errors.length, 0);
  assert.ok(report.packs >= 5);
  assert.ok(report.assets >= 120);
  assert.equal(report.kits, 6);
  assert.ok(report.audioFilesInRepo >= 123);
  assert.ok(report.declaredFiles >= 124);
  assert.equal(report.undeclaredFiles, 0);
  assert.ok(report.licenses.includes("original"));
  for (const license of ["CC0-1.0", "documentation-demo", "original"]) {
    assert.ok(report.fileLicenses.includes(license), `missing file licence ${license}`);
  }
});

test("benchmark runs all pure metrics within budget and reports renderer-only gaps", () => {
  const report = JSON.parse(run("benchmark.mjs", ["--quick", "--json"]));
  assert.equal(report.ok, true, JSON.stringify(report.budgets.filter((b) => !b.ok)));
  const labels = report.results.map((r) => r.label);
  for (const label of [
    "scheduling.math",
    "scheduling.grid",
    "bounce.voice-plan",
    "midi.encode+parse",
    "wav.encode-60s-stereo",
    "project.validate",
    "persistence.json-roundtrip",
    "library.search",
  ]) {
    assert.ok(labels.includes(label), `missing benchmark ${label}`);
  }
  for (const result of report.results) {
    assert.ok(Number.isFinite(result.totalMs) && result.totalMs >= 0);
    assert.ok(result.opsPerSec > 0);
  }
  assert.ok(report.idle.p95LagMs < 500);
  assert.ok(report.memory.heapUsedMb > 0);
  assert.equal(report.memory.audioNodeCount, null);
  const unavailable = report.unavailable.map((u) => u.metric);
  for (const metric of ["ui.idle-cpu", "ui.playback-cpu", "offline.bounce-dsp-time", "audio.node-count"]) {
    assert.ok(unavailable.includes(metric));
  }
  assert.ok(report.budgets.every((b) => typeof b.ok === "boolean"));
});
