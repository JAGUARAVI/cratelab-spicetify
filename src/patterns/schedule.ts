/**
 * Pure pattern scheduling math shared by live playback, the render cache,
 * stems and bounces.
 *
 * No Web Audio / React imports: every path resolves the exact same hit beats,
 * clip loops, velocity overrides and pattern automation, which is what keeps
 * "live sounds like the render" true by construction.
 */

import {
  AutomationLane,
  AutomationParam,
  DawTrack,
  DrumLaneId,
  LauncherActiveSlot,
  LauncherPerformance,
  LauncherScene,
  PatternClip,
  SequencerEvent,
  SynthStep,
  TrackPattern,
} from "../types";
import {
  activeAutomationLane,
  defaultParamValue,
  evalAutomationLane,
} from "../automation/automation";
import { patternLengthBeats } from "./model";

export type PatternHit =
  | { kind: "slice"; localBeat: number; event: SequencerEvent }
  | { kind: "drums"; localBeat: number; lanes: DrumLaneId[] }
  | { kind: "synth"; localBeat: number; notes: SynthStep[] };

export interface PatternHitPlan {
  lengthBeats: number;
  hits: PatternHit[];
}

const DRUM_LANES: DrumLaneId[] = ["kick", "sub808", "snare", "hatClosed", "hatOpen", "perc"];
const planCache = new WeakMap<TrackPattern, PatternHitPlan>();

function buildHitPlan(pattern: TrackPattern): PatternHitPlan {
  const lengthBeats = patternLengthBeats(pattern);
  const hits: PatternHit[] = [];
  const content = pattern.content || {};

  for (const event of content.events || []) {
    const beat = Number(event.beatStart);
    if (!Number.isFinite(beat) || beat < -1e-9 || beat >= lengthBeats - 1e-9) continue;
    hits.push({ kind: "slice", localBeat: Math.max(0, beat), event });
  }

  if (content.drumGrid) {
    const muted = new Set(content.mutedDrums || []);
    const steps = Math.round(lengthBeats * 4);
    for (let step = 0; step < steps; step++) {
      const lanes: DrumLaneId[] = [];
      for (const lane of DRUM_LANES) {
        if (muted.has(lane)) continue;
        const arr = content.drumGrid[lane];
        if (!arr || arr.length === 0) continue;
        if (arr[step % arr.length]) lanes.push(lane);
      }
      if (lanes.length > 0) {
        hits.push({ kind: "drums", localBeat: step * 0.25, lanes });
      }
    }
  }

  if (content.synthSteps && content.synthSteps.length > 0) {
    const steps = Math.round(lengthBeats * 4);
    const byStep = new Map<number, SynthStep[]>();
    for (const note of content.synthSteps) {
      const step = Math.max(0, Math.floor(Number(note.step) || 0));
      if (step >= steps) continue;
      const list = byStep.get(step);
      if (list) list.push(note);
      else byStep.set(step, [note]);
    }
    for (const [step, notes] of byStep) {
      hits.push({ kind: "synth", localBeat: step * 0.25, notes });
    }
  }

  hits.sort((a, b) => a.localBeat - b.localBeat);
  return { lengthBeats, hits };
}

/** Cached hit plan for one pattern (invalidated automatically by identity). */
export function getPatternHitPlan(pattern: TrackPattern): PatternHitPlan {
  const cached = planCache.get(pattern);
  if (cached) return cached;
  const plan = buildHitPlan(pattern);
  planCache.set(pattern, plan);
  return plan;
}

export interface PatternPlaySource {
  trackId: string;
  pattern: TrackPattern;
  /** Absolute song beat where this occurrence starts. */
  startBeat: number;
  /** Absolute song beat where it stops (exclusive). Infinity for a live slot. */
  endBeat: number;
  /** Repeat the pattern across the source window. */
  loop: boolean;
  gain: number;
  velocityScale: number;
  transposeSemitones: number;
  /** Clip-local automation replacing the pattern's own lanes. */
  automationOverride?: AutomationLane[];
  /** Where the sound comes from (for UI/runtime bookkeeping). */
  origin: "clip" | "launcher";
  clipId?: string;
  sceneId?: string;
}

export interface ScheduledPatternHit {
  source: PatternPlaySource;
  hit: PatternHit;
  /** Absolute song beat of the hit. */
  atBeat: number;
  /** Beats after the scheduler window start (for live lookahead). */
  deltaBeats: number;
}

/** Pattern occurrences arranged on the timeline for one track. */
export function patternSourcesForTrack(
  track: DawTrack,
  opts: { totalBeats?: number } = {}
): PatternPlaySource[] {
  const patterns = track.patterns || [];
  if (patterns.length === 0) return [];
  const byId = new Map(patterns.map((pattern) => [pattern.id, pattern] as const));
  const totalBeats =
    opts.totalBeats && Number.isFinite(opts.totalBeats) ? opts.totalBeats : Infinity;
  const sources: PatternPlaySource[] = [];
  for (const clip of track.patternClips || []) {
    if (clip.muted) continue;
    if (!(clip.endBeat > clip.startBeat + 1e-9)) continue;
    if (clip.startBeat >= totalBeats) continue;
    const pattern = byId.get(clip.patternId);
    if (!pattern) continue;
    sources.push({
      trackId: track.id,
      pattern,
      startBeat: Math.max(0, clip.startBeat),
      endBeat: Math.min(totalBeats, clip.endBeat),
      loop: Boolean(clip.loop),
      gain: clamp01to2(clip.gain, 1),
      velocityScale: clamp01to2(clip.velocityScale, 1),
      transposeSemitones: clampSemis(clip.transposeSemitones),
      automationOverride: clip.automation,
      origin: "clip",
      clipId: clip.id,
    });
  }
  return sources.sort((a, b) => a.startBeat - b.startBeat || a.trackId.localeCompare(b.trackId));
}

/** Live source for an active launcher slot. */
export function launcherPlaySource(
  track: DawTrack,
  active: LauncherActiveSlot,
  scene?: LauncherScene | null
): PatternPlaySource | null {
  const pattern = (track.patterns || []).find((p) => p.id === active.patternId);
  if (!pattern) return null;
  const launchBeat = Math.max(0, active.startBeat);
  const len = pattern.lengthBeats > 0 ? pattern.lengthBeats : 4;
  // Anchor the loop phase to the launch: local beat 0 is the moment the slot
  // started. Starting earlier than the launch (a negative origin) keeps the
  // pattern continuous when the arrangement loop wraps back before that beat.
  const phaseStart = launchBeat - Math.ceil(launchBeat / len) * len;
  return {
    trackId: track.id,
    pattern,
    startBeat: phaseStart,
    endBeat: Infinity,
    loop: true,
    gain: 1,
    velocityScale: 1,
    transposeSemitones: 0,
    origin: "launcher",
    sceneId: active.sceneId || scene?.id,
  };
}

/**
 * Pattern sources that should sound for one track at this moment.
 *
 * - performance mode: only active launcher slots
 * - otherwise: active launcher slots override the track's arrangement clips
 * - otherwise: arrangement pattern clips
 */
export function liveSourcesForTrack(
  track: DawTrack,
  opts: {
    performanceMode?: boolean;
    activeSlot?: LauncherActiveSlot | null;
    totalBeats?: number;
  } = {}
): PatternPlaySource[] {
  const active = opts.activeSlot ? launcherPlaySource(track, opts.activeSlot) : null;
  if (opts.performanceMode) return active ? [active] : [];
  if (active) return [active];
  return patternSourcesForTrack(track, { totalBeats: opts.totalBeats });
}

/** Bounces/renders should suppress legacy content when pattern clips are used. */
export function trackHasPatternArrangement(track: DawTrack): boolean {
  return Boolean(
    (track.patterns && track.patterns.length > 0) &&
      (track.patternClips && track.patternClips.length > 0)
  );
}

function clamp01to2(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(2, n));
}

function clampSemis(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(Math.max(-48, Math.min(48, n)));
}

/** Pattern-local beat for an absolute beat, or null outside the source. */
export function sourceLocalBeat(source: PatternPlaySource, atBeat: number): number | null {
  if (atBeat < source.startBeat - 1e-9) return null;
  if (atBeat >= source.endBeat - 1e-9) return null;
  const len = source.pattern.lengthBeats > 0 ? source.pattern.lengthBeats : 4;
  const offset = atBeat - source.startBeat;
  if (!source.loop) return offset;
  return ((offset % len) + len) % len;
}

function windowDelta(
  beat: number,
  segStartBeat: number,
  segEndBeat: number,
  winLenBeats: number,
  loopStart: number,
  loopEnd: number
): number | null {
  if (!(waBeatValid(beat))) return null;
  if (segEndBeat >= segStartBeat) {
    const delta = beat - segStartBeat;
    return delta > 0 && delta <= winLenBeats ? delta : null;
  }
  // Transport loop brace wrapped inside this scheduling window.
  let delta: number;
  if (beat > segStartBeat) {
    delta = beat - segStartBeat;
  } else {
    delta = loopEnd - segStartBeat + (beat - loopStart);
  }
  return delta > 0 && delta <= winLenBeats ? delta : null;
}

function waBeatValid(beat: number): boolean {
  return Number.isFinite(beat);
}

interface BeatRange {
  start: number;
  end: number;
}

function candidateRanges(
  segStartBeat: number,
  segEndBeat: number,
  loopStart: number,
  loopEnd: number
): BeatRange[] {
  if (segEndBeat >= segStartBeat) return [{ start: segStartBeat, end: segEndBeat }];
  return [
    { start: segStartBeat, end: loopEnd },
    { start: loopStart, end: segEndBeat },
  ];
}

/**
 * Live lookahead: hits whose absolute beat falls inside the scheduler window.
 * Handles loop-brace wrapping exactly like the sampler clip scheduler.
 */
export function patternHitsInWindow(
  source: PatternPlaySource,
  segStartBeat: number,
  segEndBeat: number,
  winLenBeats: number,
  loopStart: number,
  loopEnd: number
): ScheduledPatternHit[] {
  const plan = getPatternHitPlan(source.pattern);
  const len = plan.lengthBeats;
  if (!(len > 0)) return [];
  const out: ScheduledPatternHit[] = [];
  const seen = new Set<string>();
  const ranges = candidateRanges(segStartBeat, segEndBeat, loopStart, loopEnd);

  for (const range of ranges) {
    if (range.end <= range.start) continue;
    const firstIndex = source.loop
      ? Math.floor((range.start - source.startBeat) / len) - 1
      : 0;
    const lastIndex = source.loop
      ? Math.floor((range.end - source.startBeat) / len) + 1
      : 0;
    for (let cycle = firstIndex; cycle <= lastIndex; cycle++) {
      const cycleStart = source.startBeat + cycle * len;
      if (cycleStart >= source.endBeat - 1e-9) break;
      if (!source.loop && cycle !== 0) continue;
      for (let hitIndex = 0; hitIndex < plan.hits.length; hitIndex++) {
        const hit = plan.hits[hitIndex];
        const atBeat = cycleStart + hit.localBeat;
        if (atBeat < source.startBeat - 1e-9) continue;
        if (atBeat >= source.endBeat - 1e-9) continue;
        const delta = windowDelta(atBeat, segStartBeat, segEndBeat, winLenBeats, loopStart, loopEnd);
        if (delta === null) continue;
        const key = `${cycle}:${hitIndex}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ source, hit, atBeat, deltaBeats: delta });
      }
    }
  }

  out.sort((a, b) => a.deltaBeats - b.deltaBeats || a.atBeat - b.atBeat);
  return out;
}

/**
 * Offline range: every hit in [fromBeat, toBeat), including hits at the exact
 * range start for partial-section renders. Loop-aware.
 */
export function patternHitsInRange(
  source: PatternPlaySource,
  fromBeat: number,
  toBeat: number
): Array<{ source: PatternPlaySource; hit: PatternHit; atBeat: number }> {
  const plan = getPatternHitPlan(source.pattern);
  const len = plan.lengthBeats;
  if (!(len > 0) || !(toBeat > fromBeat)) return [];
  const out: Array<{ source: PatternPlaySource; hit: PatternHit; atBeat: number }> = [];
  const start = Math.max(fromBeat, source.startBeat);
  const end = Math.min(toBeat, source.endBeat);
  if (!(end > start)) return [];
  const firstIndex = source.loop ? Math.floor((start - source.startBeat) / len) : 0;
  const lastIndex = source.loop ? Math.floor((end - source.startBeat) / len) : 0;
  const seen = new Set<string>();
  for (let cycle = firstIndex; cycle <= lastIndex; cycle++) {
    const cycleStart = source.startBeat + cycle * len;
    if (cycleStart >= end - 1e-9) break;
    if (!source.loop && cycle !== 0) continue;
    for (let hitIndex = 0; hitIndex < plan.hits.length; hitIndex++) {
      const hit = plan.hits[hitIndex];
      const atBeat = cycleStart + hit.localBeat;
      if (atBeat < start - 1e-9 || atBeat >= end - 1e-9) continue;
      if (atBeat < source.startBeat - 1e-9) continue;
      const key = `${cycle}:${hitIndex}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ source, hit, atBeat });
    }
  }
  out.sort((a, b) => a.atBeat - b.atBeat);
  return out;
}

/** Effective velocity for a pattern hit, including per-clip overrides. */
export function hitVelocity(source: PatternPlaySource, velocity: number): number {
  return Math.max(0, Math.min(4, (Number(velocity) || 0) * source.velocityScale));
}

/** Effective gain for sampler hits (event gain × clip gain). */
export function hitGain(source: PatternPlaySource, gain: number | undefined): number {
  return Math.max(0, Math.min(4, (gain ?? 1) * source.gain));
}

/** Semitone offset for pattern hits. */
export function hitTranspose(source: PatternPlaySource, extra = 0): number {
  return source.transposeSemitones + (Number.isFinite(extra) ? extra : 0);
}

// ---------------------------------------------------------------------------
// Pattern automation
// ---------------------------------------------------------------------------

function patternAutomationLanes(source: PatternPlaySource): AutomationLane[] {
  if (source.automationOverride && source.automationOverride.length > 0) {
    return source.automationOverride;
  }
  return source.pattern.automation || [];
}

/**
 * Merges the track's drawn automation with pattern automation for the supplied
 * sources. Pattern lanes only apply while a source is playing; at clip
 * boundaries the track's own value is restored.
 *
 * The return is a regular AutomationLane[] so live playback, render cache,
 * stems and bounces all continue to use the single automation resolver.
 */
export function buildEffectiveAutomation(
  baseLanes: AutomationLane[] | undefined,
  tracks: DawTrack[],
  sourcesByTrack: Map<string, PatternPlaySource[]>,
  totalBeats: number
): AutomationLane[] {
  const lanes = (baseLanes || []).map((lane) => ({
    ...lane,
    points: lane.points.map((point) => ({ ...point })),
  }));
  if (sourcesByTrack.size === 0) return lanes;

  const trackById = new Map(tracks.map((track) => [track.id, track] as const));
  let laneSeq = 0;
  for (const [trackId, sources] of sourcesByTrack) {
    const track = trackById.get(trackId);
    if (!track) continue;
    for (const source of sources) {
      const start = source.startBeat;
      const end = Math.min(totalBeats, source.endBeat);
      if (!(end > start)) continue;
      for (const patternLane of patternAutomationLanes(source)) {
        const param = patternLane.param;
        let target = lanes.find((lane) => lane.trackId === trackId && lane.param === param);
        if (!target) {
          const base = defaultParamValue(param, track);
          target = {
            id: `auto-${trackId}-${param}-${laneSeq++}`,
            trackId,
            param,
            enabled: true,
            points: [
              { id: `pt-${laneSeq++}`, beat: 0, value: base, curve: "linear" },
              {
                id: `pt-${laneSeq++}`,
                beat: Math.max(0.25, totalBeats),
                value: base,
                curve: "linear",
              },
            ],
          };
          lanes.push(target);
        }
        const overlaid = overlayPatternLane(target, source, patternLane, track, totalBeats);
        const index = lanes.indexOf(target);
        if (index >= 0) lanes[index] = overlaid;
      }
    }
  }
  return lanes;
}

function overlayPatternLane(
  lane: AutomationLane,
  source: PatternPlaySource,
  patternLane: AutomationLane,
  track: DawTrack,
  totalBeats: number
): AutomationLane {
  if (!patternLane.enabled || patternLane.points.length === 0) return lane;
  const start = source.startBeat;
  const end = Math.min(totalBeats, source.endBeat);
  if (!(end > start)) return lane;

  const baseAt = (beat: number): number =>
    evalAutomationLane(lane, beat) ?? defaultParamValue(patternLane.param, track);

  const additions: AutomationLane["points"] = [];
  let pointSeq = 0;
  const nextPointId = () => `pat-pt-${Date.now().toString(36)}-${pointSeq++}`;

  // Hold the track value right up to the clip boundary before the pattern takes
  // over; without this the previous base breakpoint would ramp into the clip.
  if (start > 1e-9) {
    additions.push({
      id: nextPointId(),
      beat: Math.max(0, start - 0.001),
      value: baseAt(start),
      curve: "linear",
    });
  }
  additions.push({
    id: nextPointId(),
    beat: start,
    value: evalAutomationLane(patternLane, 0) ?? defaultParamValue(patternLane.param, track),
    curve: "linear",
  });

  const len = source.pattern.lengthBeats > 0 ? source.pattern.lengthBeats : 4;
  const maxCycles = source.loop ? Math.ceil((end - start) / len) : 1;
  for (let cycle = 0; cycle < maxCycles; cycle++) {
    const cycleStart = start + cycle * len;
    if (cycleStart >= end - 1e-9) break;
    const cycleEnd = Math.min(end, cycleStart + len);
    for (const point of patternLane.points) {
      const rawAbs = cycleStart + Math.max(0, point.beat);
      if (rawAbs < start - 1e-9 || rawAbs >= end + 1e-9) continue;
      // A pattern point exactly on the clip end still describes the value heard
      // right before the clip stops; keep it just inside the boundary so the
      // restore point at `end` is not overwritten.
      const abs = Math.min(rawAbs, Math.max(start, end - 0.001));
      additions.push({
        id: nextPointId(),
        beat: abs,
        value: point.value,
        curve: point.curve,
      });
    }
    // If the pattern loops, jump back to its first point at the next cycle.
    if (source.loop && cycleEnd < end - 1e-9) {
      additions.push({
        id: nextPointId(),
        beat: cycleEnd,
        value:
          evalAutomationLane(patternLane, 0) ??
          defaultParamValue(patternLane.param, track),
        curve: "linear",
      });
    }
  }

  // Restore the track's own automation value after the pattern stops.
  additions.push({
    id: nextPointId(),
    beat: end,
    value: baseAt(end),
    curve: "linear",
  });

  const merged = [
    ...lane.points.filter((point) => point.beat < start - 1e-9 || point.beat > end + 1e-9),
    ...additions,
  ].sort((a, b) => a.beat - b.beat);

  // A beat can only carry one point; stable sort + last-wins makes the later
  // pattern/restore points (appended after the base points) authoritative.
  const deduped: AutomationLane["points"] = [];
  for (const point of merged) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.beat - point.beat) < 1e-9) deduped[deduped.length - 1] = point;
    else deduped.push(point);
  }
  return { ...lane, points: deduped };
}

/** Pattern automation value for one param at an absolute beat (UI/tests). */
export function patternAutomationValueAt(
  source: PatternPlaySource,
  param: AutomationParam,
  atBeat: number
): number | null {
  const local = sourceLocalBeat(source, atBeat);
  if (local === null) return null;
  const lane = activeAutomationLane(patternAutomationLanes(source), source.trackId, param);
  if (!lane) return null;
  return evalAutomationLane(lane, local);
}

// ---------------------------------------------------------------------------
// Launcher performance simulation (offline parity)
// ---------------------------------------------------------------------------

/**
 * Rebuilds the pattern occurrences a recorded launcher pass produced. The same
 * source list is then scheduled by bounces exactly like live playback.
 */
export function simulateLauncherSources(
  performance: LauncherPerformance | null | undefined,
  tracks: DawTrack[],
  totalBeats: number
): Map<string, PatternPlaySource[]> {
  const out = new Map<string, PatternPlaySource[]>();
  if (!performance) return out;
  const trackById = new Map(tracks.map((track) => [track.id, track] as const));
  const active = new Map<string, PatternPlaySource>();

  const open = (trackId: string, sceneId: string, patternId: string, atBeat: number) => {
    const track = trackById.get(trackId);
    if (!track) return;
    const pattern = (track.patterns || []).find((p) => p.id === patternId);
    if (!pattern) return;
    const previous = active.get(trackId);
    if (previous) previous.endBeat = Math.max(previous.startBeat, atBeat);
    const source: PatternPlaySource = {
      trackId,
      pattern,
      startBeat: Math.max(0, atBeat),
      endBeat: Infinity,
      loop: true,
      gain: 1,
      velocityScale: 1,
      transposeSemitones: 0,
      origin: "launcher",
      sceneId,
    };
    active.set(trackId, source);
    const list = out.get(trackId);
    if (list) list.push(source);
    else out.set(trackId, [source]);
  };

  const stop = (trackId: string, atBeat: number) => {
    const source = active.get(trackId);
    if (!source) return;
    source.endBeat = Math.max(source.startBeat, atBeat);
    active.delete(trackId);
  };

  for (const initial of performance.initialActive || []) {
    open(initial.trackId, initial.sceneId, initial.patternId, Math.max(0, initial.startBeat));
  }
  const events = [...(performance.events || [])].sort(
    (a, b) => a.atBeat - b.atBeat
  );
  for (const event of events) {
    const at = Math.max(0, Math.min(totalBeats, Number(event.atBeat) || 0));
    if (event.kind === "launch" && event.trackId && event.patternId) {
      open(event.trackId, event.sceneId || "", event.patternId, at);
    } else if (event.kind === "stop" && event.trackId) {
      stop(event.trackId, at);
    } else if (event.kind === "stopAll") {
      for (const trackId of Array.from(active.keys())) stop(trackId, at);
    }
  }
  for (const [trackId, source] of active) {
    source.endBeat = totalBeats;
    active.delete(trackId);
  }
  // Zero-length occurrences cannot sound.
  for (const [trackId, list] of out) {
    out.set(
      trackId,
      list.filter((source) => source.endBeat > source.startBeat + 1e-9)
    );
  }
  return out;
}
