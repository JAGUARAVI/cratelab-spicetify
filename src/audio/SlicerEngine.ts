import { KeyboardLayout, Slice } from "../types";

export const QWERTY_32_KEYS = [
  "1", "2", "3", "4", "5", "6", "7", "8",
  "q", "w", "e", "r", "t", "y", "u", "i",
  "a", "s", "d", "f", "g", "h", "j", "k",
  "z", "x", "c", "v", "b", "n", "m", ",",
];

export const MPC_16_KEYS = [
  "1", "2", "3", "4",
  "q", "w", "e", "r",
  "a", "s", "d", "f",
  "z", "x", "c", "v",
];

// Chromatic piano mapping across laptop keyboard (2 octaves: C3 to E5)
export const CHROMATIC_KEY_MAP: Record<string, number> = {
  z: 0, s: 1, x: 2, d: 3, c: 4, v: 5, g: 6, b: 7, h: 8, n: 9, j: 10, m: 11,
  ",": 12, l: 13, ".": 14, ";": 15, "/": 16,
  q: 12, "2": 13, w: 14, "3": 15, e: 16, r: 17, "5": 18, t: 19, "6": 20, y: 21, "7": 22, u: 23,
  i: 24, "9": 25, o: 26, "0": 27, p: 28,
};

export const SLICE_COLORS = [
  "#f43f5e", "#f97316", "#eab308", "#22c55e",
  "#14b8a6", "#06b6d4", "#3b82f6", "#8b5cf6",
  "#d946ef", "#ec4899", "#fb7185", "#fb923c",
  "#facc15", "#4ade80", "#2dd4bf", "#38bdf8",
];

export function getKeysForLayout(layout: KeyboardLayout): string[] {
  return layout === "mpc16" ? MPC_16_KEYS : QWERTY_32_KEYS;
}

export function createSlice(
  index: number,
  start: number,
  end: number,
  layout: KeyboardLayout = "qwerty32"
): Slice {
  const keys = getKeysForLayout(layout);
  const safeStart = Math.max(0, Number.isFinite(start) ? start : 0);
  const safeEnd = Math.max(safeStart + 0.02, Number.isFinite(end) ? end : safeStart + 0.02);
  return {
    id: `slice-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
    index,
    ordinal: index + 1,
    name: `Chop ${index + 1}`,
    start: safeStart,
    end: safeEnd,
    color: SLICE_COLORS[index % SLICE_COLORS.length],
    pitchSemitones: 0,
    detuneCents: 0,
    reverse: false,
    gain: 1,
    pan: 0,
    attack: 0.004,
    decay: 0.1,
    sustain: 1,
    release: 0.06,
    triggerMode: "oneshot",
    chokeGroup: 1,
    keyBinding: keys[index] || "",
  };
}

export function reassignKeyBindings(slices: Slice[], layout: KeyboardLayout): Slice[] {
  const keys = getKeysForLayout(layout);
  return slices.map((s, i) => ({
    ...s,
    index: i,
    // Keep the stable display number; only auto-generated slices get a new one.
    ordinal: s.ordinal ?? i + 1,
    color: SLICE_COLORS[(s.ordinal ? s.ordinal - 1 : i) % SLICE_COLORS.length],
    keyBinding: keys[i] || "",
  }));
}

/**
 * Slices an AudioBuffer into N equal regions.
 */
export function sliceEqual(
  duration: number,
  count: number,
  layout: KeyboardLayout = "qwerty32"
): Slice[] {
  const n = Math.max(1, Math.min(32, Number.isFinite(count) ? Math.round(count) : 1));
  const safeDuration = Math.max(0, Number.isFinite(duration) ? duration : 0);
  const step = safeDuration / n;
  return Array.from({ length: n }, (_, i) =>
    createSlice(i, i * step, (i + 1) * step, layout)
  );
}

/**
 * Slices an AudioBuffer using musical BPM & bar/beat division.
 */
export function sliceByBpm(
  duration: number,
  bpm: number,
  beatsPerSlice: number,
  layout: KeyboardLayout = "qwerty32",
  maxSlices = 32
): Slice[] {
  const safeBpm = Math.max(40, Math.min(240, bpm || 120));
  const stepSec = (60 / safeBpm) * beatsPerSlice;
  const slices: Slice[] = [];
  let t = 0;
  let i = 0;
  while (t < duration - 0.04 && i < maxSlices) {
    const end = Math.min(duration, t + stepSec);
    slices.push(createSlice(i, t, end, layout));
    t = end;
    i++;
  }
  return slices.length > 0 ? slices : sliceEqual(duration, 8, layout);
}

/**
 * Energy-flux transient detector for auto-chopping vocal phrases & drum hits.
 * sensitivity: 0.1 (fewest slices) to 1.0 (most slices)
 */
export function sliceByTransients(
  buffer: AudioBuffer,
  sensitivity = 0.55,
  layout: KeyboardLayout = "qwerty32",
  maxSlices = 32
): Slice[] {
  const sr = buffer.sampleRate;
  const data = buffer.getChannelData(0);
  const hop = Math.floor(sr * 0.01); // 10ms window
  const frameCount = Math.floor(data.length / hop);
  if (frameCount < 4) return sliceEqual(buffer.duration, 4, layout);

  const energies = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    let sum = 0;
    const base = f * hop;
    for (let i = 0; i < hop; i++) {
      const s = data[base + i];
      sum += s * s;
    }
    energies[f] = Math.sqrt(sum / hop);
  }

  // Compute positive spectral/energy flux
  const flux = new Float32Array(frameCount);
  let maxFlux = 0;
  for (let f = 1; f < frameCount; f++) {
    const diff = Math.max(0, energies[f] - energies[f - 1] * 1.15);
    flux[f] = diff;
    if (diff > maxFlux) maxFlux = diff;
  }

  if (maxFlux <= 0.0001) return sliceEqual(buffer.duration, 8, layout);

  // Threshold inversely proportional to sensitivity
  const threshold = maxFlux * (0.55 - sensitivity * 0.45);
  const minGapFrames = Math.max(8, Math.floor((0.28 - sensitivity * 0.16) / 0.01));
  const markers: number[] = [0];
  let lastFrame = 0;

  for (let f = 2; f < frameCount - 2; f++) {
    if (
      flux[f] > threshold &&
      flux[f] >= flux[f - 1] &&
      flux[f] >= flux[f + 1] &&
      f - lastFrame >= minGapFrames
    ) {
      markers.push((f * hop) / sr);
      lastFrame = f;
      if (markers.length >= maxSlices) break;
    }
  }

  if (markers.length < 2) {
    return sliceEqual(buffer.duration, 8, layout);
  }

  const slices: Slice[] = [];
  for (let i = 0; i < markers.length; i++) {
    const start = markers[i];
    const end = i < markers.length - 1 ? markers[i + 1] : buffer.duration;
    if (end - start >= 0.03) {
      slices.push(createSlice(slices.length, start, end, layout));
    }
  }
  return slices;
}

/**
 * Generates a built-in lush soul/synth-vocal demo loop (F minor 9 -> Db maj7 -> Bb m7 -> C7#9)
 * so users can test slicing, keyboard playing, and the Fusion Node FX graph immediately.
 */
export function generateDemoSampleBuffer(ctx: BaseAudioContext, bpm = 94): AudioBuffer {
  const sr = ctx.sampleRate;
  const bars = 4;
  const duration = (60 / bpm) * 4 * bars;
  const length = Math.floor(sr * duration);
  const buffer = ctx.createBuffer(2, length, sr);
  const L = buffer.getChannelData(0);
  const R = buffer.getChannelData(1);

  // Lush 4-bar chord progression (Hz)
  const chords = [
    [174.61, 207.65, 261.63, 311.13, 392.0], // Fm9
    [138.59, 174.61, 207.65, 261.63, 349.23], // Dbmaj7
    [116.54, 174.61, 207.65, 277.18, 349.23], // Bbm7
    [130.81, 164.81, 233.08, 311.13, 415.3], // C7#9
  ];

  // Expressive ethereal "female formant" lead melody notes (Hz) per 8th note
  const melody = [
    523.25, 622.25, 698.46, 622.25, 523.25, 466.16, 415.3, 523.25,
    698.46, 783.99, 698.46, 622.25, 523.25, 415.3, 466.16, 523.25,
    554.37, 622.25, 698.46, 830.61, 698.46, 622.25, 554.37, 466.16,
    622.25, 698.46, 783.99, 698.46, 622.25, 523.25, 466.16, 415.3,
  ];

  const barSec = (60 / bpm) * 4;
  const eighthSec = (60 / bpm) * 0.5;

  for (let i = 0; i < length; i++) {
    const t = i / sr;
    const barIdx = Math.min(3, Math.floor(t / barSec));
    const barLocal = t - barIdx * barSec;
    const chord = chords[barIdx];

    // Warm Rhodes + Juno pad envelope
    const chordEnv = Math.min(1, barLocal * 16) * Math.exp(-barLocal * 0.45);
    let padL = 0;
    let padR = 0;
    for (let n = 0; n < chord.length; n++) {
      const freq = chord[n];
      const detune = 1 + (n % 2 === 0 ? 0.0025 : -0.0025);
      const tone =
        Math.sin(2 * Math.PI * freq * t) * 0.65 +
        Math.sin(2 * Math.PI * freq * 2 * t) * 0.2 * Math.exp(-barLocal * 2.5);
      const toneR =
        Math.sin(2 * Math.PI * freq * detune * t + 0.4) * 0.65 +
        Math.sin(2 * Math.PI * freq * 2 * detune * t) * 0.2 * Math.exp(-barLocal * 2.5);
      padL += tone;
      padR += toneR;
    }
    padL = (padL / chord.length) * chordEnv * 0.45;
    padR = (padR / chord.length) * chordEnv * 0.45;

    // Ethereal vocal-like melody with gentle vibrato
    const noteIdx = Math.min(melody.length - 1, Math.floor(t / eighthSec));
    const noteLocal = t - noteIdx * eighthSec;
    const mFreq = melody[noteIdx];
    const vib = 1 + 0.006 * Math.sin(2 * Math.PI * 5.2 * t);
    const vEnv = Math.min(1, noteLocal * 28) * Math.exp(-noteLocal * 2.2);
    const vocal =
      (Math.sin(2 * Math.PI * mFreq * vib * t) * 0.6 +
        Math.sin(2 * Math.PI * mFreq * 2 * vib * t) * 0.28 +
        Math.sin(2 * Math.PI * mFreq * 3 * vib * t) * 0.12) *
      vEnv *
      0.34;

    L[i] = Math.tanh((padL + vocal * 0.92) * 1.1);
    R[i] = Math.tanh((padR + vocal * 1.05) * 1.1);
  }

  return buffer;
}
