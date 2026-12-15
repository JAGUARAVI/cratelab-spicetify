/**
 * Deterministic generated sample material.
 *
 * Used by the MCP `create_test_sample` tool (QA: prove two sampler tracks can
 * play two different assets) and available to the UI for sound-design tests.
 * Not a musical instrument — just a clean, license-free signal.
 */

export interface ToneOptions {
  frequency?: number;
  seconds?: number;
  waveform?: "sine" | "square" | "saw" | "noise";
  channels?: number;
  gain?: number;
}

export function createToneBuffer(ctx: BaseAudioContext, opts: ToneOptions = {}): AudioBuffer {
  const freq = Math.max(20, Math.min(12000, opts.frequency ?? 440));
  const seconds = Math.max(0.05, Math.min(30, opts.seconds ?? 1));
  const channels = Math.max(1, Math.min(2, opts.channels ?? 1));
  const gain = Math.max(0, Math.min(1, opts.gain ?? 0.6));
  const sr = ctx.sampleRate || 48000;
  const frames = Math.max(1, Math.floor(seconds * sr));
  const buffer = ctx.createBuffer(channels, frames, sr);
  const waveform = opts.waveform ?? "sine";
  const fadeFrames = Math.max(1, Math.floor(sr * 0.005));

  for (let ch = 0; ch < channels; ch++) {
    const data = buffer.getChannelData(ch);
    let noiseState = 0x12345678 + ch;
    for (let i = 0; i < frames; i++) {
      const t = i / sr;
      const phase = (t * freq) % 1;
      let sample: number;
      if (waveform === "noise") {
        // xorshift32 — deterministic across renders, no Math.random.
        noiseState ^= noiseState << 13;
        noiseState ^= noiseState >>> 17;
        noiseState ^= noiseState << 5;
        sample = ((noiseState >>> 0) / 0xffffffff) * 2 - 1;
      } else if (waveform === "square") {
        sample = phase < 0.5 ? 1 : -1;
      } else if (waveform === "saw") {
        sample = phase * 2 - 1;
      } else {
        sample = Math.sin(phase * Math.PI * 2);
      }
      const edge = Math.min(1, i / fadeFrames, (frames - 1 - i) / fadeFrames);
      data[i] = sample * gain * Math.max(0, edge);
    }
  }
  return buffer;
}
