/**
 * Multi-sample clip model.
 *
 * A `SampleClip` is one piece of audio placed on the arrangement timeline. It
 * references an asset in the project registry (`assetId`) instead of the old
 * single global `AudioBuffer`, so every sampler track / clip can play a
 * different sample.
 *
 * All times on the arrangement are in **beats** (tempo-relative); all times
 * inside the source asset are in **seconds** (audio-domain, tempo-independent).
 * That split lets the same clip survive BPM changes without re-rendering.
 */

/** Asset id of the pre-multi-sample global buffer (migration compatibility). */
export const LEGACY_ASSET_ID = "legacy-main";

export interface SampleClip {
  /** Unique within the track (used as the voice key). */
  id: string;
  /** Owning track. Mirrors DawTrack.id so clips stay valid when copied. */
  trackId: string;
  /** Project asset this clip plays. */
  assetId: string;
  /** Timeline start, absolute beats from song start. */
  startBeat: number;
  /** Timeline end (exclusive), absolute beats. */
  endBeat: number;
  /** Start position inside the asset, seconds. */
  offsetSec: number;
  /** Clip gain, 0..2 (1 = unity). */
  gain: number;
  /** Linear fade-in length, seconds. */
  fadeInSec: number;
  /** Linear fade-out length, seconds. */
  fadeOutSec: number;
  /** Optional transpose in semitones (changes playback rate, like a sampler). */
  pitchSemitones?: number;
  /** Play the asset backwards. */
  reverse?: boolean;
  /** Loop the source material when the clip is longer than the sample. */
  loop?: boolean;
  /** Display name override (defaults to the asset name). */
  name?: string;
  /** Display colour override (defaults to the track colour). */
  color?: string;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function secondsPerBeat(bpm: number): number {
  return 60 / clamp(bpm || 120, 20, 400);
}

/** Clips need a positive timeline length; anything shorter is a click. */
export const MIN_CLIP_BEATS = 0.03125; // 1/128 note

export function clipDurationBeats(clip: Pick<SampleClip, "startBeat" | "endBeat">): number {
  return Math.max(0, clip.endBeat - clip.startBeat);
}

export function clipDurationSec(
  clip: Pick<SampleClip, "startBeat" | "endBeat">,
  bpm: number
): number {
  return clipDurationBeats(clip) * secondsPerBeat(bpm);
}

let clipCounter = 0;

export function makeClipId(trackId = "track"): string {
  clipCounter = (clipCounter + 1) % 1_000_000;
  return `clip-${trackId.replace(/[^a-z0-9]/gi, "").slice(-12)}-${Date.now().toString(36)}-${clipCounter.toString(36)}`;
}

/**
 * Creates a fully populated clip from loose input. Values are clamped to sane
 * ranges so malformed MCP/session data can never break scheduling.
 */
export function makeSampleClip(
  input: Partial<SampleClip> & Pick<SampleClip, "trackId" | "assetId">
): SampleClip {
  const startBeat = Math.max(0, Number(input.startBeat ?? 0) || 0);
  const rawEnd = Number(input.endBeat ?? startBeat + 1);
  const endBeat = Math.max(startBeat + MIN_CLIP_BEATS, Number.isFinite(rawEnd) ? rawEnd : startBeat + 1);
  const fadeInSec = clamp(Number(input.fadeInSec ?? 0) || 0, 0, 600);
  const fadeOutSec = clamp(Number(input.fadeOutSec ?? 0) || 0, 0, 600);
  return {
    id: input.id || makeClipId(input.trackId),
    trackId: input.trackId,
    assetId: input.assetId,
    startBeat,
    endBeat,
    offsetSec: Math.max(0, Number(input.offsetSec ?? 0) || 0),
    gain: clamp(Number(input.gain ?? 1), 0, 2),
    fadeInSec,
    fadeOutSec,
    pitchSemitones:
      input.pitchSemitones === undefined
        ? undefined
        : clamp(Number(input.pitchSemitones) || 0, -48, 48),
    reverse: Boolean(input.reverse),
    loop: Boolean(input.loop),
    name: typeof input.name === "string" ? input.name : undefined,
    color: typeof input.color === "string" ? input.color : undefined,
  };
}

/** Validates a clip coming from disk/MCP. Returns null when unusable. */
export function sanitizeSampleClip(raw: unknown, fallbackTrackId?: string): SampleClip | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const assetId = typeof r.assetId === "string" ? r.assetId : "";
  if (!assetId) return null;
  const trackId = typeof r.trackId === "string" ? r.trackId : fallbackTrackId || "";
  if (!trackId) return null;
  return makeSampleClip({
    id: typeof r.id === "string" ? r.id : undefined,
    trackId,
    assetId,
    startBeat: Number(r.startBeat ?? 0),
    endBeat: Number(r.endBeat ?? Number(r.startBeat ?? 0) + 1),
    offsetSec: Number(r.offsetSec ?? 0),
    gain: Number(r.gain ?? 1),
    fadeInSec: Number(r.fadeInSec ?? 0),
    fadeOutSec: Number(r.fadeOutSec ?? 0),
    pitchSemitones:
      r.pitchSemitones === undefined || r.pitchSemitones === null
        ? undefined
        : Number(r.pitchSemitones),
    reverse: Boolean(r.reverse),
    loop: Boolean(r.loop),
    name: typeof r.name === "string" ? r.name : undefined,
    color: typeof r.color === "string" ? r.color : undefined,
  });
}

/** The asset a clip should fall back to when its own asset is missing. */
export function fallbackAssetId(trackAssetId?: string | null): string {
  return trackAssetId && trackAssetId.length > 0 ? trackAssetId : LEGACY_ASSET_ID;
}

/**
 * Resolves which asset a clip/track should play, tolerating stale ids from a
 * project that moved between machines (falls back to the legacy main sample).
 */
export function resolveAssetRef(
  requested: string | undefined,
  trackAssetId: string | undefined,
  hasAsset: (assetId: string) => boolean
): string | null {
  if (requested && hasAsset(requested)) return requested;
  if (trackAssetId && hasAsset(trackAssetId)) return trackAssetId;
  if (hasAsset(LEGACY_ASSET_ID)) return LEGACY_ASSET_ID;
  return requested || trackAssetId || null;
}
