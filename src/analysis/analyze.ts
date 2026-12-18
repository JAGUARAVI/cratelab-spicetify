import { dbFromAmplitude, peakAmplitude, prepareAnalysisSignal, rms, stereoWidth, type AudioData } from "./audio";
import { computeOnsetEnvelope, detectOnsets, type OnsetEnvelope } from "./onsets";
import { detectBeatGrid, type BeatGrid } from "./tempo";
import { computeChroma, detectKey } from "./chroma";
import { trackPitch, detectNotes, medianPitchInRange, type PitchTrack } from "./pitch";
import { transcribeDrums, type DrumHit } from "./drums";
import { extractGroove } from "./groove";
import { contentHash, midiToNoteName, roundTo } from "./audio";
import { computeSpectrogram, spectralFlatness } from "./stft";
import { buildFeatureVector, deriveTags, isPercussiveRole } from "./features";
import type { AnalysisOptions, SampleAnalysis, SampleRole, SpectralSummary } from "./types";
import type { AssetType } from "../library/types";

const ANALYSIS_VERSION = 1 as const;
const BANDS = [
  { key: "sub_20_80Hz", min: 20, max: 80 },
  { key: "low_80_250Hz", min: 80, max: 250 },
  { key: "lowMid_250_800Hz", min: 250, max: 800 },
  { key: "mid_800_2500Hz", min: 800, max: 2500 },
  { key: "highMid_2500_6000Hz", min: 2500, max: 6000 },
  { key: "high_6000_12000Hz", min: 6000, max: 13000 },
];

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Sample analysis cancelled.", "AbortError");
}

function bandPercentages(
  frames: Float32Array[],
  fftSize: number,
  sampleRate: number
): { bandsPct: Record<string, number>; lowRatio: number; highRatio: number } {
  const sums: number[] = new Array(BANDS.length).fill(0);
  const binHz = sampleRate / fftSize;
  for (const frame of frames) {
    for (let i = 0; i < BANDS.length; i++) {
      const band = BANDS[i];
      const from = Math.max(1, Math.floor(band.min / binHz));
      const to = Math.min(frame.length - 1, Math.ceil(band.max / binHz));
      for (let b = from; b <= to; b++) sums[i] += frame[b] * frame[b];
    }
  }
  const total = sums.reduce((a, b) => a + b, 0) || 1;
  const bandsPct: Record<string, number> = {};
  BANDS.forEach((band, i) => {
    bandsPct[band.key] = roundTo((sums[i] / total) * 100, 1);
  });
  const lowRatio = (sums[0] + sums[1]) / total;
  const highRatio = (sums[4] + sums[5]) / total;
  return { bandsPct, lowRatio, highRatio };
}

function brightnessLabel(centroidHz: number, lowRatio: number, highRatio: number): SpectralSummary["brightness"] {
  if (centroidHz < 900 || lowRatio > 0.55) return "dark";
  if (centroidHz > 2800 || highRatio > 0.35) return "bright";
  if (centroidHz < 1600) return "warm";
  return "balanced";
}

/** RMS envelope (5 ms frames); used for attack/decay measurement. */
function rmsEnvelope(signal: Float32Array, sampleRate: number, frameSec = 0.005): Float32Array {
  const frameSize = Math.max(1, Math.round(frameSec * sampleRate));
  const count = Math.max(1, Math.ceil(signal.length / frameSize));
  const out = new Float32Array(count);
  for (let f = 0; f < count; f++) {
    const start = f * frameSize;
    const end = Math.min(signal.length, start + frameSize);
    out[f] = rms(signal, start, end);
  }
  return out;
}

function attackSeconds(envelope: Float32Array, frameSec = 0.005): number {
  let peak = 0;
  let peakIndex = 0;
  const limit = Math.min(envelope.length, Math.round(0.3 / frameSec));
  for (let i = 0; i < limit; i++) {
    if (envelope[i] > peak) {
      peak = envelope[i];
      peakIndex = i;
    }
  }
  if (peak <= 1e-6) return 0;
  let startIndex = 0;
  for (let i = 0; i <= peakIndex; i++) {
    if (envelope[i] >= peak * 0.1) {
      startIndex = i;
      break;
    }
  }
  return Math.max(0, (peakIndex - startIndex) * frameSec);
}

function decaySeconds(envelope: Float32Array, frameSec = 0.005): number {
  let peak = 0;
  let peakIndex = 0;
  for (let i = 0; i < envelope.length; i++) {
    if (envelope[i] > peak) {
      peak = envelope[i];
      peakIndex = i;
    }
  }
  if (peak <= 1e-6) return 0;
  const target = peak * 0.1;
  for (let i = peakIndex + 1; i < envelope.length; i++) {
    if (envelope[i] <= target) return (i - peakIndex) * frameSec;
  }
  return (envelope.length - peakIndex) * frameSec;
}

interface TimbreContext {
  flatness: number;
  centroidHz: number;
  attackSec: number;
  decaySec: number;
  polyphony: number;
  vibratoRateHz: number;
  vibratoDepthCents: number;
  medianNoteMidi: number | null;
}

function measureVibrato(track: PitchTrack): { rateHz: number; depthCents: number } {
  const voiced = track.frames.filter((f) => f.frequency > 0 && Number.isFinite(f.midi));
  if (voiced.length < 12) return { rateHz: 0, depthCents: 0 };
  const hopSec = track.hopSize / track.sampleRate;
  const radius = Math.max(2, Math.round(0.12 / hopSec));
  const detrended: number[] = [];
  for (let i = 0; i < voiced.length; i++) {
    let sum = 0;
    let count = 0;
    for (let d = -radius; d <= radius; d++) {
      const v = voiced[i + d];
      if (v) {
        sum += v.midi;
        count++;
      }
    }
    detrended.push((voiced[i].midi - sum / Math.max(1, count)) * 100);
  }
  const mean = detrended.reduce((a, b) => a + b, 0) / detrended.length;
  const variance = detrended.reduce((a, b) => a + (b - mean) * (b - mean), 0) / detrended.length;
  const depth = Math.sqrt(variance);
  let crossings = 0;
  for (let i = 1; i < detrended.length; i++) {
    if ((detrended[i - 1] > 0) !== (detrended[i] > 0)) crossings++;
  }
  const durationSec = voiced.length * hopSec;
  const rateHz = durationSec > 0 ? crossings / 2 / durationSec : 0;
  return { rateHz, depthCents: depth };
}

/** Pitch drift between the first and second half of a voiced region, in cents. */
function pitchDriftCents(track: PitchTrack): number {
  const voiced = track.frames.filter((f) => f.frequency > 0 && Number.isFinite(f.midi));
  if (voiced.length < 6) return 0;
  const half = Math.floor(voiced.length / 2);
  const first = voiced.slice(0, half).map((f) => f.midi);
  const second = voiced.slice(half).map((f) => f.midi);
  const medianOf = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[sorted.length >> 1];
  };
  return Math.abs(medianOf(first) - medianOf(second)) * 100;
}

function polyphonyOf(chromaFrames: Float32Array[]): number {
  if (chromaFrames.length === 0) return 1;
  const counts: number[] = [];
  for (const frame of chromaFrames) {
    let count = 0;
    for (let i = 0; i < 12; i++) if (frame[i] > 0.4) count++;
    counts.push(count);
  }
  counts.sort((a, b) => a - b);
  return counts[counts.length >> 1];
}

function dominantLane(hits: DrumHit[]): { lane: DrumHit["lane"] | null; confidence: number } {
  if (hits.length === 0) return { lane: null, confidence: 0 };
  const scores = new Map<DrumHit["lane"], number>();
  for (const hit of hits) scores.set(hit.lane, (scores.get(hit.lane) || 0) + hit.confidence);
  let best: DrumHit["lane"] | null = null;
  let bestScore = 0;
  for (const [lane, score] of scores) {
    if (score > bestScore) {
      bestScore = score;
      best = lane;
    }
  }
  const total = Array.from(scores.values()).reduce((a, b) => a + b, 0);
  return { lane: best, confidence: total > 0 ? bestScore / total : 0 };
}

const TYPE_BY_ROLE: Record<SampleRole, AssetType> = {
  kick: "kick",
  snare: "snare",
  hat: "hat",
  perc: "perc",
  "808": "808",
  bass: "bass",
  keys: "keys",
  pluck: "pluck",
  pad: "pad",
  brass: "brass",
  vocal: "vocal",
  fx: "fx",
  loop: "loop",
  other: "other",
};

interface RoleDecision {
  role: SampleRole;
  confidence: number;
  isLoop: boolean;
}

const LANE_ROLE: Record<string, SampleRole> = {
  kick: "kick",
  sub808: "808",
  snare: "snare",
  hatClosed: "hat",
  hatOpen: "hat",
  perc: "perc",
};

interface RoleEvidence {
  durationSec: number;
  /** Notes form a musical line (not just a thump with a pitch). */
  melodic: boolean;
  /** Note coverage: fraction of the sample covered by detected notes. */
  noteCoverage: number;
  polyphony: number;
  attackSec: number;
  decaySec: number;
  flatness: number;
  medianNoteMidi: number | null;
  vibratoRateHz: number;
  vibratoDepthCents: number;
  pitchDriftCents: number;
  hits: DrumHit[];
  grid: BeatGrid | null;
  keyConfidence: number;
}

function classifyRole(evidence: RoleEvidence): RoleDecision {
  const maxHitStrength = evidence.hits.reduce((max, hit) => Math.max(max, hit.onsetStrength), 0);
  const strongHits = evidence.hits.filter(
    (hit) => hit.onsetStrength >= Math.max(0.001, maxHitStrength) * 0.5
  );
  const lane = dominantLane(strongHits);
  const beatConfidence = evidence.grid?.confidence ?? 0;
  const loopLike =
    evidence.durationSec >= 1.2 && beatConfidence >= 0.3 && evidence.hits.length + 2 >= 4;
  const veryLoopLike = loopLike && evidence.durationSec >= 2 && beatConfidence >= 0.42;

  // Short one-shots are judged by their attack, not by an average over the
  // decay tail (which can register as extra hits). A kick is a pitched thump,
  // so this check runs before the melodic test.
  const firstHit = strongHits[0];
  if (firstHit && strongHits.length <= 3 && evidence.durationSec < 1.2) {
    return {
      role: LANE_ROLE[firstHit.lane] || "perc",
      confidence: Math.max(0.5, firstHit.confidence),
      isLoop: false,
    };
  }

  // Loops dominated by strong drum hits read as loops even when the pitch
  // tracker finds a few pitched tail notes; only genuinely melodic loops
  // (notes covering most of the loop with polyphony) bypass this.
  const stronglyMelodicLoop =
    (evidence.melodic &&
      evidence.noteCoverage >= 0.5 &&
      evidence.polyphony >= 2 &&
      evidence.keyConfidence >= 0.5) ||
    // Polyphonic harmonic loops (chords/pads) have no monophonic notes but are
    // clearly not drum loops.
    (evidence.polyphony >= 3 && evidence.keyConfidence >= 0.35);
  // A loop with a meaningful share of kick/snare/sub808 hits is a drum loop
  // even when it also contains pitched 808s (trap) or chord stabs.
  const drumCoreHits = strongHits.filter(
    (hit) => hit.lane === "kick" || hit.lane === "sub808" || hit.lane === "snare"
  ).length;
  const drumLed = strongHits.length > 0 && drumCoreHits / strongHits.length >= 0.3;
  const drumLoopEvidence =
    evidence.durationSec >= 1.2 &&
    evidence.hits.length >= 4 &&
    beatConfidence >= 0.3 &&
    (drumLed || !stronglyMelodicLoop);
  if (drumLoopEvidence && (veryLoopLike || strongHits.length >= 4 || evidence.hits.length >= 6)) {
    return { role: "loop", confidence: Math.max(0.5, beatConfidence), isLoop: true };
  }

  if (!evidence.melodic) {
    if (lane.lane && evidence.durationSec < 2.2 && evidence.hits.length <= 3) {
      return {
        role: LANE_ROLE[lane.lane] || "perc",
        confidence: Math.max(0.45, lane.confidence),
        isLoop: false,
      };
    }
    if (veryLoopLike || (evidence.durationSec >= 2.2 && evidence.hits.length >= 3)) {
      return { role: "loop", confidence: Math.max(0.45, beatConfidence), isLoop: true };
    }
    if (lane.lane) {
      return { role: LANE_ROLE[lane.lane] || "perc", confidence: Math.max(0.4, lane.confidence), isLoop: false };
    }
    if (evidence.flatness > 0.3 || evidence.durationSec > 2) {
      return { role: "fx", confidence: 0.55, isLoop: false };
    }
    return { role: "other", confidence: 0.35, isLoop: false };
  }

  const midi = evidence.medianNoteMidi;
  // Polyphony first: a low chord voicing is keys/pad, not a bass note.
  if (evidence.polyphony >= 3 && evidence.durationSec >= 0.8) {
    const padLike =
      evidence.attackSec > 0.06 && evidence.durationSec >= 1.4 && evidence.flatness < 0.22;
    return {
      role: padLike ? "pad" : "keys",
      confidence: Math.min(0.9, 0.5 + evidence.keyConfidence * 0.3),
      isLoop: loopLike,
    };
  }
  if (midi !== null && midi < 45) {
    return { role: "bass", confidence: 0.72, isLoop: loopLike };
  }
  const vocalLike =
    evidence.vibratoDepthCents > 12 &&
    evidence.vibratoRateHz >= 3 &&
    evidence.vibratoRateHz <= 9 &&
    (midi ?? 60) >= 45;
  if (vocalLike) return { role: "vocal", confidence: 0.62, isLoop: loopLike };
  if (evidence.attackSec < 0.03 && evidence.decaySec < 0.9) {
    return { role: "pluck", confidence: 0.62, isLoop: loopLike };
  }
  if (evidence.attackSec > 0.06 && evidence.flatness < 0.2 && evidence.decaySec > 0.6 && (midi ?? 60) < 72) {
    return { role: "brass", confidence: 0.5, isLoop: loopLike };
  }
  if (evidence.durationSec >= 2 && evidence.attackSec > 0.05) {
    return { role: "pad", confidence: 0.55, isLoop: loopLike };
  }
  return { role: "keys", confidence: 0.5, isLoop: loopLike };
}

/** Analyses a decoded sample. Pure DSP; no browser APIs required. */
export function analyzeSample(data: AudioData, options: AnalysisOptions = {}): SampleAnalysis {
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  const { signal, sampleRate } = prepareAnalysisSignal(data, options.maxSampleRate ?? 44100);
  throwIfAborted(options.signal);

  const hash = contentHash(data);
  const envelope = rmsEnvelope(signal, sampleRate);
  const peak = peakAmplitude(signal);
  const rmsValue = rms(signal);
  const peakDbfs = roundTo(dbFromAmplitude(peak), 1);
  const rmsDbfs = roundTo(dbFromAmplitude(rmsValue), 1);

  const spectrogram = computeSpectrogram(signal, sampleRate, { fftSize: 2048, hopSize: 1024, maxFrames: 2048 });
  let flatnessSum = 0;
  for (const frame of spectrogram.frames) flatnessSum += spectralFlatness(frame, spectrogram.fftSize, sampleRate);
  const flatness = spectrogram.frames.length ? flatnessSum / spectrogram.frames.length : 0;
  const { bandsPct, lowRatio, highRatio } = bandPercentages(
    spectrogram.frames,
    spectrogram.fftSize,
    sampleRate
  );
  // Spectral centroid over the whole file (energy-weighted).
  let weighted = 0;
  let total = 0;
  const binHz = sampleRate / spectrogram.fftSize;
  for (const frame of spectrogram.frames) {
    const to = Math.min(frame.length - 1, Math.ceil(13000 / binHz));
    for (let b = 1; b <= to; b++) {
      weighted += b * binHz * frame[b];
      total += frame[b];
    }
  }
  const centroidHz = total > 1e-9 ? weighted / total : 0;

  throwIfAborted(options.signal);

  // Rhythm
  const onsetEnv = computeOnsetEnvelope(signal, sampleRate);
  const onsets = detectOnsets(onsetEnv);
  const durationSec = signal.length / sampleRate;
  let grid: BeatGrid | null = null;
  let bpm: number | null = null;
  let bpmConfidence = 0;
  let bpmAlternatives: number[] = [];
  let tempoAmbiguous = false;
  try {
    // A tempo/beat grid needs rhythmic evidence: a single hit or a chord swell
    // must not produce a BPM number.
    const rhythmicEvidence = onsets.length >= 4 && durationSec >= 0.8;
    grid = rhythmicEvidence
      ? detectBeatGrid(onsetEnv, durationSec, options.bpmHint ? { bpm: options.bpmHint } : {})
      : null;
    if (grid && grid.confidence >= 0.15 && onsets.length >= 2) {
      bpm = roundTo(grid.bpm, 2);
      bpmConfidence = roundTo(grid.confidence, 3);
      bpmAlternatives = grid.candidates
        .map((c) => roundTo(c.bpm, 2))
        .filter((candidate, index, all) => all.indexOf(candidate) === index)
        .slice(0, 4);
      const half = bpm / 2;
      const double = bpm * 2;
      tempoAmbiguous = bpmAlternatives.some(
        (candidate) =>
          (Math.abs(candidate - half) / half < 0.02 || Math.abs(candidate - double) / double < 0.02) &&
          candidate !== bpm
      );
    } else {
      grid = null;
    }
  } catch {
    grid = null;
  }
  throwIfAborted(options.signal);

  // Harmony
  let key: SampleAnalysis["key"] = null;
  let chroma: number[] = new Array(12).fill(0);
  let tuningCents = 0;
  let polyphony = 1;
  if (!options.skipKey) {
    const chromaResult = computeChroma(signal, sampleRate);
    tuningCents = roundTo(chromaResult.tuningCents, 1);
    chroma = Array.from(chromaResult.chroma, (v) => roundTo(v, 3));
    polyphony = polyphonyOf(chromaResult.frames);
    key = detectKey(chromaResult.chroma, chromaResult.tuningCents, {
      bassChroma: chromaResult.bassChroma,
      rootChroma: chromaResult.rootChroma,
    });
    key = {
      ...key,
      confidence: roundTo(key.confidence, 3),
      correlation: roundTo(key.correlation, 3),
      tuningCents,
      candidates: key.candidates.map((c) => ({ ...c, correlation: roundTo(c.correlation, 3) })),
    };
  }
  throwIfAborted(options.signal);

  // Pitch / notes
  let notes: SampleAnalysis["notes"] = [];
  let rootMidi: number | null = null;
  let rootNote: string | null = null;
  let vibrato = { rateHz: 0, depthCents: 0 };
  let medianNoteMidi: number | null = null;
  let pitchDrift = 0;
  const polyphonic = polyphony >= 3;
  if (!options.skipNotes && (options.forceNotes === true || !polyphonic)) {
    // A 1024-sample window cannot resolve 35 Hz at 44.1 kHz; scale the window
    // with the rate so the same pitch range is tracked at every sample rate.
    const pitchWindow = sampleRate >= 32000 ? 2048 : 1024;
    const pitch = trackPitch(signal, sampleRate, {
      windowSize: pitchWindow,
      hopSize: pitchWindow / 4,
      minHz: 35,
      maxHz: 1800,
    });
    vibrato = measureVibrato(pitch);
    pitchDrift = pitchDriftCents(pitch);
    notes = detectNotes(pitch);
    // YIN can lock onto subharmonics of polyphonic chords. When a clear
    // melody register (>= G3) is present, drop the low "notes" below G2 that
    // are artifacts of that polyphony; genuine bass parts have no high notes
    // and are left untouched.
    if (notes.length > 2) {
      const highNotes = notes.filter((note) => note.midi >= 55);
      if (highNotes.length >= 2) {
        const kept = notes.filter((note) => note.midi >= 43);
        if (kept.length >= 2) notes = kept;
      }
    }
    if (notes.length > 0) {
      const m = notes.map((n) => n.midi).sort((a, b) => a - b);
      medianNoteMidi = m[m.length >> 1];
      const weightedCount = new Map<number, number>();
      for (const note of notes) {
        weightedCount.set(note.midi, (weightedCount.get(note.midi) || 0) + note.durationSec * note.velocity);
      }
      let bestMidi = notes[0].midi;
      let bestScore = -1;
      for (const [midi, score] of weightedCount) {
        if (score > bestScore) {
          bestScore = score;
          bestMidi = midi;
        }
      }
      rootMidi = bestMidi;
    } else {
      // Pitched one-shots (808, bass, keys) may be too short for note
      // segmentation; measure the fundamental over the loudest region.
      const peakIndex = envelope.indexOf(peak);
      const center = Math.max(0, (peakIndex * 0.005));
      const range = medianPitchInRange(pitch, center, Math.min(durationSec, center + 0.35));
      if (range.frequency > 0 && range.confidence > 0.5) {
        rootMidi = Math.round(69 + 12 * Math.log2(range.frequency / 440));
      }
    }
    if (rootMidi !== null) rootNote = midiToNoteName(rootMidi, true);
  }
  throwIfAborted(options.signal);

  // Percussion
  let drumHits: DrumHit[] = [];
  if (!options.skipDrums) {
    drumHits = transcribeDrums(signal, sampleRate, onsets, { maxHits: 256 });
  }

  // Groove
  const groove =
    grid && onsets.length >= 4 ? extractGroove(grid, onsets, { subdivisions: 4 }) : null;

  // Onset summary
  const intervals: number[] = [];
  for (let i = 1; i < onsets.length; i++) intervals.push(onsets[i].timeSec - onsets[i - 1].timeSec);
  const meanIntervalSec = intervals.length
    ? intervals.reduce((a, b) => a + b, 0) / intervals.length
    : 0;
  let gridAligned = 0;
  if (grid) {
    for (const onset of onsets) {
      const step = ((onset.timeSec - grid.phaseSec) / grid.secondsPerBeat) * 4;
      const error = Math.abs(step - Math.round(step)) / 4 * grid.secondsPerBeat;
      if (error <= 0.025) gridAligned++;
    }
  }

  const timbreContext: TimbreContext = {
    flatness,
    centroidHz,
    attackSec: attackSeconds(envelope),
    decaySec: decaySeconds(envelope),
    polyphony,
    vibratoRateHz: vibrato.rateHz,
    vibratoDepthCents: vibrato.depthCents,
    medianNoteMidi,
  };

  // Tonal vs percussive. A drum with a pitched thump (kick, 808) yields one
  // "note" whose pitch sweeps; real melodic material holds pitch and covers a
  // meaningful share of the sample.
  const noteCoverage = notes.reduce((acc, note) => acc + note.durationSec, 0) / Math.max(0.001, durationSec);
  const stablePitch = pitchDrift < 55;
  const melodic =
    (notes.length >= 2 && noteCoverage >= 0.18) ||
    (notes.length === 1 && noteCoverage >= 0.3 && stablePitch && flatness < 0.3) ||
    (polyphony >= 3 && (key?.confidence ?? 0) >= 0.35);

  const decision = classifyRole({
    durationSec,
    melodic,
    noteCoverage,
    polyphony,
    attackSec: timbreContext.attackSec,
    decaySec: timbreContext.decaySec,
    flatness,
    medianNoteMidi,
    vibratoRateHz: vibrato.rateHz,
    vibratoDepthCents: vibrato.depthCents,
    pitchDriftCents: pitchDrift,
    hits: drumHits,
    grid,
    keyConfidence: key?.confidence ?? 0,
  });

  // Waveform peaks for overlays.
  const peakCount = 128;
  const peaks: number[] = new Array(peakCount).fill(0);
  const bucket = Math.max(1, Math.ceil(signal.length / peakCount));
  for (let i = 0; i < peakCount; i++) {
    const from = i * bucket;
    const to = Math.min(signal.length, from + bucket);
    let local = 0;
    for (let j = from; j < to; j++) {
      const v = Math.abs(signal[j]);
      if (v > local) local = v;
    }
    peaks[i] = peak > 1e-9 ? Math.min(1, local / peak) : 0;
  }

  // Percussive material does not have a melodic line: the pitch tracker's
  // "notes" on kick/snare thumps would pollute MIDI export and melody search.
  const percussiveRole =
    decision.role === "kick" ||
    decision.role === "snare" ||
    decision.role === "hat" ||
    decision.role === "perc" ||
    decision.role === "808";
  const hitStrengthMax = drumHits.reduce((max, hit) => Math.max(max, hit.onsetStrength), 0);
  const strongHitList = drumHits.filter((hit) => hit.onsetStrength >= hitStrengthMax * 0.5);
  const drumCoreCount = strongHitList.filter(
    (hit) => hit.lane === "kick" || hit.lane === "sub808" || hit.lane === "snare"
  ).length;
  const drumLedMaterial = strongHitList.length > 0 && drumCoreCount / strongHitList.length >= 0.3;
  const keepNotes =
    decision.role === "loop"
      ? melodic && noteCoverage >= 0.3 && !drumLedMaterial && (key?.confidence ?? 0) >= 0.5
      : melodic;
  if (!keepNotes || percussiveRole) {
    notes = [];
    medianNoteMidi = null;
  }
  // Key detection on unpitched material (drums, noise FX) would report a
  // random tonic; clear it rather than present an invented key.
  // The Krumhansl correlation is the direct measure of tonal fit: genuine
  // key material correlates > 0.6, drum-only/noise loops stay below ~0.5.
  // Keeping this threshold honest prevents invented tonics on drum loops.
  const tonalEvidence = Boolean(key) && (key?.correlation ?? 0) >= 0.55;
  // A drum-led loop can still correlate with a key by chance (kick/snare
  // spectra), but presenting that as musical key invents information. Clear it
  // when the strong hits are kick/snare/sub-dominant.
  if (percussiveRole || !tonalEvidence || drumLedMaterial) {
    key = null;
  }

  const analysis: SampleAnalysis = {
    version: ANALYSIS_VERSION,
    contentHash: hash,
    durationSec: roundTo(durationSec, 3),
    sampleRate: data.sampleRate,
    channels: data.channels.length,
    bpm,
    bpmConfidence,
    bpmAlternatives,
    tempoAmbiguous,
    beatGrid: grid
      ? {
          ...grid,
          bpm: roundTo(grid.bpm, 3),
          confidence: roundTo(grid.confidence, 3),
          gridConfidence: roundTo(grid.gridConfidence, 3),
          beatTimesSec: grid.beatTimesSec.map((t) => roundTo(t, 4)),
          barTimesSec: grid.barTimesSec.map((t) => roundTo(t, 4)),
          downbeatSec: roundTo(grid.downbeatSec, 4),
          phaseSec: roundTo(grid.phaseSec, 4),
          secondsPerBeat: roundTo(grid.secondsPerBeat, 6),
          durationSec: roundTo(grid.durationSec, 3),
          candidates: grid.candidates.map((c) => ({ bpm: roundTo(c.bpm, 2), score: roundTo(c.score, 4) })),
        }
      : null,
    timeSignature: grid ? { numerator: grid.beatsPerBar, denominator: 4 } : null,
    key,
    loudness: {
      peakDbfs,
      rmsDbfs,
      crestFactorDb: roundTo(Math.max(0, peakDbfs - rmsDbfs), 1),
      isClipping: peak >= 0.999,
      isSilent: rmsValue < 0.002,
    },
    spectral: {
      centroidHz: Math.round(centroidHz),
      bandsPct,
      flatness: roundTo(flatness, 3),
      lowRatio: roundTo(lowRatio, 3),
      highRatio: roundTo(highRatio, 3),
      brightness: brightnessLabel(centroidHz, lowRatio, highRatio),
    },
    stereoWidth: roundTo(stereoWidth(data), 3),
    tuningCents,
    chroma,
    onsetTimesSec: onsets.slice(0, 512).map((onset) => roundTo(onset.timeSec, 4)),
    onsets: {
      count: onsets.length,
      perSecond: roundTo(durationSec > 0 ? onsets.length / durationSec : 0, 3),
      meanIntervalSec: roundTo(meanIntervalSec, 4),
      gridAlignedRatio: onsets.length > 0 && grid ? roundTo(gridAligned / onsets.length, 3) : 0,
    },
    notes,
    rootNote,
    rootMidi,
    drumHits: drumHits.map((hit) => ({
      ...hit,
      startSec: roundTo(hit.startSec, 4),
      peak: roundTo(hit.peak, 4),
      centroidHz: Math.round(hit.centroidHz),
      decaySec: roundTo(hit.decaySec, 3),
      tailSec: roundTo(hit.tailSec, 3),
      zcr: roundTo(hit.zcr, 3),
      flatness: roundTo(hit.flatness, 3),
      confidence: roundTo(hit.confidence, 3),
    })),
    groove,
    tags: [],
    role: decision.role,
    roleConfidence: roundTo(decision.confidence, 3),
    suggestedType: TYPE_BY_ROLE[decision.role],
    isLoop: decision.isLoop,
    peaks,
    analyzedAt: Date.now(),
    analysisMs: 0,
    analysisSampleRate: sampleRate,
  };
  analysis.tags = deriveTags(analysis);
  const finishedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  analysis.analysisMs = Math.round(finishedAt - startedAt);
  // Touch the vector builder once so malformed analysis records fail loudly
  // during development rather than silently at query time.
  buildFeatureVector(analysis);
  void isPercussiveRole(analysis.role);
  return analysis;
}
