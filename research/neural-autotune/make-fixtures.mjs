#!/usr/bin/env node
/**
 * Rebuilds the neural Auto-Tune research fixtures from owned / public-domain
 * sources. The committed WAVs can also be used directly; this script documents
 * exactly how they were made.
 *
 *   node research/neural-autotune/make-fixtures.mjs
 *
 * Requires ffmpeg with the rubberband filter. No Spotify capture, no product
 * audio, no user uploads.
 */
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const root = process.cwd();
const research = path.join(root, "research", "neural-autotune");
const fixtures = path.join(research, "fixtures");
fs.mkdirSync(fixtures, { recursive: true });

const TWINKLE = {
  url: "https://upload.wikimedia.org/wikipedia/commons/4/4f/Twinkle_Twinkle_Little_Star_-_sung_with_full_lyrics.ogg",
  sha256: "0a9b05a0929699e30cf5f6f124c6e05251ed1505e2a5eb954746e7cd6a6c2f40",
  licence: "CC0-1.0",
  author: "Dcoetzee (Wikimedia Commons)",
};

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function ffmpeg(args) {
  try {
    execFileSync("ffmpeg", ["-y", "-v", "error", ...args], { stdio: "inherit" });
  } catch {
    throw new Error(
      "ffmpeg with the rubberband filter is required to rebuild fixtures. " +
        "The committed WAVs can be used without it."
    );
  }
}

const ogg = path.join(os.tmpdir(), "cratelab-twinkle-source.ogg");
if (!fs.existsSync(ogg)) {
  console.log(`[fixtures] downloading ${TWINKLE.url}`);
  const response = await fetch(TWINKLE.url);
  if (!response.ok) throw new Error(`HTTP ${response.status} for Twinkle source`);
  fs.writeFileSync(ogg, Buffer.from(await response.arrayBuffer()));
}
const oggHash = sha256(ogg);
if (oggHash !== TWINKLE.sha256) {
  throw new Error(`Twinkle source SHA-256 mismatch: ${oggHash}`);
}

const twinkle12 = path.join(fixtures, "twinkle-cc0-12s.wav");
ffmpeg(["-ss", "8", "-t", "12", "-i", ogg, "-ac", "1", "-ar", "44100", "-c:a", "pcm_s16le", twinkle12]);

const owned = [
  ["aah-c3.wav", "aah-c3-detuned40.wav"],
  ["riff-amin.wav", "riff-amin-detuned40.wav"],
];
for (const [source, target] of owned) {
  const sourcePath = path.join(root, "src", "library", "packs", "core", "audio", "vocals", source);
  if (!fs.existsSync(sourcePath)) throw new Error(`Missing owned source ${sourcePath}`);
  ffmpeg([
    "-i",
    sourcePath,
    "-af",
    "rubberband=pitch=1.023373892",
    "-ar",
    "44100",
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    path.join(fixtures, target),
  ]);
}
ffmpeg([
  "-i",
  twinkle12,
  "-af",
  "rubberband=pitch=1.023373892",
  "-ar",
  "44100",
  "-ac",
  "1",
  "-c:a",
  "pcm_s16le",
  path.join(fixtures, "twinkle-cc0-detuned40.wav"),
]);

const manifest = {
  generatedAt: new Date().toISOString(),
  method:
    "+40 cents via ffmpeg rubberband=pitch=1.023373892 (formant-preserving pitch shift, duration unchanged).",
  fixtures: [
    {
      file: "twinkle-cc0-12s.wav",
      licence: TWINKLE.licence,
      author: TWINKLE.author,
      source: TWINKLE.url,
      sourceSha256: TWINKLE.sha256,
      sha256: sha256(twinkle12),
      note: "12 s excerpt starting at 8 s, mono 44.1 kHz, no score annotation claimed.",
    },
    ...owned.map(([source, target]) => ({
      file: target,
      licence: "original",
      author: "CrateLab",
      source: `src/library/packs/core/audio/vocals/${source}`,
      sourceSha256: sha256(
        path.join(root, "src", "library", "packs", "core", "audio", "vocals", source)
      ),
      sha256: sha256(path.join(fixtures, target)),
      note: "Owned CrateLab formant-synthesized vocal, detuned +40 cents for the correction experiment.",
    })),
    {
      file: "twinkle-cc0-detuned40.wav",
      licence: TWINKLE.licence,
      author: TWINKLE.author,
      source: TWINKLE.url,
      sourceSha256: TWINKLE.sha256,
      sha256: sha256(path.join(fixtures, "twinkle-cc0-detuned40.wav")),
      note: "CC0 Twinkle excerpt detuned +40 cents; no score annotation claimed.",
    },
  ],
};
fs.writeFileSync(path.join(fixtures, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log("[fixtures] manifest written");
