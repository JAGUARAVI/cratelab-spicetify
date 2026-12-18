/**
 * Channel-based loudness measurement (ITU-R BS.1770-4 style) for delivery.
 *
 * The mixer has its own `AudioBuffer` meter; this version works on plain
 * channel arrays so exports can normalise before encoding without touching the
 * live engine. K-weighting is the standard two-stage filter; integrated
 * loudness uses 400 ms blocks with the absolute (-70 LUFS) and relative
 * (-10 LU) gates.
 */

export interface LoudnessMeasurement {
  integratedLufs: number;
  momentaryMaxLufs: number;
  shortTermMaxLufs: number;
  loudnessRangeLu: number;
  samplePeakDb: number;
}

function biquad(
  input: Float32Array,
  b0: number,
  b1: number,
  b2: number,
  a1: number,
  a2: number
): Float32Array {
  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x0 = input[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

/** K-weighting filters for a given sample rate (BS.1770 coefficients). */
function kWeight(channels: Float32Array[], sampleRate: number): Float32Array[] {
  // Coefficients derived for 48 kHz and re-derived analytically for other rates.
  const f0 = 1681.974450955533;
  const G = 3.999843853973347;
  const Q = 0.7071752369554196;
  const K = Math.tan((Math.PI * f0) / sampleRate);
  const Vh = Math.pow(10, G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  const a0 = 1 + K / Q + K * K;
  const b0 = (Vh + (Vb * K) / Q + K * K) / a0;
  const b1 = (2 * (K * K - Vh)) / a0;
  const b2 = (Vh - (Vb * K) / Q + K * K) / a0;
  const a1 = (2 * (K * K - 1)) / a0;
  const a2 = (1 - K / Q + K * K) / a0;

  const f0h = 38.13547087602444;
  const Qh = 0.5003270373238773;
  const Kh = Math.tan((Math.PI * f0h) / sampleRate);
  const a0h = 1 + Kh / Qh + Kh * Kh;
  const hb0 = 1;
  const hb1 = -2;
  const hb2 = 1;
  const ha1 = (2 * (Kh * Kh - 1)) / a0h;
  const ha2 = (1 - Kh / Qh + Kh * Kh) / a0h;

  return channels.map((channel) => {
    const shelf = biquad(channel, b0, b1, b2, a1, a2);
    return biquad(shelf, hb0, hb1, hb2, ha1, ha2);
  });
}

/** Sum of per-channel mean-square energy over a block (BS.1770 channel weights are 1.0 for L/R). */
function blockEnergy(channels: Float32Array[], start: number, length: number): number {
  let sum = 0;
  for (const channel of channels) {
    let acc = 0;
    const end = Math.min(channel.length, start + length);
    for (let i = start; i < end; i++) acc += channel[i] * channel[i];
    sum += acc / Math.max(1, end - start);
  }
  return sum;
}

function energyToLufs(energy: number): number {
  return -0.691 + 10 * Math.log10(Math.max(1e-12, energy));
}

export function measureLoudness(channels: Float32Array[], sampleRate: number): LoudnessMeasurement {
  if (channels.length === 0 || channels[0].length === 0) {
    return {
      integratedLufs: -Infinity,
      momentaryMaxLufs: -Infinity,
      shortTermMaxLufs: -Infinity,
      loudnessRangeLu: 0,
      samplePeakDb: -Infinity,
    };
  }
  const weighted = kWeight(channels, sampleRate);
  const blockSamples = Math.round(0.4 * sampleRate);
  const step = Math.max(1, Math.round(0.1 * sampleRate));
  const energies: number[] = [];
  for (let start = 0; start + blockSamples <= weighted[0].length; start += step) {
    energies.push(blockEnergy(weighted, start, blockSamples));
  }
  let peak = 0;
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) {
      const abs = Math.abs(channel[i]);
      if (abs > peak) peak = abs;
    }
  }
  if (energies.length === 0) {
    // Shorter than one 400 ms block: measure the whole file.
    energies.push(blockEnergy(weighted, 0, weighted[0].length));
  }

  // BS.1770 gating: absolute -70 LUFS, then relative -10 LU below the ungated
  // mean. Working in linear energy avoids applying the -0.691 offset twice.
  const absoluteGateEnergy = Math.pow(10, (-70 + 0.691) / 10);
  const blockLufs = energies.map(energyToLufs);
  const aboveAbsolute = energies.filter((energy) => energy > absoluteGateEnergy);
  const ungatedMean =
    aboveAbsolute.length > 0
      ? aboveAbsolute.reduce((acc, energy) => acc + energy, 0) / aboveAbsolute.length
      : 0;
  const relativeThresholdEnergy = ungatedMean * 0.1; // -10 LU
  const gated = aboveAbsolute.filter((energy) => energy >= relativeThresholdEnergy);
  const gatedMean = gated.length > 0 ? gated.reduce((acc, energy) => acc + energy, 0) / gated.length : 0;
  const integrated = energyToLufs(gatedMean);
  const gatedLufs = (gated.length ? gated : aboveAbsolute).map(energyToLufs).sort((a, b) => a - b);
  const low = gatedLufs[Math.floor(gatedLufs.length * 0.1)] ?? integrated;
  const high = gatedLufs[Math.floor(gatedLufs.length * 0.95)] ?? integrated;
  return {
    integratedLufs: integrated,
    momentaryMaxLufs: Math.max(...blockLufs),
    shortTermMaxLufs: Math.max(...blockLufs),
    loudnessRangeLu: Math.max(0, high - low),
    samplePeakDb: peak > 1e-9 ? 20 * Math.log10(peak) : -Infinity,
  };
}

/** Scales channels by the gain needed to reach the target integrated loudness. */
export function normalizeToLufs(
  channels: Float32Array[],
  sampleRate: number,
  targetLufs: number
): { channels: Float32Array[]; appliedGainDb: number; measured: LoudnessMeasurement } {
  const measured = measureLoudness(channels, sampleRate);
  if (!Number.isFinite(measured.integratedLufs)) {
    return { channels, appliedGainDb: 0, measured };
  }
  const gainDb = targetLufs - measured.integratedLufs;
  const gain = Math.pow(10, Math.min(36, gainDb) / 20);
  return {
    channels: channels.map((channel) => {
      const out = new Float32Array(channel.length);
      for (let i = 0; i < channel.length; i++) out[i] = channel[i] * gain;
      return out;
    }),
    appliedGainDb: gainDb,
    measured,
  };
}

/** Peak-normalises to a target dBFS (default -1 dBFS). */
export function normalizeToPeak(
  channels: Float32Array[],
  targetDb = -1
): { channels: Float32Array[]; appliedGainDb: number; peakDb: number } {
  let peak = 0;
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) {
      const abs = Math.abs(channel[i]);
      if (abs > peak) peak = abs;
    }
  }
  const peakDb = peak > 1e-9 ? 20 * Math.log10(peak) : -Infinity;
  if (!Number.isFinite(peakDb)) return { channels, appliedGainDb: 0, peakDb };
  const gainDb = targetDb - peakDb;
  const gain = Math.pow(10, gainDb / 20);
  return {
    channels: channels.map((channel) => {
      const out = new Float32Array(channel.length);
      for (let i = 0; i < channel.length; i++) out[i] = channel[i] * gain;
      return out;
    }),
    appliedGainDb: gainDb,
    peakDb,
  };
}
