import { detectOnsets, envelopeAt, sampleEnvelopeArray, type DetectedOnset, type OnsetEnvelope } from "./onsets";

/**
 * Tempo, beat-grid and meter estimation.
 *
 * Pipeline:
 *  1. normalised autocorrelation of the onset envelope over 0.3–2 s,
 *  2. comb scoring over 4 harmonics with a log-tempo prior and a backbeat
 *     accent check (prevents the classic double/half-time errors),
 *  3. sub-millisecond period refinement plus phase search,
 *  4. least-squares beat regression and downbeat/meter inference.
 */

export interface TempoCandidate {
  bpm: number;
  score: number;
}

export interface BeatGrid {
  /** Refined tempo in BPM. */
  bpm: number;
  /** 0..1 confidence in the tempo estimate. */
  confidence: number;
  /** Beats per bar (3 or 4 detected; 4/4 is the default when ambiguous). */
  beatsPerBar: number;
  /** Time of the first downbeat (bar 1, beat 1) in seconds. */
  downbeatSec: number;
  /** Beat times in seconds covering the analysed audio. */
  beatTimesSec: number[];
  /** Downbeat (bar) times in seconds covering the analysed audio. */
  barTimesSec: number[];
  /** Phase of the first beat in the periodic grid (seconds, >= 0). */
  phaseSec: number;
  /** Seconds per beat. */
  secondsPerBeat: number;
  /** Confidence that the beat grid lines up with detected onsets (0..1). */
  gridConfidence: number;
  /** Ranked candidate tempos (best first). */
  candidates: TempoCandidate[];
  /** Length of the analysed audio in seconds. */
  durationSec: number;
}

export interface TempoOptions {
  minBpm?: number;
  maxBpm?: number;
  /** Prior tempo centre in BPM. */
  priorBpm?: number;
  /** Prior width in octaves. */
  priorOctaves?: number;
}

function normalisedAutocorrelation(values: Float32Array, maxLag: number): Float64Array {
  const n = values.length;
  const acf = new Float64Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) {
    let num = 0;
    let aa = 0;
    let bb = 0;
    const limit = n - lag;
    for (let i = 0; i < limit; i++) {
      const a = values[i];
      const b = values[i + lag];
      num += a * b;
      aa += a * a;
      bb += b * b;
    }
    const denom = Math.sqrt(aa * bb);
    acf[lag] = denom > 1e-12 ? num / denom : 0;
  }
  return acf;
}

function acfAt(acf: Float64Array, lag: number): number {
  if (lag <= 0) return 0;
  if (lag >= acf.length - 1) return 0;
  const i0 = Math.floor(lag);
  const frac = lag - i0;
  return acf[i0] * (1 - frac) + acf[i0 + 1] * frac;
}

function combScore(acf: Float64Array, periodFrames: number): number {
  const harmonics = [1, 2, 3, 4, 6];
  const weights = [1, 0.55, 0.35, 0.22, 0.12];
  let score = 0;
  let weightSum = 0;
  for (let h = 0; h < harmonics.length; h++) {
    const lag = periodFrames * harmonics[h];
    if (lag > acf.length - 1) break;
    score += weights[h] * acfAt(acf, lag);
    weightSum += weights[h];
  }
  return weightSum > 0 ? score / weightSum : 0;
}

/** Mean envelope strength on a grid starting at `phase` with period `period`. */
function gridStrength(
  env: OnsetEnvelope,
  phase: number,
  period: number,
  duration: number,
  values: Float32Array = env.values
): {
  mean: number;
  even: number;
  odd: number;
  coverage: number;
} {
  const count = Math.max(1, Math.floor((duration - phase) / period) + 1);
  let even = 0;
  let odd = 0;
  let evenN = 0;
  let oddN = 0;
  let sum = 0;
  for (let k = 0; k < count; k++) {
    const t = phase + k * period;
    if (t < 0 || t > duration) continue;
    const v = sampleEnvelopeArray(env, values, t);
    sum += v;
    if (k % 2 === 0) {
      even += v;
      evenN++;
    } else {
      odd += v;
      oddN++;
    }
  }
  return {
    mean: count > 0 ? sum / count : 0,
    even: evenN ? even / evenN : 0,
    odd: oddN ? odd / oddN : 0,
    coverage: count,
  };
}

/**
 * Fraction of inter-onset intervals that land on integer multiples of a
 * candidate period (with m=1 weighted highest). This separates a true beat from
 * its half/double-time shadow: the shadow only explains every second onset.
 */
function interOnsetSupport(onsets: DetectedOnset[], period: number): number {
  if (onsets.length < 2) return 0;
  const times = onsets.map((o) => o.timeSec).sort((a, b) => a - b);
  const maxGap = period * 4.6;
  let matched = 0;
  let pairs = 0;
  for (let i = 0; i < times.length; i++) {
    for (let j = i + 1; j < times.length; j++) {
      const ioi = times[j] - times[i];
      if (ioi > maxGap) break;
      pairs++;
      const m = Math.round(ioi / period);
      if (m < 1) continue;
      if (Math.abs(ioi - m * period) <= period * 0.13) matched += 1 / Math.sqrt(m);
    }
  }
  return pairs > 0 ? matched / pairs : 0;
}

function bestPhase(
  env: OnsetEnvelope,
  period: number,
  duration: number,
  steps = 72,
  values: Float32Array = env.values
): { phase: number; strength: number } {
  let bestPhaseValue = 0;
  let bestStrength = -1;
  for (let s = 0; s < steps; s++) {
    const phase = (s / steps) * period;
    const { mean } = gridStrength(env, phase, period, duration, values);
    if (mean > bestStrength) {
      bestStrength = mean;
      bestPhaseValue = phase;
    }
  }
  // Local refinement around the coarse phase.
  const step = period / steps;
  for (let k = -4; k <= 4; k++) {
    const phase = Math.max(0, bestPhaseValue + (k * step) / 4);
    const { mean } = gridStrength(env, phase, period, duration, values);
    if (mean > bestStrength) {
      bestStrength = mean;
      bestPhaseValue = phase;
    }
  }
  return { phase: bestPhaseValue, strength: bestStrength };
}

interface TatumEstimate {
  period: number;
  score: number;
}

/**
 * Estimates the fastest reliable pulse (tatum) from inter-onset intervals.
 * Tempo candidates are then constrained to integer multiples of it, which
 * removes the nonsense tempos that appear when the ACF sees a long gap in
 * sparse one-bar loops.
 */
function estimateTatum(onsets: DetectedOnset[]): TatumEstimate | null {
  if (onsets.length < 3) return null;
  const pairs: Array<{ ioi: number; weight: number }> = [];
  for (let i = 0; i < onsets.length; i++) {
    for (let j = i + 1; j < onsets.length; j++) {
      const ioi = onsets[j].timeSec - onsets[i].timeSec;
      if (ioi > 0.9) break;
      pairs.push({ ioi, weight: onsets[i].strength * onsets[j].strength });
    }
  }
  if (pairs.length < 2) return null;
  let best: TatumEstimate | null = null;
  let bestScore = 0;
  const scores: TatumEstimate[] = [];
  for (let period = 0.05; period <= 0.45; period += 0.0015) {
    let score = 0;
    for (const pair of pairs) {
      const multiple = Math.round(pair.ioi / period);
      if (multiple < 1) continue;
      const error = Math.abs(pair.ioi - multiple * period) / period;
      if (error > 0.12) continue;
      score += pair.weight * (1 - error / 0.12) / Math.sqrt(multiple);
    }
    if (score > bestScore) {
      bestScore = score;
      best = { period, score };
    }
    scores.push({ period, score });
  }
  if (!best) return null;
  // Prefer the slowest period that explains the data nearly as well, otherwise
  // the tatum collapses onto an arbitrary subdivision.
  const threshold = best.score * 0.88;
  for (const candidate of scores) {
    if (candidate.score >= threshold) return candidate;
  }
  return best;
}

export interface TempoEstimate {
  bpm: number;
  confidence: number;
  phaseSec: number;
  secondsPerBeat: number;
  candidates: TempoCandidate[];
  /** Autocorrelation-based score of the winning period (0..1). */
  peakScore: number;
}

/**
 * Estimates tempo from an onset envelope.
 *
 * `bpm` is refined by fitting a straight line through onset-to-grid
 * correspondences, which reaches <0.05% error on steady material.
 */
export function estimateTempo(
  env: OnsetEnvelope,
  durationSec: number,
  options: TempoOptions = {}
): TempoEstimate {
  const minBpm = options.minBpm ?? 55;
  const maxBpm = options.maxBpm ?? 210;
  const priorBpm = options.priorBpm ?? 118;
  const priorOctaves = options.priorOctaves ?? 0.95;
  const fps = env.frameRate;
  const values = env.values;
  // Autocorrelation lags beyond ~60% of the signal are built from too few
  // overlapping samples to be trustworthy (matters for one-bar loops).
  const maxLag = Math.min(
    values.length - 2,
    Math.ceil(4 * fps),
    Math.ceil(values.length * 0.6)
  );
  if (values.length < 8 || maxLag < 4) {
    return { bpm: priorBpm, confidence: 0, phaseSec: 0, secondsPerBeat: 60 / priorBpm, candidates: [], peakScore: 0 };
  }
  const acf = normalisedAutocorrelation(values, maxLag);

  // Coarse comb search in the time domain with a log-normal tempo prior.
  const coarse: TempoCandidate[] = [];
  const minPeriod = 60 / maxBpm;
  const maxPeriod = 60 / minBpm;
  const stepSec = 0.0008;
  let bestScore = -1;
  let bestPeriod = 60 / priorBpm;
  for (let p = minPeriod; p <= maxPeriod; p += stepSec) {
    const periodFrames = p * fps;
    if (periodFrames < 2) continue;
    const comb = combScore(acf, periodFrames);
    if (comb <= 0) continue;
    const octaves = Math.log2(p * priorBpm / 60);
    const prior = Math.exp(-0.5 * (octaves / priorOctaves) * (octaves / priorOctaves));
    const score = comb * prior;
    if (score > bestScore) {
      bestScore = score;
      bestPeriod = p;
    }
    coarse.push({ bpm: 60 / p, score });
  }
  if (coarse.length === 0) {
    return { bpm: priorBpm, confidence: 0, phaseSec: 0, secondsPerBeat: 60 / priorBpm, candidates: [], peakScore: 0 };
  }

  // Parabolic refinement of the winning score peak (0.1 ms resolution).
  const refine = (center: number) => {
    const h = 0.0005;
    const y0 = scoreAt(center - h);
    const y1 = scoreAt(center);
    const y2 = scoreAt(center + h);
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) < 1e-12) return { period: center, score: y1 };
    const shift = (0.5 * (y0 - y2)) / denom;
    return { period: center + Math.max(-h, Math.min(h, shift)), score: y1 };
  };
  const scoreAt = (p: number) => {
    if (p < minPeriod || p > maxPeriod) return 0;
    const comb = combScore(acf, p * fps);
    const octaves = Math.log2((p * priorBpm) / 60);
    return comb * Math.exp(-0.5 * (octaves / priorOctaves) * (octaves / priorOctaves));
  };
  const refined = refine(bestPeriod);

  // Dense tempo scan. The ACF peak alone is unreliable on one-bar loops (the
  // strongest periodicity can be the loop length); every plausible tempo is
  // scored with phase-folded accent evidence so the true pulse is never
  // excluded by a bad ACF peak.
  const onsets = detectOnsets(env);
  const accentValues =
    env.valuesRaw && env.valuesRaw.length === env.values.length ? env.valuesRaw : env.values;
  const maxStrength = onsets.reduce((max, onset) => Math.max(max, onset.strength), 0);
  const strong = onsets.filter((onset) => onset.strength >= maxStrength * 0.35);

  /**
   * Phase candidates anchored on the loudest onsets. A beat is where the loud
   * hits are: evaluating the grids implied by the top few transients (plus a
   * file-start attack) is far more robust than any weighted average, which can
   * settle between a kick and the hats.
   */
  const phaseCandidates = (period: number): number[] => {
    const ranked = [...strong].sort((a, b) => b.strength - a.strength).slice(0, 5);
    const phases: number[] = [];
    const add = (phase: number) => {
      const wrapped = ((phase % period) + period) % period;
      for (const existing of phases) {
        if (Math.abs(existing - wrapped) < period * 0.04) return;
      }
      phases.push(wrapped);
    };
    if (env.attackAtStart > 0.3) add(0);
    for (const onset of ranked) add(onset.timeSec % period);
    return phases.length ? phases : [0];
  };

  const gridSamples = (phase: number, period: number): number[] => {
    const count = Math.max(1, Math.floor((durationSec - phase) / period) + 1);
    const samples: number[] = [];
    for (let k = 0; k < count; k++) {
      const t = phase + k * period;
      if (t < 0 || t > durationSec) continue;
      const value = sampleEnvelopeArray(env, accentValues, t);
      // Sample 0 has no predecessor frame, so its flux is zero by construction.
      samples.push(t < 0.06 ? Math.max(value, env.attackAtStart) : value);
    }
    return samples;
  };

  const median = (values: number[]): number => {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };

  const accentStats = (period: number, phase: number) => {
    const beats = gridSamples(phase, period);
    const mids = gridSamples(phase + period / 2, period);
    const even = beats.filter((_, i) => i % 2 === 0);
    const odd = beats.filter((_, i) => i % 2 === 1);
    const evenMean = even.length ? even.reduce((a, b) => a + b, 0) / even.length : 0;
    const oddMean = odd.length ? odd.reduce((a, b) => a + b, 0) / odd.length : 0;
    const balance = evenMean > 0 && oddMean > 0 ? Math.min(evenMean, oddMean) / Math.max(evenMean, oddMean) : 1;
    const beatMedian = median(beats);
    const midMedian = median(mids);
    const midRatio = beatMedian > 1e-6 ? midMedian / beatMedian : 0;
    // Beat-level alignment (not 16th-level): a denser subdivision grid always
    // "aligns" better, which would bias every estimate towards double time.
    let aligned = 0;
    for (const onset of strong) {
      const step = (onset.timeSec - phase) / period;
      const error = Math.abs(step - Math.round(step));
      if (error * period <= period * 0.1) aligned++;
    }
    const mean = beats.length ? beats.reduce((a, b) => a + b, 0) / beats.length : 0;
    return {
      phase,
      coverage: beats.length,
      strength: mean,
      balance,
      midRatio,
      alignment: strong.length ? aligned / strong.length : 0,
    };
  };

  const evaluated: Array<{ period: number; bpm: number; score: number; prominence: number }> = [];
  const scoreCandidate = (period: number, phase: number) => {
    const stats = accentStats(period, phase);
    const accentFactor = Math.pow(Math.max(0.03, stats.balance), 0.8);
    const midPenalty = 1 - 0.85 * Math.max(0, Math.min(1, (stats.midRatio - 0.2) / 0.55));
    const ioi = interOnsetSupport(onsets, period);
    const ioiFactor = 0.55 + 0.45 * Math.min(1, ioi * 4);
    const comb = Math.max(0, Math.min(1, combScore(acf, period * fps)));
    const octaves = Math.log2((period * priorBpm) / 60);
    const prior = Math.exp(-0.5 * (octaves / priorOctaves) * (octaves / priorOctaves));
    const bpmCandidate = 60 / period;
    const rangePenalty = bpmCandidate > 185 ? 0.6 : bpmCandidate < 58 ? 0.6 : 1;
    const barCount = durationSec / period;
    const barError = Math.abs(barCount - Math.round(barCount / 4) * 4);
    const barFactor = barError <= 0.12 ? 1 : barError <= 0.3 ? 0.94 : 0.85;
    const local =
      comb *
      prior *
      (0.45 + 0.55 * Math.min(1, stats.strength * 2.2)) *
      (0.4 + 0.6 * Math.min(1, stats.alignment * 1.15)) *
      accentFactor *
      midPenalty *
      ioiFactor *
      rangePenalty *
      barFactor;
    return {
      period,
      bpm: bpmCandidate,
      score: local,
      prominence: stats.strength,
      debug: {
        comb,
        phase: stats.phase,
        alignment: stats.alignment,
        balance: stats.balance,
        midRatio: stats.midRatio,
        ioi,
        prior,
        rangePenalty,
        barFactor,
      },
    };
  };
  for (let bpmCandidate = 55; bpmCandidate <= 200; bpmCandidate += 0.25) {
    const period = 60 / bpmCandidate;
    let best: ReturnType<typeof scoreCandidate> | null = null;
    for (const phase of phaseCandidates(period)) {
      const candidate = scoreCandidate(period, phase);
      if (!best || candidate.score > best.score) best = candidate;
    }
    if (best) evaluated.push(best);
  }
  evaluated.sort((a, b) => b.score - a.score);
  const winner = evaluated[0] ?? { period: refined.period, bpm: 60 / refined.period, score: 0, prominence: 0 };

  // Final period/phase fit from detected onsets (least squares over the grid).
  const fit = fitGridToOnsets(onsets, winner.period, durationSec, env);
  const period = fit.period;
  const bpm = 60 / period;

  // The raw score combines comb/prior/accent factors and tops out around 0.4
  // for a perfectly regular groove; rescale so confidence is intuitive.
  const peakScore = Math.max(0, Math.min(1, winner.score / 0.42));
  const residualPenalty = Math.max(0, 1 - (fit.residual / Math.max(0.015, period * 0.12)) * 0.5);
  const coverageBonus = Math.min(1, fit.matched / Math.max(4, Math.min(24, (durationSec / period) * 0.5)));
  const confidence = Math.max(
    0,
    Math.min(0.99, peakScore * 0.55 + fit.precision * 0.25 + residualPenalty * 0.1 + coverageBonus * 0.1)
  );

  const candidates: TempoCandidate[] = evaluated
    .map((e) => ({ bpm: e.bpm, score: Number(e.score.toFixed(4)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);

  return {
    bpm,
    confidence,
    phaseSec: fit.phase,
    secondsPerBeat: period,
    candidates,
    peakScore,
  };
}

interface GridFit {
  period: number;
  phase: number;
  residual: number;
  precision: number;
  matched: number;
}

/**
 * Fits `t = phase + k * period` to detected onsets with iterative pruning.
 * Only onsets that sit near the grid participate, so syncopation does not drag
 * the tempo off.
 */
export function fitGridToOnsets(
  onsets: DetectedOnset[],
  initialPeriod: number,
  durationSec: number,
  env?: OnsetEnvelope,
  fixedPeriod = false
): GridFit {
  let period = initialPeriod;
  let phase = 0;
  let residual = 0;
  let matched = 0;
  let precision = 0;

  if (onsets.length < 2) {
    return { period, phase, residual: 0, precision: 0, matched: 0 };
  }

  // Phase from the strongest onset cluster: the strongest onset is usually on
  // a beat, but sweep a full period so a pickup/offbeat hit cannot hijack it.
  let bestPhaseValue = 0;
  let bestScore = -1;
  const steps = 96;
  for (let s = 0; s < steps; s++) {
    const candidate = (s / steps) * period;
    let score = 0;
    for (const onset of onsets) {
      const k = Math.round((onset.timeSec - candidate) / period);
      const err = Math.abs(onset.timeSec - (candidate + k * period));
      const tolerance = period * 0.14;
      if (err <= tolerance) score += onset.strength * (1 - err / tolerance);
    }
    if (score > bestScore) {
      bestScore = score;
      bestPhaseValue = candidate;
    }
  }
  phase = bestPhaseValue;

  const basePeriod = period;
  for (let iteration = 0; iteration < 4; iteration++) {
    const points: Array<{ k: number; t: number; strength: number }> = [];
    const tolerance = period * 0.16;
    for (const onset of onsets) {
      const k = Math.round((onset.timeSec - phase) / period);
      const predicted = phase + k * period;
      const err = onset.timeSec - predicted;
      if (Math.abs(err) <= tolerance) {
        points.push({ k, t: onset.timeSec, strength: onset.strength });
      }
    }
    if (points.length < 2) break;

    // Weighted least squares (weights = onset strength) for slope/intercept.
    let sw = 0;
    let sk = 0;
    let st = 0;
    let skk = 0;
    let skt = 0;
    for (const p of points) {
      const w = 0.25 + p.strength;
      sw += w;
      sk += w * p.k;
      st += w * p.t;
      skk += w * p.k * p.k;
      skt += w * p.k * p.t;
    }
    const denom = sw * skk - sk * sk;
    if (Math.abs(denom) < 1e-9) break;
    const nextPeriod = (sw * skt - sk * st) / denom;
    const nextPhase = (st - nextPeriod * sk) / sw;
    if (!Number.isFinite(nextPeriod) || nextPeriod <= 0) break;

    // Reject implausible jumps (keeps a syncopated passage from collapsing the
    // regression onto a sub-grid).
    const drift = nextPeriod / basePeriod;
    const driftAllowed = fixedPeriod ? Math.abs(drift - 1) < 0.0005 : drift > 0.96 && drift < 1.04;
    if (driftAllowed && nextPeriod > period * 0.9 && nextPeriod < period * 1.1) {
      period = nextPeriod;
      phase = nextPhase;
      matched = points.length;
      let acc = 0;
      for (const p of points) {
        const err = p.t - (phase * 1 + p.k * period);
        acc += err * err;
      }
      residual = Math.sqrt(acc / points.length);
    } else {
      break;
    }
  }

  // Phase belongs to [0, period): normalise without changing the grid.
  phase = ((phase % period) + period) % period;
  precision = Math.max(0, Math.min(1, 1 - residual / Math.max(0.004, period * 0.05)));
  if (env && matched === 0) {
    // Fall back to the envelope phase search when no onset matched.
    phase = bestPhase(env, period, durationSec).phase;
  }
  return { period, phase, residual, precision, matched };
}

export interface BeatGridOptions extends TempoOptions {
  /** Force a tempo instead of estimating it. */
  bpm?: number;
  /** Optional time signature override (4 = 4/4, 3 = 3/4). */
  beatsPerBar?: number;
}

/** Full beat grid: tempo, beats, bars, downbeat and meter. */
export function detectBeatGrid(
  env: OnsetEnvelope,
  durationSec: number,
  options: BeatGridOptions = {}
): BeatGrid {
  const tempo = options.bpm
    ? (() => {
        const period = 60 / options.bpm;
        const onsets = detectOnsets(env);
        const fit = fitGridToOnsets(onsets, period, durationSec, env, true);
        return {
          bpm: 60 / fit.period,
          // A tempo supplied by metadata is authoritative; the grid fit only
          // adjusts phase/sub-bpm drift, so confidence stays high.
          confidence: Math.max(0.85, fit.precision),
          phaseSec: fit.phase,
          secondsPerBeat: fit.period,
          candidates: [],
          peakScore: fit.precision,
        };
      })()
    : estimateTempo(env, durationSec, options);

  let period = tempo.secondsPerBeat;
  const phase = tempo.phaseSec;

  // Extend the periodic grid backwards to the start of the audio: a loop cut
  // exactly on a transient may not have a detected onset at t=0, but bar 1
  // still begins near it. Beats before the audio are dropped (a tiny epsilon
  // snaps a beat a few samples negative to 0).
  const kStart = Math.floor((0 - phase) / period) - 1;
  const kEnd = Math.ceil((durationSec - phase) / period) + 1;
  const beatTimes: number[] = [];
  for (let k = kStart; k <= kEnd; k++) {
    const t = phase + k * period;
    if (t < -0.05) continue;
    if (t > durationSec + period * 0.5) break;
    const clamped = t < 0.02 ? 0 : t;
    if (beatTimes.length > 0 && clamped - beatTimes[beatTimes.length - 1] < period * 0.5) continue;
    beatTimes.push(clamped);
  }
  if (beatTimes.length === 0) beatTimes.push(0);
  const firstBeat = beatTimes[0];

  const meter = estimateMeter(env, beatTimes, durationSec, options.beatsPerBar);
  const beatsPerBar = meter.beatsPerBar;
  const barTimes: number[] = [];
  for (let i = meter.downbeatIndex; i < beatTimes.length; i += beatsPerBar) {
    barTimes.push(beatTimes[i]);
  }

  return {
    bpm: tempo.bpm,
    confidence: tempo.confidence,
    beatsPerBar,
    downbeatSec: barTimes[0] ?? 0,
    beatTimesSec: beatTimes,
    barTimesSec: barTimes,
    phaseSec: firstBeat,
    secondsPerBeat: period,
    gridConfidence: Math.max(tempo.confidence * 0.6, meter.confidence),
    candidates: tempo.candidates,
    durationSec,
  };
}

interface MeterEstimate {
  beatsPerBar: number;
  downbeatIndex: number;
  confidence: number;
}

/**
 * Infers the bar length and downbeat from per-beat accents.
 *
 * Accent = low-band energy + onset strength, which tracks kick/808 placement in
 * most programmed material. 4/4 wins ties because it is overwhelmingly the
 * default in the target repertoire.
 */
export function estimateMeter(
  env: OnsetEnvelope,
  beatTimes: number[],
  durationSec: number,
  forcedBeatsPerBar?: number
): MeterEstimate {
  if (beatTimes.length < 4) {
    return { beatsPerBar: forcedBeatsPerBar ?? 4, downbeatIndex: 0, confidence: 0.2 };
  }
  const lowMax = Math.max(...Array.from(env.lowEnergy));
  const lowFluxMax = Math.max(1e-9, ...Array.from(env.lowFlux));
  const accentAt = (t: number): number => {
    // A short window max keeps accents honest when a beat lands a few ms off
    // the detected transient (windowed flux has finite time resolution).
    let envMax = 0;
    let lowFluxMaxAround = 0;
    for (let dt = -0.02; dt <= 0.04; dt += 0.002) {
      const value = envelopeAt(env, t + dt);
      if (value > envMax) envMax = value;
      const low = sampleEnvelopeArray(env, env.lowFlux, t + dt) / lowFluxMax;
      if (low > lowFluxMaxAround) lowFluxMaxAround = low;
    }
    const frame = Math.floor((t - env.windowCenterSec) * env.frameRate);
    let low = 0;
    for (let d = -2; d <= 4; d++) {
      const idx = frame + d;
      if (idx >= 0 && idx < env.lowEnergy.length) {
        const value = env.lowEnergy[idx] / (lowMax || 1);
        if (value > low) low = value;
      }
    }
    // Kicks/808s own the low-band flux; snares and hats own the broadband
    // flux. Weighting the low band makes the downbeat follow the bass drum.
    const value = lowFluxMaxAround * 0.45 + envMax * 0.4 + low * 0.15;
    // The first sample has no predecessor frame, so its flux is zero by
    // construction; use the directly measured start attack instead.
    return t < 0.06 ? Math.max(value, env.attackAtStart) : value;
  };
  const accents: number[] = beatTimes.map(accentAt);

  const offsetMeans = (beatsPerBar: number): number[] => {
    const means: number[] = [];
    for (let offset = 0; offset < beatsPerBar; offset++) {
      let sum = 0;
      let count = 0;
      for (let i = offset; i < accents.length; i += beatsPerBar) {
        sum += accents[i];
        count++;
      }
      means.push(count ? sum / count : 0);
    }
    return means;
  };

  const scoreFor = (beatsPerBar: number) => {
    const means = offsetMeans(beatsPerBar);
    let index = 0;
    for (let i = 1; i < means.length; i++) if (means[i] > means[index]) index = i;
    const best = means[index];
    const otherMean =
      means.reduce((acc, value, i) => (i === index ? acc : acc + value), 0) / Math.max(1, means.length - 1);
    return { index, score: best - otherMean, best, means };
  };

  if (forcedBeatsPerBar) {
    const forced = scoreFor(forcedBeatsPerBar);
    return {
      beatsPerBar: forcedBeatsPerBar,
      downbeatIndex: forced.index,
      confidence: Math.max(0.3, Math.min(1, 0.5 + forced.score * 2)),
    };
  }

  const four = scoreFor(4);
  const three = scoreFor(3);
  // Require 3/4 to be clearly more accented than 4/4 before overriding it.
  const beatsPerBar = three.score > four.score * 1.25 && beatTimes.length >= 6 ? 3 : 4;
  const winner = beatsPerBar === 3 ? three : four;

  // Exported loops and one-shots are almost always cut on bar 1. When the first
  // beat is a credible downbeat (>=85% of the best phase) prefer it: this keeps
  // bar numbering aligned with the file instead of rotating by a beat or two
  // because one kick happened to be marginally louder.
  let downbeatIndex = winner.index;
  if (winner.means[0] >= winner.best * 0.85) downbeatIndex = 0;
  const confidence = Math.max(0.25, Math.min(0.98, 0.45 + Math.max(0, winner.score) * 2.5));
  return { beatsPerBar, downbeatIndex: downbeatIndex % beatsPerBar, confidence };
}

/** Beat index (0-based, may be negative) for a time on the grid. */
export function beatPosition(grid: BeatGrid, timeSec: number): number {
  return (timeSec - grid.phaseSec) / grid.secondsPerBeat;
}

/** Converts seconds to a 1-based bar/beat string for UI display. */
export function barBeatAt(grid: BeatGrid, timeSec: number): { bar: number; beat: number } {
  const position = beatPosition(grid, timeSec) - grid.beatsPerBar * 0;
  const downbeatOffsetBeats = Math.max(
    0,
    Math.round((grid.downbeatSec - grid.phaseSec) / grid.secondsPerBeat)
  );
  const relative = position - downbeatOffsetBeats;
  const bar = Math.floor(relative / grid.beatsPerBar) + 1;
  const beat = ((relative % grid.beatsPerBar) + grid.beatsPerBar) % grid.beatsPerBar;
  return { bar: Math.max(1, bar), beat: Math.floor(beat) + 1 };
}
