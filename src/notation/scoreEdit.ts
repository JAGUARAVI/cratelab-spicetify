import { DawTrack, DrumLaneId, DrumStepGrid, SynthStep, TimeSignature } from "../types";
import { beatsPerBar, normalizeTimeSignature, stepsPerBar } from "../arrangement/meter";
import { midiNoteToDrumLane } from "../midi/arrangementMidi";
import { Score, ScoreNote, ScorePart, clampScoreNote } from "./scoreModel";

/**
 * Pure score editing + application to the arrangement. Every operation returns
 * a new Score (or track list) so React state/undo stay immutable.
 */

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

/** Adds a note, clamped to the project length. */
export function addScoreNote(
  score: Score,
  partId: string,
  input: { beat: number; pitch: number; durationBeats?: number; velocity?: number; voice?: number }
): { score: Score; note: ScoreNote | null } {
  const part = score.parts.find((p) => p.id === partId);
  if (!part) return { score, note: null };
  const note = clampScoreNote(
    {
      id: nextId("note"),
      pitch: input.pitch,
      beat: input.beat,
      durationBeats: input.durationBeats ?? 0.25,
      velocity: input.velocity ?? 100,
      voice: input.voice ?? 0,
    },
    score.bars,
    score.timeSignature
  );
  const parts = score.parts.map((p) =>
    p.id === partId ? { ...p, notes: [...p.notes, note].sort(compareNotes) } : p
  );
  return { score: { ...score, parts }, note };
}

export function updateScoreNote(
  score: Score,
  partId: string,
  noteId: string,
  patch: Partial<Omit<ScoreNote, "id">>
): Score {
  const parts = score.parts.map((part) => {
    if (part.id !== partId) return part;
    return {
      ...part,
      notes: part.notes
        .map((note) =>
          note.id === noteId ? clampScoreNote({ ...note, ...patch }, score.bars, score.timeSignature) : note
        )
        .sort(compareNotes),
    };
  });
  return { ...score, parts };
}

export function removeScoreNote(score: Score, partId: string, noteId: string): Score {
  return {
    ...score,
    parts: score.parts.map((part) =>
      part.id === partId
        ? { ...part, notes: part.notes.filter((note) => note.id !== noteId) }
        : part
    ),
  };
}

export function transposeScorePart(score: Score, partId: string, semitones: number): Score {
  const delta = Math.max(-48, Math.min(48, Math.round(semitones)));
  if (delta === 0) return score;
  return {
    ...score,
    parts: score.parts.map((part) =>
      part.id === partId
        ? {
            ...part,
            notes: part.notes
              .map((note) => ({ ...note, pitch: Math.max(0, Math.min(127, note.pitch + delta)) }))
              .sort(compareNotes),
          }
        : part
    ),
  };
}

export function transposeScore(score: Score, semitones: number): Score {
  const delta = Math.max(-48, Math.min(48, Math.round(semitones)));
  if (delta === 0) return score;
  return {
    ...score,
    parts: score.parts.map((part) => ({
      ...part,
      notes: part.notes
        .map((note) => ({ ...note, pitch: Math.max(0, Math.min(127, note.pitch + delta)) }))
        .sort(compareNotes),
    })),
  };
}

/** Quantizes note starts (and optional lengths) to a beat grid. */
export function quantizeScorePart(
  score: Score,
  partId: string,
  gridBeats = 0.25,
  quantizeLengths = false
): Score {
  const grid = Math.max(1 / 64, Math.min(4, gridBeats));
  return {
    ...score,
    parts: score.parts.map((part) => {
      if (part.id !== partId) return part;
      return {
        ...part,
        notes: part.notes
          .map((note) => {
            const beat = Math.round(note.beat / grid) * grid;
            const durationBeats = quantizeLengths
              ? Math.max(grid, Math.round(note.durationBeats / grid) * grid)
              : note.durationBeats;
            return clampScoreNote({ ...note, beat, durationBeats }, score.bars, score.timeSignature);
          })
          .sort(compareNotes),
      };
    }),
  };
}

function compareNotes(a: ScoreNote, b: ScoreNote): number {
  return a.beat - b.beat || a.pitch - b.pitch || a.id.localeCompare(b.id);
}

export function renameScorePart(score: Score, partId: string, name: string): Score {
  const clean = name.trim();
  if (!clean) return score;
  return {
    ...score,
    parts: score.parts.map((part) => (part.id === partId ? { ...part, name: clean } : part)),
  };
}

function synthTrackFromPart(part: ScorePart, index: number): DawTrack {
  const average =
    part.notes.length > 0
      ? part.notes.reduce((sum, note) => sum + note.pitch, 0) / part.notes.length
      : 60;
  return {
    id: `trk-score-${Date.now().toString(36)}-${index}`,
    name: part.name || `Score Part ${index + 1}`,
    type: "synth",
    color: ["#a78bfa", "#34d399", "#fb923c", "#f472b6"][index % 4],
    volume: 0.65,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    synthVoice:
      average < 45 ? "moog808" : average < 58 ? "rhodes" : average < 70 ? "junoPad" : "crystalBell",
    synthSteps: [],
  };
}

function drumTrackFromPart(part: ScorePart, index: number): DawTrack {
  return {
    id: `trk-score-drums-${Date.now().toString(36)}-${index}`,
    name: part.name || `Score Drums ${index + 1}`,
    type: "drums",
    color: "#38bdf8",
    volume: 0.72,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    drumGrid: { kick: [], sub808: [], snare: [], hatClosed: [], hatOpen: [], perc: [] },
    mutedDrums: [],
  };
}

export function scorePartToSynthSteps(part: ScorePart): SynthStep[] {
  const dedupe = new Map<string, SynthStep>();
  for (const note of part.notes) {
    const step = Math.round(note.beat * 4);
    const lengthSteps = Math.max(1, Math.round(note.durationBeats * 4));
    const key = `${step}:${note.pitch}`;
    const velocity = Math.max(0.05, Math.min(1, note.velocity / 127));
    const existing = dedupe.get(key);
    if (!existing || velocity > existing.velocity) {
      dedupe.set(key, { step, midi: note.pitch, velocity, lengthSteps });
    }
  }
  return Array.from(dedupe.values()).sort((a, b) => a.step - b.step || a.midi - b.midi);
}

export function scorePartToDrumGrid(part: ScorePart, bars: number, sig?: TimeSignature): DrumStepGrid {
  const perBarSteps = stepsPerBar(sig);
  const length = Math.max(perBarSteps, bars * perBarSteps);
  const grid: DrumStepGrid = {
    kick: new Array(length).fill(false),
    sub808: new Array(length).fill(false),
    snare: new Array(length).fill(false),
    hatClosed: new Array(length).fill(false),
    hatOpen: new Array(length).fill(false),
    perc: new Array(length).fill(false),
  };
  for (const note of part.notes) {
    const lane = midiNoteToDrumLane(note.pitch);
    if (!lane) continue;
    const step = Math.max(0, Math.min(length - 1, Math.round(note.beat * 4)));
    grid[lane][step] = true;
  }
  return grid;
}

export interface ApplyScoreResult {
  tracks: DawTrack[];
  updated: number;
  created: number;
  skipped: number;
  warnings: string[];
}

/**
 * Writes score parts back into DAW tracks. Parts with a `trackId` update that
 * track (synth steps or drum grid); parts from an imported file create new
 * synth/drum tracks. Notes off the 16th grid are quantized and reported.
 */
export function applyScoreToTracks(score: Score, tracks: DawTrack[]): ApplyScoreResult {
  const sig = normalizeTimeSignature(score.timeSignature);
  const perBar = beatsPerBar(sig);
  let next = tracks.map((track) => ({ ...track }));
  const warnings: string[] = [];
  let updated = 0;
  let created = 0;
  let skipped = 0;
  let offGrid = 0;

  for (const part of score.parts) {
    if (part.notes.length === 0) {
      skipped++;
      continue;
    }
    const target = part.trackId ? next.find((track) => track.id === part.trackId) : undefined;
    for (const note of part.notes) {
      if (Math.abs(note.beat * 4 - Math.round(note.beat * 4)) > 0.01) offGrid++;
    }
    if (target) {
      if (target.type === "drums") {
        const existing = next.findIndex((track) => track.id === target.id);
        next[existing] = {
          ...target,
          name: part.name || target.name,
          drumGrid: scorePartToDrumGrid(part, score.bars, sig),
        };
      } else if (target.type === "synth") {
        const existing = next.findIndex((track) => track.id === target.id);
        next[existing] = {
          ...target,
          name: part.name || target.name,
          synthSteps: scorePartToSynthSteps(part),
        };
      } else {
        // Sampler parts are derived from slice key mappings, not a note list;
        // rewriting them as synth steps would silently do nothing. Keep the
        // slices intact and explain where to edit them.
        skipped++;
        warnings.push(
          `"${part.name}" maps to sampler slices; edit the Sampler slices/events instead of the notation part.`
        );
        continue;
      }
      updated++;
      continue;
    }
    if (part.percussion) {
      const track = drumTrackFromPart(part, created);
      track.drumGrid = scorePartToDrumGrid(part, score.bars, sig);
      next.push(track);
    } else {
      const track = synthTrackFromPart(part, created);
      track.synthSteps = scorePartToSynthSteps(part);
      next.push(track);
    }
    created++;
  }

  if (offGrid > 0) warnings.push(`${offGrid} note(s) were quantized to the 16th grid when applied.`);
  if (skipped > 0) warnings.push(`${skipped} empty part(s) were left untouched.`);
  if (score.bars * perBar < scoreTotal(score)) {
    warnings.push("Some score notes extend past the arrangement length; increase the bar count.");
  }
  return { tracks: next, updated, created, skipped, warnings };
}

function scoreTotal(score: Score): number {
  let max = 0;
  for (const part of score.parts) {
    for (const note of part.notes) max = Math.max(max, note.beat + note.durationBeats);
  }
  return max;
}

export interface ScoreSummary {
  title: string;
  bpm: number;
  timeSignature: string;
  key: string;
  bars: number;
  ppq: number;
  parts: Array<{
    id: string;
    name: string;
    trackId?: string;
    clef: string;
    percussion: boolean;
    channel: number;
    notes: number;
    range: [number, number] | null;
  }>;
  noteCount: number;
  markers: number;
  warnings: string[];
}

export function summarizeScore(score: Score): ScoreSummary {
  const parts = score.parts.map((part) => {
    const pitches = part.notes.map((n) => n.pitch);
    return {
      id: part.id,
      name: part.name,
      trackId: part.trackId,
      clef: part.clef,
      percussion: part.percussion,
      channel: part.channel,
      notes: part.notes.length,
      range:
        pitches.length > 0
          ? ([Math.min(...pitches), Math.max(...pitches)] as [number, number])
          : null,
    };
  });
  return {
    title: score.title,
    bpm: score.bpm,
    timeSignature: `${score.timeSignature.numerator}/${score.timeSignature.denominator}`,
    key: `${score.key.fifths}:${score.key.mode}`,
    bars: score.bars,
    ppq: score.ppq,
    parts,
    noteCount: parts.reduce((sum, part) => sum + part.notes, 0),
    markers: score.markers.length,
    warnings: score.warnings,
  };
}
