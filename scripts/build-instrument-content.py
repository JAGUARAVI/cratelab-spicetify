#!/usr/bin/env python3
"""
Builds CrateLab's bundled multi-sample instrument content from real, CC0
recordings. This script is a *development* tool: the processed 32 kHz WAVs and
the generated TypeScript catalogue are committed, so `npm run build` never needs
the source libraries or this script.

Sources (all Creative Commons CC0 1.0):
  * FreePats Upright Piano KW           https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html
  * FreePats Spanish Classical Guitar   https://freepats.zenvoid.org/Guitar/acoustic-guitar.html
  * FreePats Kalimba                    https://freepats.zenvoid.org/Ethnic/kalimba.html
  * FreePats Bagpipe                    https://freepats.zenvoid.org/Ethnic/bagpipe.html
  * VSCO 2 Community Edition            https://github.com/sgossner/VSCO-2-CE  (CC0-1.0)

Usage:
  python3 scripts/build-instrument-content.py \
    --piano-root /path/to/UprightPianoKW-SFZ-20220221 \
    --guitar-root /path/to/SpanishClassicalGuitar-SFZ-20190618 \
    --kalimba-root /path/to/Kalimba-SFZ-20190723 \
    --bagpipe-root "/path/to/Bagpipe-small-SFZ+WAV-20260806" \
    --vsco-root /path/to/VSCO-2-CE

Every emitted file is 16-bit PCM mono at 32 kHz. Level is normalised per
instrument (one common gain for all its layers, so velocity dynamics survive).
Sustained instruments get a pre-baked equal-power loop: the last `crossfade`
samples cross-fade into the audio immediately before the loop start, so a
sample-accurate AudioBufferSourceNode loop is click-free without runtime
crossfading. The generated metadata records exact loop points and provenance.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import struct
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from scipy import signal
from scipy.io import wavfile

SR = 32_000
ROOT = Path(__file__).resolve().parent.parent
OUT_AUDIO = ROOT / "src" / "instruments" / "content" / "audio"
OUT_GENERATED = ROOT / "src" / "instruments" / "content" / "generated.ts"
OUT_PROVENANCE = ROOT / "src" / "instruments" / "content" / "provenance.json"

# ---------------------------------------------------------------------------
# Source declarations
# ---------------------------------------------------------------------------


@dataclass
class SourceSpec:
    key: str
    instrument: str
    note: int                    # MIDI note the source is mapped to
    velocity_low: int
    velocity_high: int
    rotate: int
    source_file: str
    author: str
    source_url: str
    license: str = "CC0-1.0"
    tune_cents: float = 0.0
    duration: float = 3.5        # seconds kept after onset
    loop: bool = False
    loop_start_frac: float = 0.45
    crossfade_ms: float = 45.0
    gain_db: float = 0.0


def note_number(name: str) -> int:
    m = re.fullmatch(r"([A-G])([#b]?)(-?\d+)", name)
    if not m:
        raise ValueError(f"bad note name {name!r}")
    letter, accidental, octave = m.groups()
    base = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}[letter]
    if accidental == "#":
        base += 1
    elif accidental == "b":
        base -= 1
    return (int(octave) + 1) * 12 + base


PIANO_AUTHOR = "Gonzalo, Roberto (FreePats)"
PIANO_URL = "https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html"
GUITAR_AUTHOR = "Roberto (FreePats)"
GUITAR_URL = "https://freepats.zenvoid.org/Guitar/acoustic-guitar.html"
KALIMBA_AUTHOR = "Xavimart, Gonzalo, Roberto (FreePats)"
KALIMBA_URL = "https://freepats.zenvoid.org/Ethnic/kalimba.html"
BAGPIPE_AUTHOR = "Gilles Sadowski (FreePats); bagpipe by Remy Dubois and Olle Geris"
BAGPIPE_URL = "https://freepats.zenvoid.org/Ethnic/bagpipe.html"
VSCO_AUTHOR = "Sam Gossner, Simon Dalzell; sample cutting Elan Hickler (VSCO 2 CE)"
VSCO_URL = "https://github.com/sgossner/VSCO-2-CE"

PIANO_NOTES = ["C2", "F#2", "C3", "F#3", "A3", "D#4", "F#4", "C5"]
VIOLIN_NOTES = ["G2", "D3", "A3", "E4", "B4"]
CELLO_NOTES = ["G1", "D2", "A2"]
TRUMPET_NOTES = ["F2", "C3", "G3", "D4"]
HORN_NOTES = ["D2", "F2", "A2", "C3"]
GUITAR_NOTES = ["E2", "A2", "D3", "G3", "E4"]
KALIMBA_NOTES = [("F3", "F3_01.wav", "F3_03.wav", 0.0),
                 ("C4", "1_01.wav", "1_02.wav", 25.0),
                 ("D#4", "2_01.wav", "2_02.wav", 5.0),
                 ("E4", "3_01.wav", "3_02.wav", -40.0)]
BAGPIPE_NOTES = [("G4", "G4_31.wav", 36.0), ("A4", "A4_31.wav", 30.0),
                 ("B4", "B4_31.wav", 43.0), ("C5", "C5_32.wav", 35.0)]


def build_specs(args: argparse.Namespace) -> list[SourceSpec]:
    specs: list[SourceSpec] = []

    piano_dir = Path(args.piano_root)
    for name in PIANO_NOTES:
        midi = note_number(name)
        for layer, (suffix, lo, hi) in enumerate((("vL", 1, 80), ("vH", 81, 127))):
            path = next(piano_dir.rglob(f"{name}{suffix}.wav"), None)
            if path is None:
                raise FileNotFoundError(f"piano source {name}{suffix}.wav under {piano_dir}")
            specs.append(SourceSpec(
                key=f"piano.{name}.{'soft' if layer == 0 else 'hard'}",
                instrument="piano",
                note=midi,
                velocity_low=lo,
                velocity_high=hi,
                rotate=0,
                source_file=str(path),
                author=PIANO_AUTHOR,
                source_url=PIANO_URL,
                duration=4.0,
                loop=False,
            ))

    vsco = Path(args.vsco_root)
    for name in VIOLIN_NOTES:
        midi = note_number(name)
        for layer, (v, lo, hi) in enumerate((("v1", 1, 80), ("v2", 81, 127))):
            path = vsco / "Strings" / "Violin Section" / "susVib" / f"VlnEns_susVib_{name}_{v}.wav"
            if not path.exists():
                raise FileNotFoundError(path)
            specs.append(SourceSpec(
                key=f"violin.{name}.{'soft' if layer == 0 else 'hard'}",
                instrument="violin",
                note=midi,
                velocity_low=lo,
                velocity_high=hi,
                rotate=0,
                source_file=str(path),
                author=VSCO_AUTHOR,
                source_url=VSCO_URL,
                duration=3.5,
                loop=True,
                loop_start_frac=0.46,
            ))
    for name in CELLO_NOTES:
        midi = note_number(name)
        for layer, (v, lo, hi) in enumerate((("v1", 1, 80), ("v3", 81, 127))):
            path = vsco / "Strings" / "Cello Section" / "susvib" / f"susvib_{name}_{v}_1.wav"
            if not path.exists():
                raise FileNotFoundError(path)
            specs.append(SourceSpec(
                key=f"cello.{name}.{'soft' if layer == 0 else 'hard'}",
                instrument="cello",
                note=midi,
                velocity_low=lo,
                velocity_high=hi,
                rotate=0,
                source_file=str(path),
                author=VSCO_AUTHOR,
                source_url=VSCO_URL,
                duration=3.5,
                loop=True,
                loop_start_frac=0.46,
            ))
    for name in TRUMPET_NOTES:
        midi = note_number(name)
        for layer, (v, lo, hi) in enumerate((("v1", 1, 80), ("v3", 81, 127))):
            path = vsco / "Brass" / "Trumpet" / "sus" / f"Sum_SHTrumpet_sus_{name}_{v}_rr1.wav"
            if not path.exists():
                raise FileNotFoundError(path)
            specs.append(SourceSpec(
                key=f"trumpet.{name}.{'soft' if layer == 0 else 'hard'}",
                instrument="trumpet",
                note=midi,
                velocity_low=lo,
                velocity_high=hi,
                rotate=0,
                source_file=str(path),
                author=VSCO_AUTHOR,
                source_url=VSCO_URL,
                duration=3.5,
                loop=True,
                loop_start_frac=0.46,
            ))
    for name in HORN_NOTES:
        midi = note_number(name)
        for layer, (v, lo, hi) in enumerate((("v1", 1, 80), ("v3", 81, 127))):
            path = vsco / "Brass" / "F Horn" / "sus" / f"MOHorn_sus_{name}_{v}_1.wav"
            if not path.exists():
                raise FileNotFoundError(path)
            specs.append(SourceSpec(
                key=f"horn.{name}.{'soft' if layer == 0 else 'hard'}",
                instrument="horn",
                note=midi,
                velocity_low=lo,
                velocity_high=hi,
                rotate=0,
                source_file=str(path),
                author=VSCO_AUTHOR,
                source_url=VSCO_URL,
                duration=3.5,
                loop=True,
                loop_start_frac=0.46,
            ))

    guitar_dir = Path(args.guitar_root)
    for name in GUITAR_NOTES:
        midi = note_number(name)
        path = next(guitar_dir.rglob(f"{name}.wav"), None)
        if path is None:
            raise FileNotFoundError(f"guitar source {name}.wav under {guitar_dir}")
        specs.append(SourceSpec(
            key=f"guitar.{name}",
            instrument="guitar",
            note=midi,
            velocity_low=1,
            velocity_high=127,
            rotate=0,
            source_file=str(path),
            author=GUITAR_AUTHOR,
            source_url=GUITAR_URL,
            duration=3.0,
            loop=False,
        ))

    kalimba_dir = Path(args.kalimba_root)
    for name, f1, f2, tune in KALIMBA_NOTES:
        midi = note_number(name)
        for rr, fname in enumerate((f1, f2)):
            path = kalimba_dir / "samples" / fname
            if not path.exists():
                raise FileNotFoundError(path)
            specs.append(SourceSpec(
                key=f"kalimba.{name}.rr{rr + 1}",
                instrument="kalimba",
                note=midi,
                velocity_low=1,
                velocity_high=127,
                rotate=rr,
                source_file=str(path),
                author=KALIMBA_AUTHOR,
                source_url=KALIMBA_URL,
                tune_cents=tune,
                duration=1.8,
                loop=False,
            ))

    bagpipe_dir = Path(args.bagpipe_root)
    for name, fname, tune in BAGPIPE_NOTES:
        midi = note_number(name)
        path = bagpipe_dir / "samples" / "small" / fname
        if not path.exists():
            raise FileNotFoundError(path)
        specs.append(SourceSpec(
            key=f"bagpipe.{name}",
            instrument="bagpipe",
            note=midi,
            velocity_low=1,
            velocity_high=127,
            rotate=0,
            source_file=str(path),
            author=BAGPIPE_AUTHOR,
            source_url=BAGPIPE_URL,
            tune_cents=tune,
            duration=3.5,
            loop=True,
            loop_start_frac=0.4,
            crossfade_ms=60.0,
        ))
    return specs


# ---------------------------------------------------------------------------
# Audio helpers
# ---------------------------------------------------------------------------


def read_audio(path: Path) -> np.ndarray:
    """Decodes any source WAV to mono float32 at SR using ffmpeg."""
    cmd = [
        "ffmpeg", "-v", "error", "-i", str(path),
        "-f", "f32le", "-acodec", "pcm_f32le", "-ac", "1", "-ar", str(SR), "-",
    ]
    raw = subprocess.run(cmd, check=True, capture_output=True).stdout
    if not raw:
        raise RuntimeError(f"ffmpeg returned no audio for {path}")
    return np.frombuffer(raw, dtype="<f4").copy()


def highpass(x: np.ndarray, cutoff: float = 30.0) -> np.ndarray:
    sos = signal.butter(2, cutoff / (SR / 2), btype="highpass", output="sos")
    return signal.sosfilt(sos, x).astype(np.float32)


def find_onset(x: np.ndarray, threshold_db: float = -52.0) -> int:
    threshold = 10 ** (threshold_db / 20)
    onset = 0
    for i in range(0, max(0, len(x) - 8), 8):
        if np.max(np.abs(x[i:i + 8])) > threshold:
            onset = i
            break
    return max(0, onset - int(0.008 * SR))


def make_loop(x: np.ndarray, start_frac: float, crossfade_ms: float) -> tuple[np.ndarray, int, int, float]:
    """Pre-bakes an equal-power crossfade loop and returns (audio, start, end, seam error)."""
    n = len(x)
    fade = max(8, int(SR * crossfade_ms / 1000))
    loop_start = int(n * start_frac)
    loop_start = max(loop_start, fade + int(0.2 * SR))
    loop_start = min(loop_start, n - int(0.35 * SR))
    if loop_start <= fade or n - loop_start < int(0.25 * SR):
        raise ValueError("sample too short for the requested loop")
    head = x[loop_start - fade:loop_start].copy()
    tail = x[n - fade:n].copy()
    phase = (np.arange(fade, dtype=np.float32) + 0.5) / fade
    w = np.sin(phase * (math.pi / 2))  # equal-power fade-in
    x = x.copy()
    x[n - fade:n] = tail * (1.0 - w) + head * w
    # Seam: last sample should be close to the sample at loop_start, and the
    # slope should point the same way. The pre-baked head ends at x[loop_start-1].
    seam = float(abs(x[n - 1] - x[loop_start - 1]))
    # Small linear ramp over the last 8 samples guarantees no single-sample jump
    # if the fade was shorter than one period (very high notes).
    x[n - 8:n] = np.linspace(x[n - 8], x[loop_start - 1], 8, dtype=np.float32)
    return x, loop_start, n, seam


def write_wav(path: Path, x: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    clipped = np.clip(x, -1.0, 1.0)
    pcm = np.round(clipped * 32767.0).astype(np.int16)
    wavfile.write(path, SR, pcm)


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--piano-root", required=True)
    ap.add_argument("--guitar-root", required=True)
    ap.add_argument("--kalimba-root", required=True)
    ap.add_argument("--bagpipe-root", required=True)
    ap.add_argument("--vsco-root", required=True)
    args = ap.parse_args()

    specs = build_specs(args)
    by_instrument: dict[str, list[SourceSpec]] = {}
    for spec in specs:
        by_instrument.setdefault(spec.instrument, []).append(spec)

    OUT_AUDIO.mkdir(parents=True, exist_ok=True)
    records: list[dict] = []

    for instrument, group in by_instrument.items():
        # Load and normalise all layers with one common gain so the recorded
        # velocity dynamics are preserved.
        loaded: dict[str, np.ndarray] = {}
        for spec in group:
            audio = highpass(read_audio(Path(spec.source_file)))
            onset = find_onset(audio)
            keep = audio[onset:]
            need = int(spec.duration * SR) + (int(SR * spec.crossfade_ms / 1000) if spec.loop else 0)
            if len(keep) < need:
                # Sustained sources are longer than 3.5 s; very high piano notes
                # may decay early, so pad the tail rather than fabricate content.
                pad = np.zeros(need - len(keep), dtype=np.float32)
                keep = np.concatenate([keep, pad])
            audio = keep[:need].copy()
            if not spec.loop:
                fade = min(len(audio), int(0.03 * SR))
                audio[len(audio) - fade:] *= np.linspace(1.0, 0.0, fade, dtype=np.float32)
            loaded[spec.key] = audio
        # Balance velocity layers by RMS: soft layers in the VSCO sources were
        # recorded 6-13 dB quieter than the loud layers. Without makeup the
        # soft layer would be inaudible at low velocities. Keep the soft layer
        # 4.4 dB below the loud one (0.6x RMS) so dynamics still read.
        layer_rms: dict[int, list[float]] = {}
        for spec in group:
            audio = loaded[spec.key]
            layer_rms.setdefault(spec.velocity_low, []).append(
                float(np.sqrt(np.mean(np.square(audio))))
            )
        medians = {lo: float(np.median(v)) for lo, v in layer_rms.items()}
        loudest = max(medians.values())
        soft_layer = min(medians)
        for spec in group:
            target_rms = loudest * 0.6 if spec.velocity_low == soft_layer else medians[spec.velocity_low]
            gain = target_rms / max(1e-6, medians[spec.velocity_low])
            gain = min(4.0, max(0.25, gain))  # cap at +12 dB
            if abs(gain - 1.0) > 0.01:
                loaded[spec.key] = loaded[spec.key] * gain

        peak = max(float(np.max(np.abs(x))) for x in loaded.values())
        if peak <= 1e-6:
            raise RuntimeError(f"{instrument}: silent source audio")
        target = 10 ** (-1.5 / 20)  # -1.5 dBFS for the loudest layer
        common_gain = target / peak if peak > 0 else 1.0

        for spec in group:
            audio = loaded[spec.key] * common_gain * (10 ** (spec.gain_db / 20))
            loop_start = 0
            loop_end = 0
            seam = 0.0
            if spec.loop:
                audio, loop_start, loop_end, seam = make_loop(
                    audio, spec.loop_start_frac, spec.crossfade_ms
                )
            rel = Path("audio") / instrument / f"{spec.key.split('.', 1)[1]}.wav"
            path = ROOT / "src" / "instruments" / "content" / rel
            write_wav(path, audio)
            info = wavfile.read(path)
            frames = len(info[1])
            rms = float(np.sqrt(np.mean(np.square(info[1].astype(np.float32) / 32768.0))))
            records.append({
                "key": spec.key,
                "instrument": spec.instrument,
                "file": str(rel).replace(os.sep, "/"),
                "rootNote": spec.note,
                "velocityLow": spec.velocity_low,
                "velocityHigh": spec.velocity_high,
                "roundRobin": spec.rotate,
                "tuneCents": spec.tune_cents,
                "loop": spec.loop,
                "loopStartSec": round(loop_start / SR, 6) if spec.loop else None,
                "loopEndSec": round(loop_end / SR, 6) if spec.loop else None,
                "loopCrossfadeMs": spec.crossfade_ms if spec.loop else 0,
                "seamError": round(seam, 8),
                "durationSec": round(frames / SR, 6),
                "sampleRate": SR,
                "channels": 1,
                "sizeBytes": path.stat().st_size,
                "rms": round(rms, 5),
                "sha256": sha256(path),
                "sourceFile": Path(spec.source_file).name,
                "sourceName": Path(spec.source_file).name,
                "sourceUrl": spec.source_url,
                "author": spec.author,
                "license": spec.license,
                "processing": (
                    f"trim onset, high-pass 30 Hz, common gain to -1.5 dBFS, "
                    f"mono 32 kHz 16-bit"
                    + (f", pre-baked equal-power loop ({spec.crossfade_ms:.0f} ms crossfade)"
                       if spec.loop else ", 30 ms tail fade")
                ),
            })

    records.sort(key=lambda r: (r["instrument"], r["rootNote"], r["velocityLow"], r["roundRobin"]))
    OUT_PROVENANCE.write_text(json.dumps({
        "version": 1,
        "generatedAt": "2026-12-17",
        "sampleRate": SR,
        "bitsPerSample": 16,
        "channels": 1,
        "note": "Real CC0 recordings, edited for CrateLab. Regenerate with scripts/build-instrument-content.py.",
        "files": records,
    }, indent=2) + "\n")

    # TypeScript catalogue: imports every WAV as a data URL (same mechanism the
    # built-in sample library uses) and exposes typed metadata.
    lines: list[str] = []
    lines.append("// AUTO-GENERATED by scripts/build-instrument-content.py — do not edit by hand.")
    lines.append("// All audio is real CC0 recorded material; see provenance.json and content/README.md.")
    lines.append("")
    for i, rec in enumerate(records):
        lines.append(f'import f{i} from "./{rec["file"]}";')
    lines.append("")
    lines.append("export interface InstrumentContentFile {")
    lines.append("  key: string;")
    lines.append("  instrument: string;")
    lines.append("  file: string;")
    lines.append("  dataUrl: string;")
    lines.append("  rootNote: number;")
    lines.append("  velocityLow: number;")
    lines.append("  velocityHigh: number;")
    lines.append("  roundRobin: number;")
    lines.append("  tuneCents: number;")
    lines.append("  loop: boolean;")
    lines.append("  loopStartSec?: number;")
    lines.append("  loopEndSec?: number;")
    lines.append("  loopCrossfadeMs: number;")
    lines.append("  durationSec: number;")
    lines.append("  sampleRate: number;")
    lines.append("  channels: number;")
    lines.append("  sizeBytes: number;")
    lines.append("  sourceName: string;")
    lines.append("  sourceUrl: string;")
    lines.append("  author: string;")
    lines.append("  license: 'CC0-1.0';")
    lines.append("  processing: string;")
    lines.append("}")
    lines.append("")
    lines.append("export const INSTRUMENT_CONTENT_VERSION = '2026.12.17-1';")
    lines.append("")
    lines.append("export const INSTRUMENT_CONTENT_FILES: InstrumentContentFile[] = [")
    for i, rec in enumerate(records):
        fields = [
            f"key: {json.dumps(rec['key'])}",
            f"instrument: {json.dumps(rec['instrument'])}",
            f"file: {json.dumps(rec['file'])}",
            f"dataUrl: f{i}",
            f"rootNote: {rec['rootNote']}",
            f"velocityLow: {rec['velocityLow']}",
            f"velocityHigh: {rec['velocityHigh']}",
            f"roundRobin: {rec['roundRobin']}",
            f"tuneCents: {rec['tuneCents']}",
            f"loop: {str(rec['loop']).lower()}",
        ]
        if rec["loop"]:
            fields.append(f"loopStartSec: {rec['loopStartSec']}")
            fields.append(f"loopEndSec: {rec['loopEndSec']}")
        fields += [
            f"loopCrossfadeMs: {rec['loopCrossfadeMs']}",
            f"durationSec: {rec['durationSec']}",
            f"sampleRate: {rec['sampleRate']}",
            f"channels: {rec['channels']}",
            f"sizeBytes: {rec['sizeBytes']}",
            f"sourceName: {json.dumps(rec['sourceName'])}",
            f"sourceUrl: {json.dumps(rec['sourceUrl'])}",
            f"author: {json.dumps(rec['author'])}",
            "license: 'CC0-1.0'",
            f"processing: {json.dumps(rec['processing'])}",
        ]
        lines.append("  { " + ", ".join(fields) + " },")
    lines.append("];")
    lines.append("")
    lines.append("export const INSTRUMENT_CONTENT_BY_KEY: Record<string, InstrumentContentFile> =")
    lines.append("  Object.fromEntries(INSTRUMENT_CONTENT_FILES.map((file) => [file.key, file]));")
    lines.append("")
    OUT_GENERATED.write_text("\n".join(lines))

    total = sum(r["sizeBytes"] for r in records)
    print(f"Wrote {len(records)} samples for {len(by_instrument)} instruments")
    print(f"  audio: {total / (1024 * 1024):.2f} MiB")
    for instrument, group in by_instrument.items():
        size = sum(r["sizeBytes"] for r in records if r["instrument"] == instrument)
        print(f"  {instrument:8s} {len(group):3d} files  {size / (1024 * 1024):5.2f} MiB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
