/**
 * Lossless float32 WAV codec for persistent render-cache entries.
 *
 * Render caches hold pre-master AudioBuffers at 32 kHz (draft) or 48 kHz
 * (studio). `decodeAudioData` would resample them to the live AudioContext rate
 * and corrupt cached timing, so persisted entries are encoded as IEEE-float
 * 32-bit WAV and rebuilt at their original sample rate.
 */

export interface ParsedFloatWav {
  sampleRate: number;
  numberOfChannels: number;
  length: number;
  duration: number;
  channels: Float32Array[];
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i] || 0);
  return out;
}

/** Writes an AudioBuffer as interleaved IEEE-float 32-bit WAV. */
export function encodeFloat32Wav(buffer: AudioBuffer): ArrayBuffer {
  const numberOfChannels = Math.max(1, Math.floor(buffer.numberOfChannels || 1));
  const sampleRate = Math.max(1, Math.floor(buffer.sampleRate || 48000));
  const frames = Math.max(0, Math.floor(buffer.length || 0));
  const dataBytes = frames * numberOfChannels * 4;
  const out = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(out);
  const bytes = new Uint8Array(out);
  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i) & 0xff;
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 3, true); // WAVE_FORMAT_IEEE_FLOAT
  view.setUint16(22, numberOfChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numberOfChannels * 4, true);
  view.setUint16(32, numberOfChannels * 4, true);
  view.setUint16(34, 32, true);
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  const channelData: Float32Array[] = [];
  for (let c = 0; c < numberOfChannels; c++) {
    const raw = buffer.getChannelData(c);
    channelData.push(raw instanceof Float32Array ? raw : new Float32Array(raw || []));
  }
  const interleaved = new Float32Array(out, 44, frames * numberOfChannels);
  if (numberOfChannels === 1) {
    interleaved.set(channelData[0].subarray(0, frames));
  } else if (numberOfChannels === 2) {
    const left = channelData[0];
    const right = channelData[1];
    for (let i = 0, j = 0; i < frames; i++) {
      interleaved[j++] = left[i] || 0;
      interleaved[j++] = right[i] || 0;
    }
  } else {
    let j = 0;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < numberOfChannels; c++) {
        interleaved[j++] = channelData[c][i] || 0;
      }
    }
  }
  return out;
}

/** Decodes the float32 WAV files produced by `encodeFloat32Wav`. */
export function decodeFloat32Wav(input: ArrayBuffer | ArrayBufferView): ParsedFloatWav | null {
  let buffer: ArrayBuffer;
  if (input instanceof ArrayBuffer) buffer = input;
  else if (ArrayBuffer.isView(input)) {
    buffer = input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer;
  } else return null;
  if (buffer.byteLength < 44) return null;
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  if (ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WAVE") return null;

  let offset = 12;
  let fmt: {
    format: number;
    channels: number;
    sampleRate: number;
    blockAlign: number;
    bits: number;
  } | null = null;
  let dataOffset = 0;
  let dataSize = 0;

  while (offset + 8 <= buffer.byteLength) {
    const id = ascii(bytes, offset, 4);
    const size = view.getUint32(offset + 4, true);
    const payload = offset + 8;
    if (payload + size > buffer.byteLength) break;
    if (id === "fmt " && size >= 16) {
      let format = view.getUint16(payload, true);
      const channels = view.getUint16(payload + 2, true);
      const sampleRate = view.getUint32(payload + 4, true);
      const blockAlign = view.getUint16(payload + 12, true);
      const bits = view.getUint16(payload + 14, true);
      if (format === 0xfffe && size >= 40) {
        // WAVE_FORMAT_EXTENSIBLE: the real format lives in the first 2 bytes
        // of the subformat GUID at offset 24.
        format = view.getUint16(payload + 24, true);
      }
      fmt = { format, channels, sampleRate, blockAlign, bits };
    } else if (id === "data") {
      dataOffset = payload;
      dataSize = size;
    }
    offset = payload + size + (size & 1);
  }

  if (!fmt || !dataOffset || dataSize <= 0) return null;
  if (fmt.format !== 3 || fmt.bits !== 32) return null;
  const numberOfChannels = fmt.channels;
  const sampleRate = fmt.sampleRate;
  if (!(numberOfChannels >= 1 && numberOfChannels <= 32) || !(sampleRate >= 8000)) return null;
  const frameBytes = numberOfChannels * 4;
  const frames = Math.floor(dataSize / frameBytes);
  if (frames <= 0) return null;

  const channels: Float32Array[] = [];
  for (let c = 0; c < numberOfChannels; c++) channels.push(new Float32Array(frames));
  // The payload offset is normally 4-byte aligned (44-byte header); fall back
  // to DataView if a future writer adds an odd-sized chunk.
  if (dataOffset % 4 === 0) {
    const interleaved = new Float32Array(buffer, dataOffset, frames * numberOfChannels);
    if (numberOfChannels === 1) {
      channels[0].set(interleaved.subarray(0, frames));
    } else if (numberOfChannels === 2) {
      const left = channels[0];
      const right = channels[1];
      for (let i = 0, j = 0; i < frames; i++) {
        left[i] = interleaved[j++];
        right[i] = interleaved[j++];
      }
    } else {
      let j = 0;
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < numberOfChannels; c++) channels[c][i] = interleaved[j++];
      }
    }
  } else {
    let j = 0;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < numberOfChannels; c++) {
        channels[c][i] = view.getFloat32(dataOffset + j * 4, true);
        j++;
      }
    }
  }

  return {
    sampleRate,
    numberOfChannels,
    length: frames,
    duration: frames / sampleRate,
    channels,
  };
}
