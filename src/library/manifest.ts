import {
  ASSET_CATEGORIES,
  ASSET_LICENSES,
  ASSET_TYPES,
  AssetCategory,
  AssetLicense,
  AssetType,
  DRUM_LANE_IDS,
  SampleAsset,
  SamplePack,
} from "./types";
import type { DrumLaneId } from "../types";

const PACK_ID_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const ASSET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export interface PackValidationResult {
  pack?: SamplePack;
  errors: string[];
  warnings: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function categoryOf(type: AssetType): AssetCategory {
  for (const cat of ASSET_CATEGORIES) {
    if (cat.types.includes(type)) return cat.id;
  }
  return "other";
}

export function categoryLabel(category: AssetCategory | "all"): string {
  if (category === "all") return "All Samples";
  return ASSET_CATEGORIES.find((c) => c.id === category)?.label || "Other";
}

export function typeLabel(type: AssetType | "all"): string {
  if (type === "all") return "All Types";
  const map: Record<AssetType, string> = {
    kick: "Kick",
    snare: "Snare",
    hat: "Hat",
    perc: "Perc",
    "808": "808",
    bass: "Bass",
    keys: "Keys",
    pluck: "Pluck",
    pad: "Pad",
    brass: "Brass",
    vocal: "Vocal",
    fx: "FX",
    loop: "Loop",
    drumkit: "Drum Kit",
    other: "Other",
  };
  return map[type] || type;
}

export function licenseLabel(license: AssetLicense): string {
  switch (license) {
    case "CC-BY-3.0":
      return "CC BY 3.0";
    case "CC-BY-4.0":
      return "CC BY 4.0";
    case "mixed":
      return "Mixed licences";
    case "CC0-1.0":
      return "CC0 1.0";
    case "public-domain":
      return "Public Domain";
    case "original":
      return "Original";
    case "user-import":
      return "Local Import";
    default:
      return String(license);
  }
}

export function slugify(input: string, fallback = "asset"): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || fallback;
}

export function titleFromFilename(fileName: string): string {
  const base = fileName
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!base) return "Untitled Sample";
  return base.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

const AUDIO_EXT_RE = /\.(wav|wave|mp3|ogg|oga|flac|m4a|aiff?|opus|webm)$/i;

export function isSupportedAudioFile(name: string): boolean {
  return AUDIO_EXT_RE.test(name);
}

export function inferAssetTypeFromName(fileName: string): AssetType {
  const n = fileName.toLowerCase();
  if (/(drum[_\-\s]?kit|\bkit\b)/.test(n)) return "drumkit";
  if (/(open[_\-\s]?hat|openhat|ohat|\boh\b)/.test(n)) return "hat";
  if (/(closed[_\-\s]?hat|closedhat|\bchh?\b|hi[_\-\s]?hat|\bhat\b|\bhh\b)/.test(n)) return "hat";
  if (/(kick|\bbd\b|bass[\s_-]?drum)/.test(n)) return "kick";
  if (/(?:^|[^a-z])(808|sub808|sub)(?:[^a-z]|$)/.test(n)) return "808";
  if (/(snare|\bsd\b|\bsnr\b|clap|\bclp\b|\brim\b)/.test(n)) return "snare";
  if (/(perc|shaker|conga|bongo|tom|cowbell|clave|woodblock|tabla|cymbal|\bcrash\b|\bride\b)/.test(n)) {
    return "perc";
  }
  if (/(acid|reese|bass|sub\s?bass|upright|moog|wobble)/.test(n)) return "bass";
  if (/(pad|string|choir|drone|atmos)/.test(n)) return "pad";
  if (/(brass|trumpet|horn|trombone|sax|stab)/.test(n)) return "brass";
  if (/(vocal|vox|ooh|aah|ahh|ehh|mmh|hey|yeah|chop|acapella)/.test(n)) return "vocal";
  if (/(pluck|guitar|harp|koto|kalimba|marimba|pizz|banjo|ukulele)/.test(n)) return "pluck";
  if (/(rhodes|wurli|piano|keys|organ|bell|celesta|mallet|music\s?box|electric\s?piano)/.test(n)) {
    return "keys";
  }
  if (/(loop|break|beat)/.test(n)) return "loop";
  if (/(riser|drop|impact|whoosh|sweep|glitch|zap|noise|foley|crackle|vinyl|tape|fx|sfx)/.test(n)) {
    return "fx";
  }
  return "other";
}

/** Best-effort drum-lane assignment for imported one-shots. */
export function inferDrumLaneFromName(fileName: string, type: AssetType): DrumLaneId | undefined {
  const n = fileName.toLowerCase();
  if (type === "hat") {
    // Open-hat names include "open hat", "open-hat", "openhat", "oh", "ohat".
    const isOpen = /(open[_\-\s]*hat|openhat|hat[_\-\s]*open|\bohat\b|\boh\b|open[_\-\s]*hh)/.test(n);
    return isOpen ? "hatOpen" : "hatClosed";
  }
  if (type === "808") return "sub808";
  if (type === "kick" || type === "snare" || type === "perc") return type;
  return undefined;
}

export function inferBpmFromName(fileName: string): number | undefined {
  const m = fileName.match(/(?:^|[_\-\s])(\d{2,3})\s?bpm(?:$|[_\-\s.])/i) ||
    fileName.match(/(?:^|[_\-\s])(\d{2,3})[_\-\s](?:bpm|loop|beat)/i) ||
    // Common pack naming: "..._90.wav" / "...-124-" for tempo-tagged content.
    fileName.match(/(?:^|[_\-\s])(\d{2,3})(?:$|[_\-\s.])/);
  if (!m) return undefined;
  const bpm = Number(m[1]);
  return bpm >= 40 && bpm <= 300 ? bpm : undefined;
}

const KEY_QUALITY: Record<string, "Minor" | "Major"> = {
  m: "Minor",
  min: "Minor",
  minor: "Minor",
  maj: "Major",
  major: "Major",
  min7: "Minor",
  maj7: "Major",
};

export function inferKeyFromName(fileName: string): string | undefined {
  const tokens = fileName
    .replace(/\.[a-z0-9]+$/i, "")
    .split(/[_\-\s.]+/)
    .filter(Boolean);
  for (const token of tokens) {
    const m = token.match(/^([A-G][#b]?)(m|min|minor|maj|major|min7|maj7)?(\d)?$/i);
    if (!m) continue;
    const [, noteRaw, qualityRaw, octave] = m;
    const note = noteRaw.charAt(0).toUpperCase() + noteRaw.slice(1);
    const quality = qualityRaw ? KEY_QUALITY[qualityRaw.toLowerCase()] : undefined;
    // A bare single letter ("a", "e") is too ambiguous to treat as a key.
    if (!quality && !octave && note.length === 1) continue;
    if (octave) return `${note}${octave}`;
    return quality ? `${note} ${quality}` : note;
  }
  return undefined;
}

export function inferTagsFromName(fileName: string): string[] {
  const stop = new Set([
    "wav", "wave", "mp3", "ogg", "flac", "aiff", "aif", "m4a", "audio", "sample", "loop",
    "the", "and", "for", "with", "one", "shot", "oneshot", "bpm", "final", "new", "copy",
  ]);
  const tags = new Set<string>();
  for (const raw of fileName.replace(/\.[a-z0-9]+$/i, "").split(/[^a-z0-9]+/i)) {
    const t = raw.toLowerCase();
    if (t.length < 3 || stop.has(t) || /^\d+$/.test(t)) continue;
    tags.add(t);
    if (tags.size >= 6) break;
  }
  return Array.from(tags);
}

function normalizePeaks(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length < 8) return undefined;
  const peaks: number[] = [];
  for (const item of value.slice(0, 256)) {
    if (typeof item !== "number" || !Number.isFinite(item)) return undefined;
    peaks.push(Math.max(0, Math.min(1, item)));
  }
  return peaks;
}

/**
 * Validates and normalizes a pack manifest (built-in or user-supplied JSON).
 * Never throws: returns a list of errors instead so importers can surface them.
 */
export function validateSamplePack(input: unknown): PackValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isRecord(input)) {
    return { errors: ["Pack manifest must be a JSON object."], warnings };
  }

  const id = asString(input.id);
  const name = asString(input.name);
  const version = asString(input.version) || "1.0.0";

  if (!id) errors.push("Pack is missing a string `id`.");
  else if (!PACK_ID_RE.test(id)) {
    errors.push(`Pack id "${id}" must use letters, numbers, dots, dashes or underscores.`);
  }
  if (!name) errors.push("Pack is missing a string `name`.");

  const licenseRaw = asString(input.license) || "user-import";
  const license = licenseRaw as AssetLicense;
  if (!ASSET_LICENSES.includes(license)) {
    errors.push(
      `Unsupported pack license "${licenseRaw}". Use one of: ${ASSET_LICENSES.join(", ")}.`
    );
  }

  const schemaVersion = input.schemaVersion === undefined ? 1 : Number(input.schemaVersion);
  if (schemaVersion !== 1) {
    warnings.push(`Unknown manifest schemaVersion ${String(input.schemaVersion)}; treating it as 1.`);
  }

  const audio: Record<string, string> = {};
  if (input.audio !== undefined) {
    if (!isRecord(input.audio)) {
      errors.push("`audio` must be an object mapping file paths to data URLs.");
    } else {
      for (const [file, url] of Object.entries(input.audio)) {
        if (typeof url !== "string" || !url) {
          warnings.push(`Ignoring audio entry "${file}" (not a URL string).`);
          continue;
        }
        audio[file] = url;
      }
    }
  }

  const rawAssets = input.assets;
  if (!Array.isArray(rawAssets) || rawAssets.length === 0) {
    errors.push("Pack must include a non-empty `assets` array.");
  }

  const assets: SampleAsset[] = [];
  const seen = new Set<string>();

  if (Array.isArray(rawAssets)) {
    rawAssets.forEach((raw, index) => {
      const where = `assets[${index}]`;
      if (!isRecord(raw)) {
        errors.push(`${where} must be an object.`);
        return;
      }
      const assetId = asString(raw.id);
      const assetName = asString(raw.name);
      const file = asString(raw.file);
      const typeRaw = asString(raw.type) as AssetType | undefined;

      if (!assetId) errors.push(`${where} is missing a string \`id\`.`);
      else if (!ASSET_ID_RE.test(assetId)) {
        errors.push(`${where} id "${assetId}" contains unsupported characters.`);
      } else if (seen.has(assetId)) {
        errors.push(`Duplicate asset id "${assetId}".`);
      }
      if (assetId) seen.add(assetId);

      if (!assetName) errors.push(`${where} is missing a string \`name\`.`);
      if (!typeRaw || !ASSET_TYPES.includes(typeRaw)) {
        errors.push(
          `${where} has unsupported type "${String(raw.type)}". Use one of: ${ASSET_TYPES.join(", ")}.`
        );
      }
      if (!file && typeRaw !== "drumkit") {
        errors.push(`${where} is missing a string \`file\` (required for audio assets).`);
      }

      const assetLicenseRaw = asString(raw.license) || license;
      const assetLicense = assetLicenseRaw as AssetLicense;
      if (!ASSET_LICENSES.includes(assetLicense)) {
        warnings.push(`${where} has unknown license "${assetLicenseRaw}"; using "${license}".`);
      }

      const tags = Array.isArray(raw.tags)
        ? raw.tags.filter((t): t is string => typeof t === "string" && Boolean(t.trim())).map((t) => t.trim())
        : [];
      if (tags.length === 0) warnings.push(`${where} has no tags.`);

      const bpm = asFiniteNumber(raw.bpm);
      if (bpm !== undefined && (bpm < 20 || bpm > 300)) {
        warnings.push(`${where} bpm ${bpm} is outside 20-300 and will be ignored.`);
      }

      const drumLaneRaw = asString(raw.drumLane);
      const drumLane = drumLaneRaw && DRUM_LANE_IDS.includes(drumLaneRaw as any)
        ? (drumLaneRaw as SampleAsset["drumLane"])
        : undefined;
      if (drumLaneRaw && !drumLane) warnings.push(`${where} has unknown drumLane "${drumLaneRaw}".`);

      const kitLanes: SampleAsset["kitLanes"] = {};
      if (isRecord(raw.kitLanes)) {
        for (const lane of DRUM_LANE_IDS) {
          const ref = asString((raw.kitLanes as Record<string, unknown>)[lane]);
          if (ref) kitLanes[lane] = ref;
        }
      }

      const peaks = normalizePeaks(raw.waveformPeaks);
      if (raw.waveformPeaks !== undefined && !peaks) {
        warnings.push(`${where} waveformPeaks are invalid and were dropped (they will be recomputed).`);
      }

      if (!assetId || !assetName || !typeRaw) return;

      assets.push({
        id: assetId,
        packId: id || "unknown-pack",
        name: assetName,
        type: typeRaw,
        file: file || `virtual/${assetId}`,
        durationSec: asFiniteNumber(raw.durationSec),
        bpm: bpm !== undefined && bpm >= 20 && bpm <= 300 ? bpm : undefined,
        key: asString(raw.key),
        rootNote: asString(raw.rootNote),
        tags,
        license: ASSET_LICENSES.includes(assetLicense) ? assetLicense : license,
        author: asString(raw.author),
        source: asString(raw.source),
        sourceUrl: asString(raw.sourceUrl),
        description: asString(raw.description),
        waveformPeaks: peaks,
        drumLane,
        kitLanes: Object.keys(kitLanes || {}).length > 0 ? kitLanes : undefined,
        dataUrl: asString(raw.dataUrl) || (file ? audio[file] : undefined),
        channels: asFiniteNumber(raw.channels),
        sampleRate: asFiniteNumber(raw.sampleRate),
        sizeBytes: asFiniteNumber(raw.sizeBytes),
        createdAt: asFiniteNumber(raw.createdAt),
        userImported: raw.userImported === true,
      });
    });
  }

  // Referential integrity for kit lane mappings.
  const ids = new Set(assets.map((a) => a.id));
  for (const asset of assets) {
    if (!asset.kitLanes) continue;
    for (const lane of DRUM_LANE_IDS) {
      const ref = asset.kitLanes[lane];
      if (ref && !ids.has(ref)) {
        errors.push(
          `Kit "${asset.name}" lane "${lane}" references missing asset id "${ref}".`
        );
      }
    }
  }

  if (errors.length > 0) return { errors, warnings };

  const pack: SamplePack = {
    id: id!,
    name: name!,
    version,
    schemaVersion: 1,
    description: asString(input.description),
    author: asString(input.author),
    license,
    sourceUrl: asString(input.sourceUrl),
    tags: Array.isArray(input.tags)
      ? input.tags.filter((t): t is string => typeof t === "string" && Boolean(t.trim()))
      : undefined,
    builtin: input.builtin === true,
    createdAt: asFiniteNumber(input.createdAt) || Date.now(),
    audio: Object.keys(audio).length > 0 ? audio : undefined,
    assets,
  };
  return { pack, errors, warnings };
}

/** Throws a readable error when a manifest is invalid. */
export function parseSamplePack(input: unknown): SamplePack {
  const result = validateSamplePack(input);
  if (!result.pack) {
    const detail = result.errors.slice(0, 6).join(" ");
    const extra = result.errors.length > 6 ? ` (+${result.errors.length - 6} more)` : "";
    throw new Error(`Invalid sample pack manifest: ${detail}${extra}`);
  }
  return result.pack;
}

export function makeAssetId(packId: string, nameOrFile: string, salt = ""): string {
  return `${packId}.${slugify(nameOrFile)}${salt ? `.${salt}` : ""}`;
}

export function isBuiltinPackId(packId: string): boolean {
  return packId.startsWith("dawgify-core-") || packId.startsWith("core.");
}
