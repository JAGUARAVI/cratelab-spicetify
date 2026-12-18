/**
 * Pattern library model and pure editing operations.
 *
 * A pattern is named musical content owned by one track. The arrangement plays
 * patterns through `PatternClip`s, which reference patterns by id and can loop,
 * trim, transpose and override automation. Keeping these operations pure means
 * the UI, MCP handlers, migration and tests all mutate patterns the same way.
 */

import {
  AutomationCurve,
  AutomationLane,
  AutomationParam,
  DawTrack,
  DrumLaneId,
  DrumStepGrid,
  FollowActionConfig,
  FollowActionKind,
  LauncherScene,
  LauncherSceneSlot,
  PatternClip,
  PatternContent,
  SequencerEvent,
  Slice,
  SynthStep,
  TrackPattern,
} from "../types";
import { clampParamValue } from "../automation/automation";

export const MIN_PATTERN_BEATS = 0.25;
export const MAX_PATTERN_BEATS = 512;
export const MAX_PATTERN_CLIPS = 4096;

const PATTERN_COLORS = [
  "#38bdf8",
  "#a78bfa",
  "#34d399",
  "#fb923c",
  "#f472b6",
  "#facc15",
  "#22d3ee",
  "#f87171",
];

let patternSeq = 0;
let clipSeq = 0;
let sceneSeq = 0;

function nextId(prefix: string, counter: () => number): string {
  const n = counter();
  return `${prefix}-${Date.now().toString(36)}-${n.toString(36)}`;
}

export function makePatternId(): string {
  return nextId("pat", () => {
    patternSeq = (patternSeq + 1) % 1_000_000_000;
    return patternSeq;
  });
}

export function makePatternClipId(): string {
  return nextId("pclip", () => {
    clipSeq = (clipSeq + 1) % 1_000_000_000;
    return clipSeq;
  });
}

export function makeSceneId(): string {
  return nextId("scene", () => {
    sceneSeq = (sceneSeq + 1) % 1_000_000_000;
    return sceneSeq;
  });
}

export function makeSceneSlot(patternId: string | null = null): LauncherSceneSlot {
  return { patternId };
}

export function clampPatternBeats(value: unknown, fallback = 4): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  // Pattern lengths live on the 16th grid; round to avoid drift from drag math.
  return Math.max(MIN_PATTERN_BEATS, Math.min(MAX_PATTERN_BEATS, Math.round(n * 4) / 4));
}

export function cloneAutomationLanes(lanes: AutomationLane[] | undefined): AutomationLane[] {
  return (Array.isArray(lanes) ? lanes : []).map((lane) => ({
    ...lane,
    points: (lane.points || []).map((point) => ({ ...point })),
  }));
}

export function clonePatternContent(content: PatternContent | undefined): PatternContent {
  const src = content || {};
  return {
    ...(src.events ? { events: src.events.map((ev) => ({ ...ev })) } : {}),
    ...(src.drumGrid ? { drumGrid: cloneDrumGrid(src.drumGrid) } : {}),
    ...(src.mutedDrums ? { mutedDrums: [...src.mutedDrums] } : {}),
    ...(src.synthSteps ? { synthSteps: src.synthSteps.map((note) => ({ ...note })) } : {}),
    ...(src.synthVoice ? { synthVoice: src.synthVoice } : {}),
    ...(src.synthPatch ? { synthPatch: { ...src.synthPatch } } : {}),
  };
}

function cloneDrumGrid(grid: DrumStepGrid): DrumStepGrid {
  const out = {} as DrumStepGrid;
  for (const lane of Object.keys(grid) as DrumLaneId[]) {
    out[lane] = [...(grid[lane] || [])];
  }
  return out;
}

function reIdEvent(ev: SequencerEvent): SequencerEvent {
  return { ...ev, id: `${ev.id || "ev"}-${Math.random().toString(36).slice(2, 7)}` };
}

/** Longest musical position occupied by each content type, in beats. */
export function contentLengthBeats(
  content: PatternContent | undefined,
  opts: { beatsPerBar?: number; stepsPerBar?: number } = {}
): number {
  const beatsPerBar = Math.max(1, opts.beatsPerBar ?? 4);
  const stepsPerBar = Math.max(1, opts.stepsPerBar ?? beatsPerBar * 4);
  const src = content || {};
  // An empty pattern is still one bar long, matching hardware pattern slots
  // and giving the clip editor something musical to place.
  let beats = beatsPerBar;

  for (const ev of src.events || []) {
    const end = Math.max(0, Number(ev.beatStart) || 0) +
      Math.max(0.25, Number(ev.durationBeats) || 0.5);
    if (end > beats) beats = end;
  }

  if (src.drumGrid) {
    let longest = 0;
    for (const lane of Object.values(src.drumGrid)) {
      if (Array.isArray(lane) && lane.length > longest) longest = lane.length;
    }
    if (longest > 0) {
      // The arrangement loops drum grids on whole-bar boundaries, so a 20-step
      // pattern is a 2-bar (8-beat) pattern, not 5 beats. Preserve that.
      const bars = Math.max(1, Math.ceil(longest / stepsPerBar));
      beats = Math.max(beats, bars * beatsPerBar);
    }
  }

  if (src.synthSteps && src.synthSteps.length > 0) {
    let maxStep = 0;
    for (const note of src.synthSteps) {
      const step = Math.max(0, Number(note.step) || 0);
      const len = Math.max(1, Number(note.lengthSteps) || 2);
      maxStep = Math.max(maxStep, step + len);
    }
    // Legacy synth playback loops on whole-bar pattern lengths.
    const bars = Math.max(1, Math.ceil(maxStep / stepsPerBar));
    beats = Math.max(beats, bars * beatsPerBar);
  }

  return clampPatternBeats(Math.ceil(beats * 4) / 4);
}

/** Effective loop length of a pattern (explicit value wins, else content-derived). */
export function patternLengthBeats(pattern: TrackPattern): number {
  return clampPatternBeats(pattern.lengthBeats, contentLengthBeats(pattern.content));
}

export function patternColorForIndex(index: number): string {
  return PATTERN_COLORS[Math.abs(index) % PATTERN_COLORS.length];
}

export function nextPatternName(existing: TrackPattern[], base = "Pattern"): string {
  const used = new Set(existing.map((p) => p.name.trim().toLowerCase()));
  for (let i = 1; i <= 999; i++) {
    const candidate = `${base} ${i}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} ${Date.now().toString(36)}`;
}

export interface CreatePatternOptions {
  name?: string;
  color?: string;
  lengthBeats?: number;
  /** Copy the track's legacy events/drumGrid/synthSteps content. */
  fromTrack?: boolean;
  /** Required when deriving a pattern length from a legacy timeline. */
  totalBeats?: number;
  beatsPerBar?: number;
  stepsPerBar?: number;
}

/**
 * Creates a pattern. `fromTrack` snapshots the track's current legacy content
 * (used both by "convert track to patterns" and by session migration).
 */
export function createPattern(
  track: DawTrack,
  opts: CreatePatternOptions = {}
): TrackPattern {
  const existing = track.patterns || [];
  const fromTrack = opts.fromTrack !== false;
  const content: PatternContent = fromTrack
    ? captureTrackContent(track)
    : defaultContentForTrack(track);
  const explicitLength =
    opts.lengthBeats === undefined ? undefined : clampPatternBeats(opts.lengthBeats);
  const derived = contentLengthBeats(content, {
    beatsPerBar: opts.beatsPerBar,
    stepsPerBar: opts.stepsPerBar,
  });
  // A sampler timeline snapshot spans the whole song (so no events are lost);
  // drum/synth patterns use their natural whole-bar loop length.
  const lengthBeats =
    explicitLength ??
    (fromTrack && track.type === "sampler" && opts.totalBeats
      ? clampPatternBeats(opts.totalBeats)
      : derived);
  const now = Date.now();
  return {
    id: makePatternId(),
    trackId: track.id,
    name: (opts.name || "").trim() || nextPatternName(existing),
    color: opts.color || patternColorForIndex(existing.length),
    lengthBeats,
    content,
    automation: [],
    createdAt: now,
    updatedAt: now,
  };
}

function defaultContentForTrack(track: DawTrack): PatternContent {
  if (track.type === "drums") {
    return {
      drumGrid: emptyDrumGrid(track),
      ...(track.mutedDrums ? { mutedDrums: [...track.mutedDrums] } : {}),
    };
  }
  if (track.type === "synth") {
    return {
      synthSteps: [],
      ...(track.synthVoice ? { synthVoice: track.synthVoice } : {}),
      ...(track.synthPatch ? { synthPatch: { ...track.synthPatch } } : {}),
    };
  }
  return { events: [] };
}

function emptyDrumGrid(track: DawTrack): DrumStepGrid {
  const grid = {} as DrumStepGrid;
  const lanes: DrumLaneId[] = ["kick", "sub808", "snare", "hatClosed", "hatOpen", "perc"];
  for (const lane of lanes) {
    const len = track.drumGrid?.[lane]?.length ?? 16;
    grid[lane] = new Array(len).fill(false);
  }
  return grid;
}

/** Snapshots the track's legacy timeline fields into pattern content. */
export function captureTrackContent(track: DawTrack): PatternContent {
  if (track.type === "drums") {
    return {
      drumGrid: track.drumGrid ? cloneDrumGrid(track.drumGrid) : emptyDrumGrid(track),
      ...(track.mutedDrums ? { mutedDrums: [...track.mutedDrums] } : {}),
    };
  }
  if (track.type === "synth") {
    return {
      synthSteps: (track.synthSteps || []).map((note) => ({ ...note })),
      ...(track.synthVoice ? { synthVoice: track.synthVoice } : {}),
      ...(track.synthPatch ? { synthPatch: { ...track.synthPatch } } : {}),
    };
  }
  return { events: (track.events || []).map((ev) => ({ ...ev })) };
}

/** Applies pattern content back onto the legacy track fields (used by conversion). */
export function applyPatternContentToTrack(track: DawTrack, pattern: TrackPattern): DawTrack {
  const content = pattern.content || {};
  if (track.type === "drums") {
    return {
      ...track,
      drumGrid: content.drumGrid ? cloneDrumGrid(content.drumGrid) : track.drumGrid,
      mutedDrums: content.mutedDrums ? [...content.mutedDrums] : track.mutedDrums,
    };
  }
  if (track.type === "synth") {
    return {
      ...track,
      synthSteps: content.synthSteps ? content.synthSteps.map((n) => ({ ...n })) : track.synthSteps,
      synthVoice: content.synthVoice || track.synthVoice,
      synthPatch: content.synthPatch ? { ...content.synthPatch } : track.synthPatch,
    };
  }
  return {
    ...track,
    events: content.events ? content.events.map((ev) => ({ ...ev })) : track.events,
  };
}

export function duplicatePattern(
  pattern: TrackPattern,
  existing: TrackPattern[],
  name?: string
): TrackPattern {
  const now = Date.now();
  return {
    ...pattern,
    id: makePatternId(),
    name: (name || "").trim() || nextPatternName(existing, `${pattern.name} Copy`),
    color: patternColorForIndex(existing.length),
    content: {
      ...clonePatternContent(pattern.content),
      ...(pattern.content.events
        ? { events: pattern.content.events.map(reIdEvent) }
        : {}),
    },
    automation: cloneAutomationLanes(pattern.automation),
    createdAt: now,
    updatedAt: now,
  };
}

export function renamePattern(pattern: TrackPattern, name: string): TrackPattern {
  const clean = typeof name === "string" ? name.trim().slice(0, 80) : "";
  return {
    ...pattern,
    name: clean || pattern.name,
    updatedAt: Date.now(),
  };
}

export interface PatternRemovalResult {
  patterns: TrackPattern[];
  patternClips: PatternClip[];
  removedClipIds: string[];
}

/** Removes a pattern and every clip that referenced it. */
export function removePattern(
  patterns: TrackPattern[],
  clips: PatternClip[],
  patternId: string
): PatternRemovalResult {
  const removedClipIds: string[] = [];
  const nextClips = (clips || []).filter((clip) => {
    if (clip.patternId !== patternId) return true;
    removedClipIds.push(clip.id);
    return false;
  });
  return {
    patterns: (patterns || []).filter((p) => p.id !== patternId),
    patternClips: nextClips,
    removedClipIds,
  };
}

export function findPattern(track: DawTrack, patternId: string): TrackPattern | null {
  return (track.patterns || []).find((p) => p.id === patternId) || null;
}

export function findPatternClip(track: DawTrack, clipId: string): PatternClip | null {
  return (track.patternClips || []).find((clip) => clip.id === clipId) || null;
}

export function makePatternClip(
  trackId: string,
  patternId: string,
  startBeat: number,
  endBeat: number,
  opts: Partial<PatternClip> = {}
): PatternClip {
  const start = Math.max(0, Number.isFinite(startBeat) ? startBeat : 0);
  const end = Math.max(start + MIN_PATTERN_BEATS, Number.isFinite(endBeat) ? endBeat : start + 1);
  return {
    id: opts.id || makePatternClipId(),
    trackId,
    patternId,
    startBeat: Math.round(start * 1000) / 1000,
    endBeat: Math.round(end * 1000) / 1000,
    loop: opts.loop !== false,
    gain: clampNumber(opts.gain, 0, 2, 1),
    velocityScale: clampNumber(opts.velocityScale, 0, 2, 1),
    transposeSemitones: Math.round(clampNumber(opts.transposeSemitones, -48, 48, 0)),
    ...(opts.muted ? { muted: true } : {}),
    ...(opts.automation ? { automation: cloneAutomationLanes(opts.automation) } : {}),
    ...(opts.name ? { name: opts.name } : {}),
    ...(opts.color ? { color: opts.color } : {}),
  };
}

export function updatePatternClip(clip: PatternClip, patch: Partial<PatternClip>): PatternClip {
  const startBeat = clampNumber(
    patch.startBeat !== undefined ? patch.startBeat : clip.startBeat,
    0,
    MAX_PATTERN_BEATS * 64,
    clip.startBeat
  );
  const endBeat = clampNumber(
    patch.endBeat !== undefined ? patch.endBeat : clip.endBeat,
    startBeat + MIN_PATTERN_BEATS,
    MAX_PATTERN_BEATS * 64,
    Math.max(startBeat + MIN_PATTERN_BEATS, clip.endBeat)
  );
  return {
    ...clip,
    ...patch,
    startBeat: Math.round(startBeat * 1000) / 1000,
    endBeat: Math.round(endBeat * 1000) / 1000,
    gain: clampNumber(patch.gain ?? clip.gain, 0, 2, clip.gain),
    velocityScale: clampNumber(
      patch.velocityScale ?? clip.velocityScale,
      0,
      2,
      clip.velocityScale
    ),
    transposeSemitones: Math.round(
      clampNumber(
        patch.transposeSemitones ?? clip.transposeSemitones,
        -48,
        48,
        clip.transposeSemitones
      )
    ),
    loop: patch.loop !== undefined ? Boolean(patch.loop) : clip.loop,
    automation:
      patch.automation !== undefined
        ? cloneAutomationLanes(patch.automation)
        : clip.automation,
  };
}

/** Prevents overlapping clips on the same track from double-triggering. */
export function normalizePatternClips(clips: PatternClip[], totalBeats?: number): PatternClip[] {
  const clean = (Array.isArray(clips) ? clips : [])
    .filter(
      (clip) =>
        clip &&
        typeof clip.id === "string" &&
        typeof clip.patternId === "string" &&
        Number.isFinite(clip.startBeat) &&
        Number.isFinite(clip.endBeat)
    )
    .map((clip) => updatePatternClip(clip, {}))
    .sort((a, b) => a.startBeat - b.startBeat || a.id.localeCompare(b.id));
  if (totalBeats && Number.isFinite(totalBeats) && totalBeats > 0) {
    for (const clip of clean) {
      clip.startBeat = Math.min(clip.startBeat, totalBeats - MIN_PATTERN_BEATS);
      clip.endBeat = Math.min(clip.endBeat, totalBeats);
      if (clip.endBeat <= clip.startBeat) clip.endBeat = clip.startBeat + MIN_PATTERN_BEATS;
    }
  }
  return clean;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

// ---------------------------------------------------------------------------
// Sanitization of persisted / MCP data
// ---------------------------------------------------------------------------

const VALID_FOLLOW: FollowActionKind[] = [
  "none",
  "next",
  "previous",
  "random",
  "stop",
  "sceneNext",
  "scenePrevious",
];

export function sanitizeFollowAction(raw: unknown): FollowActionConfig | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const action = VALID_FOLLOW.includes(r.action as FollowActionKind)
    ? (r.action as FollowActionKind)
    : "none";
  const afterBars = clampNumber(r.afterBars, 1, 64, 4);
  return { action, afterBars: Math.round(afterBars) };
}

export function sanitizeAutomationLanes(raw: unknown, trackId: string): AutomationLane[] {
  if (!Array.isArray(raw)) return [];
  const lanes: AutomationLane[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.param !== "string") continue;
    if (!["volume", "pan", "filterCutoff", "send"].includes(r.param)) continue;
    const param = r.param as AutomationParam;
    const points = (Array.isArray(r.points) ? r.points : [])
      .filter((p) => p && typeof p === "object")
      .map((p) => p as Record<string, unknown>)
      .filter((p) => Number.isFinite(Number(p.beat)) && Number.isFinite(Number(p.value)))
      .map((p) => {
        const curve: AutomationCurve =
          p.curve === "ease" || p.curve === "hold" ? p.curve : "linear";
        return {
          id: typeof p.id === "string" ? p.id : `pt-${Math.random().toString(36).slice(2, 8)}`,
          beat: Math.max(0, Number(p.beat)),
          value: clampParamValue(param, Number(p.value)),
          curve,
        };
      })
      .sort((a, b) => a.beat - b.beat);
    lanes.push({
      id: r.id,
      trackId,
      param,
      enabled: r.enabled !== false,
      points,
    });
  }
  return lanes;
}

function sanitizeEvents(raw: unknown): SequencerEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: SequencerEvent[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const sliceIndex = Math.max(0, Math.floor(Number(r.sliceIndex) || 0));
    const beatStart = Math.max(0, Number(r.beatStart) || 0);
    const durationBeats = Math.max(0.01, Number(r.durationBeats) || 0.5);
    out.push({
      id: typeof r.id === "string" ? r.id : `ev-${Math.random().toString(36).slice(2, 8)}`,
      sliceIndex,
      beatStart,
      durationBeats,
      chromaticOffset: Math.round(clampNumber(r.chromaticOffset, -48, 48, 0)),
      velocity: clampNumber(r.velocity, 0, 4, 1),
      ...(r.gain !== undefined ? { gain: clampNumber(r.gain, 0, 4, 1) } : {}),
      ...(r.fadeInBeats !== undefined
        ? { fadeInBeats: clampNumber(r.fadeInBeats, 0, 64, 0) }
        : {}),
      ...(r.fadeOutBeats !== undefined
        ? { fadeOutBeats: clampNumber(r.fadeOutBeats, 0, 64, 0) }
        : {}),
    });
  }
  return out.sort((a, b) => a.beatStart - b.beatStart || a.id.localeCompare(b.id));
}

function sanitizeDrumGrid(raw: unknown): DrumStepGrid | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const lanes: DrumLaneId[] = ["kick", "sub808", "snare", "hatClosed", "hatOpen", "perc"];
  const out = {} as DrumStepGrid;
  let any = false;
  for (const lane of lanes) {
    if (!Array.isArray(r[lane])) continue;
    out[lane] = (r[lane] as unknown[]).map((v) => Boolean(v));
    any = true;
  }
  return any ? out : undefined;
}

function sanitizeSynthSteps(raw: unknown): SynthStep[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((n): n is Record<string, unknown> => Boolean(n) && typeof n === "object")
    .map((n) => ({
      step: Math.max(0, Math.floor(Number(n.step) || 0)),
      midi: Math.round(clampNumber(n.midi, 0, 127, 60)),
      velocity: clampNumber(n.velocity, 0, 4, 0.85),
      ...(n.lengthSteps !== undefined
        ? { lengthSteps: clampNumber(n.lengthSteps, 0.05, 64, 2) }
        : {}),
      ...(n.slideToMidi !== undefined
        ? { slideToMidi: Math.round(clampNumber(n.slideToMidi, 12, 108, 60)) }
        : {}),
      ...(n.slideCurve === "linear" ||
      n.slideCurve === "exp" ||
      n.slideCurve === "ease" ||
      n.slideCurve === "late"
        ? { slideCurve: n.slideCurve as SynthStep["slideCurve"] }
        : {}),
      ...(Array.isArray(n.pitchCurve)
        ? {
            pitchCurve: n.pitchCurve
              .map((v) => Number(v))
              .filter(Number.isFinite)
              .slice(0, 32)
              .map((v) => Math.max(-48, Math.min(48, v))),
          }
        : {}),
    }))
    .filter((n) => (n.pitchCurve ? n.pitchCurve.length >= 2 : true));
}

export function sanitizePattern(raw: unknown, trackId: string, index = 0): TrackPattern | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" && r.id ? r.id : makePatternId();
  const contentRaw = (r.content && typeof r.content === "object" ? r.content : r) as Record<
    string,
    unknown
  >;
  const content: PatternContent = {
    events: sanitizeEvents(contentRaw.events),
    drumGrid: sanitizeDrumGrid(contentRaw.drumGrid),
    synthSteps: sanitizeSynthSteps(contentRaw.synthSteps),
    ...(Array.isArray(contentRaw.mutedDrums)
      ? {
          mutedDrums: contentRaw.mutedDrums.filter((lane): lane is DrumLaneId =>
            ["kick", "sub808", "snare", "hatClosed", "hatOpen", "perc"].includes(String(lane))
          ),
        }
      : {}),
    ...(typeof contentRaw.synthVoice === "string"
      ? { synthVoice: contentRaw.synthVoice as PatternContent["synthVoice"] }
      : {}),
    ...(contentRaw.synthPatch && typeof contentRaw.synthPatch === "object"
      ? { synthPatch: contentRaw.synthPatch as PatternContent["synthPatch"] }
      : {}),
  };
  const length = clampPatternBeats(
    r.lengthBeats,
    contentLengthBeats(content)
  );
  return {
    id,
    trackId,
    name: (typeof r.name === "string" && r.name.trim()) || `Pattern ${index + 1}`,
    color:
      typeof r.color === "string" && /^#[0-9a-f]{3,8}$/i.test(r.color)
        ? r.color
        : patternColorForIndex(index),
    lengthBeats: length,
    content,
    automation: sanitizeAutomationLanes(r.automation, trackId),
    createdAt: Number.isFinite(Number(r.createdAt)) ? Number(r.createdAt) : Date.now(),
    updatedAt: Number.isFinite(Number(r.updatedAt)) ? Number(r.updatedAt) : Date.now(),
  };
}

export function sanitizeTrackPatterns(
  raw: unknown,
  trackId: string,
  opts: { beatsPerBar?: number; stepsPerBar?: number } = {}
): TrackPattern[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const patterns: TrackPattern[] = [];
  for (let i = 0; i < raw.length; i++) {
    const pattern = sanitizePattern(raw[i], trackId, i);
    if (!pattern || seen.has(pattern.id)) continue;
    seen.add(pattern.id);
    pattern.lengthBeats = clampPatternBeats(
      pattern.lengthBeats,
      contentLengthBeats(pattern.content, opts)
    );
    patterns.push(pattern);
  }
  return patterns;
}

export function sanitizePatternClip(
  raw: unknown,
  trackId: string,
  patternIds?: Set<string>
): PatternClip | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const patternId = typeof r.patternId === "string" ? r.patternId : "";
  if (!patternId || (patternIds && !patternIds.has(patternId))) return null;
  const startBeat = Math.max(0, Number(r.startBeat) || 0);
  const endBeat = Math.max(startBeat + MIN_PATTERN_BEATS, Number(r.endBeat) || startBeat + 1);
  return makePatternClip(
    typeof r.trackId === "string" ? r.trackId : trackId,
    patternId,
    startBeat,
    endBeat,
    {
      id: typeof r.id === "string" ? r.id : undefined,
      loop: r.loop !== false,
      gain: Number(r.gain ?? 1),
      velocityScale: Number(r.velocityScale ?? 1),
      transposeSemitones: Number(r.transposeSemitones ?? 0),
      muted: Boolean(r.muted),
      automation: Array.isArray(r.automation)
        ? sanitizeAutomationLanes(r.automation, trackId)
        : undefined,
      name: typeof r.name === "string" ? r.name : undefined,
      color: typeof r.color === "string" ? r.color : undefined,
    }
  );
}

export function sanitizeTrackPatternClips(
  raw: unknown,
  trackId: string,
  patterns: TrackPattern[]
): PatternClip[] {
  if (!Array.isArray(raw)) return [];
  const ids = new Set(patterns.map((p) => p.id));
  const seen = new Set<string>();
  const clips: PatternClip[] = [];
  for (const item of raw) {
    const clip = sanitizePatternClip(item, trackId, ids);
    if (!clip || seen.has(clip.id)) continue;
    seen.add(clip.id);
    clips.push(clip);
  }
  return normalizePatternClips(clips);
}

// ---------------------------------------------------------------------------
// Scenes
// ---------------------------------------------------------------------------

export function createScene(name: string, tracks: DawTrack[], index: number): LauncherScene {
  const slots: Record<string, LauncherSceneSlot> = {};
  for (const track of tracks) slots[track.id] = { patternId: null };
  return {
    id: makeSceneId(),
    name: (name || "").trim() || `Scene ${index + 1}`,
    color: patternColorForIndex(index),
    slots,
  };
}

export function sanitizeScene(raw: unknown, trackIds: string[], index = 0): LauncherScene | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const slots: Record<string, LauncherSceneSlot> = {};
  const rawSlots =
    r.slots && typeof r.slots === "object" ? (r.slots as Record<string, unknown>) : {};
  for (const trackId of trackIds) {
    const cell = rawSlots[trackId];
    const patternId =
      typeof cell === "string"
        ? cell
        : cell && typeof cell === "object" && typeof (cell as Record<string, unknown>).patternId === "string"
          ? String((cell as Record<string, unknown>).patternId)
          : null;
    const follow =
      cell && typeof cell === "object"
        ? sanitizeFollowAction((cell as Record<string, unknown>).follow)
        : undefined;
    slots[trackId] = { patternId: patternId || null, ...(follow ? { follow } : {}) };
  }
  return {
    id: typeof r.id === "string" && r.id ? r.id : makeSceneId(),
    name:
      (typeof r.name === "string" && r.name.trim()) || `Scene ${index + 1}`,
    color:
      typeof r.color === "string" && /^#[0-9a-f]{3,8}$/i.test(r.color)
        ? r.color
        : patternColorForIndex(index),
    slots,
  };
}

export function sanitizeScenes(
  raw: unknown,
  tracks: DawTrack[],
  patternIdsByTrack?: Map<string, Set<string>>
): LauncherScene[] {
  if (!Array.isArray(raw)) return [];
  const trackIds = tracks.map((t) => t.id);
  const seen = new Set<string>();
  const scenes: LauncherScene[] = [];
  for (let i = 0; i < raw.length; i++) {
    const scene = sanitizeScene(raw[i], trackIds, i);
    if (!scene || seen.has(scene.id)) continue;
    seen.add(scene.id);
    if (patternIdsByTrack) {
      for (const trackId of trackIds) {
        const slot = scene.slots[trackId];
        if (!slot?.patternId) continue;
        if (!patternIdsByTrack.get(trackId)?.has(slot.patternId)) {
          scene.slots[trackId] = { ...slot, patternId: null };
        }
      }
    }
    scenes.push(scene);
  }
  return scenes;
}

export function clampLauncherQuantum(value: unknown, fallback = 4): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0.25, Math.min(32, Math.round(n * 4) / 4));
}

/** Capture the patterns that are audible at `beat` into a new scene. */
export function captureSceneAtBeat(
  tracks: DawTrack[],
  scenes: LauncherScene[],
  beat: number,
  name?: string,
  activeSlots?: Array<{ trackId: string; patternId: string }>
): LauncherScene {
  const scene = createScene(name || `Scene ${scenes.length + 1}`, tracks, scenes.length);
  const activeByTrack = new Map(
    (activeSlots || []).map((slot) => [slot.trackId, slot.patternId] as const)
  );
  for (const track of tracks) {
    const launched = activeByTrack.get(track.id);
    if (launched) {
      scene.slots[track.id] = { patternId: launched };
      continue;
    }
    const atPlayhead = (track.patternClips || []).find(
      (clip) => clip.startBeat <= beat + 0.0001 && clip.endBeat > beat + 0.0001 && !clip.muted
    );
    if (atPlayhead) scene.slots[track.id] = { patternId: atPlayhead.patternId };
  }
  return scene;
}

/** Applies a follow action to the scene/slot grid. */
export function followActionTarget(
  sceneIndex: number,
  trackIndex: number,
  sceneCount: number,
  scenes: LauncherScene[],
  trackId: string,
  follow: FollowActionConfig,
  random: () => number = Math.random
): { kind: "scene" | "pattern" | "stop"; sceneIndex?: number } {
  const action = follow.action;
  if (action === "none") return { kind: "stop" };
  if (action === "stop") return { kind: "stop" };
  if (action === "next") return { kind: "scene", sceneIndex: (sceneIndex + 1) % Math.max(1, sceneCount) };
  if (action === "previous") {
    return { kind: "scene", sceneIndex: (sceneIndex - 1 + Math.max(1, sceneCount)) % Math.max(1, sceneCount) };
  }
  if (action === "sceneNext" || action === "scenePrevious") {
    const delta = action === "sceneNext" ? 1 : -1;
    return { kind: "scene", sceneIndex: (sceneIndex + delta + Math.max(1, sceneCount)) % Math.max(1, sceneCount) };
  }
  if (action === "random") {
    const pool: number[] = [];
    for (let i = 0; i < scenes.length; i++) {
      if (i === sceneIndex) continue;
      if (scenes[i]?.slots?.[trackId]?.patternId) pool.push(i);
    }
    if (pool.length === 0) return { kind: "stop" };
    const pick = Math.min(pool.length - 1, Math.max(0, Math.floor(random() * pool.length)));
    return { kind: "scene", sceneIndex: pool[pick] };
  }
  return { kind: "stop" };
}

/** Slice indexes referenced by a sampler pattern (for validation/UI hints). */
export function patternSliceIndexes(pattern: TrackPattern): number[] {
  return Array.from(
    new Set((pattern.content.events || []).map((ev) => Math.max(0, ev.sliceIndex)))
  ).sort((a, b) => a - b);
}

/** True when the track is arranged from pattern clips instead of legacy fields. */
export function trackUsesPatterns(track: DawTrack): boolean {
  return Boolean(track.patterns && track.patterns.length > 0 && track.patternClips && track.patternClips.length > 0);
}

/** Prevents a sampler pattern from referencing slices the track does not own. */
export function patternFitsSlices(pattern: TrackPattern, slices: Slice[]): boolean {
  return patternSliceIndexes(pattern).every((index) => index >= 0 && index < slices.length);
}
