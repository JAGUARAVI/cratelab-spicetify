import { encodeFlac } from "./flac";
import { encodeCompressed, type DeliveryFormat } from "./codecs";
import { encodeWav } from "./wav";
import { limitTruePeak, measureTruePeak, type TruePeakResult } from "./truepeak";
import { measureLoudness, normalizeToLufs, normalizeToPeak, type LoudnessMeasurement } from "./loudness";
import { cleanMetadata, type ExportMetadata } from "./metadata";
import { formatFilename, sanitizeFilename, uniqueFilename, type NormalizeMode } from "./presets";
import { quantizePcm, type DitherMode } from "./dither";

/**
 * Delivery orchestration: normalise → true-peak limit → encode → name → report.
 *
 * Every result carries the measurements the export dialog shows (true peak,
 * integrated loudness, gain reduction, dither mode, encoder notes) so a
 * delivery can be verified before it leaves the app.
 */

export interface ExportAudioOptions {
  format: DeliveryFormat;
  bitrate?: number;
  metadata?: ExportMetadata;
  normalize?: NormalizeMode;
  targetLufs?: number;
  /** True-peak ceiling in dBTP (default -1). */
  truePeakDb?: number;
  dither?: DitherMode;
  ditherSeed?: number;
  /** Loop points for sampler delivery (WAV smpl chunk). */
  loop?: { start: number; end: number };
  filename?: string;
  filenameTemplate?: string;
  naming?: {
    project?: string;
    bpm?: number;
    key?: string;
    name?: string;
    index?: number;
  };
}

export interface ExportReport {
  format: DeliveryFormat;
  encoder: "native" | "webcodecs" | "mediarecorder";
  sampleRate: number;
  channels: number;
  durationSec: number;
  /** True peak before limiting. */
  sourceTruePeakDb: number;
  /** True peak after limiting/normalisation. */
  truePeakDb: number;
  samplePeakDb: number;
  integratedLufs: number;
  normalization: NormalizeMode;
  appliedGainDb: number;
  limiterGainReductionDb: number;
  dither: DitherMode;
  clipped: boolean;
  bytes: number;
  /** Compression ratio vs 16-bit PCM (FLAC/compressed only). */
  sizeRatio?: number;
  encodeMs: number;
  realtime: boolean;
  notes: string[];
}

export interface ExportAudioResult {
  bytes: Uint8Array;
  blob: Blob;
  filename: string;
  mimeType: string;
  report: ExportReport;
}

function extensionFor(format: DeliveryFormat, fallback = ".wav"): string {
  if (format.startsWith("wav")) return ".wav";
  if (format === "flac16" || format === "flac24") return ".flac";
  if (format === "ogg") return ".ogg";
  if (format === "aac") return ".aac";
  if (format === "mp3") return ".mp3";
  return fallback;
}

function mimeFor(format: DeliveryFormat): string {
  if (format.startsWith("wav")) return "audio/wav";
  if (format.startsWith("flac")) return "audio/flac";
  if (format === "ogg") return "audio/ogg";
  if (format === "aac") return "audio/aac";
  return "audio/mpeg";
}

function trimMetadata(metadata: ExportMetadata | undefined): ExportMetadata {
  return cleanMetadata(metadata ?? {});
}

/** Encodes already-rendered channels into the requested delivery format. */
export async function exportAudio(
  channels: Float32Array[],
  sampleRate: number,
  options: ExportAudioOptions
): Promise<ExportAudioResult> {
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (channels.length === 0 || channels[0].length === 0) {
    throw new Error("There is nothing to export — the render is empty.");
  }
  const notes: string[] = [];
  let working: Float32Array[] = channels.map((channel) => Float32Array.from(channel));
  const sourceTruePeak = measureTruePeak(working);
  const normalization = options.normalize ?? "off";
  let appliedGainDb = 0;

  if (normalization === "peak") {
    const result = normalizeToPeak(working, -1);
    working = result.channels;
    appliedGainDb = result.appliedGainDb;
    notes.push(`Peak-normalised by ${formatDb(appliedGainDb)} to −1 dBFS.`);
  } else if (normalization === "lufs") {
    const target = Math.max(-30, Math.min(-5, options.targetLufs ?? -14));
    const result = normalizeToLufs(working, sampleRate, target);
    working = result.channels;
    appliedGainDb = result.appliedGainDb;
    notes.push(
      `Normalised by ${formatDb(appliedGainDb)} to ${target.toFixed(1)} LUFS (measured ${result.measured.integratedLufs.toFixed(1)} LUFS before).`
    );
  }

  const ceiling = options.truePeakDb ?? -1;
  const limited = limitTruePeak(working, sampleRate, ceiling);
  working = limited.channels;
  if (limited.maxGainReductionDb > 0.01) {
    notes.push(`True-peak limiter applied ${limited.maxGainReductionDb.toFixed(2)} dB of gain reduction.`);
  }

  const afterPeak = limited.after;
  const loudness = measureLoudness(working, sampleRate);
  const metadata = trimMetadata(options.metadata);

  let bytes: Uint8Array;
  let encoder: ExportReport["encoder"] = "native";
  let realtime = false;
  let dither: DitherMode = options.dither ?? "tpdf";
  let sizeRatio: number | undefined;
  let mimeType = mimeFor(options.format);
  let extension = extensionFor(options.format);

  if (options.format === "wav16" || options.format === "wav24" || options.format === "wav32f") {
    const bitDepth = options.format === "wav16" ? 16 : options.format === "wav24" ? 24 : 32;
    const result = encodeWav(working, sampleRate, {
      bitDepth,
      float: options.format === "wav32f",
      dither: { mode: dither, seed: options.ditherSeed },
      metadata,
      loop: options.loop,
    });
    bytes = result.bytes;
    dither = options.format === "wav32f" ? "none" : (result.ditherMode as DitherMode);
    if (result.clipped) notes.push("Warning: samples reached full scale during quantisation.");
    splineNote(notes, options.format, dither);
  } else if (options.format === "flac16" || options.format === "flac24") {
    const bitDepth = options.format === "flac16" ? 16 : 24;
    // Dither at the target depth: FLAC is lossless, so shaping applies here.
    let source = working;
    if (dither !== "none") {
      source = working.map((channel) => Float32Array.from(channel));
      // Apply dither via the WAV quantiser round trip so the exact same noise
      // generator shapes the FLAC source.
      const scale = Math.pow(2, bitDepth - 1);
      const quantized = quantizePcm(source, bitDepth, { mode: dither, seed: options.ditherSeed });
      source = quantized.pcm.map((pcm) => {
        const out = new Float32Array(pcm.length);
        for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / scale;
        return out;
      });
    }
    const result = encodeFlac(source, sampleRate, { bitDepth, metadata });
    bytes = result.bytes;
    sizeRatio = result.compressedBytes / Math.max(1, result.pcmBytes);
    splineNote(notes, options.format, dither);
  } else if (options.format === "ogg" || options.format === "aac") {
    const compressed = await encodeCompressed(working, sampleRate, options.format, {
      bitrate: options.bitrate,
      metadata: { title: metadata.title, artist: metadata.artist },
    });
    bytes = compressed.bytes;
    encoder = compressed.encoder;
    realtime = compressed.realtime;
    extension = compressed.extension;
    mimeType = compressed.mimeType;
    notes.push(...compressed.notes);
  } else if (options.format === "mp3") {
    throw new Error(
      "MP3 export is not available in this build. Use WAV or FLAC (lossless), or Ogg Opus/AAC where the browser provides an encoder."
    );
  } else {
    throw new Error(`Unsupported export format: ${options.format}`);
  }

  if (afterPeak.truePeakDb > ceiling + 0.05) {
    notes.push(
      `Warning: true peak is ${afterPeak.truePeakDb.toFixed(2)} dBTP, above the ${ceiling.toFixed(1)} dBTP ceiling.`
    );
  }

  const finishedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  const filename =
    options.filename?.trim() ||
    (options.filenameTemplate
      ? formatFilename(options.filenameTemplate, {
          project: options.naming?.project ?? "CrateLab",
          bpm: options.naming?.bpm,
          key: options.naming?.key,
          date: new Date().toISOString().slice(0, 10),
          name: options.naming?.name,
          index: options.naming?.index,
          format: options.format,
        })
      : sanitizeFilename(`${options.naming?.project ?? "CrateLab"}_${options.naming?.bpm ?? 120}bpm`));
  const finalName = filename.toLowerCase().endsWith(extension)
    ? filename
    : `${filename}${extension}`;

  const report: ExportReport = {
    format: options.format,
    encoder,
    sampleRate,
    channels: working.length,
    durationSec: working[0].length / sampleRate,
    sourceTruePeakDb: sourceTruePeak.truePeakDb,
    truePeakDb: afterPeak.truePeakDb,
    samplePeakDb: afterPeak.samplePeakDb,
    integratedLufs: loudness.integratedLufs,
    normalization,
    appliedGainDb,
    limiterGainReductionDb: limited.maxGainReductionDb,
    dither,
    clipped: working.some((channel) => channel.some((value) => Math.abs(value) >= 0.999999)),
    bytes: bytes.length,
    sizeRatio,
    encodeMs: Math.round(finishedAt - startedAt),
    realtime,
    notes,
  };

  return {
    bytes,
    blob: new Blob([bytes as unknown as BlobPart], { type: mimeType }),
    filename: finalName,
    mimeType,
    report,
  };
}

function splineNote(notes: string[], format: DeliveryFormat, dither: DitherMode): void {
  if (format.startsWith("flac")) {
    notes.push(
      dither === "none"
        ? "FLAC is lossless; no dither applied."
        : `FLAC is lossless; ${dither === "shaped" ? "noise-shaped" : "TPDF"} dither applied at the target bit depth.`
    );
  } else if (format === "wav32f") {
    notes.push("32-bit float keeps the full render resolution; no dither is needed.");
  }
}

function formatDb(value: number): string {
  if (!Number.isFinite(value)) return "0.0 dB";
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)} dB`;
}

export interface BatchExportItem {
  name: string;
  channels: Float32Array[];
  sampleRate: number;
  metadata?: ExportMetadata;
}

export interface BatchExportResult {
  results: ExportAudioResult[];
  errors: Array<{ name: string; error: string }>;
  totalBytes: number;
}

/** Exports several renders with sequential names from one template. */
export async function exportBatch(
  items: BatchExportItem[],
  options: ExportAudioOptions & { naming: NonNullable<ExportAudioOptions["naming"]> }
): Promise<BatchExportResult> {
  const extension = extensionFor(options.format);
  const template = options.filenameTemplate ?? "{project}_{bpm}bpm_{index}_{name}";
  const width = String(Math.max(1, items.length)).length;
  const usedNames = new Set<string>();
  const results: ExportAudioResult[] = [];
  const errors: Array<{ name: string; error: string }> = [];
  let totalBytes = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    try {
      const base = formatFilename(template, {
        project: options.naming.project ?? "CrateLab",
        bpm: options.naming.bpm,
        key: options.naming.key,
        date: new Date().toISOString().slice(0, 10),
        index: String(i + 1).padStart(width, "0"),
        total: items.length,
        name: item.name,
      });
      const name = uniqueFilename(
        base.toLowerCase().endsWith(extension) ? base : `${base}${extension}`,
        usedNames
      );
      const result = await exportAudio(item.channels, item.sampleRate, {
        ...options,
        filename: name,
        metadata: { ...options.metadata, ...item.metadata, title: item.metadata?.title ?? item.name },
      });
      results.push(result);
      totalBytes += result.bytes.length;
    } catch (err) {
      errors.push({ name: item.name, error: String((err as Error)?.message || err) });
    }
  }
  return { results, errors, totalBytes };
}
