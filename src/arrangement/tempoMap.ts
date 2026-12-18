/**
 * Musical tempo map for variable-BPM arrangements.
 *
 * Points live on the song beat timeline. A point's `curve` describes the
 * transition from the previous point to that point:
 *   - "linear": BPM interpolates linearly in beat space (accelerando/ritardando)
 *   - "step":   BPM holds until the point, then jumps (beat switch)
 *
 * All conversion functions are pure so the live transport, offline renderer,
 * MIDI exporter and UI can share exactly the same timing math.
 */

export type TempoCurve = "linear" | "step";

export interface TempoPoint {
  beat: number;
  bpm: number;
  curve: TempoCurve;
}

export type TempoMap = TempoPoint[];

export const MIN_TEMPO_BPM = 40;
export const MAX_TEMPO_BPM = 240;

function clampBpm(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(MIN_TEMPO_BPM, Math.min(MAX_TEMPO_BPM, value));
}

function finiteBeat(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function roundBeat(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/** Normalizes points, guarantees a point at beat 0, sorts and dedupes. */
export function normalizeTempoMap(
  raw: TempoMap | null | undefined,
  fallbackBpm: number,
  totalBeats = Number.POSITIVE_INFINITY
): TempoMap {
  const base = clampBpm(fallbackBpm, 94);
  const source = Array.isArray(raw) ? raw : [];
  const points: TempoPoint[] = [];
  for (const point of source) {
    if (!point || typeof point !== "object") continue;
    const beat = Math.max(0, roundBeat(finiteBeat(Number(point.beat), 0)));
    if (Number.isFinite(totalBeats) && beat > totalBeats + 1e-6) continue;
    const bpm = clampBpm(Number(point.bpm), base);
    const curve: TempoCurve = point.curve === "step" ? "step" : "linear";
    points.push({ beat, bpm, curve });
  }
  points.sort((a, b) => a.beat - b.beat || a.bpm - b.bpm);
  const byBeat = new Map<number, TempoPoint>();
  for (const point of points) byBeat.set(point.beat, point);
  const normalized = Array.from(byBeat.values()).sort((a, b) => a.beat - b.beat);
  if (normalized.length === 0 || normalized[0].beat > 1e-6) {
    normalized.unshift({ beat: 0, bpm: base, curve: "step" });
  } else {
    normalized[0] = { ...normalized[0], beat: 0 };
  }
  return normalized;
}

export function isConstantTempoMap(map: TempoMap | null | undefined, bpm: number): boolean {
  if (!Array.isArray(map) || map.length === 0) return true;
  const base = clampBpm(bpm, 94);
  return map.every((point) => Math.abs(point.bpm - base) < 1e-9 && point.beat === 0);
}

/** Tempo at a beat. Outside the last point the last BPM continues. */
export function tempoAtBeat(map: TempoMap | null | undefined, beat: number, fallbackBpm = 94): number {
  const pointList = normalizeTempoMap(map, fallbackBpm);
  const b = finiteBeat(beat, 0);
  if (pointList.length === 1) return pointList[0].bpm;
  let previous = pointList[0];
  for (let i = 1; i < pointList.length; i++) {
    const point = pointList[i];
    if (b < point.beat - 1e-9) {
      if (point.curve === "step") return previous.bpm;
      const span = Math.max(1e-9, point.beat - previous.beat);
      const t = Math.max(0, Math.min(1, (b - previous.beat) / span));
      return previous.bpm + (point.bpm - previous.bpm) * t;
    }
    previous = point;
  }
  return previous.bpm;
}

export interface TempoSegment {
  startBeat: number;
  endBeat: number;
  startBpm: number;
  endBpm: number;
  curve: TempoCurve;
  startSeconds: number;
  endSeconds: number;
}

/** Builds cumulative segments over [0, totalBeats]. */
export function buildTempoSegments(
  map: TempoMap | null | undefined,
  totalBeats: number,
  fallbackBpm = 94
): TempoSegment[] {
  const total = Math.max(0, finiteBeat(totalBeats, 0));
  const points = normalizeTempoMap(map, fallbackBpm, total);
  if (total <= 0) return [];
  const segments: TempoSegment[] = [];
  let seconds = 0;
  const pushSegment = (startBeat: number, endBeat: number, startBpm: number, endBpm: number, curve: TempoCurve) => {
    if (endBeat <= startBeat + 1e-9) return;
    const spanBeats = endBeat - startBeat;
    let spanSeconds: number;
    if (curve === "linear" && Math.abs(endBpm - startBpm) > 1e-9) {
      const slope = (endBpm - startBpm) / spanBeats;
      spanSeconds = (60 / slope) * Math.log(endBpm / startBpm);
    } else {
      spanSeconds = (spanBeats * 60) / Math.max(MIN_TEMPO_BPM, startBpm);
    }
    if (!Number.isFinite(spanSeconds) || spanSeconds < 0) spanSeconds = (spanBeats * 60) / startBpm;
    segments.push({
      startBeat,
      endBeat,
      startBpm,
      endBpm,
      curve,
      startSeconds: seconds,
      endSeconds: seconds + spanSeconds,
    });
    seconds += spanSeconds;
  };

  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1];
    const point = points[i];
    const end = Math.min(total, point.beat);
    if (end > previous.beat + 1e-9) {
      pushSegment(previous.beat, end, previous.bpm, point.bpm, point.curve);
    }
    if (point.beat >= total - 1e-9) break;
  }
  const last = points[points.length - 1];
  if (last.beat < total - 1e-9) {
    pushSegment(last.beat, total, last.bpm, last.bpm, "step");
  }
  return segments;
}

/** Seconds from song beat 0 to `beat` under the tempo map. */
export function secondsAtBeat(
  map: TempoMap | null | undefined,
  beat: number,
  totalBeats: number,
  fallbackBpm = 94
): number {
  const b = Math.max(0, finiteBeat(beat, 0));
  if (b <= 0) return 0;
  const segments = buildTempoSegments(map, Math.max(b, totalBeats), fallbackBpm);
  if (segments.length === 0) return (b * 60) / clampBpm(fallbackBpm, 94);
  for (const segment of segments) {
    if (b <= segment.endBeat + 1e-9) {
      const span = segment.endBeat - segment.startBeat;
      const local = Math.max(0, b - segment.startBeat);
      if (segment.curve === "step" || Math.abs(segment.endBpm - segment.startBpm) < 1e-9) {
        return segment.startSeconds + (local * 60) / segment.startBpm;
      }
      const slope = (segment.endBpm - segment.startBpm) / Math.max(1e-9, span);
      const bpmAt = segment.startBpm + slope * local;
      return segment.startSeconds + (60 / slope) * Math.log(bpmAt / segment.startBpm);
    }
  }
  const last = segments[segments.length - 1];
  return last.endSeconds + ((b - last.endBeat) * 60) / last.endBpm;
}

/** Inverse of secondsAtBeat. */
export function beatAtSeconds(
  map: TempoMap | null | undefined,
  seconds: number,
  totalBeats: number,
  fallbackBpm = 94
): number {
  const s = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  if (s <= 0) return 0;
  const segments = buildTempoSegments(map, totalBeats, fallbackBpm);
  if (segments.length === 0) return (s * clampBpm(fallbackBpm, 94)) / 60;
  for (const segment of segments) {
    if (s <= segment.endSeconds + 1e-9) {
      const localSec = Math.max(0, s - segment.startSeconds);
      if (segment.curve === "step" || Math.abs(segment.endBpm - segment.startBpm) < 1e-9) {
        return segment.startBeat + (localSec * segment.startBpm) / 60;
      }
      const slope = (segment.endBpm - segment.startBpm) / Math.max(1e-9, segment.endBeat - segment.startBeat);
      const bpmAt = segment.startBpm * Math.exp((localSec * slope) / 60);
      return segment.startBeat + (bpmAt - segment.startBpm) / slope;
    }
  }
  const last = segments[segments.length - 1];
  return last.endBeat + ((s - last.endSeconds) * last.endBpm) / 60;
}

/** Seconds per beat at a point (useful for swing/event duration scaling). */
export function secondsPerBeatAtBeat(
  map: TempoMap | null | undefined,
  beat: number,
  fallbackBpm = 94
): number {
  return 60 / tempoAtBeat(map, beat, fallbackBpm);
}

export function tempoMapDurationSeconds(
  map: TempoMap | null | undefined,
  totalBeats: number,
  fallbackBpm = 94
): number {
  const segments = buildTempoSegments(map, totalBeats, fallbackBpm);
  return segments.length === 0 ? (Math.max(0, totalBeats) * 60) / clampBpm(fallbackBpm, 94) : segments[segments.length - 1].endSeconds;
}

export function tempoAtSeconds(
  map: TempoMap | null | undefined,
  seconds: number,
  totalBeats: number,
  fallbackBpm = 94
): number {
  return tempoAtBeat(map, beatAtSeconds(map, seconds, totalBeats, fallbackBpm), fallbackBpm);
}

/** Stable description for cache fingerprints and session diffs. */
export function tempoMapSignature(map: TempoMap | null | undefined, fallbackBpm = 94): string {
  return normalizeTempoMap(map, fallbackBpm)
    .map((point) => `${point.beat}:${point.bpm.toFixed(4)}:${point.curve}`)
    .join("|");
}

export function tempoMapRange(map: TempoMap | null | undefined, fallbackBpm = 94): { min: number; max: number } {
  const points = normalizeTempoMap(map, fallbackBpm);
  let min = points[0].bpm;
  let max = points[0].bpm;
  for (const point of points) {
    min = Math.min(min, point.bpm);
    max = Math.max(max, point.bpm);
  }
  return { min, max };
}
