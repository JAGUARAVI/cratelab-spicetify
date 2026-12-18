import { computeSpectrogram, spectralCentroid, spectralFlatness } from "./stft";
import type { DetectedOnset } from "./onsets";
import type { DrumLaneId } from "../types";

/**
 * Percussion analysis: per-hit timbre features and a musical lane classifier.
 *
 * The classifier is rule-based with physically meaningful cues (where the
 * energy sits, how fast it decays, how noisy it is) rather than an opaque
 * model, so its decisions can be explained and calibrated. Thresholds are
 * validated against the built-in sample library's six drum kits.
 */

export interface DrumHitFeatures {
  startSec: number;
  /** Peak amplitude of the hit (0..1). */
  peak: number;
  /** Spectral centroid of the attack, in Hz. */
  centroidHz: number;
  /** Fraction of attack energy below 80 Hz. */
  subRatio: number;
  /** Fraction of attack energy below 200 Hz. */
  lowRatio: number;
  /** Fraction of attack energy 200–800 Hz. */
  lowMidRatio: number;
  /** Fraction of attack energy 800–2500 Hz. */
  midRatio: number;
  /** Fraction of attack energy 2500–6000 Hz. */
  highMidRatio: number;
  /** Fraction of attack energy above 6000 Hz. */
  highRatio: number;
  /** Time for the envelope to fall 20 dB below its peak, in seconds. */
  decaySec: number;
  /** Total audible length (dB above -50 relative to peak), seconds. */
  tailSec: number;
  /** Zero-crossing rate over the first 50 ms (0..1). */
  zcr: number;
  /** Spectral flatness of the attack (0 tonal .. 1 noisy). */
  flatness: number;
  /** Strength of the onset that produced this hit. */
  onsetStrength: number;
}

export interface DrumHit extends DrumHitFeatures {
  lane: DrumLaneId;
  /** 0..1 confidence in the lane classification. */
  confidence: number;
  /** MIDI note for the lane (GM percussion mapping). */
  midi: number;
  /** Musical lane label. */
  label: string;
}

export const DRUM_LANE_MIDI: Record<DrumLaneId, number> = {
  kick: 36,
  sub808: 35,
  snare: 38,
  hatClosed: 42,
  hatOpen: 46,
  perc: 39,
};

export const DRUM_LANE_LABEL: Record<DrumLaneId, string> = {
  kick: "Kick",
  sub808: "808 Sub",
  snare: "Snare",
  hatClosed: "Closed Hat",
  hatOpen: "Open Hat",
  perc: "Perc",
};

interface Bands {
  sub: number;
  low: number;
  lowMid: number;
  mid: number;
  highMid: number;
  high: number;
}

function bandEnergies(frame: Float32Array, fftSize: number, sampleRate: number): Bands {
  const binHz = sampleRate / fftSize;
  const bounds = {
    sub: [20, 80],
    low: [80, 200],
    lowMid: [200, 800],
    mid: [800, 2500],
    highMid: [2500, 6000],
    high: [6000, Math.min(14000, sampleRate * 0.45)],
  } as const;
  const result: Bands = { sub: 0, low: 0, lowMid: 0, mid: 0, highMid: 0, high: 0 };
  for (const key of Object.keys(bounds) as Array<keyof Bands>) {
    const [from, to] = bounds[key];
    const a = Math.max(1, Math.floor(from / binHz));
    const b = Math.min(frame.length - 1, Math.ceil(to / binHz));
    let sum = 0;
    for (let i = a; i <= b; i++) sum += frame[i] * frame[i];
    result[key] = sum;
  }
  return result;
}

export interface DrumAnalysisOptions {
  fftSize?: number;
  /** Window after the onset used for timbre (seconds). */
  analysisSec?: number;
  /** Maximum hits to analyse (defensive cap). */
  maxHits?: number;
}

/**
 * Extracts features for every detected hit. Returns only real transients; the
 * caller maps them into lanes/MIDI.
 */
export function analyzeDrumHits(
  signal: Float32Array,
  sampleRate: number,
  onsets: DetectedOnset[],
  options: DrumAnalysisOptions = {}
): DrumHitFeatures[] {
  const fftSize = options.fftSize ?? 1024;
  const analysisSec = options.analysisSec ?? 0.35;
  const maxHits = options.maxHits ?? 512;
  if (onsets.length === 0) return [];
  const hopSize = Math.max(1, Math.round(fftSize / 8));
  const spec = computeSpectrogram(signal, sampleRate, { fftSize, hopSize, window: "hann" });
  const binHz = sampleRate / fftSize;
  const framesPerSecond = sampleRate / hopSize;

  const features: DrumHitFeatures[] = [];
  for (const onset of onsets.slice(0, maxHits)) {
    // The flux peak lags the true attack by roughly half an analysis window;
    // back the hit up so its whole attack is inside the feature window.
    const hitStartSec = Math.max(0, onset.timeSec - 0.015);
    const from = Math.max(0, Math.floor(hitStartSec * sampleRate));
    const to = Math.min(signal.length, Math.floor((hitStartSec + analysisSec) * sampleRate));
    if (to - from < 64) continue;

    // Attack spectrum = mean of the first ~40 ms of frames, minus the
    // spectrum just before the hit. The difference isolates the energy this
    // hit *adds*: a hi-hat landing on a kick tail is then judged by its own
    // high-frequency content instead of the decaying low end underneath it.
    const attackFrames = Math.max(1, Math.round(0.04 * framesPerSecond));
    const startFrame = Math.max(0, Math.floor((hitStartSec * sampleRate) / hopSize));
    const sums = new Float64Array(spec.bins);
    let used = 0;
    for (let f = startFrame; f < Math.min(spec.frameCount, startFrame + attackFrames); f++) {
      const frame = spec.frames[f];
      for (let b = 0; b < spec.bins; b++) sums[b] += frame[b];
      used++;
    }
    if (used === 0) continue;
    const attackMean = new Float32Array(spec.bins);
    for (let b = 0; b < spec.bins; b++) attackMean[b] = sums[b] / used;

    const preFrames = Math.max(1, Math.round(0.04 * framesPerSecond));
    const preEnd = Math.max(0, Math.floor(((hitStartSec - 0.005) * sampleRate) / hopSize));
    const preStart = Math.max(0, preEnd - preFrames);
    const preSums = new Float64Array(spec.bins);
    let preUsed = 0;
    for (let f = preStart; f < preEnd && f < spec.frameCount; f++) {
      const frame = spec.frames[f];
      for (let b = 0; b < spec.bins; b++) preSums[b] += frame[b];
      preUsed++;
    }
    const attack = new Float32Array(spec.bins);
    let addedEnergy = 0;
    let attackEnergy = 0;
    let preEnergy = 0;
    for (let b = 0; b < spec.bins; b++) {
      const pre = preUsed > 0 ? preSums[b] / preUsed : 0;
      attackEnergy += attackMean[b] * attackMean[b];
      preEnergy += pre * pre;
      const diff = attackMean[b] - pre;
      attack[b] = diff > 0 ? diff : 0;
      addedEnergy += attack[b] * attack[b];
    }
    // Use the incremental spectrum only when something was already sounding
    // before the hit (overlapping tail). An onset from silence is judged by its
    // absolute attack spectrum, which keeps one-shot classification stable.
    if (addedEnergy < 1e-9 || preEnergy < attackEnergy * 0.3) {
      attack.set(attackMean);
    }

    const bands = bandEnergies(attack, fftSize, sampleRate);
    const total = bands.sub + bands.low + bands.lowMid + bands.mid + bands.highMid + bands.high;
    const ratio = (value: number) => (total > 1e-12 ? value / total : 0);
    const centroid = spectralCentroid(attack, fftSize, sampleRate, 20, 14000);
    const flatness = spectralFlatness(attack, fftSize, sampleRate);

    // Envelope decay: frame RMS within the window, 20 dB fall time.
    let peak = 0;
    const rmsFrames: number[] = [];
    const windowFrames = Math.max(1, Math.floor((to - from) / hopSize));
    for (let f = 0; f < windowFrames; f++) {
      const frameStart = from + f * hopSize;
      let sumSq = 0;
      const count = Math.min(hopSize, signal.length - frameStart);
      for (let i = 0; i < count; i++) {
        const v = signal[frameStart + i];
        sumSq += v * v;
      }
      const value = Math.sqrt(sumSq / Math.max(1, count));
      rmsFrames.push(value);
      if (value > peak) peak = value;
    }
    let decaySec = analysisSec;
    let tailSec = 0;
    if (peak > 1e-6) {
      const threshold = peak * 0.1; // -20 dB
      const silence = peak * 0.00316; // -50 dB
      let decayFrame = -1;
      for (let f = 0; f < rmsFrames.length; f++) {
        if (decayFrame < 0 && rmsFrames[f] <= threshold && f > 0) decayFrame = f;
        if (rmsFrames[f] > silence) tailSec = (f * hopSize) / sampleRate;
      }
      if (decayFrame >= 0) decaySec = (decayFrame * hopSize) / sampleRate;
    }

    // Zero-crossing rate over the attack.
    let crossings = 0;
    const zcrLength = Math.min(to - from, Math.floor(0.05 * sampleRate));
    for (let i = 1; i < zcrLength; i++) {
      if ((signal[from + i - 1] < 0) !== (signal[from + i] < 0)) crossings++;
    }
    const zcr = zcrLength > 1 ? crossings / (zcrLength - 1) : 0;

    let localPeak = 0;
    for (let i = from; i < to; i++) {
      const v = Math.abs(signal[i]);
      if (v > localPeak) localPeak = v;
    }

    features.push({
      startSec: onset.timeSec,
      peak: localPeak,
      centroidHz: centroid,
      subRatio: ratio(bands.sub),
      lowRatio: ratio(bands.low),
      lowMidRatio: ratio(bands.lowMid),
      midRatio: ratio(bands.mid),
      highMidRatio: ratio(bands.highMid),
      highRatio: ratio(bands.high),
      decaySec,
      tailSec,
      zcr,
      flatness,
      onsetStrength: onset.strength,
    });
    void binHz;
  }
  return features;
}

export interface DrumClassification {
  lane: DrumLaneId;
  confidence: number;
  scores: Record<DrumLaneId, number>;
}

/**
 * Musical lane classifier over the extracted features.
 *
 * Cues (calibrated against the built-in kits, which span 808/909/MPC/acoustic):
 *  - sub/808: almost all energy under 80 Hz with a sub-dominant attack.
 *  - kick: low family with a click — the band centroid is pulled up by the
 *    broadband attack even though most energy stays under 250 Hz.
 *  - snare: noisy (high spectral flatness) with low-mid body.
 *  - closed hat: high-band dominant with a very short tail.
 *  - open hat: high-band dominant with a longer tail.
 *  - perc: tonal mid-range, extreme low body or any other clear transient.
 */
export function classifyDrumHit(features: DrumHitFeatures): DrumClassification {
  const lowEnergy = features.subRatio + features.lowRatio;
  const midEnergy = features.lowMidRatio + features.midRatio;
  const highEnergy = features.highMidRatio + features.highRatio;
  const scores: Record<DrumLaneId, number> = {
    kick: 0,
    sub808: 0,
    snare: 0,
    hatClosed: 0,
    hatOpen: 0,
    perc: 0,
  };

  // Low-frequency families.
  if (lowEnergy > 0.45) {
    if (features.centroidHz < 170 && features.subRatio > 0.44) {
      scores.sub808 = 1.7 + features.subRatio;
    }
    // A kick keeps a broadband click above the sub band; the sub dominant
    // library kicks sit at 0.30–0.43 sub ratio with centroids 500–3000 Hz.
    scores.kick = 1.1 + lowEnergy * 0.8;
  }

  // Noisy mid family: snares have a broadband attack (flatness > 0.4), some
  // low body and a low-mid/mid core; tonal mallets/percussion do not. The
  // low-energy floor is deliberately low enough for tape/room-processed
  // snares, while the mid-energy requirement keeps bright hats out.
  if (
    features.flatness > 0.42 &&
    lowEnergy > 0.06 &&
    midEnergy > 0.3 &&
    features.centroidHz > 1400
  ) {
    scores.snare = 1.2 + features.flatness + lowEnergy * 0.5;
  }

  // High-frequency families. Real room/tape hats can lose enough >6 kHz
  // energy to fall under 45%, so a bright, flat, high-centroid attack is also
  // treated as a hat. Decay (not total tail) separates closed from open hats:
  // room noise can extend every tail to the end of the analysis window.
  const brightHat =
    features.centroidHz > 5000 && features.highRatio > 0.18 && features.flatness > 0.45;
  if (highEnergy > 0.45 || brightHat) {
    const shortDecay = features.decaySec < 0.16;
    scores.hatClosed = 0.9 + highEnergy + (shortDecay ? 0.55 : 0);
    scores.hatOpen = 0.9 + highEnergy + (shortDecay ? 0 : Math.min(0.6, features.decaySec));
  }

  // Catch-all percussion identity: tonal mid energy, very low body with no
  // click, or a transient that matches no stronger family.
  scores.perc =
    0.35 +
    midEnergy * 0.9 +
    (features.flatness < 0.3 ? 0.2 : 0) +
    (features.centroidHz > 200 && features.centroidHz < 6000 ? 0.25 : 0);

  for (const lane of Object.keys(scores) as DrumLaneId[]) scores[lane] += 0.01;

  let bestLane: DrumLaneId = "perc";
  let bestScore = -1;
  let secondScore = 0;
  for (const lane of Object.keys(scores) as DrumLaneId[]) {
    if (scores[lane] > bestScore) {
      secondScore = bestScore;
      bestScore = scores[lane];
      bestLane = lane;
    } else if (scores[lane] > secondScore) {
      secondScore = scores[lane];
    }
  }
  const separation = bestScore / Math.max(1e-6, secondScore);
  const confidence = Math.max(0.2, Math.min(0.98, 0.4 + 0.2 * Math.log(separation + 1e-6) + bestScore * 0.15));
  return { lane: bestLane, confidence, scores };
}

/**
 * Removes onsets that are not separate hits:
 *  - very weak transients (< 20% of the loudest) are noise-floor ripple,
 *  - a weak transient within 90 ms of a much stronger one is the attack/decay
 *    lobe of that drum (kick pitch settle, snare noise tail), not a new hit.
 */
export function filterDrumOnsets(onsets: DetectedOnset[]): DetectedOnset[] {
  const maxStrength = onsets.reduce((max, onset) => Math.max(max, onset.strength), 0);
  const kept: DetectedOnset[] = [];
  for (const onset of onsets) {
    if (onset.strength < maxStrength * 0.2) continue;
    const previous = kept[kept.length - 1];
    if (
      previous &&
      onset.timeSec - previous.timeSec < 0.09 &&
      onset.strength < previous.strength * 0.45
    ) {
      continue;
    }
    kept.push(onset);
  }
  return kept;
}

/** Analyses hits and assigns lanes + GM MIDI notes. */
export function transcribeDrums(
  signal: Float32Array,
  sampleRate: number,
  onsets: DetectedOnset[],
  options: DrumAnalysisOptions = {}
): DrumHit[] {
  // A very short one-shot (closed hat, click) can fall under every onset
  // threshold; fall back to the loudest sample so it still gets a lane.
  let effective = filterDrumOnsets(onsets);
  if (effective.length === 0) {
    let peak = 0;
    let peakIndex = 0;
    for (let i = 0; i < signal.length; i++) {
      const v = Math.abs(signal[i]);
      if (v > peak) {
        peak = v;
        peakIndex = i;
      }
    }
    if (peak > 0.005) {
      effective = [{ timeSec: Math.max(0, peakIndex / sampleRate - 0.005), strength: 1, frame: 0 }];
    }
  }
  const features = analyzeDrumHits(signal, sampleRate, effective, options);
  return features.map((hit) => {
    const classification = classifyDrumHit(hit);
    return {
      ...hit,
      lane: classification.lane,
      confidence: classification.confidence,
      midi: DRUM_LANE_MIDI[classification.lane],
      label: DRUM_LANE_LABEL[classification.lane],
    };
  });
}
