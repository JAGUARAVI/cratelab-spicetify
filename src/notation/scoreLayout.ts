import { TimeSignature } from "../types";
import { beatsPerBar, normalizeTimeSignature } from "../arrangement/meter";
import {
  DurationSegment,
  Score,
  ScoreClef,
  ScoreNote,
  ScorePart,
  decomposeDuration,
  flagsForType,
  keySignatureAlterations,
  spellPitch,
} from "./scoreModel";

/**
 * Deterministic notation layout. The SVG exporter, the interactive score view
 * and print output all consume this geometry, so a note can never be drawn in
 * one place and edited in another.
 */

export const STAFF_LINE_GAP = 8;
export const STAFF_HEIGHT = STAFF_LINE_GAP * 4;
export const NOTE_HEAD_RX = 5.2;
export const NOTE_HEAD_RY = 3.8;
export const PART_LABEL_WIDTH = 116;
export const SYSTEM_MARGIN = 24;

const CLEF_BOTTOM_STEP: Record<ScoreClef, number> = {
  treble: 30, // E4
  bass: 18, // G2
  alto: 24, // F3
  percussion: 30,
};

const STAFF_LINES = [0, 1, 2, 3, 4];

export interface ScoreLayoutOptions {
  pageWidth?: number;
  measuresPerSystem?: number;
  /** Extra space per system for part labels/tempo. */
  systemGap?: number;
}

export interface LayoutMeasure {
  index: number;
  startBeat: number;
  beats: number;
  x: number;
  width: number;
}

export interface LayoutPart {
  part: ScorePart;
  /** Y of the top staff line. */
  staffTop: number;
  staffBottom: number;
  clefBottomStep: number;
}

export interface LayoutNoteSegment {
  note: ScoreNote;
  partId: string;
  partIndex: number;
  measureIndex: number;
  systemIndex: number;
  /** Duration of this drawn segment (after barline splitting). */
  segment: DurationSegment;
  /** Display beat of this segment. */
  beat: number;
  x: number;
  y: number;
  staffStep: number;
  spelled: ReturnType<typeof spellPitch>;
  accidental: boolean;
  ledgerLines: number[];
  stemUp: boolean;
  flags: number;
  hollow: boolean;
  dotCount: number;
  tieFromPrev: boolean;
  tieToNext: boolean;
  /** Stable key for React lists / hit targets. */
  key: string;
}

export interface LayoutSystem {
  index: number;
  y: number;
  height: number;
  startBeat: number;
  endBeat: number;
  measures: LayoutMeasure[];
  parts: LayoutPart[];
}

export interface ScoreLayout {
  width: number;
  height: number;
  systems: LayoutSystem[];
  notes: LayoutNoteSegment[];
  measuresPerSystem: number;
  /** Y position where note editing can resolve a pitch per staff. */
  parts: LayoutPart[];
  pageWidth: number;
}

function isHollowType(type: string): boolean {
  return type === "whole" || type === "half";
}

function clefStaffStep(bottomStep: number, pitchStep: number): number {
  return pitchStep - bottomStep;
}

function ledgerLinesForStep(staffStep: number): number[] {
  const lines: number[] = [];
  // Staff occupies steps 0..8. Ledger lines are needed above 10 or below -2.
  if (staffStep > 10) {
    for (let step = 12; step <= staffStep + (staffStep % 2 === 1 ? 1 : 0); step += 2) {
      lines.push(step);
    }
  } else if (staffStep < -2) {
    for (let step = -4; step >= staffStep - (staffStep % 2 === 0 ? 1 : 0); step -= 2) {
      lines.push(step);
    }
  }
  return lines;
}

/**
 * Splits a note at bar lines and then into notatable durations. A note that
 * crosses a bar line or needs two symbols is drawn as tied segments.
 */
export interface NotationSegment {
  beat: number;
  duration: number;
  type: string;
  dots: number;
  tieFromPrev: boolean;
  tieToNext: boolean;
}

/**
 * Splits a note at bar lines and then into notatable durations. A note that
 * crosses a bar line or needs two symbols is drawn as tied segments.
 */
export function notationSegmentsForNote(note: ScoreNote, sig: TimeSignature): NotationSegment[] {
  const perBar = beatsPerBar(sig);
  const out: NotationSegment[] = [];
  let beat = Math.max(0, note.beat);
  let remaining = Math.max(1 / 64, note.durationBeats);
  let guard = 0;
  while (remaining > 1e-6 && guard++ < 64) {
    const barStart = Math.floor(beat / perBar + 1e-9) * perBar;
    const barEnd = barStart + perBar;
    const inBar = Math.min(remaining, Math.max(1 / 64, barEnd - beat));
    const pieces = decomposeDuration(inBar);
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      const start = beat;
      beat += piece.durationBeats;
      remaining -= piece.durationBeats;
      out.push({
        beat: start,
        duration: piece.durationBeats,
        type: piece.type,
        dots: piece.dots,
        tieFromPrev: out.length > 0,
        tieToNext: remaining > 1e-6 || i < pieces.length - 1,
      });
    }
    if (out.length === 0) break;
  }
  return out;
}

export function layoutScore(score: Score, options: ScoreLayoutOptions = {}): ScoreLayout {
  const sig = normalizeTimeSignature(score.timeSignature);
  const perBar = beatsPerBar(sig);
  const bars = Math.max(1, score.bars);
  const measuresPerSystem = Math.max(1, Math.min(12, Math.round(options.measuresPerSystem || 4)));
  const pageWidth = Math.max(620, options.pageWidth || 1100);
  const systemWidth = pageWidth - PART_LABEL_WIDTH - SYSTEM_MARGIN * 2;
  const measureWidth = systemWidth / measuresPerSystem;
  const parts = score.parts.length > 0 ? score.parts : [];
  const partHeight = STAFF_HEIGHT + 34;
  const systemHeight = Math.max(96, 30 + parts.length * partHeight + 26);
  const topMargin = 96;
  const systemCount = Math.ceil(bars / measuresPerSystem);
  const height = topMargin + systemCount * systemHeight + 40;
  const alterByLetter = keySignatureAlterations(score.key.fifths);
  const systems: LayoutSystem[] = [];
  const layoutNotes: LayoutNoteSegment[] = [];

  for (let systemIndex = 0; systemIndex < systemCount; systemIndex++) {
    const startMeasure = systemIndex * measuresPerSystem;
    const endMeasure = Math.min(bars, startMeasure + measuresPerSystem);
    const systemY = topMargin + systemIndex * systemHeight;
    const systemStartBeat = startMeasure * perBar;
    const systemEndBeat = endMeasure * perBar;
    const measures: LayoutMeasure[] = [];
    for (let m = startMeasure; m < endMeasure; m++) {
      measures.push({
        index: m,
        startBeat: m * perBar,
        beats: perBar,
        x: SYSTEM_MARGIN + PART_LABEL_WIDTH + (m - startMeasure) * measureWidth,
        width: measureWidth,
      });
    }
    const layoutParts: LayoutPart[] = parts.map((part, partIndex) => {
      const staffTop = systemY + 26 + partIndex * partHeight;
      return {
        part,
        staffTop,
        staffBottom: staffTop + STAFF_HEIGHT,
        clefBottomStep: CLEF_BOTTOM_STEP[part.clef] ?? 30,
      };
    });

    for (let partIndex = 0; partIndex < parts.length; partIndex++) {
      const part = parts[partIndex];
      const layoutPart = layoutParts[partIndex];
      for (const note of part.notes) {
        if (note.beat + note.durationBeats <= systemStartBeat - 1e-9) continue;
        if (note.beat >= systemEndBeat - 1e-9) continue;
        const spelled = spellPitch(note.pitch, score.key.fifths);
        const expectedAlter = alterByLetter[spelled.letter] || 0;
        const staffStep = clefStaffStep(layoutPart.clefBottomStep, spelled.step);
        const stemUp = staffStep < 4;
        for (const segmentInfo of notationSegmentsForNote(note, sig)) {
          if (segmentInfo.beat + segmentInfo.duration <= systemStartBeat - 1e-9) continue;
          if (segmentInfo.beat >= systemEndBeat - 1e-9) continue;
          const measureIndex = Math.floor(segmentInfo.beat / perBar + 1e-9);
          const measure = measures.find((m) => m.index === measureIndex);
          if (!measure) continue;
          const inMeasure = Math.max(0, Math.min(measure.beats, segmentInfo.beat - measure.startBeat));
          const pad = 10;
          const usable = Math.max(8, measure.width - pad * 2);
          const x = measure.x + pad + (inMeasure / perBar) * usable;
          const y = layoutPart.staffBottom - staffStep * (STAFF_LINE_GAP / 2);
          const key = `${part.id}:${note.id}:${segmentInfo.beat.toFixed(4)}`;
          layoutNotes.push({
            note,
            partId: part.id,
            partIndex,
            measureIndex,
            systemIndex,
            segment: {
              durationBeats: segmentInfo.duration,
              type: segmentInfo.type,
              dots: segmentInfo.dots,
              tie: segmentInfo.tieToNext,
            },
            beat: segmentInfo.beat,
            x,
            y,
            staffStep,
            spelled,
            accidental:
              spelled.alter !== expectedAlter ||
              (expectedAlter === 0 && spelled.alter !== 0),
            ledgerLines: ledgerLinesForStep(staffStep),
            stemUp,
            flags: flagsForType(segmentInfo.type),
            hollow: isHollowType(segmentInfo.type),
            dotCount: segmentInfo.dots,
            tieFromPrev: segmentInfo.tieFromPrev,
            tieToNext: segmentInfo.tieToNext,
            key,
          });
        }
      }
    }

    systems.push({
      index: systemIndex,
      y: systemY,
      height: systemHeight,
      startBeat: systemStartBeat,
      endBeat: systemEndBeat,
      measures,
      parts: layoutParts,
    });
  }

  return {
    width: pageWidth,
    height,
    systems,
    notes: layoutNotes,
    measuresPerSystem,
    parts: systems[0]?.parts || [],
    pageWidth,
  };
}

/** All staff line Y positions (top to bottom) for a part in a system. */
export function staffLineYs(layoutPart: LayoutPart): number[] {
  return STAFF_LINES.map((line) => layoutPart.staffTop + line * STAFF_LINE_GAP);
}

/** Resolves an SVG Y coordinate to the nearest diatonic staff step. */
export function staffStepFromY(staffBottom: number, y: number): number {
  return Math.round((staffBottom - y) / (STAFF_LINE_GAP / 2));
}

/** Resolves a staff step back to a MIDI pitch for a clef (natural spelling). */
export function pitchFromStaffStep(staffStep: number, clef: ScoreClef): number {
  const bottomStep = CLEF_BOTTOM_STEP[clef] ?? 30;
  const absoluteStep = bottomStep + Math.round(staffStep);
  const octave = Math.floor(absoluteStep / 7);
  const letterIndex = ((absoluteStep % 7) + 7) % 7;
  const naturalPc = [0, 2, 4, 5, 7, 9, 11][letterIndex];
  return Math.max(0, Math.min(127, (octave + 1) * 12 + naturalPc));
}

/** Formats a layout beat as a 1-based bar:beat label. */
export function beatLabel(beat: number, sig: TimeSignature): string {
  const perBar = beatsPerBar(sig);
  const bar = Math.floor(Math.max(0, beat) / perBar + 1e-9) + 1;
  const inBar = Math.max(0, beat - (bar - 1) * perBar);
  const whole = Math.floor(inBar);
  const fraction = Math.round((inBar - whole) * 4);
  return fraction > 0 ? `${bar}:${whole + 1}.${fraction}` : `${bar}:${whole + 1}`;
}
