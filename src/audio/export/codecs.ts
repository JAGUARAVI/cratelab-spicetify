import { muxAdts, muxOggOpus } from "./containers";

/**
 * Compressed delivery formats through real browser codec paths.
 *
 * WebCodecs (AudioEncoder) is used when available because it is fast and
 * offline; MediaRecorder is the fallback. Nothing is emulated: if a browser
 * cannot encode a format, `probeCapabilities()` reports it unavailable with the
 * exact reason and the export dialog will not offer it.
 *
 * Format notes (verified in the UI test):
 *  - OGG  → Ogg Opus (RFC 7845) muxed here from WebCodecs Opus packets.
 *  - AAC  → AAC-LC in ADTS from WebCodecs AAC packets.
 *  - MP3  → no royalty-free encoder exists in browsers; see `MP3_BLOCKER`.
 */

export type DeliveryFormat =
  | "wav16"
  | "wav24"
  | "wav32f"
  | "flac16"
  | "flac24"
  | "ogg"
  | "aac"
  | "mp3";

export interface CodecCapability {
  format: DeliveryFormat;
  label: string;
  /** Where the encoder comes from. */
  kind: "native" | "webcodecs" | "mediarecorder" | "unavailable";
  available: boolean;
  /** File extension including the dot. */
  extension: string;
  mimeType: string;
  /** True for MediaRecorder-based paths (encoding takes real time). */
  realtime: boolean;
  /** Exact reason when unavailable. */
  reason?: string;
}

export const MP3_BLOCKER =
  "MP3 encoding is not shipped: browsers only expose an MP3 *decoder*. The only " +
  "practical encoders (LAME/lamejs, libmp3lame) are LGPL-2.1 and would have to be " +
  "vendored as a third-party binary/WASM, which this dependency-free, MIT build " +
  "does not do. FLAC (lossless), Ogg Opus and AAC are offered instead.";

const NATIVE_CAPABILITIES: CodecCapability[] = [
  {
    format: "wav16",
    label: "WAV 16-bit PCM",
    kind: "native",
    available: true,
    extension: ".wav",
    mimeType: "audio/wav",
    realtime: false,
  },
  {
    format: "wav24",
    label: "WAV 24-bit PCM",
    kind: "native",
    available: true,
    extension: ".wav",
    mimeType: "audio/wav",
    realtime: false,
  },
  {
    format: "wav32f",
    label: "WAV 32-bit float",
    kind: "native",
    available: true,
    extension: ".wav",
    mimeType: "audio/wav",
    realtime: false,
  },
  {
    format: "flac16",
    label: "FLAC 16-bit",
    kind: "native",
    available: true,
    extension: ".flac",
    mimeType: "audio/flac",
    realtime: false,
  },
  {
    format: "flac24",
    label: "FLAC 24-bit",
    kind: "native",
    available: true,
    extension: ".flac",
    mimeType: "audio/flac",
    realtime: false,
  },
];

function mediaRecorderSupport(mimeType: string): boolean {
  try {
    return (
      typeof MediaRecorder !== "undefined" &&
      typeof MediaRecorder.isTypeSupported === "function" &&
      MediaRecorder.isTypeSupported(mimeType)
    );
  } catch {
    return false;
  }
}

interface AudioEncoderSupport {
  supported: boolean;
  reason?: string;
}

async function probeAudioEncoder(config: {
  codec: string;
  sampleRate: number;
  numberOfChannels: number;
  bitrate: number;
}): Promise<AudioEncoderSupport> {
  if (typeof AudioEncoder === "undefined") {
    return { supported: false, reason: "WebCodecs AudioEncoder is not available in this browser." };
  }
  try {
    const result = await AudioEncoder.isConfigSupported(config as AudioEncoderConfig);
    return result.supported
      ? { supported: true }
      : { supported: false, reason: `WebCodecs rejected codec ${config.codec} at ${config.sampleRate} Hz.` };
  } catch (err) {
    return { supported: false, reason: `WebCodecs probe failed: ${String((err as Error)?.message || err)}` };
  }
}

export interface CapabilityReport {
  capabilities: CodecCapability[];
  /** Always present; explains why MP3 is not offered. */
  mp3Blocker: string;
  probedAt: number;
}

/** Probes every delivery format. `sampleRate` matches the export target. */
export async function probeCapabilities(sampleRate = 48000): Promise<CapabilityReport> {
  const capabilities: CodecCapability[] = [...NATIVE_CAPABILITIES];

  // Ogg Opus
  const opusCodec = await probeAudioEncoder({
    codec: "opus",
    sampleRate: 48000,
    numberOfChannels: 2,
    bitrate: 192000,
  });
  const oggRecorder = mediaRecorderSupport("audio/ogg;codecs=opus");
  capabilities.push({
    format: "ogg",
    label: "Ogg Opus",
    kind: opusCodec.supported ? "webcodecs" : oggRecorder ? "mediarecorder" : "unavailable",
    available: opusCodec.supported || oggRecorder,
    extension: ".ogg",
    mimeType: "audio/ogg",
    realtime: !opusCodec.supported && oggRecorder,
    reason: opusCodec.supported
      ? undefined
      : oggRecorder
      ? "Encoded through MediaRecorder in real time (WebCodecs Opus is unavailable)."
      : "This browser exposes neither WebCodecs Opus nor MediaRecorder Ogg/Opus.",
  });

  // AAC
  const aacCodec = await probeAudioEncoder({
    codec: "mp4a.40.2",
    sampleRate,
    numberOfChannels: 2,
    bitrate: 256000,
  });
  const aacRecorder = mediaRecorderSupport("audio/mp4");
  capabilities.push({
    format: "aac",
    label: "AAC-LC",
    kind: aacCodec.supported ? "webcodecs" : aacRecorder ? "mediarecorder" : "unavailable",
    available: aacCodec.supported || aacRecorder,
    extension: ".aac",
    mimeType: "audio/aac",
    realtime: !aacCodec.supported && aacRecorder,
    reason: aacCodec.supported
      ? undefined
      : aacRecorder
      ? "Encoded through MediaRecorder (M4A container) in real time."
      : "This browser does not expose an AAC encoder (Linux Chromium builds usually omit it).",
  });

  capabilities.push({
    format: "mp3",
    label: "MP3",
    kind: "unavailable",
    available: false,
    extension: ".mp3",
    mimeType: "audio/mpeg",
    realtime: false,
    reason: MP3_BLOCKER,
  });

  return { capabilities, mp3Blocker: MP3_BLOCKER, probedAt: Date.now() };
}

export function capabilityFor(report: CapabilityReport, format: DeliveryFormat): CodecCapability | undefined {
  return report.capabilities.find((capability) => capability.format === format);
}

export interface CompressedResult {
  bytes: Uint8Array;
  mimeType: string;
  extension: string;
  encoder: "webcodecs" | "mediarecorder";
  /** Encoding time in milliseconds. */
  encodeMs: number;
  /** True when encoding was realtime (estimated). */
  realtime: boolean;
  notes: string[];
}

function flattenPlanar(channels: Float32Array[], from: number, frames: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(frames * channels.length);
  for (let ch = 0; ch < channels.length; ch++) {
    out.set(channels[ch].subarray(from, from + frames), ch * frames);
  }
  return out;
}

/** Resamples with an OfflineAudioContext when available (high quality). */
async function resampleForEncoder(
  channels: Float32Array[],
  fromRate: number,
  toRate: number
): Promise<Float32Array[]> {
  if (fromRate === toRate) return channels;
  if (typeof OfflineAudioContext !== "undefined") {
    const frames = Math.max(1, Math.ceil((channels[0].length * toRate) / fromRate));
    const ctx = new OfflineAudioContext(channels.length, frames, toRate);
    const buffer = ctx.createBuffer(channels.length, channels[0].length, fromRate);
    for (let ch = 0; ch < channels.length; ch++) buffer.copyToChannel(new Float32Array(channels[ch]), ch);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start();
    const rendered = await ctx.startRendering();
    const out: Float32Array[] = [];
    for (let ch = 0; ch < channels.length; ch++) out.push(rendered.getChannelData(ch));
    return out;
  }
  // Fallback: linear interpolation (only reached without Web Audio).
  const ratio = toRate / fromRate;
  return channels.map((channel) => {
    const length = Math.max(1, Math.floor(channel.length * ratio));
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const pos = i / ratio;
      const i0 = Math.floor(pos);
      const frac = pos - i0;
      const a = channel[Math.min(channel.length - 1, i0)];
      const b = channel[Math.min(channel.length - 1, i0 + 1)];
      out[i] = a + (b - a) * frac;
    }
    return out;
  });
}

interface EncodedPacket {
  data: Uint8Array;
  timestampUs: number;
  durationUs: number;
}

async function encodeWithWebCodecs(
  channels: Float32Array[],
  sampleRate: number,
  codec: "opus" | "aac",
  bitrate: number
): Promise<{ packets: EncodedPacket[]; sampleRate: number; notes: string[] }> {
  const notes: string[] = [];
  const targetRate = codec === "opus" ? 48000 : sampleRate;
  const resampled = await resampleForEncoder(channels, sampleRate, targetRate);
  const channelCount = Math.min(2, resampled.length);
  const config: AudioEncoderConfig = {
    codec: codec === "opus" ? "opus" : "mp4a.40.2",
    sampleRate: targetRate,
    numberOfChannels: channelCount,
    bitrate,
  };
  const support = await AudioEncoder.isConfigSupported(config);
  if (!support.supported) {
    throw new Error(`WebCodecs cannot encode ${config.codec} at ${targetRate} Hz in this browser.`);
  }
  const packets: EncodedPacket[] = [];
  let encoderError: Error | null = null;
  const encoder = new AudioEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      packets.push({
        data,
        timestampUs: chunk.timestamp,
        durationUs: chunk.duration ?? 0,
      });
    },
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });
  encoder.configure(config);

  const framesPerChunk = codec === "opus" ? targetRate / 50 : targetRate / 50; // 20 ms
  const totalFrames = resampled[0].length;
  for (let offset = 0; offset < totalFrames; offset += framesPerChunk) {
    if (encoderError) throw encoderError;
    const frames = Math.min(framesPerChunk, totalFrames - offset);
    const planar = flattenPlanar(resampled, offset, frames);
    const audioData = new AudioData({
      format: "f32-planar",
      sampleRate: targetRate,
      numberOfFrames: frames,
      numberOfChannels: channelCount,
      timestamp: Math.round((offset / targetRate) * 1e6),
      data: planar,
    });
    encoder.encode(audioData);
    audioData.close();
  }
  await encoder.flush();
  encoder.close();
  if (encoderError) throw encoderError;
  if (packets.length === 0) throw new Error("The browser encoder produced no packets.");
  notes.push(
    `Encoded ${packets.length} ${codec === "opus" ? "Opus" : "AAC"} packets at ${targetRate} Hz via WebCodecs.`
  );
  return { packets, sampleRate: targetRate, notes };
}

async function encodeWithMediaRecorder(
  channels: Float32Array[],
  sampleRate: number,
  mimeType: string,
  extension: string
): Promise<CompressedResult> {
  if (typeof MediaRecorder === "undefined" || typeof AudioContext === "undefined") {
    throw new Error("MediaRecorder is not available in this browser.");
  }
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  const ctx = new AudioContext({ sampleRate });
  try {
    const buffer = ctx.createBuffer(channels.length, channels[0].length, sampleRate);
    for (let ch = 0; ch < channels.length; ch++) buffer.copyToChannel(new Float32Array(channels[ch]), ch);
    const destination = ctx.createMediaStreamDestination();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(destination);
    const recorder = new MediaRecorder(destination.stream, { mimeType });
    const chunks: Blob[] = [];
    const done = new Promise<void>((resolve, reject) => {
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunks.push(event.data);
      };
      recorder.onerror = () => reject(new Error("MediaRecorder failed while encoding."));
      recorder.onstop = () => resolve();
    });
    recorder.start();
    source.start();
    await new Promise<void>((resolve) => {
      source.onended = () => resolve();
    });
    // Let the recorder flush the tail.
    await new Promise((resolve) => setTimeout(resolve, 120));
    recorder.stop();
    await done;
    const blob = new Blob(chunks, { type: mimeType });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const finishedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    return {
      bytes,
      mimeType,
      extension,
      encoder: "mediarecorder",
      encodeMs: Math.round(finishedAt - startedAt),
      realtime: true,
      notes: [
        `MediaRecorder encoded ${mimeType} in real time (${(buffer.duration).toFixed(2)} s of audio).`,
      ],
    };
  } finally {
    void ctx.close();
  }
}

/**
 * Encodes channels to a compressed delivery format. Throws a descriptive error
 * when the format is genuinely unavailable (never returns a renamed WAV).
 */
export async function encodeCompressed(
  channels: Float32Array[],
  sampleRate: number,
  format: "ogg" | "aac",
  options: { bitrate?: number; metadata?: { title?: string; artist?: string } } = {}
): Promise<CompressedResult> {
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  const channelCount = Math.min(2, channels.length);
  const trimmed = channels.slice(0, channelCount);
  const bitrate = options.bitrate ?? (format === "ogg" ? 192000 : 256000);

  const webCodecs = await probeAudioEncoder({
    codec: format === "ogg" ? "opus" : "mp4a.40.2",
    sampleRate: format === "ogg" ? 48000 : sampleRate,
    numberOfChannels: channelCount,
    bitrate,
  });

  if (webCodecs.supported) {
    const encoded = await encodeWithWebCodecs(trimmed, sampleRate, format === "ogg" ? "opus" : "aac", bitrate);
    const finishedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (format === "ogg") {
      const bytes = muxOggOpus(
        encoded.packets.map((packet) => ({
          data: packet.data,
          durationSamples: Math.max(
            120,
            Math.round(((packet.durationUs || 20000) / 1e6) * 48000)
          ),
        })),
        {
          sampleRate: encoded.sampleRate,
          channels: channelCount,
          inputSampleRate: sampleRate,
          bitrate,
          title: options.metadata?.title,
          artist: options.metadata?.artist,
        }
      );
      return {
        bytes,
        mimeType: "audio/ogg",
        extension: ".ogg",
        encoder: "webcodecs",
        encodeMs: Math.round(finishedAt - startedAt),
        realtime: false,
        notes: [...encoded.notes, "Muxed as Ogg Opus (RFC 7845) with OpusHead/OpusTags."],
      };
    }
    const bytes = muxAdts(encoded.packets.map((packet) => packet.data), {
      sampleRate: encoded.sampleRate,
      channels: channelCount,
    });
    return {
      bytes,
      mimeType: "audio/aac",
      extension: ".aac",
      encoder: "webcodecs",
      encodeMs: Math.round(finishedAt - startedAt),
      realtime: false,
      notes: [...encoded.notes, "Wrapped as AAC-LC ADTS frames."],
    };
  }

  // MediaRecorder fallback.
  if (format === "ogg" && mediaRecorderSupport("audio/ogg;codecs=opus")) {
    return encodeWithMediaRecorder(trimmed, sampleRate, "audio/ogg;codecs=opus", ".ogg");
  }
  if (format === "aac" && mediaRecorderSupport("audio/mp4")) {
    return encodeWithMediaRecorder(trimmed, sampleRate, "audio/mp4", ".m4a");
  }
  throw new Error(
    format === "ogg"
      ? "Ogg Opus encoding is unavailable in this browser (no WebCodecs Opus and no MediaRecorder Ogg/Opus support)."
      : "AAC encoding is unavailable in this browser (no WebCodecs AAC and no MediaRecorder M4A support)."
  );
}
