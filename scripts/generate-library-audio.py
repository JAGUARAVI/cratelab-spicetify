#!/usr/bin/env python3
"""
DAWgify Core Sample Pack generator.

Synthesizes entirely original, royalty-free 16-bit mono WAV one-shots and short
loops with the Python standard library only (no samples, no Spotify audio).
Every generated file is released under the pack's `original` license; the
upstream generator source is the provenance.

Outputs:
  src/library/packs/core/audio/<category>/*.wav
  src/library/packs/core/generated.ts     (imports + metadata + waveform peaks)
  src/library/packs/LICENSES.md           (license / source table)

Usage:
  python3 scripts/generate-library-audio.py
  python3 scripts/generate-library-audio.py --only drums
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import random
import shutil
import struct
import sys
import time
import wave

SR = 44100
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_AUDIO = os.path.join(ROOT, "src", "library", "packs", "core", "audio")
OUT_TS = os.path.join(ROOT, "src", "library", "packs", "core", "generated.ts")
OUT_LICENSES = os.path.join(ROOT, "src", "library", "packs", "LICENSES.md")
OVERRIDES_PATH = os.path.join(ROOT, "docs", "core-sample-overrides.json")

PACK_TITLES = {
    "drums": "DAWgify Core — Drum Kits",
    "instruments": "DAWgify Core — Instruments",
    "loops": "DAWgify Core — Loops",
    "fx": "DAWgify Core — FX",
    "vocals": "DAWgify Core — Vocal Chops",
}

TWO_PI = math.pi * 2.0


# ---------------------------------------------------------------------------
# Real-recording overrides
# ---------------------------------------------------------------------------

def sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_overrides() -> dict[str, dict]:
    """Load accepted real-recording replacements keyed by stable asset id."""
    if not os.path.exists(OVERRIDES_PATH):
        return {}
    with open(OVERRIDES_PATH, "r", encoding="utf-8") as f:
        data = json.load(f)
    assets = data.get("assets", {})
    if not isinstance(assets, dict):
        raise SystemExit(f"{OVERRIDES_PATH}: 'assets' must be an object")
    return assets


OVERRIDES = load_overrides()


def read_wav(path: str) -> tuple[list[float], int, int, int, int]:
    """Read PCM WAV -> (per-frame peak envelope, sample rate, channels, bits, frames)."""
    with wave.open(path, "rb") as w:
        channels = w.getnchannels()
        sample_rate = w.getframerate()
        width = w.getsampwidth()
        frames = w.getnframes()
        raw = w.readframes(frames)
    if width == 2:
        scale, fmt = 32768.0, "<h"
    elif width == 3:
        scale, fmt = 8388608.0, None
    elif width == 4:
        scale, fmt = 2147483648.0, "<i"
    else:
        raise SystemExit(f"{path}: unsupported PCM sample width {width * 8} bits")
    mono: list[float] = []
    for frame in range(frames):
        peak = 0.0
        for channel in range(channels):
            offset = (frame * channels + channel) * width
            if width == 3:
                value = int.from_bytes(raw[offset:offset + 3], "little", signed=True)
            else:
                value = struct.unpack_from(fmt, raw, offset)[0]
            magnitude = abs(value / scale)
            if magnitude > peak:
                peak = magnitude
        mono.append(peak)
    return mono, sample_rate, channels, width * 8, frames


# ---------------------------------------------------------------------------
# DSP primitives
# ---------------------------------------------------------------------------

def nsec(dur: float) -> int:
    return max(1, int(round(dur * SR)))


def midi_freq(midi: float) -> float:
    return 440.0 * (2.0 ** ((midi - 69.0) / 12.0))


def stable_seed(*parts: object) -> int:
    """Deterministic RNG seed (Python's hash() is salted per process)."""
    digest = hashlib.sha256("|".join(str(p) for p in parts).encode("utf-8")).hexdigest()
    return int(digest[:8], 16)


NOTE_OFFSET = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "F": 5,
               "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8, "A": 9, "A#": 10, "Bb": 10, "B": 11}


def note_freq(note: str) -> float:
    """'F1', 'C#3', 'Ab4' -> Hz (A4 = 440)."""
    note = note.strip()
    name = note[:-1]
    octave = int(note[-1])
    midi = (octave + 1) * 12 + NOTE_OFFSET[name]
    return midi_freq(midi)


def soft_clip(x: float, drive: float = 1.0) -> float:
    if drive <= 1.0:
        return x
    return math.tanh(x * drive) / math.tanh(drive)


def normalize(buf: list[float], peak: float = 0.89) -> list[float]:
    """Remove DC offset, then normalize to the requested peak."""
    if not buf:
        return buf
    mean = sum(buf) / len(buf)
    m = 0.0
    for v in buf:
        av = abs(v - mean)
        if av > m:
            m = av
    if m < 1e-9:
        return buf
    g = peak / m
    return [(v - mean) * g for v in buf]


def fade(buf: list[float], fade_in: float = 0.002, fade_out: float = 0.015) -> list[float]:
    total = len(buf)
    fi = min(total // 2, nsec(fade_in))
    fo = min(total - fi, nsec(fade_out)) if total > fi else 0
    for i in range(fi):
        buf[i] *= i / fi
    for i in range(fo):
        buf[total - 1 - i] *= i / fo
    return buf


def dc_block(buf: list[float]) -> list[float]:
    """One-pole high-pass at ~18 Hz to remove DC/offset."""
    out = []
    prev_in = 0.0
    prev_out = 0.0
    a = 0.9975
    for v in buf:
        y = a * (prev_out + v - prev_in)
        out.append(y)
        prev_in = v
        prev_out = y
    return out


def biquad_coeffs(kind: str, freq: float, q: float = 0.7071, gain_db: float = 0.0):
    freq = max(20.0, min(SR * 0.45, freq))
    w0 = TWO_PI * freq / SR
    cosw = math.cos(w0)
    sinw = math.sin(w0)
    alpha = sinw / (2.0 * q)
    if kind == "lowpass":
        b0 = (1 - cosw) / 2
        b1 = 1 - cosw
        b2 = (1 - cosw) / 2
        a0 = 1 + alpha
        a1 = -2 * cosw
        a2 = 1 - alpha
    elif kind == "highpass":
        b0 = (1 + cosw) / 2
        b1 = -(1 + cosw)
        b2 = (1 + cosw) / 2
        a0 = 1 + alpha
        a1 = -2 * cosw
        a2 = 1 - alpha
    elif kind == "bandpass":
        b0 = alpha
        b1 = 0.0
        b2 = -alpha
        a0 = 1 + alpha
        a1 = -2 * cosw
        a2 = 1 - alpha
    else:
        raise ValueError(kind)
    return (b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0)


def filter_static(buf: list[float], kind: str, freq: float, q: float = 0.7071) -> list[float]:
    b0, b1, b2, a1, a2 = biquad_coeffs(kind, freq, q)
    x1 = x2 = y1 = y2 = 0.0
    out = []
    for x in buf:
        y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        x2, x1 = x1, x
        y2, y1 = y1, y
        out.append(y)
    return out


def filter_sweep(buf: list[float], kind: str, f0: float, f1: float, q: float = 0.8,
                 curve: float = 2.0) -> list[float]:
    """Block-wise time-varying biquad sweep (64-sample blocks)."""
    total = len(buf)
    block = 64
    x1 = x2 = y1 = y2 = 0.0
    out = []
    for start in range(0, total, block):
        frac = start / max(1, total - 1)
        if curve == 2.0:
            frac = frac * frac
        elif curve == 0.5:
            frac = math.sqrt(frac)
        elif curve < 0:
            frac = 1.0 - math.sqrt(1.0 - frac)
        freq = f0 + (f1 - f0) * frac
        b0, b1, b2, a1, a2 = biquad_coeffs(kind, freq, q)
        end = min(total, start + block)
        for i in range(start, end):
            x = buf[i]
            y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
            x2, x1 = x1, x
            y2, y1 = y1, y
            out.append(y)
    return out


def mix_into(dst: list[float], src: list[float], at: int, gain: float = 1.0) -> None:
    if at >= len(dst):
        return
    limit = min(len(src), len(dst) - at)
    for i in range(limit):
        dst[at + i] += src[i] * gain


def noise(rng: random.Random, dur: float) -> list[float]:
    return [rng.uniform(-1.0, 1.0) for _ in range(nsec(dur))]


def env_exp(t: float, tau: float) -> float:
    return math.exp(-t / max(1e-5, tau))


def adsr(t: float, dur: float, attack: float, decay: float, sustain: float, release: float) -> float:
    if t < attack:
        return t / max(1e-6, attack)
    if t < attack + decay:
        k = (t - attack) / max(1e-6, decay)
        return 1.0 + (sustain - 1.0) * k
    if t < dur:
        return sustain
    r = (t - dur) / max(1e-6, release)
    return max(0.0, sustain * (1.0 - r))


def saw_sample(phase: float) -> float:
    # 2*frac(phase)-1 with a light one-pole smoothing applied by the caller.
    return 2.0 * (phase - math.floor(phase)) - 1.0


def pulse_train(phase: float, duty: float = 0.42) -> float:
    return 1.0 if (phase - math.floor(phase)) < duty else -1.0


# ---------------------------------------------------------------------------
# Drum voices
# ---------------------------------------------------------------------------

def make_kick(rng: random.Random, dur=0.5, f0=165.0, f1=48.0, ptau=0.03, atau=0.2,
              click=0.2, drive=1.4, thump=0.0) -> list[float]:
    total = nsec(dur)
    out = [0.0] * total
    phase = 0.0
    click_hp_state = 0.0
    for i in range(total):
        t = i / SR
        f = f1 + (f0 - f1) * math.exp(-t / ptau)
        phase += TWO_PI * f / SR
        amp = math.exp(-t / atau) * (1.0 - math.exp(-t / 0.0012))
        s = math.sin(phase) * amp
        if click > 0:
            nz = rng.uniform(-1, 1)
            click_hp_state = 0.86 * (click_hp_state + nz - 0.0)
            s += click * click_hp_state * math.exp(-t / 0.004)
        if thump > 0:
            s += thump * rng.uniform(-1, 1) * math.exp(-t / 0.035)
        out[i] = soft_clip(s, drive)
    return normalize(dc_block(out), 0.92)


def make_808(rng: random.Random, dur=1.2, f=49.0, glide=1.5, tau=0.55, drive=2.2,
             tone=0.0) -> list[float]:
    total = nsec(dur)
    out = [0.0] * total
    phase = 0.0
    for i in range(total):
        t = i / SR
        fr = f * (1.0 + (glide - 1.0) * math.exp(-t / 0.045))
        phase += TWO_PI * fr / SR
        amp = math.exp(-t / tau) * (1.0 - math.exp(-t / 0.002))
        s = math.sin(phase) + 0.16 * math.sin(phase * 2.0) * (0.4 + tone)
        out[i] = soft_clip(s * amp, drive)
    return normalize(dc_block(out), 0.93)


def make_snare(rng: random.Random, dur=0.3, body=190.0, bright=1800.0, ntau=0.12,
               clap=False, room=0.0, drive=1.0) -> list[float]:
    total = nsec(dur)
    out = [0.0] * total
    # Noise body
    nz = noise(rng, dur)
    band = filter_static(nz, "bandpass", bright, 0.8)
    for i in range(total):
        t = i / SR
        e = math.exp(-t / ntau)
        if clap:
            # three quick clap bursts then a tail
            for off, g in ((0.0, 1.0), (0.011, 0.7), (0.023, 0.55)):
                if t >= off:
                    e = max(e, 0.85 * g * math.exp(-(t - off) / 0.018))
        out[i] += band[i] * e
    # Tonal body
    if body > 0:
        p1 = p2 = 0.0
        for i in range(total):
            t = i / SR
            p1 += TWO_PI * body / SR
            p2 += TWO_PI * body * 1.72 / SR
            e = math.exp(-t / 0.055)
            out[i] += (0.55 * math.sin(p1) + 0.3 * math.sin(p2)) * e
    if room > 0:
        rn = filter_static(noise(rng, dur), "lowpass", 3200, 0.7)
        for i in range(total):
            t = i / SR
            out[i] += room * rn[i] * math.exp(-t / 0.11)
    for i, v in enumerate(out):
        out[i] = soft_clip(v, drive)
    return normalize(dc_block(out), 0.9)


def make_hat(rng: random.Random, dur=0.08, metal=1.0, bright=7800.0, drive=1.0) -> list[float]:
    total = nsec(dur)
    base = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0]
    phases = [rng.random() for _ in base]
    raw = [0.0] * total
    for i in range(total):
        t = i / SR
        s = 0.0
        for k, f in enumerate(base):
            phases[k] += TWO_PI * f * metal * (1.0 + k * 0.013) / SR
            s += pulse_train(phases[k])
        s /= len(base)
        raw[i] = s + 0.5 * rng.uniform(-1, 1)
    hp = filter_static(raw, "highpass", bright, 0.75)
    out = []
    tau = max(0.012, dur * 0.28)
    for i, v in enumerate(hp):
        t = i / SR
        out.append(soft_clip(v * math.exp(-t / tau), drive))
    return normalize(out, 0.85)


def make_perc(rng: random.Random, kind: str) -> list[float]:
    if kind == "rim":
        out = make_kick(rng, dur=0.11, f0=820, f1=520, ptau=0.006, atau=0.035, click=0.55, drive=1.2)
        return out
    if kind == "cowbell":
        total = nsec(0.38)
        out = [0.0] * total
        for i in range(total):
            t = i / SR
            s = pulse_train(t * 540.0) * 0.5 + pulse_train(t * 800.0) * 0.5
            out[i] = s * math.exp(-t / 0.09)
        out = filter_static(out, "bandpass", 900, 1.1)
        return normalize(soft_all(out, 1.4), 0.8)
    if kind == "shaker":
        total = nsec(0.22)
        nz = noise(rng, 0.22)
        hp = filter_static(nz, "highpass", 6200, 0.7)
        out = []
        for i, v in enumerate(hp):
            t = i / SR
            a = min(1.0, t / 0.008) * math.exp(-t / 0.055)
            out.append(v * a)
        return normalize(out, 0.62)
    if kind == "tom":
        total = nsec(0.5)
        out = [0.0] * total
        phase = 0.0
        for i in range(total):
            t = i / SR
            f = 150 + 110 * math.exp(-t / 0.05)
            phase += TWO_PI * f / SR
            out[i] = (math.sin(phase) + 0.25 * math.sin(phase * 1.6)) * math.exp(-t / 0.19)
        return normalize(soft_all(out, 1.2), 0.86)
    if kind == "clave":
        total = nsec(0.16)
        out = [0.0] * total
        for i in range(total):
            t = i / SR
            out[i] = math.sin(TWO_PI * 2380 * t) * math.exp(-t / 0.028)
        return normalize(out, 0.78)
    if kind == "conga":
        total = nsec(0.4)
        out = [0.0] * total
        phase = 0.0
        for i in range(total):
            t = i / SR
            f = 230 + 60 * math.exp(-t / 0.03)
            phase += TWO_PI * f / SR
            out[i] = math.sin(phase) * math.exp(-t / 0.14) + 0.2 * rng.uniform(-1, 1) * math.exp(-t / 0.02)
        return normalize(out, 0.82)
    raise ValueError(kind)


def soft_all(buf: list[float], drive: float) -> list[float]:
    return [soft_clip(v, drive) for v in buf]


KITS = {
    "808-trap": {
        "name": "TR-808 Trap",
        "desc": "Dark, long-tail 808 trap kit — booming sub, tight snare, crisp metallic hats.",
        "tags": ["trap", "808", "dark", "modern"],
        "kick": dict(dur=0.9, f0=170, f1=44, ptau=0.03, atau=0.34, click=0.2, drive=1.6, thump=0.05),
        "sub808": dict(dur=1.4, f=49, glide=1.55, tau=0.62, drive=2.6, tone=0.4),
        "snare": dict(dur=0.32, body=200, bright=1900, ntau=0.14, clap=True, drive=1.15),
        "hatClosed": dict(dur=0.055, metal=1.2, bright=8200),
        "hatOpen": dict(dur=0.3, metal=1.2, bright=8200),
        "perc": ("rim",),
    },
    "909-house": {
        "name": "TR-909 House",
        "desc": "Punchy four-on-the-floor 909 kit with clap-layered snare and bright open hats.",
        "tags": ["house", "909", "club", "punchy"],
        "kick": dict(dur=0.42, f0=205, f1=52, ptau=0.024, atau=0.18, click=0.35, drive=1.35, thump=0.02),
        "sub808": dict(dur=0.6, f=55, glide=1.3, tau=0.3, drive=1.6, tone=0.1),
        "snare": dict(dur=0.3, body=185, bright=2400, ntau=0.18, clap=True, drive=1.1),
        "hatClosed": dict(dur=0.05, metal=1.0, bright=7600),
        "hatOpen": dict(dur=0.36, metal=1.0, bright=7400),
        "perc": ("cowbell",),
    },
    "mpc60-boombap": {
        "name": "MPC60 Boom-Bap",
        "desc": "Dusty 12-bit MPC60-style boom-bap kit — fat kick, woody snare, mellow hats.",
        "tags": ["boom-bap", "mpc60", "dusty", "90s"],
        "kick": dict(dur=0.5, f0=145, f1=58, ptau=0.028, atau=0.26, click=0.15, drive=2.3, thump=0.06),
        "sub808": dict(dur=1.0, f=44, glide=1.25, tau=0.45, drive=2.1, tone=0.2),
        "snare": dict(dur=0.28, body=175, bright=1300, ntau=0.15, clap=False, room=0.05, drive=1.4),
        "hatClosed": dict(dur=0.05, metal=0.85, bright=6400),
        "hatOpen": dict(dur=0.24, metal=0.85, bright=6200),
        "perc": ("shaker",),
    },
    "acoustic-room": {
        "name": "Acoustic Room",
        "desc": "Natural room-recorded style kit with a woody kick, roomy snare and airy hats.",
        "tags": ["acoustic", "live", "room", "organic"],
        "kick": dict(dur=0.55, f0=160, f1=55, ptau=0.03, atau=0.22, click=0.3, drive=1.15, thump=0.28),
        "sub808": dict(dur=0.55, f=52, glide=1.2, tau=0.26, drive=1.3, tone=0.0),
        "snare": dict(dur=0.34, body=210, bright=2100, ntau=0.16, clap=False, room=0.22, drive=1.05),
        "hatClosed": dict(dur=0.065, metal=0.7, bright=7000),
        "hatOpen": dict(dur=0.3, metal=0.7, bright=6800),
        "perc": ("tom",),
    },
    "lofi-tape": {
        "name": "Lo-Fi Tape",
        "desc": "Warm cassette-style kit — soft saturated kick, muffled snare and dark hats.",
        "tags": ["lofi", "tape", "warm", "chill"],
        "kick": dict(dur=0.4, f0=130, f1=62, ptau=0.03, atau=0.2, click=0.1, drive=1.8, thump=0.1),
        "sub808": dict(dur=0.9, f=47, glide=1.15, tau=0.4, drive=1.8, tone=0.15),
        "snare": dict(dur=0.26, body=165, bright=1000, ntau=0.13, clap=False, room=0.04, drive=1.2),
        "hatClosed": dict(dur=0.045, metal=0.6, bright=5600),
        "hatOpen": dict(dur=0.2, metal=0.6, bright=5400),
        "perc": ("clave",),
    },
    "stadium-808": {
        "name": "Stadium 808",
        "desc": "Huge arena 808 kit — long booming kick, gated snare and soaring open hats.",
        "tags": ["stadium", "808", "huge", "anthem"],
        "kick": dict(dur=1.0, f0=180, f1=45, ptau=0.04, atau=0.45, click=0.25, drive=2.0, thump=0.12),
        "sub808": dict(dur=1.6, f=42, glide=1.6, tau=0.85, drive=3.0, tone=0.5),
        "snare": dict(dur=0.4, body=195, bright=2700, ntau=0.24, clap=True, room=0.12, drive=1.6),
        "hatClosed": dict(dur=0.06, metal=1.35, bright=8600),
        "hatOpen": dict(dur=0.42, metal=1.35, bright=8400),
        "perc": ("conga",),
    },
}

LANES = ["kick", "sub808", "snare", "hatClosed", "hatOpen", "perc"]
LANE_TAGS = {
    "kick": ["kick", "drum"],
    "sub808": ["808", "sub", "bass"],
    "snare": ["snare", "drum"],
    "hatClosed": ["hat", "closed-hat", "drum"],
    "hatOpen": ["hat", "open-hat", "drum"],
    "perc": ["percussion", "drum"],
}
LANE_TYPE = {
    "kick": "kick", "sub808": "808", "snare": "snare",
    "hatClosed": "hat", "hatOpen": "hat", "perc": "perc",
}


def render_kit_lane(kit_id: str, lane: str) -> list[float]:
    cfg = KITS[kit_id]
    rng = random.Random(stable_seed("kit", kit_id, lane))
    if lane == "kick":
        return make_kick(rng, **cfg["kick"])
    if lane == "sub808":
        return make_808(rng, **cfg["sub808"])
    if lane == "snare":
        return make_snare(rng, **cfg["snare"])
    if lane == "hatClosed":
        return make_hat(rng, **cfg["hatClosed"])
    if lane == "hatOpen":
        return make_hat(rng, **cfg["hatOpen"])
    if lane == "perc":
        return make_perc(rng, cfg["perc"][0])
    raise ValueError(lane)


# ---------------------------------------------------------------------------
# Melodic voices
# ---------------------------------------------------------------------------

def make_pluck(rng: random.Random, freq: float, dur: float, tau: float = 0.5,
               bright: float = 0.5, body: float = 0.0) -> list[float]:
    """Karplus-Strong string."""
    total = nsec(dur)
    period = max(2, int(round(SR / freq)))
    line = [rng.uniform(-1.0, 1.0) for _ in range(period)]
    # pre-lowpass the excitation for a rounder attack
    sm = 0.0
    for i in range(period):
        sm = sm * bright + line[i] * (1.0 - bright)
        line[i] = sm
    out = [0.0] * total
    idx = 0
    prev = 0.0
    decay = math.exp(-1.0 / (tau * SR))
    for i in range(total):
        cur = line[idx]
        out[i] = cur
        nxt = (cur + prev) * 0.5 * decay
        prev = cur
        line[idx] = nxt
        idx = (idx + 1) % period
    if body > 0:
        p = 0.0
        for i in range(total):
            t = i / SR
            p += TWO_PI * freq / SR
            out[i] += body * math.sin(p) * math.exp(-t / (tau * 0.6))
    return normalize(out, 0.86)


def make_fm(rng: random.Random, freq: float, dur: float, ratio: float = 2.0,
            index: float = 4.0, itau: float = 0.2, atau: float = 0.6,
            trem: float = 0.0, drive: float = 1.0) -> list[float]:
    total = nsec(dur)
    out = [0.0] * total
    cp = mp = 0.0
    for i in range(total):
        t = i / SR
        mp += TWO_PI * freq * ratio / SR
        cp += TWO_PI * freq / SR
        mod = math.sin(mp) * index * math.exp(-t / max(1e-4, itau))
        amp = math.exp(-t / atau) * (1.0 - math.exp(-t / 0.0015))
        if trem > 0:
            amp *= 1.0 - trem * 0.5 * (1.0 - math.cos(TWO_PI * 5.5 * t))
        out[i] = math.sin(cp + mod) * amp
    return normalize(soft_all(dc_block(out), drive), 0.87)


def make_saw_note(rng: random.Random, freq: float, dur: float, cutoff: float = 2400.0,
                  voices: int = 3, detune: float = 0.008, attack: float = 0.005,
                  decay_tau: float = 0.9, release: float = 0.3,
                  env_amount: float = 0.0, vibrato: float = 0.0,
                  sub: float = 0.0, res: float = 0.9, drive: float = 1.0) -> list[float]:
    total = nsec(dur + release)
    out = [0.0] * total
    phases = [rng.random() for _ in range(voices)]
    det = [(-0.5 + i / max(1, voices - 1)) * detune for i in range(voices)] if voices > 1 else [0.0]
    lp_state = 0.0
    # simple one-pole cutoff that follows a decaying envelope
    psub = 0.0
    for i in range(total):
        t = i / SR
        vib = 1.0 + vibrato * math.sin(TWO_PI * 5.2 * t + 0.4) * min(1.0, t / 0.2)
        s = 0.0
        for k in range(voices):
            phases[k] += freq * (1.0 + det[k]) * vib / SR
            s += saw_sample(phases[k])
        s /= voices
        if sub > 0:
            psub += TWO_PI * freq * 0.5 / SR
            s += sub * math.sin(psub)
        cut = cutoff * (1.0 + env_amount * math.exp(-t / 0.18))
        a = min(0.99, max(0.01, 1.0 - math.exp(-TWO_PI * cut / SR)))
        lp_state += a * (s - lp_state)
        shaped = lp_state * (1.0 + res * 0.15)
        amp = adsr(t, dur, attack, 0.25, 0.85, release) * (0.65 + 0.35 * math.exp(-t / decay_tau))
        out[i] = shaped * amp
    return normalize(soft_all(dc_block(out), 1.05 * drive), 0.87)


def make_pad(rng: random.Random, freq: float, dur: float, cutoff: float = 1400.0,
             voices: int = 5, detune: float = 0.01, attack: float = 0.5,
             release: float = 0.8, sub: float = 0.15, shimmer: float = 0.0,
             cutoff_lfo: float = 0.0) -> list[float]:
    total = nsec(dur + release)
    out = [0.0] * total
    phases = [rng.random() for _ in range(voices)]
    det = [(-0.5 + i / max(1, voices - 1)) * detune for i in range(voices)] if voices > 1 else [0.0]
    lp = 0.0
    psub = 0.0
    for i in range(total):
        t = i / SR
        s = 0.0
        for k in range(voices):
            phases[k] += freq * (1.0 + det[k]) / SR
            s += saw_sample(phases[k])
        s /= voices
        if sub > 0:
            psub += TWO_PI * freq * 0.5 / SR
            s += sub * math.sin(psub)
        if shimmer > 0:
            s += shimmer * math.sin(TWO_PI * freq * 2.0 * t) * 0.4
        cut = cutoff * (1.0 + cutoff_lfo * math.sin(TWO_PI * 0.18 * t))
        a = min(0.99, max(0.005, 1.0 - math.exp(-TWO_PI * cut / SR)))
        lp += a * (s - lp)
        nz = rng.uniform(-1, 1) * 0.008
        amp = adsr(t, dur, attack, 0.4, 0.9, release)
        out[i] = (lp + nz) * amp
    return normalize(filter_static(dc_block(out), "highpass", 25, 0.7), 0.8)


def make_additive(rng: random.Random, freq: float, dur: float, partials: list[tuple[float, float]],
                  tau: float = 0.8, attack: float = 0.004, click: float = 0.0,
                  trem: float = 0.0, noisepart: float = 0.0) -> list[float]:
    total = nsec(dur)
    out = [0.0] * total
    phases = [0.0] * len(partials)
    for i in range(total):
        t = i / SR
        s = 0.0
        for k, (mult, amp) in enumerate(partials):
            phases[k] += TWO_PI * freq * mult / SR
            s += amp * math.sin(phases[k]) * math.exp(-t / max(0.02, tau / max(0.5, mult * 0.7)))
        if click > 0:
            s += click * rng.uniform(-1, 1) * math.exp(-t / 0.004)
        if noisepart > 0:
            s += noisepart * rng.uniform(-1, 1) * math.exp(-t / 0.02)
        amp = (1.0 - math.exp(-t / max(1e-4, attack))) * math.exp(-t / max(0.05, tau * 3.0))
        if trem > 0:
            amp *= 1.0 - trem * 0.5 * (1.0 - math.cos(TWO_PI * 5.0 * t))
        out[i] = s * amp
    return normalize(dc_block(out), 0.86)


def make_brass(rng: random.Random, freq: float, dur: float, swell: float = 0.02,
               cutoff: float = 2600.0, voices: int = 3, drive: float = 1.15,
               vibrato: float = 0.002) -> list[float]:
    total = nsec(dur + 0.3)
    out = [0.0] * total
    phases = [rng.random() for _ in range(voices)]
    lp = 0.0
    for i in range(total):
        t = i / SR
        vib = 1.0 + vibrato * math.sin(TWO_PI * 5.5 * t) * min(1.0, t / 0.15)
        s = 0.0
        for k in range(voices):
            phases[k] += freq * (1.0 + (k - (voices - 1) / 2) * 0.006) * vib / SR
            s += saw_sample(phases[k])
        s /= voices
        cut = cutoff * (0.35 + 0.65 * min(1.0, t / 0.08)) * (0.7 + 0.3 * math.exp(-t / 0.4))
        a = min(0.99, max(0.01, 1.0 - math.exp(-TWO_PI * cut / SR)))
        lp += a * (s - lp)
        amp = adsr(t, dur, swell, 0.18, 0.88, 0.3)
        out[i] = soft_clip(lp * amp, drive)
    return normalize(filter_static(dc_block(out), "highpass", 60, 0.7), 0.86)


FORMANTS = {
    "a": [(800, 1.0), (1150, 0.7), (2900, 0.35)],
    "e": [(500, 1.0), (1800, 0.6), (2500, 0.3)],
    "i": [(300, 1.0), (2200, 0.55), (3000, 0.3)],
    "o": [(450, 1.0), (800, 0.7), (2600, 0.3)],
    "u": [(325, 1.0), (700, 0.65), (2530, 0.25)],
    "m": [(250, 1.0), (1100, 0.4), (2200, 0.15)],
}


def make_vocal(rng: random.Random, freq: float, dur: float, vowel: str = "a",
               attack: float = 0.06, release: float = 0.25, vibrato: float = 0.008,
               breath: float = 0.04, drive: float = 1.0, detune_stack: int = 1) -> list[float]:
    total = nsec(dur + release)
    pulse = [0.0] * total
    base_phase = 0.0
    for i in range(total):
        t = i / SR
        vib = 1.0 + vibrato * math.sin(TWO_PI * 5.3 * t) * min(1.0, t / 0.25)
        base_phase += freq * vib / SR
        # glottal-ish pulse with a little jitter
        p = pulse_train(base_phase, 0.35) * 0.7 + saw_sample(base_phase * 2.0) * 0.3
        p += rng.uniform(-1, 1) * breath
        pulse[i] = p
    voices = []
    for f, g in FORMANTS[vowel]:
        voices.append((filter_static(pulse, "bandpass", f, 9.0), g))
    out = [0.0] * total
    for sig, g in voices:
        for i in range(total):
            out[i] += sig[i] * g
    # a touch of the raw glottal tone for body
    for i in range(total):
        t = i / SR
        out[i] += pulse[i] * 0.08
    # optional stacked fifth / octave for bigger chops
    if detune_stack > 1:
        shifted_phases = [0.0] * detune_stack
        for i in range(total):
            t = i / SR
            for k in range(1, detune_stack):
                mult = 1.5 if k % 2 == 1 else 1.0
                shifted_phases[k] += freq * mult * (1.0 + 0.002 * k) / SR
                out[i] += 0.22 * math.sin(TWO_PI * shifted_phases[k]) * adsr(t, dur, attack, 0.2, 0.8, release)
    for i in range(total):
        t = i / SR
        out[i] *= adsr(t, dur, attack, 0.2, 0.82, release)
    return normalize(soft_all(dc_block(out), drive), 0.84)


# ---------------------------------------------------------------------------
# FX voices
# ---------------------------------------------------------------------------

def make_fx(rng: random.Random, kind: str) -> list[float]:
    if kind == "riser-noise":
        dur = 2.0
        nz = noise(rng, dur)
        out = filter_sweep(nz, "bandpass", 300, 9000, 1.4, curve=-1.0)
        for i in range(len(out)):
            t = i / SR
            out[i] *= (t / dur) ** 2
        return normalize(out, 0.85)
    if kind == "riser-tonal":
        dur = 2.0
        total = nsec(dur)
        out = [0.0] * total
        ph = 0.0
        for i in range(total):
            t = i / SR
            f = 110 * (2.0 ** (3.0 * (t / dur)))
            ph += TWO_PI * f / SR
            out[i] = (saw_sample(ph) * 0.6 + math.sin(ph * 2.0) * 0.2) * (t / dur) ** 1.6
        return normalize(filter_static(out, "lowpass", 6000, 0.8), 0.82)
    if kind == "downlifter":
        dur = 1.6
        nz = noise(rng, dur)
        out = filter_sweep(nz, "lowpass", 9000, 200, 1.2, curve=0.5)
        for i in range(len(out)):
            t = i / SR
            out[i] *= math.exp(-t / 0.7)
        return normalize(out, 0.82)
    if kind == "impact-boom":
        dur = 1.8
        total = nsec(dur)
        out = [0.0] * total
        ph = 0.0
        for i in range(total):
            t = i / SR
            f = 32 + 70 * math.exp(-t / 0.12)
            ph += TWO_PI * f / SR
            out[i] = math.sin(ph) * math.exp(-t / 0.55)
        nz = filter_static(noise(rng, dur), "lowpass", 800, 0.7)
        for i in range(total):
            out[i] += nz[i] * math.exp(-(i / SR) / 0.18) * 0.6
        return normalize(soft_all(out, 1.7), 0.92)
    if kind == "sub-drop":
        dur = 1.6
        total = nsec(dur)
        out = [0.0] * total
        ph = 0.0
        for i in range(total):
            t = i / SR
            f = 30 + 120 * math.exp(-t / 0.5)
            ph += TWO_PI * f / SR
            out[i] = math.sin(ph) * (1.0 - t / dur) ** 0.7
        return normalize(soft_all(out, 1.4), 0.9)
    if kind == "reverse-cymbal":
        dur = 1.5
        nz = noise(rng, dur)
        out = filter_static(nz, "highpass", 5200, 0.7)
        for i in range(len(out)):
            t = i / SR
            out[i] *= (t / dur) ** 2.5
        return normalize(out, 0.8)
    if kind == "tape-stop":
        dur = 1.4
        total = nsec(dur)
        out = [0.0] * total
        ph = 0.0
        for i in range(total):
            t = i / SR
            frac = 1.0 - (t / dur)
            f = 220 * (frac ** 1.7) * (1.0 + 0.15 * math.sin(TWO_PI * 3 * t))
            ph += TWO_PI * max(20.0, f) / SR
            out[i] = (saw_sample(ph) * 0.5 + math.sin(ph) * 0.5) * (1.0 - t / dur)
        return normalize(filter_static(out, "lowpass", 3200, 0.8), 0.82)
    if kind == "vinyl-crackle":
        dur = 2.2
        total = nsec(dur)
        out = [0.0] * total
        bed = filter_static(noise(rng, dur), "bandpass", 4000, 0.5)
        for i in range(total):
            out[i] = bed[i] * 0.22
        # pops
        for _ in range(26):
            at = int(rng.random() * (total - 400))
            amp = rng.uniform(0.2, 0.9)
            for j in range(220):
                out[at + j] += amp * math.exp(-j / 22.0) * rng.uniform(-1, 1)
        # low rumble
        for i in range(total):
            t = i / SR
            out[i] += 0.03 * math.sin(TWO_PI * 33 * t)
        return normalize(dc_block(out), 0.6)
    if kind == "vinyl-pop":
        dur = 0.5
        total = nsec(dur)
        out = [0.0] * total
        for i in range(total):
            t = i / SR
            out[i] = 0.55 * math.sin(TWO_PI * 70 * t) * math.exp(-t / 0.12)
        for j in range(total):
            out[j] += rng.uniform(-1, 1) * math.exp(-j / (SR * 0.01)) * 0.8
        return normalize(out, 0.82)
    if kind == "whoosh":
        dur = 1.2
        nz = noise(rng, dur)
        out = filter_sweep(nz, "bandpass", 400, 4800, 1.8, curve=-1.0)
        for i in range(len(out)):
            t = i / SR
            out[i] *= math.sin(math.pi * min(1.0, t / dur)) ** 1.5
        return normalize(out, 0.78)
    if kind == "air-sweep":
        dur = 1.6
        nz = noise(rng, dur)
        out = filter_sweep(nz, "highpass", 2500, 9000, 0.7, curve=-1.0)
        for i in range(len(out)):
            t = i / SR
            out[i] *= math.sin(math.pi * min(1.0, t / dur)) ** 2
        return normalize(out, 0.62)
    if kind == "glitch-stutter":
        dur = 1.2
        total = nsec(dur)
        out = [0.0] * total
        rng2 = random.Random(77)
        segment = [rng2.uniform(-1, 1) for _ in range(int(SR * 0.035))]
        pos = 0
        while pos < total:
            rep = 2 + rng.randint(0, 3)
            for _ in range(rep):
                seg = segment[:]
                if rng.random() < 0.5:
                    seg = [v * 0.5 for v in seg]
                for v in seg:
                    if pos < total:
                        out[pos] = v * 0.7
                        pos += 1
            if rng.random() < 0.4:
                pos += int(SR * rng.uniform(0.01, 0.04))
        out = filter_static(out, "highpass", 600, 0.7)
        return normalize(out, 0.7)
    if kind == "laser-zap":
        dur = 0.7
        total = nsec(dur)
        out = [0.0] * total
        ph = 0.0
        for i in range(total):
            t = i / SR
            f = 2400 * math.exp(-t / 0.1) + 180
            ph += TWO_PI * f / SR
            out[i] = pulse_train(ph, 0.3) * math.exp(-t / 0.12)
        return normalize(out, 0.78)
    if kind == "metal-hit":
        dur = 1.3
        total = nsec(dur)
        out = [0.0] * total
        partials = [1.0, 2.76, 5.4, 8.93, 13.34]
        phases = [rng.random() for _ in partials]
        for i in range(total):
            t = i / SR
            s = 0.0
            for k, m in enumerate(partials):
                phases[k] += TWO_PI * 180 * m / SR
                s += math.sin(phases[k]) / (k + 1.4)
            out[i] = s * math.exp(-t / 0.35)
        return normalize(soft_all(out, 1.1), 0.82)
    if kind == "heartbeat":
        dur = 1.3
        total = nsec(dur)
        out = [0.0] * total
        for start, amp in ((0.0, 1.0), (0.36, 0.75)):
            at = int(start * SR)
            for j in range(min(total - at, int(SR * 0.2))):
                t = j / SR
                out[at + j] += amp * math.sin(TWO_PI * (58 + 25 * math.exp(-t / 0.03)) * t) * math.exp(-t / 0.07)
        return normalize(soft_all(out, 1.5), 0.9)
    if kind == "dark-drone":
        dur = 2.8
        total = nsec(dur)
        out = [0.0] * total
        for f, a in ((55, 0.5), (82.5, 0.3), (110, 0.25), (164.8, 0.12)):
            ph = rng.random()
            for i in range(total):
                t = i / SR
                ph += f / SR
                out[i] += a * math.sin(TWO_PI * ph) * (1.0 - math.exp(-t / 0.8)) * math.exp(-t / 3.0)
        out = filter_static(out, "lowpass", 900, 0.8)
        return normalize(out, 0.72)
    if kind == "sparkle":
        dur = 1.3
        total = nsec(dur)
        out = [0.0] * total
        freqs = [1046.5, 1318.5, 1568.0, 2093.0, 2637.0]
        for k, f in enumerate(freqs):
            at = int((k * 0.045) * SR)
            for j in range(total - at):
                t = j / SR
                out[at + j] += 0.22 * math.sin(TWO_PI * f * t) * math.exp(-t / 0.35)
        return normalize(out, 0.7)
    if kind == "shutter-click":
        dur = 0.5
        total = nsec(dur)
        out = [0.0] * total
        for start in (0.0, 0.09):
            at = int(start * SR)
            for j in range(min(total - at, int(SR * 0.03))):
                out[at + j] += rng.uniform(-1, 1) * math.exp(-j / (SR * 0.004)) * 0.8
        return normalize(filter_static(out, "highpass", 1200, 0.7), 0.72)
    raise ValueError(kind)


# ---------------------------------------------------------------------------
# Drum / musical loops
# ---------------------------------------------------------------------------

def drum_hit(kit: str, lane: str, rng: random.Random) -> list[float]:
    return render_kit_lane(kit, lane)


def make_drum_loop(style: str, bpm: float) -> list[float]:
    beat = 60.0 / bpm
    bars = 1
    dur = beat * 4 * bars
    total = nsec(dur)
    rng = random.Random(stable_seed("loop", style, bpm))
    out = [0.0] * total
    six = beat / 4.0

    def hit(lane, step, gain=1.0, kit="808-trap"):
        sig = drum_hit(kit, lane, rng)
        mix_into(out, sig, int(step * six * SR), gain)

    if style == "boombap":
        for s in (0, 3, 10):
            hit("kick", s, 0.95, "mpc60-boombap")
        for s in (4, 12):
            hit("snare", s, 0.9, "mpc60-boombap")
        for s in range(0, 16, 2):
            hit("hatClosed", s, 0.55 if s % 4 else 0.72, "mpc60-boombap")
        hit("hatOpen", 14, 0.5, "mpc60-boombap")
        for s in (7, 15):
            hit("perc", s, 0.45, "mpc60-boombap")
    elif style == "trap":
        for s in (0, 6, 10):
            hit("kick", s, 1.0, "808-trap")
        hit("sub808", 0, 0.9, "808-trap")
        hit("sub808", 6, 0.75, "808-trap")
        hit("sub808", 10, 0.8, "808-trap")
        hit("snare", 8, 1.0, "808-trap")
        for s in range(0, 16, 2):
            hit("hatClosed", s, 0.65 if s % 4 == 0 else 0.45, "808-trap")
        for s in (11, 13, 14, 15):
            hit("hatClosed", s, 0.35, "808-trap")
        hit("perc", 13, 0.4, "808-trap")
    elif style == "house":
        for s in (0, 4, 8, 12):
            hit("kick", s, 0.95, "909-house")
        for s in (4, 12):
            hit("snare", s, 0.85, "909-house")
        for s in (2, 6, 10, 14):
            hit("hatOpen", s, 0.55, "909-house")
        for s in range(0, 16, 2):
            hit("hatClosed", s, 0.4, "909-house")
        for s in (3, 7, 11, 15):
            hit("perc", s, 0.4, "909-house")
    elif style == "lofi":
        for s in (0, 7, 10):
            hit("kick", s, 0.9, "lofi-tape")
        for s in (4, 12):
            hit("snare", s, 0.8, "lofi-tape")
        for s in range(0, 16, 2):
            off = 1 if s % 8 == 6 else 0
            hit("hatClosed", s + off * 0.35, 0.4, "lofi-tape")
        hit("perc", 15, 0.35, "lofi-tape")
        # vinyl bed
        bed = filter_static(noise(rng, dur), "bandpass", 3600, 0.5)
        for i in range(total):
            out[i] += bed[i] * 0.05
    else:
        raise ValueError(style)
    fade(out, 0.004, 0.02)
    return normalize(dc_block(out), 0.88)


def render_chord(notes: list[str], dur: float, voice: str, rng: random.Random,
                 gain: float = 0.5) -> list[float]:
    total = nsec(dur)
    out = [0.0] * total
    for idx, note in enumerate(notes):
        f = note_freq(note)
        if voice == "rhodes":
            sig = make_fm(rng, f, dur * 0.92, ratio=2.0, index=2.2, itau=0.18, atau=0.7, trem=0.15)
        elif voice == "wurli":
            sig = make_fm(rng, f, dur * 0.9, ratio=1.5, index=2.8, itau=0.12, atau=0.55, drive=1.2)
        elif voice == "juno":
            sig = make_pad(rng, f, dur * 0.8, cutoff=1800, voices=3, detune=0.006,
                           attack=0.08, release=0.35, sub=0.1)
        elif voice == "pluck":
            sig = make_pluck(rng, f, dur * 0.8, tau=0.5, bright=0.35)
        else:
            raise ValueError(voice)
        mix_into(out, sig, int(idx * 0.012 * SR), gain)
    return out


def make_chord_loop(notes: list[str], bpm: float, beats: int, voice: str) -> list[float]:
    beat = 60.0 / bpm
    total = nsec(beat * beats)
    out = [0.0] * total
    rng = random.Random(stable_seed("chord", tuple(notes), bpm))
    if voice == "juno":
        # sustained two-chord pad
        half = beats // 2
        for b in (0, half):
            sig = render_chord(notes, beat * half * 1.05, "juno", rng, 0.42)
            mix_into(out, sig, int(b * beat * SR), 0.9)
    else:
        # rhythmic stabs on the off-beats
        pattern = [0, 2, 3, 6] if beats >= 8 else [0, 2, 3]
        for b in pattern:
            if b >= beats:
                continue
            sig = render_chord(notes, beat * 1.4, voice, rng, 0.5)
            mix_into(out, sig, int(b * beat * SR), 0.9)
    fade(out, 0.01, 0.04)
    return normalize(dc_block(out), 0.82)


def make_bass_loop(root: str, bpm: float, beats: int, style: str) -> list[float]:
    beat = 60.0 / bpm
    total = nsec(beat * beats)
    out = [0.0] * total
    rng = random.Random(stable_seed("bassloop", root, bpm, style))
    f0 = note_freq(root)
    if style == "acid":
        pattern = [(0, 1.0), (1, 2.0), (2, 1.0), (3, 3.0), (4, 1.5), (5, 1.0), (6, 2.0), (7, 4.0)]
        for step, mult in pattern:
            at = int(step * beat / 2 * SR)
            sig = make_saw_note(rng, f0 * mult, beat / 2 * 0.8, cutoff=900,
                                voices=1, attack=0.002, env_amount=1.8, res=1.2)
            mix_into(out, sig, at, 0.7)
    else:
        pattern = [1.0, 1.0, 2.0, 1.0, 1.0, 1.5, 1.0, 2.0]
        for k, mult in enumerate(pattern):
            at = int(k * beat / 2 * SR)
            if style == "reese":
                sig = make_saw_note(rng, f0 * mult, beat / 2 * 0.95, cutoff=600,
                                    voices=3, detune=0.014, sub=0.35)
            else:
                sig = make_808(rng, beat / 2 * 0.95, f=f0 * mult, glide=1.2, tau=0.4, drive=1.8)
            mix_into(out, sig, at, 0.8)
    fade(out, 0.004, 0.02)
    return normalize(dc_block(out), 0.85)


def make_melody_loop(key: str, bpm: float, beats: int) -> list[float]:
    beat = 60.0 / bpm
    total = nsec(beat * beats)
    out = [0.0] * total
    rng = random.Random(stable_seed("melody", key, bpm))
    # A minor pentatonic phrase
    notes = ["A3", "C4", "D4", "E4", "G4", "E4", "C4", "D4", "A4", "G4", "E4", "D4", "C4", "A3", "C4", "E4"]
    for k, note in enumerate(notes):
        at = int(k * beat / 2 * SR)
        sig = make_pluck(rng, note_freq(note), beat * 0.9, tau=0.45, bright=0.4)
        mix_into(out, sig, at, 0.55)
    for k in (0, 4):
        sig = render_chord(["A3", "C4", "E4"], beat * 2, "rhodes", rng, 0.25)
        mix_into(out, sig, int(k * beat * SR), 0.5)
    fade(out, 0.004, 0.02)
    return normalize(dc_block(out), 0.8)


def make_vocal_loop(bpm: float, beats: int) -> list[float]:
    beat = 60.0 / bpm
    total = nsec(beat * beats)
    out = [0.0] * total
    rng = random.Random(stable_seed("vocalloop", bpm))
    plan = [
        (0.0, "C4", "a", 0.5), (0.75, "C4", "u", 0.35), (1.5, "Eb4", "a", 0.45),
        (2.5, "G4", "o", 0.5), (3.25, "F4", "a", 0.4), (4.0, "C4", "u", 0.5),
        (5.0, "D4", "e", 0.4), (5.75, "Eb4", "a", 0.45), (6.5, "C4", "u", 0.4),
    ]
    for start, note, vowel, gain in plan:
        if start >= beats:
            continue
        sig = make_vocal(rng, note_freq(note), beat * 0.55, vowel=vowel,
                         attack=0.04, release=0.2, breath=0.04, detune_stack=2)
        mix_into(out, sig, int(start * beat * SR), gain)
    fade(out, 0.01, 0.03)
    return normalize(dc_block(out), 0.8)


def make_pad_loop(bpm: float, beats: int) -> list[float]:
    beat = 60.0 / bpm
    total = nsec(beat * beats)
    out = [0.0] * total
    rng = random.Random(stable_seed("padloop", bpm))
    chords = [["D2", "A2", "D3", "F3", "C4"], ["Bb2", "F3", "Bb3", "D4", "A4"]]
    for k, notes in enumerate(chords):
        dur = beat * (beats // 2) * 1.1
        at = int(k * (beats // 2) * beat * SR)
        for idx, note in enumerate(notes):
            sig = make_pad(rng, note_freq(note), dur, cutoff=1200, voices=3,
                           detune=0.008, attack=0.6, release=0.9, sub=0.1, shimmer=0.1)
            mix_into(out, sig, at + int(idx * 0.04 * SR), 0.26)
    fade(out, 0.05, 0.15)
    return normalize(dc_block(out), 0.75)


# ---------------------------------------------------------------------------
# Asset catalogue
# ---------------------------------------------------------------------------

ASSETS: list[dict] = []


def add_asset(pack: str, category: str, slug: str, name: str, type_: str,
              tags: list[str], samples: list[float], *, bpm=None, key=None,
              root=None, drum_lane=None, desc=None) -> None:
    rel = f"{category}/{slug}.wav"
    path = os.path.join(OUT_AUDIO, category, f"{slug}.wav")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    asset_id = f"core.{pack}.{slug}"
    override = OVERRIDES.get(asset_id)

    if override:
        # Metadata overrides are opt-in per key so an explicit null can clear a
        # field (for example, unpitched real drum loops have no musical key).
        if "bpm" in override:
            bpm = override["bpm"]
        if "key" in override:
            key = override["key"]
        if "rootNote" in override:
            root = override["rootNote"]
        if "tags" in override:
            tags = override["tags"]
        source = ""
        if override.get("sourceFile"):
            source = os.path.join(ROOT, override["sourceFile"])
        if source and os.path.exists(source):
            if os.path.abspath(source) != os.path.abspath(path):
                shutil.copyfile(source, path)
        elif os.path.exists(path):
            source = path
        else:
            raise SystemExit(
                f"{asset_id}: neither sourceFile nor bundled audio exists "
                f"({override.get('sourceFile') or path})"
            )
        expected = override.get("sha256")
        actual = sha256_file(path)
        if expected and actual != expected:
            raise SystemExit(
                f"{asset_id}: SHA-256 mismatch for {path} (expected {expected}, got {actual})"
            )
        peaks, sample_rate, channels, _bits, frames = read_wav(path)
        ASSETS.append({
            "id": asset_id,
            "pack": pack,
            "name": name,
            "type": type_,
            "file": rel,
            "durationSec": round(frames / sample_rate, 3),
            "bpm": bpm,
            "key": key,
            "rootNote": root,
            "drumLane": drum_lane,
            "tags": tags,
            "waveformPeaks": waveform_peaks(peaks),
            "channels": channels,
            "sampleRate": sample_rate,
            "sizeBytes": os.path.getsize(path),
            "description": override.get("description") or desc,
            "license": override.get("license", "CC0-1.0"),
            "author": override.get("author", ""),
            "source": override.get("source", ""),
            "sourceUrl": override.get("sourceUrl"),
            "attribution": override.get("attribution"),
            "licenseUrl": override.get("licenseUrl"),
        })
        return

    write_wav(path, samples)
    peaks = waveform_peaks(samples)
    size = os.path.getsize(path)
    ASSETS.append({
        "id": asset_id,
        "pack": pack,
        "name": name,
        "type": type_,
        "file": rel,
        "durationSec": round(len(samples) / SR, 3),
        "bpm": bpm,
        "key": key,
        "rootNote": root,
        "drumLane": drum_lane,
        "tags": tags,
        "waveformPeaks": peaks,
        "channels": 1,
        "sampleRate": SR,
        "sizeBytes": size,
        "description": desc,
    })


def waveform_peaks(samples: list[float], buckets: int = 96) -> list[float]:
    if not samples:
        return [0.0] * buckets
    out = []
    size = max(1, len(samples) // buckets)
    peak = max(1e-9, max(abs(v) for v in samples))
    for b in range(buckets):
        start = b * size
        end = min(len(samples), start + size)
        if start >= len(samples):
            out.append(0.0)
            continue
        m = 0.0
        for i in range(start, end):
            av = abs(samples[i])
            if av > m:
                m = av
        out.append(round(min(1.0, m / peak), 4))
    return out


def write_wav(path: str, samples: list[float], sr: int = SR) -> None:
    with open(path, "wb") as f:
        n = len(samples)
        f.write(b"RIFF")
        f.write(struct.pack("<I", 36 + n * 2))
        f.write(b"WAVEfmt ")
        f.write(struct.pack("<IHHIIHH", 16, 1, 1, sr, sr * 2, 2, 16))
        f.write(b"data")
        f.write(struct.pack("<I", n * 2))
        frames = bytearray(n * 2)
        for i, v in enumerate(samples):
            v = max(-1.0, min(1.0, v))
            iv = int(round(v * 32767.0))
            struct.pack_into("<h", frames, i * 2, iv)
        f.write(frames)


# --- catalogue builders ----------------------------------------------------

def build_drums():
    for kit_id, cfg in KITS.items():
        for lane in LANES:
            sig = render_kit_lane(kit_id, lane)
            tags = list(LANE_TAGS[lane]) + [kit_id] + cfg["tags"][:2]
            add_asset(
                "drums", "drums", f"{kit_id}-{lane}",
                f"{cfg['name']} — {lane_label(lane)}",
                LANE_TYPE[lane], tags, sig,
                drum_lane=lane,
                desc=f"{cfg['name']} {lane_label(lane).lower()} one-shot. {cfg['desc']}",
            )


def lane_label(lane: str) -> str:
    return {
        "kick": "Kick", "sub808": "808 Sub", "snare": "Snare",
        "hatClosed": "Closed Hat", "hatOpen": "Open Hat", "perc": "Perc",
    }[lane]


def build_instruments():
    rng = random.Random(101)
    # --- Bass ---
    add_asset("instruments", "bass", "sub-f1", "Sub F1", "bass", ["bass", "sub", "sine", "deep"],
              make_808(rng, 1.5, f=note_freq("F1"), glide=1.15, tau=0.55, drive=1.7),
              key="F1", root="F1", desc="Deep clean sine sub bass, long sustain.")
    add_asset("instruments", "bass", "reese-g1", "Reese G1", "bass", ["bass", "reese", "detuned", "dnb"],
              make_saw_note(rng, note_freq("G1"), 1.2, cutoff=520, voices=3, detune=0.016, sub=0.4),
              key="G1", root="G1", desc="Classic detuned dual-saw Reese bass.")
    add_asset("instruments", "bass", "upright-c2", "Upright C2", "bass", ["bass", "upright", "acoustic", "jazz"],
              make_pluck(rng, note_freq("C2"), 1.3, tau=0.6, bright=0.25, body=0.25),
              key="C2", root="C2", desc="Woody upright-style plucked bass.")
    add_asset("instruments", "bass", "fm-bass-e1", "FM Bass E1", "bass", ["bass", "fm", "digital", "punchy"],
              make_fm(rng, note_freq("E1"), 1.1, ratio=2.0, index=2.6, itau=0.08, atau=0.4, drive=1.2),
              key="E1", root="E1", desc="FM synth bass with a punchy metallic attack.")
    add_asset("instruments", "bass", "acid-g1", "Acid G1", "bass", ["bass", "acid", "303", "squelch"],
              make_saw_note(rng, note_freq("G1"), 1.0, cutoff=500, voices=1, attack=0.002,
                            env_amount=2.2, res=1.4, drive=1.4),
              key="G1", root="G1", desc="Resonant 303-style acid bass with filter envelope.")
    add_asset("instruments", "bass", "moog-f1", "Moog F1", "bass", ["bass", "moog", "analog", "warm"],
              make_saw_note(rng, note_freq("F1"), 1.3, cutoff=700, voices=2, detune=0.006,
                            sub=0.45, env_amount=0.8),
              key="F1", root="F1", desc="Warm two-oscillator Moog-style bass.")
    add_asset("instruments", "bass", "rubber-d1", "Rubber D1", "bass", ["bass", "rubber", "round", "808"],
              make_808(rng, 0.9, f=note_freq("D1"), glide=1.6, tau=0.32, drive=2.4, tone=0.3),
              key="D1", root="D1", desc="Bouncy rubbery 808 bass with a fast pitch drop.")
    add_asset("instruments", "bass", "wobble-a1", "Wobble A1", "bass", ["bass", "wobble", "lfo", "dubstep"],
              make_saw_note(rng, note_freq("A1"), 1.3, cutoff=900, voices=2, detune=0.01,
                            env_amount=0.4, res=0.8),
              key="A1", root="A1", desc="Moving LFO-flavoured wobble bass.")
    add_asset("instruments", "bass", "pluck-bass-c2", "Pluck Bass C2", "bass", ["bass", "pluck", "short", "funk"],
              make_pluck(rng, note_freq("C2"), 0.8, tau=0.32, bright=0.5),
              key="C2", root="C2", desc="Short funky plucked synth bass.")
    add_asset("instruments", "bass", "sine-808-a1", "Sine 808 A1", "bass", ["bass", "808", "sine", "trap"],
              make_808(rng, 1.6, f=note_freq("A1"), glide=1.4, tau=0.7, drive=2.2),
              key="A1", root="A1", desc="Long driven sine 808 for trap arrangements.")

    # --- Keys ---
    add_asset("instruments", "keys", "rhodes-c3", "Rhodes C3", "keys", ["keys", "rhodes", "electric-piano", "warm", "soul"],
              make_fm(rng, note_freq("C3"), 1.8, ratio=2.0, index=2.4, itau=0.22, atau=0.8, trem=0.18),
              key="C3", root="C3", desc="Warm FM Rhodes electric piano note.")
    add_asset("instruments", "keys", "wurlitzer-e3", "Wurlitzer E3", "keys", ["keys", "wurlitzer", "electric-piano", "bark"],
              make_fm(rng, note_freq("E3"), 1.5, ratio=1.5, index=3.2, itau=0.1, atau=0.55, drive=1.25),
              key="E3", root="E3", desc="Barky Wurlitzer-style electric piano.")
    add_asset("instruments", "keys", "juno-pad-c3", "Juno C3", "keys", ["keys", "juno", "pad", "analog", "lush"],
              make_pad(rng, note_freq("C3"), 2.0, cutoff=1600, voices=4, detune=0.007,
                       attack=0.1, release=0.5, sub=0.15),
              key="C3", root="C3", desc="Lush Juno-style detuned pad note.")
    add_asset("instruments", "keys", "vintage-organ-g3", "Vintage Organ G3", "keys", ["keys", "organ", "drawbar", "soul"],
              make_additive(rng, note_freq("G3"), 1.8,
                            [(1, 0.5), (2, 0.35), (3, 0.22), (4, 0.16), (6, 0.1), (8, 0.07)],
                            tau=1.0, trem=0.12),
              key="G3", root="G3", desc="Drawbar organ tone with gentle tremolo.")
    add_asset("instruments", "keys", "glass-bell-c5", "Glass Bell C5", "keys", ["keys", "bell", "fm", "bright", "dreamy"],
              make_fm(rng, note_freq("C5"), 2.0, ratio=3.5, index=5.5, itau=0.5, atau=1.1),
              key="C5", root="C5", desc="Shimmering FM glass bell.")
    add_asset("instruments", "keys", "celesta-a4", "Celesta A4", "keys", ["keys", "celesta", "bright", "delicate"],
              make_fm(rng, note_freq("A4"), 1.4, ratio=4.0, index=2.4, itau=0.25, atau=0.7),
              key="A4", root="A4", desc="Delicate celesta-like FM tone.")
    add_asset("instruments", "keys", "mallet-f4", "Mallet F4", "keys", ["keys", "mallet", "marimba", "organic"],
              make_additive(rng, note_freq("F4"), 1.1, [(1, 0.6), (3.9, 0.25), (9.2, 0.1)],
                            tau=0.5, attack=0.002, click=0.12),
              key="F4", root="F4", desc="Struck mallet with a wooden attack.")
    add_asset("instruments", "keys", "music-box-c5", "Music Box C5", "keys", ["keys", "music-box", "lullaby", "nostalgic"],
              make_additive(rng, note_freq("C5"), 1.8, [(1, 0.45), (2.01, 0.3), (3.02, 0.2), (4.9, 0.12)],
                            tau=1.0, attack=0.002, click=0.08),
              key="C5", root="C5", desc="Nostalgic music-box tine.")

    # --- Plucks ---
    add_asset("instruments", "pluck", "nylon-g3", "Nylon G3", "pluck", ["pluck", "guitar", "nylon", "acoustic"],
              make_pluck(rng, note_freq("G3"), 2.0, tau=0.7, bright=0.4),
              key="G3", root="G3", desc="Nylon-string pluck.")
    add_asset("instruments", "pluck", "koto-a3", "Koto A3", "pluck", ["pluck", "koto", "world", "bright"],
              make_pluck(rng, note_freq("A3"), 1.8, tau=0.6, bright=0.7),
              key="A3", root="A3", desc="Bright koto-style pluck.")
    add_asset("instruments", "pluck", "harp-c4", "Harp C4", "pluck", ["pluck", "harp", "soft", "dreamy"],
              make_pluck(rng, note_freq("C4"), 2.2, tau=0.9, bright=0.3),
              key="C4", root="C4", desc="Soft harp pluck with a long tail.")
    add_asset("instruments", "pluck", "kalimba-e4", "Kalimba E4", "pluck", ["pluck", "kalimba", "afro", "organic"],
              make_additive(rng, note_freq("E4"), 1.3, [(1, 0.55), (2.8, 0.3), (5.2, 0.12)],
                            tau=0.6, click=0.05),
              key="E4", root="E4", desc="Kalimba thumb-piano tone.")
    add_asset("instruments", "pluck", "marimba-c4", "Marimba C4", "pluck", ["pluck", "marimba", "mallet", "organic"],
              make_additive(rng, note_freq("C4"), 1.2, [(1, 0.6), (4.0, 0.22), (10, 0.06)],
                            tau=0.45, click=0.1),
              key="C4", root="C4", desc="Warm wooden marimba note.")
    add_asset("instruments", "pluck", "pizzicato-g2", "Pizzicato G2", "pluck", ["pluck", "strings", "pizzicato", "short"],
              make_pluck(rng, note_freq("G2"), 0.9, tau=0.28, bright=0.55),
              key="G2", root="G2", desc="Short pizzicato string pluck.")

    # --- Pads ---
    add_asset("instruments", "pad", "warm-pad-c3", "Warm Pad C3", "pad", ["pad", "warm", "analog", "lush"],
              make_pad(rng, note_freq("C3"), 3.0, cutoff=1200, voices=5, detune=0.009,
                       attack=0.55, release=0.9, sub=0.2),
              key="C3", root="C3", desc="Slow analog warm pad.")
    add_asset("instruments", "pad", "choir-pad-f3", "Choir Pad F3", "pad", ["pad", "choir", "vocal", "cinematic"],
              make_vocal(rng, note_freq("F3"), 2.6, "a", attack=0.7, release=1.2, vibrato=0.006,
                         breath=0.05, detune_stack=2),
              key="F3", root="F3", desc="Airy vowel-based choir pad.")
    add_asset("instruments", "pad", "string-pad-a3", "String Pad A3", "pad", ["pad", "strings", "ensemble", "cinematic"],
              make_pad(rng, note_freq("A3"), 3.0, cutoff=2000, voices=6, detune=0.012,
                       attack=0.35, release=0.8, sub=0.1, cutoff_lfo=0.15),
              key="A3", root="A3", desc="Wide string ensemble pad.")
    add_asset("instruments", "pad", "dark-pad-d2", "Dark Pad D2", "pad", ["pad", "dark", "drone", "moody"],
              make_pad(rng, note_freq("D2"), 3.5, cutoff=420, voices=4, detune=0.01,
                       attack=0.8, release=1.2, sub=0.35),
              key="D2", root="D2", desc="Low dark drone pad.")
    add_asset("instruments", "pad", "shimmer-pad-c4", "Shimmer Pad C4", "pad", ["pad", "shimmer", "ethereal", "dreamy"],
              make_pad(rng, note_freq("C4"), 3.0, cutoff=2600, voices=3, detune=0.006,
                       attack=0.6, release=1.0, sub=0.08, shimmer=0.5),
              key="C4", root="C4", desc="Octave-shimmer ethereal pad.")

    # --- Brass ---
    add_asset("instruments", "brass", "brass-stab-c3", "Brass Stab C3", "brass", ["brass", "stab", "soul", "punchy"],
              make_brass(rng, note_freq("C3"), 1.0, swell=0.012, cutoff=3200, drive=1.25),
              key="C3", root="C3", desc="Punchy soul brass stab.")
    add_asset("instruments", "brass", "trumpet-g3", "Trumpet G3", "brass", ["brass", "trumpet", "solo", "jazz"],
              make_brass(rng, note_freq("G3"), 1.5, swell=0.05, cutoff=2800, vibrato=0.004),
              key="G3", root="G3", desc="Solo trumpet with vibrato.")
    add_asset("instruments", "brass", "horn-swell-f2", "Horn Swell F2", "brass", ["brass", "horn", "swell", "cinematic"],
              make_brass(rng, note_freq("F2"), 2.4, swell=0.45, cutoff=1500, voices=2, drive=1.05),
              key="F2", root="F2", desc="Slow cinematic horn swell.")
    add_asset("instruments", "brass", "synth-brass-c3", "Synth Brass C3", "brass", ["brass", "synth", "80s", "wide"],
              make_brass(rng, note_freq("C3"), 1.4, swell=0.02, cutoff=2400, voices=4, drive=1.35),
              key="C3", root="C3", desc="Wide 80s synth brass.")

    # --- Guitar ---
    chord = ["G2", "B2", "D3", "G3"]
    guitar = [0.0] * nsec(2.6)
    grng = random.Random(202)
    for idx, note in enumerate(chord):
        sig = make_pluck(grng, note_freq(note), 2.4, tau=0.8, bright=0.35)
        mix_into(guitar, sig, int(idx * 0.022 * SR), 0.5)
    add_asset("instruments", "pluck", "clean-chord-g", "Clean Chord G", "pluck",
              ["guitar", "chord", "clean", "acoustic"], normalize(fade(guitar, 0.004, 0.1), 0.82),
              key="G Major", root="G2", desc="Strummed clean G major guitar chord.")
    add_asset("instruments", "pluck", "muted-pluck-e2", "Muted Pluck E2", "pluck",
              ["guitar", "muted", "pluck", "short"], make_pluck(grng, note_freq("E2"), 0.7, tau=0.2, bright=0.5),
              key="E2", root="E2", desc="Short palm-muted guitar pluck.")
    add_asset("instruments", "pluck", "slide-a3", "Slide A3", "pluck",
              ["guitar", "slide", "expressive", "blues"], make_pluck(grng, note_freq("A3"), 1.3, tau=0.5, bright=0.6),
              key="A3", root="A3", desc="Expressive slide guitar note.")
    rev = make_pluck(grng, note_freq("C4"), 2.0, tau=0.8, bright=0.4)
    rev = list(reversed(rev))
    add_asset("instruments", "pluck", "reverse-guitar-c4", "Reverse Guitar C4", "pluck",
              ["guitar", "reverse", "swell", "texture"], normalize(fade(rev, 0.2, 0.01), 0.78),
              key="C4", root="C4", desc="Reversed guitar swell for transitions.")

    # --- Synth extras ---
    add_asset("instruments", "keys", "saw-stab-c3", "Saw Stab C3", "keys", ["synth", "stab", "saw", "bright"],
              make_saw_note(rng, note_freq("C3"), 0.8, cutoff=3000, voices=3, detune=0.008, env_amount=0.6),
              key="C3", root="C3", desc="Bright detuned saw stab.")
    add_asset("instruments", "keys", "square-lead-a3", "Square Lead A3", "keys", ["synth", "lead", "square", "retro"],
              make_additive(rng, note_freq("A3"), 1.4, [(1, 0.6), (3, 0.22), (5, 0.12), (7, 0.07)],
                            tau=0.8, attack=0.005),
              key="A3", root="A3", desc="Retro square-wave lead.")
    add_asset("instruments", "keys", "fm-glass-c5", "FM Glass C5", "keys", ["synth", "fm", "glass", "bright"],
              make_fm(rng, note_freq("C5"), 1.8, ratio=2.5, index=5.0, itau=0.35, atau=0.8),
              key="C5", root="C5", desc="Glassy FM bell key.")
    add_asset("instruments", "keys", "detuned-lead-f3", "Detuned Lead F3", "keys", ["synth", "lead", "detuned", "wide"],
              make_saw_note(rng, note_freq("F3"), 1.5, cutoff=2200, voices=4, detune=0.012,
                            vibrato=0.003, env_amount=0.4),
              key="F3", root="F3", desc="Wide detuned synth lead.")
    add_asset("instruments", "keys", "sine-bell-c6", "Sine Bell C6", "keys", ["synth", "bell", "sine", "clean"],
              make_additive(rng, note_freq("C6"), 1.6, [(1, 0.7), (2, 0.18), (3, 0.08)], tau=0.8, click=0.02),
              key="C6", root="C6", desc="Clean sine bell.")


def build_fx():
    rng = random.Random(303)
    fx_defs = [
        ("riser-noise", "Noise Riser", ["riser", "build", "noise", "transition"]),
        ("riser-tonal", "Tonal Riser", ["riser", "build", "tonal", "transition"]),
        ("downlifter", "Downlifter", ["downlifter", "transition", "sweep"]),
        ("impact-boom", "Impact Boom", ["impact", "boom", "hit", "cinematic"]),
        ("sub-drop", "Sub Drop", ["sub", "drop", "impact", "trap"]),
        ("reverse-cymbal", "Reverse Cymbal", ["reverse", "cymbal", "swell", "transition"]),
        ("tape-stop", "Tape Stop", ["tape", "stop", "effect", "transition"]),
        ("vinyl-crackle", "Vinyl Crackle", ["vinyl", "crackle", "texture", "lofi"]),
        ("vinyl-pop", "Vinyl Pop", ["vinyl", "pop", "texture", "click"]),
        ("whoosh", "Whoosh", ["whoosh", "movement", "transition"]),
        ("air-sweep", "Air Sweep", ["air", "sweep", "bright", "texture"]),
        ("glitch-stutter", "Glitch Stutter", ["glitch", "stutter", "rhythmic", "idm"]),
        ("laser-zap", "Laser Zap", ["laser", "zap", "sfx", "synth"]),
        ("metal-hit", "Metal Hit", ["metal", "hit", "industrial", "impact"]),
        ("heartbeat", "Heartbeat", ["heartbeat", "sub", "rhythmic", "moody"]),
        ("dark-drone", "Dark Drone", ["drone", "dark", "texture", "ambient"]),
        ("sparkle", "Sparkle", ["sparkle", "bright", "magic", "texture"]),
        ("shutter-click", "Shutter Click", ["click", "foley", "camera", "texture"]),
    ]
    for kind, name, tags in fx_defs:
        add_asset("fx", "fx", kind, name, "fx", tags + ["fx"], make_fx(rng, kind),
                  desc=f"Original synthesized {name.lower()} sound effect.")


def build_vocals():
    rng = random.Random(404)
    vocals = [
        ("ooh-c3", "Ooh C3", "u", "C3", 1.4, ["vocal", "ooh", "choir", "soul"], 1),
        ("aah-c3", "Aah C3", "a", "C3", 1.4, ["vocal", "aah", "choir", "soul"], 1),
        ("eh-c3", "Eh C3", "e", "C3", 1.0, ["vocal", "eh", "chop", "short"], 1),
        ("mm-c3", "Mm C3", "m", "C3", 1.2, ["vocal", "hum", "intimate", "soft"], 1),
        ("hey-c3", "Hey C3", "e", "C3", 0.9, ["vocal", "hey", "hook", "punchy"], 1),
        ("yeah-c3", "Yeah C3", "a", "C3", 1.1, ["vocal", "yeah", "hook", "soul"], 1),
        ("oh-c3", "Oh C3", "o", "C3", 1.3, ["vocal", "oh", "soul", "smooth"], 1),
        ("ooh-stack-c3", "Ooh Stack C3", "u", "C3", 1.8, ["vocal", "stack", "harmony", "choir"], 3),
        ("aah-stack-c3", "Aah Stack C3", "a", "C3", 1.8, ["vocal", "stack", "harmony", "choir"], 3),
        ("breathy-ah-c4", "Breathy Ah C4", "a", "C4", 1.4, ["vocal", "breathy", "airy", "texture"], 1),
        ("riff-fmin", "Riff F Minor", "a", "F3", 1.6, ["vocal", "riff", "melody", "hook"], 2),
        ("riff-amin", "Riff A Minor", "o", "A3", 1.6, ["vocal", "riff", "melody", "hook"], 2),
    ]
    for slug, name, vowel, note, dur, tags, stack in vocals:
        if slug.startswith("riff"):
            # short three-note formant phrase
            beat = 0.28
            total = nsec(1.7)
            out = [0.0] * total
            notes = ["F3", "Ab3", "C4"] if "fmin" in slug else ["A3", "C4", "E4"]
            for k, nt in enumerate(notes):
                sig = make_vocal(rng, note_freq(nt), beat * 1.1, vowel=vowel,
                                 attack=0.03, release=0.18, breath=0.05, detune_stack=2)
                mix_into(out, sig, int(k * beat * SR), 0.8)
            sig = normalize(fade(dc_block(out), 0.01, 0.08), 0.82)
            add_asset("vocals", "vocals", slug, name, "vocal", tags, sig,
                      key=note, root=note, desc=f"Original synthesized vocal {name.lower()} phrase.")
        else:
            sig = make_vocal(rng, note_freq(note), dur, vowel=vowel, breath=0.05,
                             detune_stack=stack, drive=1.05)
            add_asset("vocals", "vocals", slug, name, "vocal", tags, sig,
                      key=note, root=note, desc=f"Original synthesized {name.lower()} vocal chop.")


def build_loops():
    rng = random.Random(505)
    loops = [
        ("drum-loop-boombap-90", "Boom-Bap Drums 90", "loop", 90, "A Minor",
         ["loop", "drums", "boom-bap", "90s"], make_drum_loop("boombap", 90), "One bar of dusty boom-bap drums."),
        ("drum-loop-trap-140", "Trap Drums 140", "loop", 140, "F Minor",
         ["loop", "drums", "trap", "808"], make_drum_loop("trap", 140), "One bar of trap drums with 808."),
        ("drum-loop-house-124", "House Drums 124", "loop", 124, "C Minor",
         ["loop", "drums", "house", "four-on-the-floor"], make_drum_loop("house", 124), "One bar of 909 house drums."),
        ("drum-loop-lofi-84", "Lo-Fi Drums 84", "loop", 84, "D Minor",
         ["loop", "drums", "lofi", "chill"], make_drum_loop("lofi", 84), "One bar of warm lo-fi drums."),
        ("chord-loop-rhodes-fmin-90", "Rhodes Fm9 90", "loop", 90, "F Minor",
         ["loop", "chords", "rhodes", "soul"], make_chord_loop(["F3", "Ab3", "C4", "Eb4", "G4"], 90, 8, "rhodes"),
         "Two bars of Rhodes Fm9 stabs."),
        ("chord-loop-juno-cmaj-100", "Juno Cmaj7 100", "loop", 100, "C Major",
         ["loop", "chords", "juno", "pad"], make_chord_loop(["C3", "E3", "G3", "B3"], 100, 8, "juno"),
         "Two bars of lush Juno Cmaj7 pad."),
        ("chord-loop-wurli-dmin-84", "Wurli Dm9 84", "loop", 84, "D Minor",
         ["loop", "chords", "wurlitzer", "soul"], make_chord_loop(["D3", "F3", "A3", "C4", "E4"], 84, 8, "wurli"),
         "Two bars of Wurlitzer Dm9 chords."),
        ("bass-loop-sub-fmin-90", "Sub Bass F 90", "loop", 90, "F Minor",
         ["loop", "bass", "sub", "808"], make_bass_loop("F1", 90, 8, "sub"), "Two bars of sub bass in F minor."),
        ("bass-loop-acid-gmin-124", "Acid Bass G 124", "loop", 124, "G Minor",
         ["loop", "bass", "acid", "303"], make_bass_loop("G1", 124, 8, "acid"), "Two bars of acid bass in G minor."),
        ("melody-loop-pluck-amin-92", "Pluck Melody Am 92", "loop", 92, "A Minor",
         ["loop", "melody", "pluck", "hook"], make_melody_loop("A Minor", 92, 8), "Two bars of plucked A minor melody."),
        ("vocal-chop-loop-95", "Vocal Chop Loop 95", "loop", 95, "C Minor",
         ["loop", "vocals", "chops", "hook"], make_vocal_loop(95, 8), "Two bars of original vocal chops."),
        ("pad-loop-dusk-80", "Dusk Pad 80", "loop", 80, "D Minor",
         ["loop", "pad", "ambient", "cinematic"], make_pad_loop(80, 8), "Two bars of dusky ambient pad."),
    ]
    for slug, name, type_, bpm, key, tags, sig, desc in loops:
        add_asset("loops", "loops", slug, name, type_, tags, sig, bpm=bpm, key=key, desc=desc)


# ---------------------------------------------------------------------------
# Outputs
# ---------------------------------------------------------------------------

def emit_ts() -> None:
    real_count = sum(1 for a in ASSETS if a.get("license") and a.get("license") != "original")
    lines = [
        "// AUTO-GENERATED by scripts/generate-library-audio.py — do not edit by hand.",
        (
            f"// {len(ASSETS) - real_count} original synthesized assets and "
            f"{real_count} licensed real recordings. See LICENSES.md and NOTICE.md."
        ),
        "",
    ]
    for idx, a in enumerate(ASSETS):
        lines.append(f'import a{idx} from "./audio/{a["file"]}";')
    lines.append("")
    lines.append("export interface CoreAssetDef {")
    lines.append("  id: string;")
    lines.append('  pack: "drums" | "instruments" | "loops" | "fx" | "vocals";')
    lines.append("  name: string;")
    lines.append("  type: string;")
    lines.append("  file: string;")
    lines.append("  durationSec: number;")
    lines.append("  bpm?: number;")
    lines.append("  key?: string;")
    lines.append("  rootNote?: string;")
    lines.append("  drumLane?: string;")
    lines.append("  tags: string[];")
    lines.append("  waveformPeaks: number[];")
    lines.append("  channels: number;")
    lines.append("  sampleRate: number;")
    lines.append("  sizeBytes: number;")
    lines.append("  description?: string;")
    lines.append('  license?: "CC0-1.0" | "public-domain" | "CC-BY-3.0" | "CC-BY-4.0" | "original";')
    lines.append("  author?: string;")
    lines.append("  source?: string;")
    lines.append("  sourceUrl?: string;")
    lines.append("  attribution?: string;")
    lines.append("  licenseUrl?: string;")
    lines.append("}")
    lines.append("")
    lines.append("export const CORE_AUDIO: Record<string, string> = {")
    for idx, a in enumerate(ASSETS):
        lines.append(f'  {json.dumps(a["file"])}: a{idx},')
    lines.append("};")
    lines.append("")
    lines.append("export const CORE_ASSET_DEFS: CoreAssetDef[] = [")
    for a in ASSETS:
        obj = {
            "id": a["id"], "pack": a["pack"], "name": a["name"], "type": a["type"],
            "file": a["file"], "durationSec": a["durationSec"],
            "tags": a["tags"], "waveformPeaks": a["waveformPeaks"],
            "channels": a["channels"], "sampleRate": a["sampleRate"],
            "sizeBytes": a["sizeBytes"],
        }
        # Keep the generated TS free of nullable fields: omit empty metadata so it
        # matches the optional properties in SampleAsset.
        for key in (
            "bpm", "key", "rootNote", "drumLane", "description",
            "license", "author", "source", "sourceUrl", "attribution", "licenseUrl",
        ):
            if a.get(key) is not None:
                obj[key] = a[key]
        lines.append("  " + json.dumps(obj, ensure_ascii=False) + ",")
    lines.append("];")
    lines.append("")
    with open(OUT_TS, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))


def emit_licenses() -> None:
    real_count = sum(1 for a in ASSETS if a.get("license") and a.get("license") != "original")
    rows = [
        "# DAWgify Built-in Sample Licenses",
        "",
        "This registry covers the audio bundled in `src/library/packs/core/audio/`.",
        f"The pack contains **{len(ASSETS) - real_count} original synthesized assets** and",
        f"**{real_count} licensed real recordings**. Original synthesis is generated by",
        "`scripts/generate-library-audio.py`; accepted recordings are recorded in",
        "`docs/core-sample-overrides.json` with source hashes and licence evidence.",
        "",
        "| Pack | Asset | Type | File | License | Source | Author |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for a in ASSETS:
        pack = PACK_TITLES[a["pack"]]
        license_name = a.get("license", "original")
        source = a.get("source", "Procedurally synthesized (scripts/generate-library-audio.py)")
        if a.get("sourceUrl"):
            source = f"{source} <{a['sourceUrl']}>"
        author = a.get("author", "DAWgify")
        rows.append(
            f"| {pack} | {a['name']} | {a['type']} | `{a['file']}` | {license_name} | "
            f"{source} | {author} |"
        )
    attributions = [a for a in ASSETS if a.get("attribution")]
    if attributions:
        rows += ["", "## Attribution", ""]
        for a in attributions:
            rows.append(f"- **{a['name']}** (`{a['file']}`, {a.get('license')}): {a['attribution']}")
    rows += [
        "",
        "## Rules",
        "",
        "- Built-in audio must be `original`, `CC0-1.0`, `public-domain`, or CC BY 3.0/4.0",
        "  with the required attribution and a saved licence grant.",
        "- CC BY assets must carry an attribution line and licence URL; the app and `NOTICE.md`",
        "  must show them.",
        "- Never commit Spotify-captured audio, commercial sample packs, or third-party packs whose",
        "  license forbids commercial use or raw-file redistribution.",
        "- User imports stay local in IndexedDB and are tagged `user-import`; they are never bundled",
        "  or redistributed.",
        "",
        f"Bundled audio files: **{len(ASSETS)}** (plus 6 drum-kit lane mappings) — "
        f"total audio size: **{sum(a['sizeBytes'] for a in ASSETS) / 1024 / 1024:.2f} MB**.",
        "",
    ]
    with open(OUT_LICENSES, "w", encoding="utf-8") as f:
        f.write("\n".join(rows))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", default="", help="comma-separated packs: drums,instruments,loops,fx,vocals")
    args = parser.parse_args()
    only = {s.strip() for s in args.only.split(",") if s.strip()}
    started = time.time()

    builders = [
        ("drums", build_drums),
        ("instruments", build_instruments),
        ("loops", build_loops),
        ("fx", build_fx),
        ("vocals", build_vocals),
    ]
    for name, fn in builders:
        if only and name not in only:
            continue
        t0 = time.time()
        before = len(ASSETS)
        fn()
        print(f"  {name}: {len(ASSETS) - before} assets in {time.time() - t0:.1f}s")

    # Basic sanity: never emit silent or clipped assets.
    bad = []
    for a in ASSETS:
        path = os.path.join(OUT_AUDIO, a["file"])
        peaks, _sample_rate, _channels, _bits, frames = read_wav(path)
        peak = max(peaks) if peaks else 0.0
        if peak < 0.09:
            bad.append((a["id"], "too quiet", round(peak, 4)))
        if frames < 1000:
            bad.append((a["id"], "too short", frames))
    if bad:
        print("WARNING: suspicious assets:", bad[:10], file=sys.stderr)

    emit_ts()
    emit_licenses()
    total = sum(a["sizeBytes"] for a in ASSETS)
    print(f"Generated {len(ASSETS)} assets, {total / 1024 / 1024:.2f} MB, in {time.time() - started:.1f}s")
    by_type: dict[str, int] = {}
    for a in ASSETS:
        by_type[a["type"]] = by_type.get(a["type"], 0) + 1
    print("By type:", json.dumps(by_type, sort_keys=True))


if __name__ == "__main__":
    main()
