export type ReverbSpace = "hall" | "plate" | "dark" | "shimmer" | "spring";
export type SaturationMode = "tape" | "tube" | "fuzz" | "clip";

const irCache = new Map<string, AudioBuffer>();

/**
 * Generates procedural stereo reverb impulse responses tailored for musical sampling.
 */
export function generateReverbIR(
  ctx: BaseAudioContext,
  space: ReverbSpace,
  decaySec: number,
  damping: number
): AudioBuffer {
  const clampedDecay = Math.max(0.2, Math.min(10, decaySec));
  const key = `${ctx.sampleRate}:${space}:${clampedDecay.toFixed(2)}:${damping.toFixed(2)}`;
  const cached = irCache.get(key);
  if (cached) return cached;

  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * clampedDecay);
  const buffer = ctx.createBuffer(2, length, sampleRate);

  // One-pole lowpass coefficient controlled by damping (0 = bright, 1 = dark)
  const dampCoeff = Math.max(0.02, Math.min(0.98, 1 - damping * 0.92));

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let lpState = 0;
    let prev = 0;
    const stereoOffset = ch === 0 ? 1 : 1.07;

    for (let i = 0; i < length; i++) {
      const t = i / length;
      const sec = i / sampleRate;
      let noise = Math.random() * 2 - 1;

      if (space === "hall") {
        // Lush early reflections + smooth exponential tail
        const env = Math.pow(1 - t, 2.6);
        const early =
          sec < 0.06 && i % Math.floor(sampleRate * (0.011 * stereoOffset)) < 3
            ? 0.9
            : 0;
        lpState = lpState + dampCoeff * (noise - lpState);
        data[i] = (lpState * env + early * noise * 0.5) * 0.7;
      } else if (space === "plate") {
        // Dense, bright metallic diffusion
        const env = Math.pow(1 - t, 1.9);
        const bright = noise - prev * 0.35;
        prev = noise;
        lpState = lpState + Math.min(0.95, dampCoeff * 1.25) * (bright - lpState);
        data[i] = lpState * env * 0.65;
      } else if (space === "dark") {
        // Huge Don Toliver / nocturnal cavernous wash
        const env = Math.pow(1 - t, 2.2) * (1 - Math.exp(-sec * 18));
        lpState = lpState + Math.max(0.03, dampCoeff * 0.38) * (noise - lpState);
        const mod = 0.85 + 0.15 * Math.sin(sec * (2.3 * stereoOffset));
        data[i] = lpState * env * mod * 0.85;
      } else if (space === "shimmer") {
        // Ethereal octave-like harmonic sheen blended with smooth tail
        const env = Math.pow(1 - t, 2.1) * (1 - Math.exp(-sec * 10));
        const shimmerHarm =
          Math.sin(2 * Math.PI * 523.25 * sec * stereoOffset) * 0.12 +
          Math.sin(2 * Math.PI * 1046.5 * sec) * 0.08;
        lpState = lpState + dampCoeff * (noise - lpState);
        data[i] = (lpState * 0.85 + shimmerHarm * noise) * env * 0.75;
      } else {
        // Spring reverb: bouncy, resonant chirps
        const env = Math.pow(1 - t, 3.1);
        const springBounce = Math.sin(2 * Math.PI * (65 + 140 * Math.exp(-sec * 4)) * sec);
        lpState = lpState + dampCoeff * (noise - lpState);
        data[i] = (lpState * 0.7 + springBounce * lpState * 0.45) * env * 0.7;
      }
    }
  }

  // Keep cache bounded
  if (irCache.size > 32) {
    const firstKey = irCache.keys().next().value;
    if (firstKey) irCache.delete(firstKey);
  }
  irCache.set(key, buffer);
  return buffer;
}

/**
 * Generates a loopable stereo vinyl crackle & warm hiss buffer.
 */
export function generateVinylNoiseBuffer(ctx: BaseAudioContext, seconds = 6): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let pink = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      pink = 0.96 * pink + 0.04 * white;
      let sample = pink * 0.18;

      // Occasional dust crackles & pops
      const r = Math.random();
      if (r > 0.9994) {
        sample += (Math.random() * 2 - 1) * 0.75;
      } else if (r > 0.9985) {
        sample += (Math.random() * 2 - 1) * 0.25;
      }
      data[i] = Math.max(-1, Math.min(1, sample));
    }
  }
  return buffer;
}

/**
 * Generates a Float32Array waveshaper transfer curve for saturation/distortion.
 */
export function makeSaturationCurve(mode: SaturationMode, drive: number): Float32Array<ArrayBuffer> {
  // Odd length guarantees an exact x = 0 center sample.
  const samples = 2049;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const k = Math.max(0.5, drive * 24);

  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    if (mode === "tape") {
      // Smooth warm tanh saturation
      curve[i] = Math.tanh(x * (1 + k * 0.35));
    } else if (mode === "tube") {
      // Asymmetric even-harmonic tube warmth.
      // The curve MUST be zero at x = 0, otherwise a WaveShaper injects DC
      // into the mix (which eats headroom and makes the master sound flat).
      const bias = 0.12 * drive;
      const gain = 1 + k * 0.5;
      curve[i] = Math.tanh((x + bias) * gain) - Math.tanh(bias * gain);
    } else if (mode === "fuzz") {
      // Aggressive folded fuzz
      const v = x * (1 + k * 1.4);
      curve[i] = Math.sign(v) * (1 - Math.exp(-Math.abs(v) * 2.2));
    } else {
      // Hard digital clip
      curve[i] = Math.max(-1, Math.min(1, x * (1 + k * 0.8)));
    }
  }
  return curve;
}

/**
 * Generates a staircase bitcrusher curve for Web Audio WaveShaperNode.
 */
export function makeBitcrushCurve(bits: number): Float32Array<ArrayBuffer> {
  const samples = 2048;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const clampedBits = Math.max(2, Math.min(16, Math.round(bits)));
  const steps = Math.pow(2, clampedBits - 1);

  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = Math.round(x * steps) / steps;
  }
  return curve;
}
