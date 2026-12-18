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

/**
 * Shape of a clip fade. `equalPower` is what crossfades use so two clips
 * summing through a crossfade keep a constant perceived level (sin/cos law)
 * instead of dipping ~3 dB in the middle like two linear fades.
 */
export type ClipFadeCurve = "linear" | "equalPower" | "sCurve";

/**
 * One drawn gain envelope point on a clip. `beat` is relative to the clip start
 * (musical, so it survives tempo changes) and `gain` is a multiplier 0..2.
 */
export interface ClipEnvelopePoint {
  id: string;
  beat: number;
  gain: number;
}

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
  /** Region gain, 0..2 (1 = unity). Multiplies into the clip gain. */
  regionGain?: number;
  /** Linear fade-in length, seconds. */
  fadeInSec: number;
  /** Linear fade-out length, seconds. */
  fadeOutSec: number;
  /** Optional fade shape (crossfades use equalPower). */
  fadeCurve?: ClipFadeCurve;
  /** Drawn clip gain envelope, positions relative to the clip start. */
  envelope?: ClipEnvelopePoint[];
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

const FADE_CURVES = new Set<ClipFadeCurve>(["linear", "equalPower", "sCurve"]);

export function isClipFadeCurve(value: unknown): value is ClipFadeCurve {
  return typeof value === "string" && FADE_CURVES.has(value as ClipFadeCurve);
}

/**
 * Normalizes an envelope from disk/MCP: finite beats inside the clip, finite
 * gains in 0..2 and stable ids. Points are sorted so playback and drawing agree.
 */
export function sanitizeClipEnvelope(
  raw: unknown,
  durationBeats: number
): ClipEnvelopePoint[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const maxBeat = Math.max(0, Number.isFinite(durationBeats) ? durationBeats : 0);
  const points: ClipEnvelopePoint[] = [];
  const used = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const value = raw[i] as Record<string, unknown> | null;
    if (!value || typeof value !== "object") continue;
    const rawBeat = Number(value.beat);
    const rawGain = Number(value.gain);
    if (!Number.isFinite(rawBeat) || !Number.isFinite(rawGain)) continue;
    let id = typeof value.id === "string" && value.id ? value.id : `env-${i}`;
    let suffix = 2;
    while (used.has(id)) id = `${id}-${suffix++}`;
    used.add(id);
    points.push({
      id,
      beat: Math.max(0, Math.min(maxBeat, rawBeat)),
      gain: clamp(rawGain, 0, 2),
    });
  }
  if (points.length === 0) return undefined;
  points.sort((a, b) => a.beat - b.beat || a.id.localeCompare(b.id));
  return points;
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
  const durationBeats = endBeat - startBeat;
  const envelope = sanitizeClipEnvelope(input.envelope, durationBeats);
  return {
    id: input.id || makeClipId(input.trackId),
    trackId: input.trackId,
    assetId: input.assetId,
    startBeat,
    endBeat,
    offsetSec: Math.max(0, Number(input.offsetSec ?? 0) || 0),
    gain: clamp(Number(input.gain ?? 1), 0, 2),
    regionGain:
      input.regionGain === undefined ? undefined : clamp(Number(input.regionGain) || 0, 0, 2),
    fadeInSec,
    fadeOutSec,
    ...(isClipFadeCurve(input.fadeCurve) ? { fadeCurve: input.fadeCurve } : {}),
    ...(envelope ? { envelope } : {}),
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
    regionGain:
      r.regionGain === undefined || r.regionGain === null ? undefined : Number(r.regionGain),
    fadeInSec: Number(r.fadeInSec ?? 0),
    fadeOutSec: Number(r.fadeOutSec ?? 0),
    fadeCurve: isClipFadeCurve(r.fadeCurve) ? r.fadeCurve : undefined,
    envelope: Array.isArray(r.envelope) ? (r.envelope as ClipEnvelopePoint[]) : undefined,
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
