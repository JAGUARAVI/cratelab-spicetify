/**
 * Delivery metadata shared by every export format.
 *
 * Fields map directly onto WAV `LIST/INFO`, FLAC `VORBIS_COMMENT` and, where a
 * browser codec is used, its container tags. Empty fields are never written, so
 * no placeholder text ends up in a delivered file.
 */

export interface ExportMetadata {
  title?: string;
  artist?: string;
  album?: string;
  comment?: string;
  /** ISO date (YYYY-MM-DD) or year. */
  date?: string;
  genre?: string;
  trackNumber?: string;
  copyright?: string;
  /** Encoder/software identifier (always written). */
  software?: string;
}

export const CRATELAB_SOFTWARE = "CrateLab";

/** Removes empty values so formats never write blank tags. */
export function cleanMetadata(metadata: ExportMetadata): ExportMetadata {
  const out: ExportMetadata = {};
  for (const [key, value] of Object.entries(metadata) as Array<[keyof ExportMetadata, string | undefined]>) {
    if (typeof value === "string" && value.trim()) out[key] = value.trim();
  }
  if (!out.software) out.software = CRATELAB_SOFTWARE;
  return out;
}

export function hasAnyTag(metadata: ExportMetadata): boolean {
  const cleaned = cleanMetadata(metadata);
  return Object.keys(cleaned).length > 1 || Boolean(cleaned.title || cleaned.artist || cleaned.album);
}

export function defaultMetadata(title: string, extra: Partial<ExportMetadata> = {}): ExportMetadata {
  return cleanMetadata({
    title,
    artist: "CrateLab",
    date: new Date().toISOString().slice(0, 10),
    ...extra,
  });
}
