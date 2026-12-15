import { DawTrack, DrumLaneId, DrumStepGrid, SynthStep } from "../types";
import { GM_DRUM_LANES, MidiTrackSpec, ParsedMidi, SmfProject } from "../midi/smf";

const LANE_TO_GM: Record<DrumLaneId, number> = {
  kick: 36,
  sub808: 35,
  snare: 38,
  hatClosed: 42,
  hatOpen: 46,
  perc: 39,
};

const DEFAULT_BARS = 4;

function clampMidi(n: number): number {
  return Math.max(0, Math.min(127, Math.round(n)));
}

/**
 * Converts the live arrangement into an SMF project. Sampler events keep their
 * arbitrary beat positions; synth steps and drum grids are converted from
 * 16th-note steps. Drum tracks use GM channel 10 (index 9).
 */
export function arrangementToSmf(
  tracks: DawTrack[],
  bpm: number,
  ppq = 480
): SmfProject {
  const specs: MidiTrackSpec[] = [];
  let melodicChannel = 0;

  for (const track of tracks) {
    if (track.type === "drums" && track.drumGrid) {
      const notes: MidiTrackSpec["notes"] = [];
      for (const [lane, arr] of Object.entries(track.drumGrid) as Array<[DrumLaneId, boolean[]]>) {
        const gm = LANE_TO_GM[lane] ?? 39;
        arr.forEach((on, step) => {
          if (!on) return;
          notes.push({
            tick: Math.round(step * (ppq / 4)),
            durationTicks: Math.max(1, Math.round(ppq / 8)),
            midi: gm,
            velocity: 0.9,
            channel: 9,
          });
        });
      }
      if (notes.length > 0) specs.push({ name: track.name, channel: 9, notes });
      continue;
    }

    if (track.type === "synth" && Array.isArray(track.synthSteps) && track.synthSteps.length > 0) {
      const channel = melodicChannel % 9;
      melodicChannel++;
      specs.push({
        name: track.name,
        channel,
        notes: track.synthSteps.map((note) => ({
          tick: Math.round(note.step * (ppq / 4)),
          durationTicks: Math.max(1, Math.round((note.lengthSteps || 2) * (ppq / 4))),
          midi: clampMidi(note.midi),
          velocity: Math.max(0.01, Math.min(1, note.velocity ?? 0.85)),
          channel,
        })),
      });
      continue;
    }

    if (track.type === "sampler" && Array.isArray(track.events) && track.events.length > 0) {
      const channel = melodicChannel % 9;
      melodicChannel++;
      specs.push({
        name: track.name,
        channel,
        notes: track.events.map((ev) => ({
          // Chops are exported on a fixed middle-C-ish pitch plus the event's
          // chromatic offset, so the MIDI file documents the rhythm and tuning.
          tick: Math.round(ev.beatStart * ppq),
          durationTicks: Math.max(1, Math.round((ev.durationBeats || 0.5) * ppq)),
          midi: clampMidi(60 + (ev.chromaticOffset || 0)),
          velocity: Math.max(0.01, Math.min(1, ev.velocity ?? 1)),
          channel,
        })),
      });
    }
  }

  return { bpm, ppq, tracks: specs };
}

export interface MidiImportSummary {
  trackName: string;
  noteCount: number;
  skippedNotes: number;
  bpm: number;
  ppq: number;
}

/** Picks the most note-dense melodic track from a parsed file. */
export function pickMelodicTrack(parsed: ParsedMidi) {
  return [...parsed.tracks]
    .filter((t) => t.channel !== 9)
    .sort((a, b) => b.notes.length - a.notes.length)[0];
}

export function smfToSynthSteps(parsed: ParsedMidi, maxSteps = 512): { steps: SynthStep[]; summary: MidiImportSummary } {
  const track = pickMelodicTrack(parsed);
  const stepsPerQuarter = 4;
  if (!track) {
    return {
      steps: [],
      summary: { trackName: "", noteCount: 0, skippedNotes: 0, bpm: parsed.bpm, ppq: parsed.ppq },
    };
  }
  const raw = track.notes.map((n) => {
    const step = Math.round(n.tick / (parsed.ppq / stepsPerQuarter));
    return {
      step,
      midi: clampMidi(n.midi),
      velocity: Math.max(0.05, Math.min(1, n.velocity)),
      lengthSteps: Math.max(1, Math.round(n.durationTicks / (parsed.ppq / stepsPerQuarter))),
    };
  });
  const steps = raw.filter((s) => s.step >= 0 && s.step < maxSteps);
  return {
    steps,
    summary: {
      trackName: track.name,
      noteCount: steps.length,
      skippedNotes: raw.length - steps.length,
      bpm: parsed.bpm,
      ppq: parsed.ppq,
    },
  };
}

export function emptyDrumGrid(bars = DEFAULT_BARS): DrumStepGrid {
  const length = Math.max(16, Math.min(512, Math.max(1, bars) * 16));
  return {
    kick: Array(length).fill(false),
    sub808: Array(length).fill(false),
    snare: Array(length).fill(false),
    hatClosed: Array(length).fill(false),
    hatOpen: Array(length).fill(false),
    perc: Array(length).fill(false),
  };
}

export function smfToDrumGrid(
  parsed: ParsedMidi,
  bars = DEFAULT_BARS
): { grid: DrumStepGrid | null; summary: MidiImportSummary; unmapped: number } {
  const grid = emptyDrumGrid(bars);
  const limit = grid.kick.length;
  let mapped = 0;
  let unmapped = 0;
  let sourceName = "";
  // Prefer channel-10 tracks, but aggregate every drum track: many DAWs split
  // kick/snare/hats across separate MIDI tracks. If there is no channel 10 at
  // all, fall back to any note that maps to a GM percussion sound.
  const drumTracks = parsed.tracks.filter((t) => t.channel === 9 && t.notes.length > 0);
  const sourceTracks = drumTracks.length > 0 ? drumTracks : parsed.tracks;
  for (const track of sourceTracks) {
    for (const note of track.notes) {
      const lane = GM_DRUM_LANES[note.midi];
      if (!lane) {
        if (track.channel === 9) unmapped++;
        continue;
      }
      const step = Math.round(note.tick / (parsed.ppq / 4));
      if (step < 0 || step >= limit) {
        unmapped++;
        continue;
      }
      grid[lane][step] = true;
      mapped++;
      if (!sourceName) sourceName = track.name;
    }
  }
  return {
    grid: mapped > 0 ? grid : null,
    summary: { trackName: sourceName, noteCount: mapped, skippedNotes: unmapped, bpm: parsed.bpm, ppq: parsed.ppq },
    unmapped,
  };
}
