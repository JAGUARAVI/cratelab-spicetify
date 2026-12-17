#!/usr/bin/env node
/**
 * Downloads and verifies the neural Auto-Tune research models.
 *
 *   node research/neural-autotune/fetch-models.mjs
 *   node research/neural-autotune/fetch-models.mjs --skip-noncommercial
 *
 * Weights are written to `research/neural-autotune/models/` (git-ignored) and
 * pinned by SHA-256 in `src/autotune/neural/models.ts`. This script never
 * installs Spicetify, reloads Spotify, or uploads audio.
 */
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const research = path.join(root, "research", "neural-autotune");
const modelDir = path.join(research, "models");
fs.mkdirSync(modelDir, { recursive: true });
const skipNonCommercial = process.argv.includes("--skip-noncommercial");

const MODELS = [
  {
    id: "swiftf0",
    url: "https://raw.githubusercontent.com/lars76/swift-f0/main/swift_f0/model.onnx",
    dest: "swiftf0-model.onnx",
    sha256: "6385e8c2ebc3872e82c9ff5946228de44cd3be77a750ea53698b7dbfe94b0a22",
    licence: "MIT",
    commercialUse: true,
  },
  {
    id: "chiaki-vocoder",
    url: "https://github.com/chiakich/chiaki-vocoder/releases/download/v2026.12.1/chiaki_vocoder_2026.12.1.onnx",
    dest: "chiaki_vocoder_2026.12.1.onnx",
    sha256: "3880a7bf207da0f02b1f33c5db790f00e62a1cf15789d80298a3652e1fed71eb",
    licence: "Apache-2.0",
    commercialUse: true,
  },
  {
    id: "pc-nsf-hifigan",
    url: "https://github.com/openvpi/vocoders/releases/download/pc-nsf-hifigan-44.1k-hop512-128bin-2025.02/pc_nsf_hifigan_44.1k_hop512_128bin_2025.02.oudep",
    archiveMember: "pc_nsf_hifigan_44.1k_hop512_128bin_2025.02.onnx",
    dest: "pc_nsf_hifigan_44.1k_hop512_128bin_2025.02.onnx",
    sha256: "b297c0c790dbcfe6b2123d87cc20bf8718969f91ffa3170a198c8fb53686155d",
    licence: "CC-BY-NC-SA-4.0",
    commercialUse: false,
  },
];

const FILES = [
  {
    url: "https://raw.githubusercontent.com/lars76/swift-f0/main/LICENSE",
    dest: "SWIFTF0-LICENSE",
    licence: "MIT",
  },
  {
    url: "https://raw.githubusercontent.com/chiakich/chiaki-vocoder/main/LICENSE",
    dest: "CHIAKI-LICENSE",
    licence: "Apache-2.0",
  },
  {
    url: "https://raw.githubusercontent.com/chiakich/chiaki-vocoder/main/NOTICE.txt",
    dest: "CHIAKI-NOTICE",
    licence: "Apache-2.0",
  },

];

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

async function download(url, dest) {
  if (fs.existsSync(dest)) {
    console.log(`[models] exists: ${path.basename(dest)}`);
    return;
  }
  console.log(`[models] downloading ${url}`);
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(dest, bytes);
}

async function fetchModel(spec) {
  const target = path.join(modelDir, spec.dest);
  if (fs.existsSync(target) && sha256(target) === spec.sha256) {
    console.log(`[models] verified: ${spec.dest}`);
    return { ...spec, bytes: fs.statSync(target).size, verified: true };
  }
  if (spec.archiveMember) {
    const archive = path.join(modelDir, `${spec.id}.download`);
    await download(spec.url, archive);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-model-"));
    try {
      execFileSync("unzip", ["-o", archive, spec.archiveMember, "-d", tmpDir], {
        stdio: "ignore",
      });
      fs.copyFileSync(path.join(tmpDir, spec.archiveMember), target);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(archive, { force: true });
    }
  } else {
    await download(spec.url, target);
  }
  const digest = sha256(target);
  if (digest !== spec.sha256) {
    throw new Error(
      `SHA-256 mismatch for ${spec.dest}: expected ${spec.sha256}, got ${digest}`
    );
  }
  console.log(`[models] verified: ${spec.dest} (${(fs.statSync(target).size / 1048576).toFixed(2)} MB)`);
  return { ...spec, bytes: fs.statSync(target).size, verified: true };
}

const installed = [];
for (const spec of MODELS) {
  if (!spec.commercialUse && skipNonCommercial) {
    console.log(`[models] skipping non-commercial ${spec.id}`);
    continue;
  }
  installed.push(await fetchModel(spec));
}
for (const file of FILES) {
  const target = path.join(modelDir, file.dest);
  await download(file.url, target);
}
for (const file of FILES) {
  const target = path.join(modelDir, file.dest);
  if (!fs.existsSync(target)) continue;
  const text = fs.readFileSync(target, "utf8");
  if (!/license|licence|apache|mit|creative commons|noncommercial|non-commercial/i.test(text)) {
    console.warn(`[models] ${file.dest} does not look like a licence/notice file.`);
  }
}

// The OpenVPI repository code is AGPL-3.0, but the released weights are
// separately licensed CC BY-NC-SA 4.0. Record the weights statement rather
// than downloading the repository's AGPL code licence as if it covered them.
if (!skipNonCommercial) {
  fs.writeFileSync(
    path.join(modelDir, "PC-NSF-WEIGHTS-LICENSE.txt"),
    [
      "PC-NSF-HiFiGAN 2025.02 model weights",
      "Author/project: OpenVPI / DiffSinger Community Vocoders",
      "Licence: CC BY-NC-SA 4.0",
      "Statement: https://github.com/openvpi/vocoders/releases/tag/pc-nsf-hifigan-44.1k-hop512-128bin-2025.02",
      "Licence text: https://creativecommons.org/licenses/by-nc-sa/4.0/",
      "",
      "The openvpi/vocoders repository source code is AGPL-3.0. CrateLab uses",
      "only the ONNX weights in this research harness and does not copy or link",
      "the AGPL source code.",
      "",
      "Non-commercial: this model is gated behind an explicit",
      "cratelab.neural-autotune.allow-noncommercial opt-in and is not part of",
      "the shipping CrateLab bundle.",
    ].join("\n")
  );
}

fs.writeFileSync(
  path.join(modelDir, "manifest.json"),
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      note: "Research weights are not part of the CrateLab production bundle.",
      models: installed.map((spec) => ({
        id: spec.id,
        file: spec.dest,
        bytes: spec.bytes,
        sha256: spec.sha256,
        licence: spec.licence,
        commercialUse: spec.commercialUse,
        url: spec.url,
      })),
    },
    null,
    2
  )
);
console.log("[models] manifest written");
