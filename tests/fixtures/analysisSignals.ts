/**
 * Deterministic synthetic fixtures for the sample-intelligence tests.
 *
 * Everything is generated from a seeded PRNG so results are reproducible on
 * every machine: no Math.random, no clock dependence.
 */

export interface SignalFixture {
  sampleRate: number;
  channels: Float32Array[];
  signals: Float32Array;
}

export function seededRandom(seed: number): () => number {
  let state = seed >>> 0 || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 4294967296;
  };
}

function addTone(
  out: Float32Array,
  sampleRate: number,
  atSec: number,
  freq: number,
  amplitude: number,
  decaySec: number,
  partials: Array<[number, number]> = []
) {
  const start = Math.floor(atSec * sampleRate);
  const length = Math.floor(decaySec * sampleRate);
  for (let i = 0; i < length; i++) {
    const index = start + i;
    if (index >= out.length) break;
    const t = i / sampleRate;
    const env = Math.min(1, t * 400) * Math.exp(-t / (decaySec / 3.5)) * Math.min(1, (decaySec - t) * 60);
    let value = Math.sin(2 * Math.PI * freq * t);
    for (const [ratio, gain] of partials) {
      value += gain * Math.sin(2 * Math.PI * freq * ratio * t);
    }
    out[index] += value * env * amplitude;
  }
}

function addNoise(
  out: Float32Array,
  sampleRate: number,
  atSec: number,
  amplitude: number,
  decaySec: number,
  seed: number
) {
  const start = Math.floor(atSec * sampleRate);
  const length = Math.floor(decaySec * sampleRate);
  const rnd = seededRandom(seed + Math.floor(atSec * 1000));
  for (let i = 0; i < length; i++) {
    const index = start + i;
    if (index >= out.length) break;
    const t = i / sampleRate;
    const env = Math.min(1, t * 400) * Math.exp(-t / (decaySec / 3.5)) * Math.min(1, (decaySec - t) * 60);
    out[index] += (rnd() * 2 - 1) * env * amplitude;
  }
}

export interface GrooveOptions {
  bpm: number;
  bars?: number;
  sampleRate?: number;
  seed?: number;
  /** Fraction of a beat by which 8th off-beats are delayed (0 = straight). */
  swing?: number;
  /** Optional opposite-sign constant (seconds) to simulate micro-timing spread. */
  jitterSec?: number;
  /** Adds a syncopated kick at beat 1.5 of every bar (trap flavour). */
  syncopated?: boolean;
}

/** Drum-loop style fixture: kick on 1/3, snare on 2/4, hats on 8ths. */
export function makeGrooveFixture(options: GrooveOptions): SignalFixture {
  const sr = options.sampleRate ?? 44100;
  const bars = options.bars ?? 8;
  const beat = 60 / options.bpm;
  const duration = bars * 4 * beat;
  const signal = new Float32Array(Math.ceil(duration * sr) + 64);
  const swing = options.swing ?? 0;
  const jitter = options.jitterSec ?? 0;
  const rnd = seededRandom(options.seed ?? 1234);
  const jitterOffset = () => (jitter ? (rnd() * 2 - 1) * jitter : 0);

  for (let bar = 0; bar < bars; bar++) {
    for (let b = 0; b < 4; b++) {
      const beatTime = (bar * 4 + b) * beat;
      if (b === 0 || b === 2) {
        addTone(signal, sr, beatTime + jitterOffset(), 58, 0.62, 0.22);
      } else {
        addNoise(signal, sr, beatTime + jitterOffset(), 0.42, 0.16, options.seed ?? 1234);
      }
      // 8th-note hats; the off-beat 8th is delayed by the swing amount.
      addNoise(signal, sr, beatTime + 0.5 * beat * (1 + swing) + jitterOffset(), 0.11, 0.045, options.seed ?? 1234);
    }
    if (options.syncopated) {
      addTone(signal, sr, (bar * 4 + 1.5) * beat + jitterOffset(), 58, 0.5, 0.2);
    }
  }
  return { sampleRate: sr, channels: [signal], signals: signal };
}

export interface ChordFixture {
  sampleRate: number;
  channels: Float32Array[];
  durationSec: number;
}

/** Static or repeating chord voicing rendered with a soft harmonic timbre. */
export function makeChordFixture(
  pitchClasses: number[],
  options: { durationSec?: number; sampleRate?: number; octave?: number; detuneCents?: number } = {}
): ChordFixture {
  const sr = options.sampleRate ?? 44100;
  const octave = options.octave ?? 4;
  const duration = options.durationSec ?? 2.5;
  const detune = Math.pow(2, (options.detuneCents ?? 0) / 1200);
  const length = Math.floor(duration * sr);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const t = i / sr;
    const env = Math.min(1, t * 30) * Math.min(1, (duration - t) * 20);
    let value = 0;
    for (const pc of pitchClasses) {
      const midi = 12 * (octave + 1) + pc;
      const freq = 440 * Math.pow(2, (midi - 69) / 12) * detune;
      value +=
        Math.sin(2 * Math.PI * freq * t) * 0.22 +
        Math.sin(2 * Math.PI * freq * 2 * t) * 0.07 +
        Math.sin(2 * Math.PI * freq * 3 * t) * 0.035;
    }
    out[i] = value * env;
  }
  return { sampleRate: sr, channels: [out], durationSec: duration };
}

/** A progression of chords, each held for `secondsPerChord`. */
export function makeProgressionFixture(
  chords: number[][],
  secondsPerChord: number,
  options: { sampleRate?: number; octave?: number } = {}
): ChordFixture {
  const sr = options.sampleRate ?? 44100;
  const octave = options.octave ?? 4;
  const length = Math.floor(chords.length * secondsPerChord * sr);
  const out = new Float32Array(length);
  chords.forEach((pcs, index) => {
    const start = Math.floor(index * secondsPerChord * sr);
    const count = Math.floor(secondsPerChord * sr);
    for (let i = 0; i < count; i++) {
      const t = i / sr;
      const env = Math.min(1, t * 60) * Math.min(1, (secondsPerChord - t) * 40);
      let value = 0;
      for (const pc of pcs) {
        const midi = 12 * (octave + 1) + pc;
        const freq = 440 * Math.pow(2, (midi - 69) / 12);
        value +=
          Math.sin(2 * Math.PI * freq * t) * 0.2 +
          Math.sin(2 * Math.PI * freq * 2 * t) * 0.06 +
          Math.sin(2 * Math.PI * freq * 3 * t) * 0.03;
      }
      out[start + i] += value * env;
    }
  });
  return { sampleRate: sr, channels: [out], durationSec: chords.length * secondsPerChord };
}

export interface MelodyFixture {
  sampleRate: number;
  channels: Float32Array[];
  /** Expected note start/end times in seconds. */
  expected: Array<{ midi: number; startSec: number; endSec: number }>;
}

/** Monophonic melody: each entry is [midi, beats], played legato with a pluck envelope. */
export function makeMelodyFixture(
  notes: Array<[number, number]>,
  bpm = 100,
  sampleRate = 44100
): MelodyFixture {
  const beat = 60 / bpm;
  const totalBeats = notes.reduce((acc, [, beats]) => acc + beats, 0);
  const out = new Float32Array(Math.ceil(totalBeats * beat * sampleRate) + 128);
  const expected: MelodyFixture["expected"] = [];
  let cursor = 0;
  for (const [midi, beats] of notes) {
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const startSec = cursor * beat;
    const durationSec = beats * beat;
    const start = Math.floor(startSec * sampleRate);
    const length = Math.floor(durationSec * sampleRate);
    for (let i = 0; i < length; i++) {
      const index = start + i;
      if (index >= out.length) break;
      const t = i / sampleRate;
      const env = Math.min(1, t * 80) * Math.exp(-t * 1.1);
      out[index] +=
        (Math.sin(2 * Math.PI * freq * t) * 0.5 +
          Math.sin(2 * Math.PI * freq * 2 * t) * 0.24 +
          Math.sin(2 * Math.PI * freq * 3 * t) * 0.1) *
        env *
        0.55;
    }
    expected.push({ midi, startSec, endSec: startSec + durationSec });
    cursor += beats;
  }
  return { sampleRate, channels: [out], expected };
}

/** Pure sine at an arbitrary frequency/phase/amplitude. */
export function makeSine(freq: number, durationSec = 1, options: { sampleRate?: number; phase?: number; amplitude?: number } = {}): {
  sampleRate: number;
  channels: Float32Array[];
} {
  const sr = options.sampleRate ?? 44100;
  const phase = options.phase ?? 0;
  const amplitude = options.amplitude ?? 0.5;
  const out = new Float32Array(Math.floor(durationSec * sr));
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.sin((2 * Math.PI * freq * i) / sr + phase) * amplitude;
  }
  return { sampleRate: sr, channels: [out] };
}
