/**
 * Mapping import/export.
 *
 * JSON is the native lossless format (zones, pads, chord sets). SFZ text is
 * the portable multisample interchange: regions carry key/velocity ranges,
 * tuning, loop points, amplitude/filter envelopes, LFO and round-robin
 * sequence attributes. Import/export are real parsers — malformed input throws
 * a typed error instead of producing a silent empty mapping.
 */

import type { SamplerMapping, SamplerZone } from "../types";
import {
  createEmptyMapping,
  createSamplerZone,
  sanitizeSamplerMapping,
  DEFAULT_FILTER_SETTINGS,
} from "./mappingModel";

export class MappingIOError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "MappingIOError";
    this.code = code;
  }
}

export type MappingExportFormat = "json" | "sfz";

export interface MappingExportOptions {
  /** Sample rate used to convert second-based loop points to SFZ sample offsets. */
  sampleRate?: number;
  /** Prefix written before each sample filename. */
  samplePathPrefix?: string;
}

export function exportMappingJson(mapping: SamplerMapping): string {
  const clean = sanitizeSamplerMapping(mapping) ?? createEmptyMapping();
  return JSON.stringify(
    {
      format: "cratelab-sampler-mapping",
      version: clean.version,
      enabled: clean.enabled,
      defaultKey: clean.defaultKey,
      zones: clean.zones,
      pads: clean.pads,
      chordSets: clean.chordSets,
      activeChordSetId: clean.activeChordSetId,
    },
    null,
    2
  );
}

function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}

function quoteSfz(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}

function fmt(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

/** Serializes zones to SFZ regions plus pads/chord sets as comments. */
export function exportMappingSfz(
  mapping: SamplerMapping,
  options: MappingExportOptions = {}
): string {
  const clean = sanitizeSamplerMapping(mapping) ?? createEmptyMapping();
  const sr = Math.max(1000, Math.round(options.sampleRate ?? 48000));
  const prefix = options.samplePathPrefix || "";
  const rrCounts = new Map<string, number>();
  for (const zone of clean.zones) {
    if (zone.roundRobinGroup) {
      rrCounts.set(zone.roundRobinGroup, (rrCounts.get(zone.roundRobinGroup) || 0) + 1);
    }
  }
  const lines: string[] = [
    "// CrateLab sampler mapping (SFZ)",
    "// pads/chord sets are preserved in the JSON export; SFZ carries regions.",
  ];
  for (const zone of clean.zones) {
    const attrs: string[] = [];
    const sample = zone.assetId || (zone.sliceIndex !== undefined ? `slice-${zone.sliceIndex}.wav` : "");
    if (sample) attrs.push(`sample=${quoteSfz(prefix + sample)}`);
    attrs.push(`lokey=${zone.keyMin}`, `hikey=${zone.keyMax}`);
    attrs.push(`pitch_keycenter=${zone.rootKey}`);
    attrs.push(`lovel=${Math.round(zone.velMin * 127)}`, `hivel=${Math.round(zone.velMax * 127)}`);
    if (zone.tuningCents !== 0) attrs.push(`tune=${fmt(zone.tuningCents)}`);
    if (zone.tuningSemitones !== 0) attrs.push(`transpose=${fmt(zone.tuningSemitones)}`);
    if (Math.abs(zone.gain - 1) > 0.0001) {
      attrs.push(`volume=${fmt(20 * Math.log10(Math.max(0.0001, zone.gain)))}`);
    }
    if (zone.pan !== 0) attrs.push(`pan=${fmt(zone.pan * 100)}`);
    if (zone.sourceStartSec !== undefined && zone.sourceStartSec > 0) {
      attrs.push(`offset=${Math.round(zone.sourceStartSec * sr)}`);
    }
    if (zone.sourceEndSec !== undefined) {
      attrs.push(`end=${Math.round(zone.sourceEndSec * sr)}`);
    }
    if (zone.loop.enabled) {
      const loopStartSec = zone.loop.startSec ?? zone.sourceStartSec ?? 0;
      const loopEndSec = zone.loop.endSec ?? zone.sourceEndSec ?? 0;
      attrs.push(
        `loop_mode=${zone.triggerMode === "loop" ? "loop_continuous" : "loop_sustain"}`,
        `loop_start=${Math.round(loopStartSec * sr)}`,
        `loop_end=${Math.round(loopEndSec * sr)}`
      );
      if (zone.loop.crossfadeSec > 0) {
        // SFZ has no crossfade attribute; preserve it losslessly in the JSON
        // export and on re-import via the extension below.
        attrs.push(`loop_crossfade=${fmt(zone.loop.crossfadeSec)}`);
      }
    }
    if (zone.chokeGroup > 0) attrs.push(`off_by=${zone.chokeGroup}`);
    attrs.push(`ampeg_attack=${fmt(zone.amp.attackSec)}`, `ampeg_decay=${fmt(zone.amp.decaySec)}`);
    attrs.push(`ampeg_sustain=${fmt(zone.amp.sustain * 100)}`, `ampeg_release=${fmt(zone.amp.releaseSec)}`);
    if (zone.filter.enabled) {
      const type =
        zone.filter.type === "highpass"
          ? "hpf_2p"
          : zone.filter.type === "bandpass"
            ? "bpf_2p"
            : zone.filter.type === "notch"
              ? "notch_2p"
              : "lpf_2p";
      attrs.push(
        `fil_type=${type}`,
        `cutoff=${fmt(zone.filter.cutoffHz)}`,
        `fil_q=${fmt(zone.filter.resonance)}`
      );
      if (zone.filter.envAmount !== 0) {
        const peak = Math.max(1, zone.filter.cutoffHz + zone.filter.envAmount);
        attrs.push(`fil_env_depth=${fmt(1200 * Math.log2(peak / zone.filter.cutoffHz))}`);
      }
    }
    if (zone.lfo.enabled) {
      attrs.push(
        `lfo1_wave=${zone.lfo.wave}`,
        `lfo1_rate=${fmt(zone.lfo.rateHz)}`,
        `lfo1_depth=${fmt(zone.lfo.depth * 100)}`
      );
      const target =
        zone.lfo.target === "pitch"
          ? "pitch"
          : zone.lfo.target === "amp"
            ? "amplitude"
            : zone.lfo.target === "pan"
              ? "pan"
              : "cutoff";
      attrs.push(`lfo1_${target}=${fmt(zone.lfo.depth * 100)}`);
    }
    if (zone.roundRobinGroup) {
      const total = rrCounts.get(zone.roundRobinGroup) || 1;
      attrs.push(`seq_length=${total}`, `seq_position=${zone.roundRobinIndex + 1}`);
    }
    lines.push(`<region> ${attrs.join(" ")}`);
  }
  return lines.join("\n") + "\n";
}

/** Parses attributes from one SFZ line, honoring quoted values with spaces. */
export function parseSfzLine(line: string): { opcode: string | null; attrs: Record<string, string> } {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("//")) return { opcode: null, attrs: {} };
  const attrs: Record<string, string> = {};
  let opcode: string | null = null;
  let i = 0;
  while (i < trimmed.length) {
    while (i < trimmed.length && /\s/.test(trimmed[i])) i++;
    if (i >= trimmed.length) break;
    if (trimmed[i] === "<") {
      const end = trimmed.indexOf(">", i + 1);
      if (end < 0) break;
      opcode = trimmed.slice(i + 1, end).trim().toLowerCase();
      i = end + 1;
      continue;
    }
    const eq = trimmed.indexOf("=", i);
    if (eq < 0) break;
    const key = trimmed.slice(i, eq).trim().toLowerCase();
    let j = eq + 1;
    while (j < trimmed.length && /\s/.test(trimmed[j])) j++;
    let value = "";
    if (trimmed[j] === '"') {
      j++;
      while (j < trimmed.length && trimmed[j] !== '"') {
        if (trimmed[j] === "\\" && j + 1 < trimmed.length) j++;
        value += trimmed[j++];
      }
      j++;
    } else {
      const start = j;
      while (j < trimmed.length && !/\s/.test(trimmed[j])) j++;
      value = trimmed.slice(start, j);
    }
    if (key) attrs[key] = value;
    i = j;
  }
  return { opcode, attrs };
}

function numberAttr(attrs: Record<string, string>, key: string): number | undefined {
  if (!(key in attrs)) return undefined;
  const n = Number(attrs[key]);
  return Number.isFinite(n) ? n : undefined;
}

function textAttr(attrs: Record<string, string>, key: string): string | undefined {
  return attrs[key] !== undefined ? attrs[key] : undefined;
}

export interface SfzImportOptions {
  /** Convert an SFZ sample path to a project asset id. */
  resolveAssetId?: (sample: string) => string;
  /** Sample rate used for SFZ sample-offset loop points. */
  sampleRate?: number;
  /** Name for the imported mapping. */
  name?: string;
}

/**
 * Parses an SFZ file into zones. `<group>` attributes are inherited by later
 * regions; each `<region>` with a `sample` becomes one zone.
 */
export function importMappingSfz(text: string, options: SfzImportOptions = {}): SamplerMapping {
  if (typeof text !== "string" || text.trim().length === 0) {
    throw new MappingIOError("EMPTY_MAPPING", "SFZ import received an empty document.");
  }
  const sr = Math.max(1000, options.sampleRate ?? 48000);
  const zones: SamplerZone[] = [];
  let groupAttrs: Record<string, string> = {};
  let regionIndex = 0;
  let rrSeq = 0;
  let lastSeqLength = 0;

  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const { opcode, attrs } = parseSfzLine(line);
    if (opcode === "group" || opcode === "global") {
      groupAttrs = { ...groupAttrs, ...attrs };
      continue;
    }
    if (opcode !== "region") continue;
    const merged = { ...groupAttrs, ...attrs };
    const sample = textAttr(merged, "sample");
    if (!sample) continue;
    const cleanSample = sample.replace(/\\/g, "/");
    const assetId = options.resolveAssetId
      ? options.resolveAssetId(cleanSample)
      : cleanSample.split("/").pop()!.replace(/\.(wav|flac|mp3|ogg|aif|aiff)$/i, "");

    const key = numberAttr(merged, "key");
    const keyMin = Math.round(key ?? numberAttr(merged, "lokey") ?? 0);
    const keyMax = Math.round(key ?? numberAttr(merged, "hikey") ?? 127);
    const lovel = numberAttr(merged, "lovel") ?? 0;
    const hivel = numberAttr(merged, "hivel") ?? 127;
    const rootKey = Math.round(
      numberAttr(merged, "pitch_keycenter") ?? numberAttr(merged, "keycenter") ?? key ?? 60
    );
    const transpose = numberAttr(merged, "transpose") ?? 0;
    const tune = numberAttr(merged, "tune") ?? 0;
    const volumeDb = numberAttr(merged, "volume") ?? 0;
    const pan = (numberAttr(merged, "pan") ?? 0) / 100;

    const offsetSamples = numberAttr(merged, "offset");
    const endSamples = numberAttr(merged, "end");
    const sourceStartSec = offsetSamples !== undefined ? Math.max(0, offsetSamples / sr) : undefined;
    const sourceEndSec = endSamples !== undefined ? Math.max(0, endSamples / sr) : undefined;

    const loopMode = (textAttr(merged, "loop_mode") || "").toLowerCase();
    const loopStartSamples = numberAttr(merged, "loop_start");
    const loopEndSamples = numberAttr(merged, "loop_end");
    const loopEnabled = loopMode.includes("loop");
    const crossfadeSec = numberAttr(merged, "loop_crossfade") ?? 0;
    const loopStartSec =
      loopStartSamples !== undefined ? Math.max(0, loopStartSamples / sr) : undefined;
    const loopEndSec = loopEndSamples !== undefined ? Math.max(0, loopEndSamples / sr) : undefined;

    const filterTypeRaw = (textAttr(merged, "fil_type") || "").toLowerCase();
    const cutoff = numberAttr(merged, "cutoff");
    const filQ = numberAttr(merged, "fil_q") ?? numberAttr(merged, "fil_Q") ?? numberAttr(merged, "fil_resonance");
    const filterEnabled = cutoff !== undefined || filterTypeRaw.length > 0;
    const filterType: BiquadFilterType = filterTypeRaw.startsWith("hp")
      ? "highpass"
      : filterTypeRaw.startsWith("bp")
        ? "bandpass"
        : filterTypeRaw.startsWith("notch")
          ? "notch"
          : "lowpass";
    const envDepthCents = numberAttr(merged, "fil_env_depth") ?? 0;
    const baseCutoff = cutoff ?? 16000;

    const lfoRate = numberAttr(merged, "lfo1_rate") ?? numberAttr(merged, "lfo_rate");
    const lfoDepth = numberAttr(merged, "lfo1_depth") ?? numberAttr(merged, "lfo_depth");
    const lfoWave = (textAttr(merged, "lfo1_wave") || "sine").toLowerCase();
    const lfoTarget: SamplerZone["lfo"]["target"] =
      merged["lfo1_pitch"] !== undefined || merged["lfo_pitch"] !== undefined
        ? "pitch"
        : merged["lfo1_amplitude"] !== undefined || merged["lfo_amplitude"] !== undefined
          ? "amp"
          : merged["lfo1_pan"] !== undefined || merged["lfo_pan"] !== undefined
            ? "pan"
            : "filterCutoff";

    const seqLength = numberAttr(merged, "seq_length");
    const seqPosition = numberAttr(merged, "seq_position");
    let roundRobinGroup: string | undefined;
    let roundRobinIndex = 0;
    if (seqLength !== undefined && seqLength >= 1) {
      if (seqLength !== lastSeqLength) {
        rrSeq++;
        lastSeqLength = seqLength;
      }
      roundRobinGroup = `sfz-seq-${rrSeq}`;
      roundRobinIndex = Math.max(0, Math.round((seqPosition ?? 1) - 1));
    }

    const chokeRaw = numberAttr(merged, "off_by") ?? numberAttr(merged, "group") ?? 0;

    const zone = createSamplerZone({
      id: `sfz-${regionIndex}-${assetId}`,
      name: assetId,
      assetId,
      sourceStartSec,
      sourceEndSec,
      keyMin: Math.min(keyMin, keyMax),
      keyMax: Math.max(keyMin, keyMax),
      velMin: Math.max(0, Math.min(1, lovel / 127)),
      velMax: Math.max(0, Math.min(1, hivel / 127)),
      rootKey,
      tuningSemitones: transpose,
      tuningCents: tune,
      gain: dbToGain(volumeDb),
      pan,
      chokeGroup: Math.max(0, Math.min(16, Math.round(chokeRaw))),
      triggerMode: loopEnabled ? (loopMode.includes("continuous") ? "loop" : "gate") : "oneshot",
      loop: {
        enabled: loopEnabled,
        startSec: loopStartSec,
        endSec: loopEndSec,
        crossfadeSec,
        crossfadeCurve: "equal-power",
      },
      filter: {
        ...DEFAULT_FILTER_SETTINGS,
        enabled: filterEnabled,
        type: filterType,
        cutoffHz: baseCutoff,
        resonance: filQ ?? 0.7,
        envAmount:
          envDepthCents !== 0
            ? baseCutoff * (Math.pow(2, envDepthCents / 1200) - 1)
            : 0,
      },
      lfo: {
        enabled: lfoRate !== undefined && (lfoDepth ?? 0) > 0,
        wave:
          lfoWave === "triangle" || lfoWave === "sawtooth" || lfoWave === "square"
            ? lfoWave
            : "sine",
        rateHz: lfoRate ?? 4,
        depth: Math.max(0, Math.min(1, (lfoDepth ?? 0) / 100)),
        target: lfoTarget,
        retrigger: true,
      },
      amp: {
        attackSec: numberAttr(merged, "ampeg_attack") ?? 0.002,
        decaySec: numberAttr(merged, "ampeg_decay") ?? 0.08,
        sustain: Math.max(0, Math.min(1, (numberAttr(merged, "ampeg_sustain") ?? 100) / 100)),
        releaseSec: numberAttr(merged, "ampeg_release") ?? 0.06,
      },
      roundRobinGroup,
      roundRobinIndex,
    });
    zones.push(zone);
    regionIndex++;
  }

  if (zones.length === 0) {
    throw new MappingIOError(
      "NO_REGIONS",
      "SFZ document contains no <region> elements with a sample."
    );
  }

  return createEmptyMapping({
    enabled: true,
    defaultKey: 60,
    zones,
    pads: [],
    chordSets: [],
    activeChordSetId: null,
  });
}

/** Detects JSON vs SFZ and imports accordingly. */
export function importMapping(text: string, options: SfzImportOptions = {}): SamplerMapping {
  const trimmed = String(text || "").trim();
  if (!trimmed) throw new MappingIOError("EMPTY_MAPPING", "Mapping text is empty.");
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      throw new MappingIOError(
        "INVALID_JSON",
        `Mapping JSON could not be parsed: ${(err as Error).message}`
      );
    }
    const candidate = Array.isArray(parsed) ? { zones: parsed } : parsed;
    const mapping = sanitizeSamplerMapping(candidate);
    if (!mapping) {
      throw new MappingIOError(
        "INVALID_MAPPING",
        "JSON mapping has no usable zones or pads."
      );
    }
    return mapping;
  }
  return importMappingSfz(trimmed, options);
}
