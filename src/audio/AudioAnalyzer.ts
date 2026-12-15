import { Slice } from "../types";

const NOTE_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

function freqToNoteName(freq: number): string | null {
  if (freq < 55 || freq > 2200) return null;
  const midi = Math.round(69 + 12 * Math.log2(freq / 440));
  const note = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${note}${octave}`;
}

/**
 * Simple autocorrelation pitch estimator for a mono audio window.
 */
function estimatePitchHz(samples: Float32Array, sampleRate: number): number | null {
  const maxSamples = Math.min(samples.length, 4096);
  if (maxSamples < 512) return null;

  let rms = 0;
  for (let i = 0; i < maxSamples; i++) rms += samples[i] * samples[i];
  rms = Math.sqrt(rms / maxSamples);
  if (rms < 0.015) return null;

  const minLag = Math.floor(sampleRate / 1200); // up to 1200 Hz
  const maxLag = Math.min(Math.floor(sampleRate / 65), Math.floor(maxSamples / 2)); // down to 65 Hz

  let bestLag = -1;
  let bestCorr = 0;

  for (let lag = minLag; lag < maxLag; lag++) {
    let corr = 0;
    let normA = 0;
    let normB = 0;
    const len = maxSamples - lag;
    for (let i = 0; i < len; i += 2) {
      const a = samples[i];
      const b = samples[i + lag];
      corr += a * b;
      normA += a * a;
      normB += b * b;
    }
    const denom = Math.sqrt(normA * normB);
    const score = denom > 0 ? corr / denom : 0;
    if (score > bestCorr) {
      bestCorr = score;
      bestLag = lag;
    }
  }

  if (bestLag <= 0 || bestCorr < 0.45) return null;
  return sampleRate / bestLag;
}

/**
 * Computes a 6-band spectral energy profile and spectral centroid using a compact DFT
 * over representative windows of an AudioBuffer.
 */
function computeSpectralProfile(data: Float32Array, sampleRate: number) {
  const fftSize = 1024;
  const bins = fftSize / 2;
  const mags = new Float64Array(bins);
  const windowCount = Math.min(12, Math.max(1, Math.floor(data.length / fftSize)));
  const stride = Math.max(fftSize, Math.floor((data.length - fftSize) / Math.max(1, windowCount)));

  // Probe logarithmically spaced frequencies across 6 musical bands
  const bandDefs = [
    { name: "sub_20_60Hz", min: 20, max: 60 },
    { name: "bass_60_250Hz", min: 60, max: 250 },
    { name: "lowMid_250_800Hz", min: 250, max: 800 },
    { name: "midVocal_800_2500Hz", min: 800, max: 2500 },
    { name: "presence_2500_6000Hz", min: 2500, max: 6000 },
    { name: "air_6000_16000Hz", min: 6000, max: 16000 },
  ];

  const bandEnergy = new Float64Array(bandDefs.length);
  let weightedFreqSum = 0;
  let totalMagSum = 0;

  // Evaluate 48 representative frequency bins via Goertzel-style DFT (super fast, zero deps)
  const testFreqs: Array<{ freq: number; bandIdx: number }> = [];
  bandDefs.forEach((b, bIdx) => {
    const steps = 8;
    for (let s = 0; s < steps; s++) {
      const ratio = (s + 0.5) / steps;
      const freq = b.min * Math.pow(b.max / b.min, ratio);
      if (freq < sampleRate * 0.48) {
        testFreqs.push({ freq, bandIdx: bIdx });
      }
    }
  });

  for (let w = 0; w < windowCount; w++) {
    const offset = Math.min(data.length - fftSize, w * stride);
    if (offset < 0) break;

    for (const tf of testFreqs) {
      const omega = (2 * Math.PI * tf.freq) / sampleRate;
      const cosW = Math.cos(omega);
      const sinW = Math.sin(omega);
      let re = 0;
      let im = 0;
      // Step by 2 for speed while preserving accuracy up to 12kHz
      for (let n = 0; n < fftSize; n += 2) {
        const hann = 0.5 * (1 - Math.cos((2 * Math.PI * n) / fftSize));
        const sample = data[offset + n] * hann;
        const angle = omega * n;
        re += sample * Math.cos(angle);
        im -= sample * Math.sin(angle);
      }
      const mag = Math.sqrt(re * re + im * im) / (fftSize / 2);
      bandEnergy[tf.bandIdx] += mag;
      weightedFreqSum += tf.freq * mag;
      totalMagSum += mag;
      void cosW;
      void sinW;
      void mags;
    }
  }

  const totalBand = bandEnergy.reduce((a, b) => a + b, 0) || 1;
  const bands: Record<string, number> = {};
  bandDefs.forEach((b, i) => {
    bands[b.name] = Number(((bandEnergy[i] / totalBand) * 100).toFixed(1));
  });

  const spectralCentroidHz = totalMagSum > 0 ? Math.round(weightedFreqSum / totalMagSum) : 0;
  return { bands, spectralCentroidHz };
}

export interface AcousticReport {
  durationSec: number;
  sampleRate: number;
  peakDbfs: number;
  rmsDbfs: number;
  crestFactorDb: number;
  isClipping: boolean;
  isSilent: boolean;
  stereoWidthPct: number;
  spectralCentroidHz: number;
  spectralBandsPct: Record<string, number>;
  estimatedPitch: string | null;
  tonalSummary: string;
  mixNotes: string[];
}

/**
 * Produces a rich, musical acoustic analysis of an AudioBuffer so an AI agent can
 * "hear" loudness, spectral balance, stereo width, pitch, clipping, and tonal character.
 */
export function analyzeAudioBuffer(buffer: AudioBuffer): AcousticReport {
  const sr = buffer.sampleRate;
  const L = buffer.getChannelData(0);
  const R = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : L;
  const len = L.length;

  let peak = 0;
  let sumSq = 0;
  let midSq = 0;
  let sideSq = 0;

  for (let i = 0; i < len; i++) {
    const l = L[i];
    const r = R[i];
    const abs = Math.max(Math.abs(l), Math.abs(r));
    if (abs > peak) peak = abs;
    sumSq += (l * l + r * r) * 0.5;
    const m = (l + r) * 0.5;
    const s = (l - r) * 0.5;
    midSq += m * m;
    sideSq += s * s;
  }

  const rms = Math.sqrt(sumSq / Math.max(1, len));
  const peakDbfs = peak > 1e-6 ? Number((20 * Math.log10(peak)).toFixed(1)) : -96;
  const rmsDbfs = rms > 1e-6 ? Number((20 * Math.log10(rms)).toFixed(1)) : -96;
  const crestFactorDb = Number(Math.max(0, peakDbfs - rmsDbfs).toFixed(1));
  const stereoWidthPct = Number(
    Math.min(100, (Math.sqrt(sideSq) / (Math.sqrt(midSq) + Math.sqrt(sideSq) + 1e-6)) * 200).toFixed(1)
  );

  const { bands, spectralCentroidHz } = computeSpectralProfile(L, sr);
  const pitchHz = estimatePitchHz(L, sr);
  const estimatedPitch = pitchHz ? freqToNoteName(pitchHz) : null;

  let tonalSummary = "Balanced";
  if (rms < 0.005) tonalSummary = "Silent / Very Quiet";
  else if (spectralCentroidHz < 950) tonalSummary = "Dark, warm & hazy (Don Toliver / Midnight territory)";
  else if (spectralCentroidHz > 2400) tonalSummary = "Bright, airy & crisp (Graduation / Stadium territory)";
  else tonalSummary = "Warm & balanced midrange";

  const mixNotes: string[] = [];
  if (peak >= 0.98) mixNotes.push("Clipping detected — reduce Master Out volume or enable Soft Limiter.");
  if (rmsDbfs < -26 && rms > 0.002) mixNotes.push("Overall level is quiet — boost Punch Compressor makeup gain.");
  if ((bands.lowMid_250_800Hz || 0) > 34) mixNotes.push("Heavy low-mid buildup (250–800Hz) — consider cutting low-mids or adding a high-pass filter.");
  if ((bands.midVocal_800_2500Hz || 0) < 12) mixNotes.push("Vocal/melody presence is recessed — boost Vocal Mid-Side center or Mid EQ.");
  if (stereoWidthPct < 15) mixNotes.push("Very narrow/mono stereo image — try Juno Chorus or Ping-Pong Delay for width.");
  if (mixNotes.length === 0) mixNotes.push("Clean headroom and well-balanced spectrum.");

  return {
    durationSec: Number(buffer.duration.toFixed(2)),
    sampleRate: sr,
    peakDbfs,
    rmsDbfs,
    crestFactorDb,
    isClipping: peak >= 0.98,
    isSilent: rms < 0.004,
    stereoWidthPct,
    spectralCentroidHz,
    spectralBandsPct: bands,
    estimatedPitch,
    tonalSummary,
    mixNotes,
  };
}

/**
 * Inspects every slice in the loaded sample so an AI agent knows which slices
 * have strong melodies, bright vocals, dark chords, or silence before sequencing.
 */
export function analyzeSlicesAcoustic(buffer: AudioBuffer, slices: Slice[]) {
  const sr = buffer.sampleRate;
  const data = buffer.getChannelData(0);

  return slices.map((s) => {
    const startIdx = Math.max(0, Math.floor(s.start * sr));
    const endIdx = Math.min(data.length, Math.floor(s.end * sr));
    const sliceData = data.subarray(startIdx, Math.max(startIdx + 1, endIdx));

    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < sliceData.length; i++) {
      const v = sliceData[i];
      sumSq += v * v;
      if (Math.abs(v) > peak) peak = Math.abs(v);
    }
    const rms = Math.sqrt(sumSq / Math.max(1, sliceData.length));
    const rmsDbfs = rms > 1e-6 ? Number((20 * Math.log10(rms)).toFixed(1)) : -96;
    const { spectralCentroidHz } = computeSpectralProfile(sliceData, sr);
    const pitchHz = estimatePitchHz(sliceData, sr);

    return {
      sliceIndex: s.index,
      name: s.name,
      keyBinding: s.keyBinding,
      durationSec: Number((s.end - s.start).toFixed(2)),
      rmsDbfs,
      isSilent: rms < 0.008,
      brightnessHz: spectralCentroidHz,
      estimatedNote: pitchHz ? freqToNoteName(pitchHz) : null,
      character:
        rms < 0.008
          ? "silent"
          : spectralCentroidHz > 2200
          ? "bright / vocal-air"
          : spectralCentroidHz < 900
          ? "dark / bass-heavy"
          : "warm / melodic",
    };
  });
}
