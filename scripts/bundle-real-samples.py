#!/usr/bin/env python3
"""Convert accepted 48 kHz/24-bit sample masters to the bundled 44.1 kHz/16-bit format.

The sourcing workstreams deliver 48 kHz/24-bit WAV masters for audit. The
shipped Core pack keeps its 30 MB budget, so accepted files are converted once
with ffmpeg (SoX resampler + high-pass TPDF dither), verified, and registered in
`docs/core-sample-overrides.json`.

Each override records:
  - sourceFile / sha256: the bundled file the generator must verify
  - auditedSourceFile / auditedSourceSha256: the immutable intake master

Usage:
  python3 scripts/bundle-real-samples.py            # convert all pending overrides
  python3 scripts/bundle-real-samples.py --dry-run  # report without writing
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OVERRIDES_PATH = os.path.join(ROOT, "docs", "core-sample-overrides.json")
GENERATED_PATH = os.path.join(ROOT, "src", "library", "packs", "core", "generated.ts")


def sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_targets() -> dict[str, str]:
    """asset id -> relative pack file path, parsed from generated.ts."""
    targets: dict[str, str] = {}
    with open(GENERATED_PATH, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line.startswith('{"id":'):
                continue
            try:
                obj = json.loads(line.rstrip(","))
            except json.JSONDecodeError:
                continue
            if obj.get("id") and obj.get("file"):
                targets[obj["id"]] = obj["file"]
    return targets


def probe(path: str) -> dict:
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=sample_rate,channels,bits_per_sample,duration,codec_name",
            "-of",
            "json",
            path,
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    stream = json.loads(result.stdout)["streams"][0]
    return {
        "codec": stream.get("codec_name"),
        "sampleRate": int(stream.get("sample_rate", 0)),
        "channels": int(stream.get("channels", 0)),
        "bitsPerSample": int(stream.get("bits_per_sample", 0) or 0),
        "durationSec": float(stream.get("duration", 0.0) or 0.0),
    }


def peak_16bit(path: str) -> float:
    with wave.open(path, "rb") as w:
        width = w.getsampwidth()
        channels = w.getnchannels()
        frames = w.getnframes()
        raw = w.readframes(frames)
    if width != 2:
        raise SystemExit(f"{path}: expected 16-bit PCM after conversion, got {width * 8}-bit")
    peak = 0
    for i in range(0, len(raw), 2 * channels):
        for c in range(channels):
            offset = i + c * 2
            value = int.from_bytes(raw[offset:offset + 2], "little", signed=True)
            magnitude = abs(value)
            if magnitude > peak:
                peak = magnitude
    return peak / 32768.0


def convert(source: str, destination: str) -> None:
    os.makedirs(os.path.dirname(destination), exist_ok=True)
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        tmp_path = tmp.name
    try:
        subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                source,
                "-map",
                "0:a:0",
                "-ac",
                "2" if probe(source)["channels"] > 1 else "1",
                "-ar",
                "44100",
                "-c:a",
                "pcm_s16le",
                "-af",
                "aresample=44100:resampler=soxr:precision=28:dither_method=triangular_hp",
                tmp_path,
            ],
            check=True,
        )
        # Verify before replacing the tracked file.
        info = probe(tmp_path)
        if info["codec"] != "pcm_s16le" or info["sampleRate"] != 44100:
            raise SystemExit(f"{source}: unexpected converted format {info}")
        if info["bitsPerSample"] not in (0, 16):
            raise SystemExit(f"{source}: unexpected converted bit depth {info}")
        peak = peak_16bit(tmp_path)
        if peak <= 0.1 or peak > 0.9999:
            raise SystemExit(f"{source}: converted peak out of range ({peak:.4f})")
        shutil.move(tmp_path, destination)
    finally:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    with open(OVERRIDES_PATH, "r", encoding="utf-8") as f:
        data = json.load(f)
    assets = data.get("assets", {})
    targets = load_targets()
    changed = 0

    for asset_id, entry in sorted(assets.items()):
        target_file = targets.get(asset_id)
        if not target_file:
            raise SystemExit(f"{asset_id}: no generated.ts target file")
        destination = os.path.join(ROOT, "src", "library", "packs", "core", "audio", target_file)
        source_rel = entry.get("sourceFile")
        if not source_rel:
            continue
        source = os.path.join(ROOT, source_rel)
        if os.path.abspath(source) == os.path.abspath(destination):
            continue

        if entry.get("bundledFormat"):
            print(f"skip  {asset_id}: already bundled")
            continue
        if not os.path.exists(source):
            raise SystemExit(f"{asset_id}: source missing: {source_rel}")

        source_hash = sha256_file(source)
        expected = entry.get("sha256")
        if expected and source_hash != expected:
            raise SystemExit(
                f"{asset_id}: source SHA-256 mismatch (expected {expected}, got {source_hash})"
            )

        print(
            f"convert {asset_id}: {source_rel} -> src/library/packs/core/audio/{target_file}"
        )
        if args.dry_run:
            changed += 1
            continue

        convert(source, destination)
        bundled_hash = sha256_file(destination)
        info = probe(destination)
        entry["auditedSourceFile"] = source_rel
        entry["auditedSourceSha256"] = source_hash
        entry["sourceFile"] = f"src/library/packs/core/audio/{target_file}"
        entry["sha256"] = bundled_hash
        entry["bundledFormat"] = {
            "codec": "pcm_s16le",
            "sampleRate": info["sampleRate"],
            "channels": info["channels"],
            "bitsPerSample": 16,
            "durationSec": round(info["durationSec"], 6),
        }
        entry["conversion"] = (
            "ffmpeg aresample=44100 soxr precision=28, dither_method=triangular_hp, "
            "pcm_s16le; audited 48 kHz/24-bit master retained in auditedSourceFile"
        )
        changed += 1

    if not args.dry_run and changed:
        with open(OVERRIDES_PATH, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
            f.write("\n")
    print(f"{'would convert' if args.dry_run else 'converted'} {changed} file(s)")


if __name__ == "__main__":
    main()
