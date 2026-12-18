/**
 * True-peak measurement and ceiling safety for delivery exports.
 *
 * Sample-peak meters miss inter-sample overshoots that codecs and DACs can
 * reproduce. This module oversamples 4× with a windowed-sinc interpolator (the
 * same method broadcast meters use) and can apply a look-ahead limiter that is
 * verified against the oversampled signal.
 */

export interface TruePeakResult {
  /** True peak in dBTP (-Infinity for silence). */
  truePeakDb: number;
  /** Sample peak in dBFS for comparison. */
  samplePeakDb: number;
  /** Oversampling factor used. */
  oversampling: number;
  /** Number of reconstructed samples above 0 dBFS. */
  oversAbove: number;
}

const OVERSAMPLE = 4;
const TAPS = 32;

function buildKernel(phase: number): Float64Array {
  // Windowed-sinc interpolation kernel for one fractional phase.
  const kernel = new Float64Array(TAPS);
  let sum = 0;
  for (let i = 0; i < TAPS; i++) {
    const t = i - TAPS / 2 + 1 - phase;
    const sinc = Math.abs(t) < 1e-9 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
    const window = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (TAPS - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (TAPS - 1));
    kernel[i] = sinc * window;
    sum += kernel[i];
  }
  if (Math.abs(sum) > 1e-9) for (let i = 0; i < TAPS; i++) kernel[i] /= sum;
  return kernel;
}

const KERNELS: Float64Array[] = Array.from({ length: OVERSAMPLE }, (_, p) => buildKernel(p / OVERSAMPLE));

/** Peak absolute value of the 4× oversampled signal for one channel. */
function oversampledPeak(channel: Float32Array): { peak: number; oversAbove: number } {
  const half = TAPS / 2;
  let peak = 0;
  let oversAbove = 0;
  for (let i = 0; i < channel.length; i++) {
    for (let phase = 0; phase < OVERSAMPLE; phase++) {
      const kernel = KERNELS[phase];
      let acc = 0;
      const base = i - half + 1;
      for (let k = 0; k < TAPS; k++) {
        const idx = base + k;
        if (idx >= 0 && idx < channel.length) acc += channel[idx] * kernel[k];
      }
      const abs = Math.abs(acc);
      if (abs > peak) peak = abs;
      if (abs > 1) oversAbove++;
    }
  }
  return { peak, oversAbove };
}

function samplePeak(channels: Float32Array[]): number {
  let peak = 0;
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) {
      const abs = Math.abs(channel[i]);
      if (abs > peak) peak = abs;
    }
  }
  return peak;
}

function toDb(value: number): number {
  return value > 1e-12 ? 20 * Math.log10(value) : -Infinity;
}

export function measureTruePeak(channels: Float32Array[]): TruePeakResult {
  let truePeak = 0;
  let oversAbove = 0;
  for (const channel of channels) {
    const result = oversampledPeak(channel);
    if (result.peak > truePeak) truePeak = result.peak;
    oversAbove += result.oversAbove;
  }
  return {
    truePeakDb: toDb(truePeak),
    samplePeakDb: toDb(samplePeak(channels)),
    oversampling: OVERSAMPLE,
    oversAbove,
  };
}

export interface LimiterResult {
  channels: Float32Array[];
  /** Gain reduction applied at the strongest point, in dB. */
  maxGainReductionDb: number;
  before: TruePeakResult;
  after: TruePeakResult;
  /** Iterations used to reach the ceiling. */
  passes: number;
}

/**
 * Look-ahead true-peak limiter.
 *
 * Gain is computed from a sliding maximum of the oversampled peak, then
 * smoothed with a 1.5 ms attack and 120 ms release. A verification pass
 * re-measures and repeats if the reconstruction still exceeds the ceiling
 * (this can happen by a few hundredths of a dB at very dense peaks).
 */
export function limitTruePeak(
  channels: Float32Array[],
  sampleRate: number,
  ceilingDb: number,
  options: { attackMs?: number; releaseMs?: number; maxPasses?: number } = {}
): LimiterResult {
  const ceiling = Math.pow(10, ceilingDb / 20);
  const before = measureTruePeak(channels);
  if (!Number.isFinite(before.truePeakDb) || before.truePeakDb <= ceilingDb) {
    return { channels, maxGainReductionDb: 0, before, after: before, passes: 0 };
  }

  const attackSamples = Math.max(1, Math.round(((options.attackMs ?? 1.5) / 1000) * sampleRate));
  const releaseSamples = Math.max(1, Math.round(((options.releaseMs ?? 120) / 1000) * sampleRate));
  const maxPasses = options.maxPasses ?? 4;
  let working = channels.map((channel) => Float32Array.from(channel));
  let gains = new Float32Array(channels[0]?.length ?? 0);
  let totalReduction = 0;
  let passes = 0;

  for (let pass = 0; pass < maxPasses; pass++) {
    const measurement = measureTruePeak(working);
    if (!Number.isFinite(measurement.truePeakDb) || measurement.truePeakDb <= ceilingDb) break;
    const length = working[0].length;
    const requiredGain = new Float32Array(length).fill(1);

    // Per-sample required gain from the oversampled reconstruction, expanded
    // with a look-ahead window so the attack ramps before the peak.
    const perSample = new Float32Array(length);
    for (const channel of working) {
      const half = TAPS / 2;
      for (let i = 0; i < length; i++) {
        let localPeak = Math.abs(channel[i]);
        for (let phase = 1; phase < OVERSAMPLE; phase++) {
          const kernel = KERNELS[phase];
          let acc = 0;
          const base = i - half + 1;
          for (let k = 0; k < TAPS; k++) {
            const idx = base + k;
            if (idx >= 0 && idx < length) acc += channel[idx] * kernel[k];
          }
          const abs = Math.abs(acc);
          if (abs > localPeak) localPeak = abs;
        }
        if (localPeak > perSample[i]) perSample[i] = localPeak;
      }
    }
    for (let i = 0; i < length; i++) {
      const from = Math.max(0, i - attackSamples);
      const to = Math.min(length, i + attackSamples + 1);
      let peak = 0;
      for (let k = from; k < to; k++) if (perSample[k] > peak) peak = perSample[k];
      requiredGain[i] = peak > ceiling ? ceiling / peak : 1;
    }

    // Smooth downward with instant attack and exponential release so the gain
    // envelope cannot introduce clicks or pumping.
    let gain = 1;
    const gainEnvelope = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const target = requiredGain[i];
      if (target < gain) gain = target;
      else gain += (target - gain) * (1 / releaseSamples);
      gainEnvelope[i] = gain;
    }
    for (let i = 0; i < length; i++) gains[i] = Math.min(gains[i] || 1, gainEnvelope[i]);

    working = working.map((channel) => {
      const out = new Float32Array(channel.length);
      for (let i = 0; i < channel.length; i++) out[i] = channel[i] * gainEnvelope[i];
      return out;
    });
    let minGain = 1;
    for (let i = 0; i < length; i++) if (gainEnvelope[i] < minGain) minGain = gainEnvelope[i];
    totalReduction = Math.max(totalReduction, -20 * Math.log10(Math.max(1e-6, minGain)));
    passes++;
  }

  // Final safety: if reconstruction still overshoots by more than 0.05 dB,
  // scale the whole file by the remaining amount.
  const after = measureTruePeak(working);
  if (Number.isFinite(after.truePeakDb) && after.truePeakDb > ceilingDb) {
    const correction = Math.pow(10, (ceilingDb - after.truePeakDb) / 20);
    working = working.map((channel) => {
      const out = new Float32Array(channel.length);
      for (let i = 0; i < channel.length; i++) out[i] = channel[i] * correction;
      return out;
    });
    totalReduction += -20 * Math.log10(Math.max(1e-6, correction));
  }

  return {
    channels: working,
    maxGainReductionDb: totalReduction,
    before,
    after: measureTruePeak(working),
    passes,
  };
}
