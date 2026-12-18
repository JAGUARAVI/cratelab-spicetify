import type { DitherMode } from "./dither";
import type { DeliveryFormat } from "./codecs";

/**
 * Export presets, batch naming and filename templates.
 *
 * Presets are complete delivery recipes (format, normalisation, true-peak
 * ceiling, dither) rather than cosmetic labels. Naming templates use
 * `{token}` placeholders and are sanitised for every major OS.
 */

export type NormalizeMode = "off" | "peak" | "lufs";

export interface ExportPreset {
  id: string;
  name: string;
  description: string;
  format: DeliveryFormat;
  /** Bitrate for compressed formats (bits per second). */
  bitrate?: number;
  normalize: NormalizeMode;
  /** Target integrated loudness for `normalize: "lufs"`. */
  targetLufs?: number;
  /** True-peak ceiling enforced by the limiter (dBTP). */
  truePeakDb: number;
  dither: DitherMode;
  /** Recommended sample rate (informational; exports use the render rate). */
  sampleRate?: number;
  /** Suggested filename template. */
  filenameTemplate: string;
}

export const EXPORT_PRESETS: ExportPreset[] = [
  {
    id: "master-24",
    name: "Master — WAV 24-bit",
    description:
      "Archival/DAW hand-off: no loudness change, −1 dBTP ceiling, TPDF dither unused at 24-bit but available.",
    format: "wav24",
    normalize: "off",
    truePeakDb: -1,
    dither: "tpdf",
    filenameTemplate: "{project}_{bpm}bpm_master_24bit",
  },
  {
    id: "master-16",
    name: "CD — WAV 16-bit",
    description: "Red-book delivery with TPDF dither and a −1 dBTP ceiling.",
    format: "wav16",
    normalize: "peak",
    truePeakDb: -1,
    dither: "tpdf",
    filenameTemplate: "{project}_{bpm}bpm_master_16bit",
  },
  {
    id: "streaming",
    name: "Streaming — FLAC 16",
    description: "Lossless streaming upload: −14 LUFS target, −1 dBTP, shaped dither.",
    format: "flac16",
    normalize: "lufs",
    targetLufs: -14,
    truePeakDb: -1,
    dither: "shaped",
    filenameTemplate: "{project}_{bpm}bpm_streaming",
  },
  {
    id: "club",
    name: "Club — WAV 24",
    description: "Loud, punchy master: −8 LUFS target, −0.8 dBTP ceiling.",
    format: "wav24",
    normalize: "lufs",
    targetLufs: -8,
    truePeakDb: -0.8,
    dither: "tpdf",
    filenameTemplate: "{project}_{bpm}bpm_club",
  },
  {
    id: "sample-pack",
    name: "Sample pack — FLAC 24",
    description: "Untouched sample delivery at 24-bit with metadata and no limiting.",
    format: "flac24",
    normalize: "off",
    truePeakDb: -0.1,
    dither: "none",
    filenameTemplate: "{index}_{name}_{bpm}bpm_{key}",
  },
  {
    id: "ogg-preview",
    name: "Preview — Ogg Opus",
    description: "Compact preview at 192 kbps (requires browser Opus encoding).",
    format: "ogg",
    bitrate: 192000,
    normalize: "lufs",
    targetLufs: -14,
    truePeakDb: -1,
    dither: "tpdf",
    filenameTemplate: "{project}_{bpm}bpm_preview",
  },
  {
    id: "aac-preview",
    name: "Preview — AAC 256k",
    description: "AAC-LC preview where the browser provides an encoder.",
    format: "aac",
    bitrate: 256000,
    normalize: "lufs",
    targetLufs: -14,
    truePeakDb: -1,
    dither: "tpdf",
    filenameTemplate: "{project}_{bpm}bpm_preview",
  },
];

export function findExportPreset(id: string): ExportPreset | undefined {
  return EXPORT_PRESETS.find((preset) => preset.id === id);
}

export interface NamingContext {
  project?: string;
  bpm?: number | string;
  key?: string;
  date?: string;
  index?: number | string;
  total?: number | string;
  name?: string;
  track?: string;
  format?: string;
  bitDepth?: number | string;
  version?: string;
  /** Extra arbitrary tokens. */
  [token: string]: string | number | undefined;
}

/** Replaces every {token}; unknown tokens become empty, never literal braces. */
export function formatFilename(template: string, context: NamingContext): string {
  const rendered = template.replace(/\{([a-zA-Z0-9_]+)(?::(\d+))?\}/g, (_match, token: string, pad?: string) => {
    const value = context[token];
    if (value === undefined || value === null) return "";
    const text = String(value);
    if (pad) {
      const width = Math.max(1, Math.min(8, Number(pad)));
      return /^\d+$/.test(text) ? text.padStart(width, "0") : text;
    }
    return text;
  });
  return sanitizeFilename(rendered);
}

/** Sanitises a filename for Windows/macOS/Linux and common DAWs. */
export function sanitizeFilename(input: string, fallback = "CrateLab_Export"): string {
  let name = input
    .replace(/[\u0000-\u001f]/g, "")
    .replace(/[<>:"/\\|?*]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/-+/g, "-")
    .replace(/^[.\s-]+|[.\s-]+$/g, "")
    .slice(0, 120)
    .trim();
  if (!name) name = fallback;
  // Windows reserved device names.
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) name = `${name}_`;
  return name;
}

/** Ensures unique filenames inside a batch export (case-insensitive). */
export function uniqueFilename(candidate: string, used: Set<string>): string {
  const lower = candidate.toLowerCase();
  if (!used.has(lower)) {
    used.add(lower);
    return candidate;
  }
  const dot = candidate.lastIndexOf(".");
  const base = dot > 0 ? candidate.slice(0, dot) : candidate;
  const extension = dot > 0 ? candidate.slice(dot) : "";
  let suffix = 2;
  while (used.has(`${base}_${suffix}${extension}`.toLowerCase())) suffix++;
  const name = `${base}_${suffix}${extension}`;
  used.add(name.toLowerCase());
  return name;
}

export interface BatchNamingOptions {
  template: string;
  context: NamingContext;
  extension: string;
  count: number;
}

/** Builds filenames for a batch, zero-padding `{index}` to the batch width. */
export function batchFilenames(options: BatchNamingOptions): string[] {
  const width = String(Math.max(1, options.count)).length;
  const used = new Set<string>();
  const names: string[] = [];
  for (let i = 0; i < options.count; i++) {
    const context: NamingContext = {
      ...options.context,
      index: String(i + 1).padStart(width, "0"),
      total: options.count,
    };
    const base = sanitizeFilename(formatFilename(options.template, context));
    const withExtension = base.toLowerCase().endsWith(options.extension.toLowerCase())
      ? base
      : `${base}${options.extension}`;
    names.push(uniqueFilename(withExtension, used));
  }
  return names;
}
