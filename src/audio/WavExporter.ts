import { FxGraphState, MixFormat, Slice } from "../types";
import { NodeGraphEngine } from "./NodeGraphEngine";
import { ensureCreativeWorklets, graphNeedsCreativeWorklets } from "./creative/worklets";
import { getSliceBuffer } from "./bufferUtils";
import { ensureDynamicsWorklet, graphUsesDynamicsNodes } from "./dynamics/worklet";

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
  const header = new DataView(arrayBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      header.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, "RIFF");
  header.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  header.setUint32(16, 16, true); // PCM chunk size
  header.setUint16(20, 1, true); // PCM format
  header.setUint16(22, numChannels, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * blockAlign, true);
  header.setUint16(32, blockAlign, true);
  header.setUint16(34, bitDepth, true);
  writeStr(36, "data");
  header.setUint32(40, dataSize, true);

  const ch0 = numChannels > 0 ? buffer.getChannelData(0) : new Float32Array(0);
  const ch1 = numChannels > 1 ? buffer.getChannelData(1) : null;

  if (bitDepth === 16) {
    // 44 is 2-byte aligned, so a typed view writes PCM directly (same ToInt16
    // truncation as DataView#setInt16) without a per-sample method call.
    const out = new Int16Array(arrayBuffer, 44, numFrames * numChannels);
    let o = 0;
    if (ch1) {
      for (let i = 0; i < numFrames; i++) {
        let s = ch0[i];
        if (s < -1) s = -1;
        else if (s > 1) s = 1;
        out[o++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        s = ch1[i];
        if (s < -1) s = -1;
        else if (s > 1) s = 1;
        out[o++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
    } else {
      for (let i = 0; i < numFrames; i++) {
        let s = ch0[i];
        if (s < -1) s = -1;
        else if (s > 1) s = 1;
        out[o++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
    }
  } else {
    const out = new Uint8Array(arrayBuffer, 44, dataSize);
    let o = 0;
    if (ch1) {
      for (let i = 0; i < numFrames; i++) {
        let s = ch0[i];
        if (s < -1) s = -1;
        else if (s > 1) s = 1;
        let v = Math.round(s < 0 ? s * 0x800000 : s * 0x7fffff);
        out[o++] = v & 0xff;
        out[o++] = (v >> 8) & 0xff;
        out[o++] = (v >> 16) & 0xff;
        s = ch1[i];
        if (s < -1) s = -1;
        else if (s > 1) s = 1;
        v = Math.round(s < 0 ? s * 0x800000 : s * 0x7fffff);
        out[o++] = v & 0xff;
        out[o++] = (v >> 8) & 0xff;
        out[o++] = (v >> 16) & 0xff;
      }
    } else {
      for (let i = 0; i < numFrames; i++) {
        let s = ch0[i];
        if (s < -1) s = -1;
        else if (s > 1) s = 1;
        const v = Math.round(s < 0 ? s * 0x800000 : s * 0x7fffff);
        out[o++] = v & 0xff;
        out[o++] = (v >> 8) & 0xff;
        out[o++] = (v >> 16) & 0xff;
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
  tailSeconds = 2.0,
  options?: { exactDuration?: number }
): Promise<Blob> {
  const sr = sourceBuffer.sampleRate;
  const sliceLen = Math.max(0.05, slice.end - slice.start);
  const rate = Math.pow(2, (slice.pitchSemitones + slice.detuneCents / 100) / 12);
  const playDuration = sliceLen / rate;
  const exactDuration =
    typeof options?.exactDuration === "number" &&
    Number.isFinite(options.exactDuration) &&
    options.exactDuration > 0
      ? options.exactDuration
      : undefined;
  const totalSec = exactDuration ?? playDuration + Math.max(slice.release, tailSeconds);
  const offline = new OfflineAudioContext(2, Math.max(1, Math.ceil(totalSec * sr)), sr);

  if (graphUsesDynamicsNodes(fxGraph)) await ensureDynamicsWorklet(offline);
  if (graphNeedsCreativeWorklets(fxGraph)) await ensureCreativeWorklets(offline);

  const graphEngine = new NodeGraphEngine(offline);
  graphEngine.compile(fxGraph, bpm);
  graphEngine.output.connect(offline.destination);

  // Prepared slice buffer (reversing / caching shared with the bounce path).
  const startSample = Math.floor(slice.start * sr);
  const endSample = Math.min(sourceBuffer.length, Math.floor(slice.end * sr));
  const sliceBuf = getSliceBuffer(offline, sourceBuffer, startSample, endSample, slice.reverse);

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
