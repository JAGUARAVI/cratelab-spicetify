import { FxGraphState, MixFormat, Slice } from "../types";
import { NodeGraphEngine } from "./NodeGraphEngine";

/**
 * Encodes an AudioBuffer as a 16-bit PCM RIFF WAV Blob.
 */
export function encodeWav(buffer: AudioBuffer): Blob {
  return encodeWavPcm(buffer, 16);
}

/**
 * Encodes an AudioBuffer as PCM RIFF WAV. Supports 16-bit (delivery) and
 * 24-bit (mastering headroom), with zero dependencies.
 */
export function encodeWavPcm(buffer: AudioBuffer, bitDepth: 16 | 24 = 16): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = bitDepth === 24 ? 3 : 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let ch = 0; ch < numChannels; ch++) {
    channels.push(buffer.getChannelData(ch));
  }

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channels[ch][i]));
      if (bitDepth === 24) {
        const v = Math.round(sample < 0 ? sample * 0x800000 : sample * 0x7fffff);
        view.setUint8(offset, v & 0xff);
        view.setUint8(offset + 1, (v >> 8) & 0xff);
        view.setUint8(offset + 2, (v >> 16) & 0xff);
        offset += 3;
      } else {
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += 2;
      }
    }
  }

  return new Blob([arrayBuffer], { type: "audio/wav" });
}

/** Encodes a rendered buffer using the mixer's requested WAV format. */
export function encodeWavForFormat(buffer: AudioBuffer, format: MixFormat = "wav16"): Blob {
  return encodeWavPcm(buffer, format === "wav24" ? 24 : 16);
}


export function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Renders a single slice offline through the entire Fusion Node FX Graph and returns a WAV Blob.
 */
export async function renderSliceToWav(
  sourceBuffer: AudioBuffer,
  slice: Slice,
  fxGraph: FxGraphState,
  bpm: number,
  tailSeconds = 2.0
): Promise<Blob> {
  const sr = sourceBuffer.sampleRate;
  const sliceLen = Math.max(0.05, slice.end - slice.start);
  const rate = Math.pow(2, (slice.pitchSemitones + slice.detuneCents / 100) / 12);
  const playDuration = sliceLen / rate;
  const totalSec = playDuration + Math.max(slice.release, tailSeconds);
  const offline = new OfflineAudioContext(2, Math.ceil(totalSec * sr), sr);

  const graphEngine = new NodeGraphEngine(offline);
  graphEngine.compile(fxGraph, bpm);
  graphEngine.output.connect(offline.destination);

  // Extract slice buffer (reversing if needed)
  const startSample = Math.floor(slice.start * sr);
  const endSample = Math.min(sourceBuffer.length, Math.floor(slice.end * sr));
  const frameCount = Math.max(1, endSample - startSample);
  const sliceBuf = offline.createBuffer(sourceBuffer.numberOfChannels, frameCount, sr);
  for (let ch = 0; ch < sourceBuffer.numberOfChannels; ch++) {
    const src = sourceBuffer.getChannelData(ch);
    const dst = sliceBuf.getChannelData(ch);
    if (slice.reverse) {
      for (let i = 0; i < frameCount; i++) dst[i] = src[endSample - 1 - i];
    } else {
      for (let i = 0; i < frameCount; i++) dst[i] = src[startSample + i];
    }
  }

  const srcNode = offline.createBufferSource();
  srcNode.buffer = sliceBuf;
  srcNode.playbackRate.value = rate;

  const env = offline.createGain();
  const attack = Math.max(0.002, slice.attack);
  env.gain.setValueAtTime(0.0001, 0);
  env.gain.linearRampToValueAtTime(slice.gain, attack);
  env.gain.setValueAtTime(slice.gain * slice.sustain, Math.max(attack, playDuration - 0.01));
  env.gain.linearRampToValueAtTime(0.0001, playDuration + Math.max(0.01, slice.release));

  const panner = offline.createStereoPanner();
  panner.pan.value = slice.pan;

  srcNode.connect(env).connect(panner).connect(graphEngine.input);
  srcNode.start(0);

  const rendered = await offline.startRendering();
  graphEngine.dispose();
  return encodeWav(rendered);
}
