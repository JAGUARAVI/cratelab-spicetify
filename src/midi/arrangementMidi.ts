import { DrumLaneId, DrumStepGrid, Marker, SynthStep, TimeSignature, DawTrack, SequencerEvent } from "../types";
import { beatsPerBar, normalizeTimeSignature, stepsPerBar, totalBeats } from "../arrangement/meter";
import { DEFAULT_PPQ, SmfFile, SmfMarker, SmfNote, SmfTrack } from "./smf";
import { midiProgramForTrackInstrument } from "../instruments/midi";
import { expandSynthNote } from "../composition/performance";
/**
 * Arrangement <-> MIDI mapping for CrateLab.
 *
 * Export is symbolic: sampler chops become one MIDI note per slice (starting at
 * C1/36, transposed by the clip's chromatic offset) so the rhythmic placement
 * round-trips even though the source audio cannot travel inside a .mid file.
 * Drums use the General MIDI percussion map on channel 10; NovaSynth tracks
 * carry their real note numbers on channels 2..16.
 */

export const SAMPLER_EXPORT_BASE_NOTE = 36; // C1
export const GM_DRUM_CHANNEL = 9; // 0-based channel 10
export const DRUM_LANE_TO_GM: Record<DrumLaneId, number> = {
  kick: 36,
  sub808: 35,
  snare: 38,
  hatClosed: 42,
  hatOpen: 46,
  perc: 39,
};

const GM_TO_DRUM_LANE: Record<number, DrumLaneId> = {
  35: "sub808",
  36: "kick",
  37: "perc",
  38: "snare",
  39: "perc",
  40: "snare",
  41: "perc",
  42: "hatClosed",
  43: "perc",
  44: "hatClosed",
  45: "perc",
  46: "hatOpen",
  47: "perc",
  48: "perc",
  49: "hatOpen",
  50: "perc",
  51: "hatClosed",
  52: "perc",
  53: "perc",
  54: "perc",
  55: "perc",
  56: "perc",
  57: "perc",
  58: "perc",
  59: "perc",
  60: "perc",
  61: "perc",
  62: "perc",
  63: "perc",
  64: "perc",
  65: "perc",
  66: "perc",
  67: "perc",
  68: "perc",
  69: "perc",
  70: "perc",
  71: "perc",
  72: "perc",
  73: "perc",
  74: "perc",
  75: "perc",
  76: "perc",
  77: "perc",
  78: "perc",
  79: "perc",
  80: "perc",
  81: "perc",
};

export function drumLaneToMidiNote(lane: DrumLaneId): number {
  return DRUM_LANE_TO_GM[lane] ?? 39;
}

export function midiNoteToDrumLane(note: number): DrumLaneId | null {
  if (note in GM_TO_DRUM_LANE) return GM_TO_DRUM_LANE[note];
  if (note >= 27 && note <= 87) return "perc";
  return null;
}

export interface MidiExportState {
  bpm: number;
  bars: number;
  slices: { index: number }[];
  tracks: DawTrack[];
  timeSignature?: TimeSignature;
  markers?: Marker[];
  /** Optional tempo map (beats + BPM). Defaults to a single project tempo at tick 0. */
  tempoMap?: { beat: number; bpm: number; curve?: "linear" | "step" }[];
  /** Skip muted tracks / muted bars (default true). */
  respectMute?: boolean;
  /** Include a conductor track with tempo + time signature (default true). */
  conductorTrack?: boolean;
  ppq?: number;
}

export interface MidiExportResult {
  file: SmfFile;
  /** Number of notes written per exported track. */
  trackNotes: Record<string, number>;
  warnings: string[];
}

/**
 * Render the current arrangement to a standard MIDI file (format 1 with a
 * conductor track). Tempo, meter, markers and per-track names are preserved.
 */
export function buildArrangementSmf(state: MidiExportState): MidiExportResult {
  const ppq = Math.max(24, Math.min(9600, Math.round(state.ppq || DEFAULT_PPQ)));
  const sig = normalizeTimeSignature(state.timeSignature);
  const perBar = beatsPerBar(sig);
  const steps = stepsPerBar(sig);
  const bars = Math.max(1, Math.round(state.bars || 1));
  const ticksPerBeat = ppq;
  const ticksPerStep = ppq / 4;
  const warnings: string[] = [];
  const trackNotes: Record<string, number> = {};

  const tracks: SmfTrack[] = [];
  const bpm = Math.max(20, Math.min(300, state.bpm || 94));

  if (state.conductorTrack !== false) {
    const markers: SmfMarker[] = (state.markers || [])
      .slice()
      .sort((a, b) => a.beat - b.beat)
      .map((m) => ({
        tick: Math.round(m.beat * ticksPerBeat),
        name: m.kind === "section" ? `[${m.name}]` : m.name,
      }));
    const sortedTempoMap =
      state.tempoMap && state.tempoMap.length > 0
        ? [...state.tempoMap].sort((a, b) => a.beat - b.beat)
        : [{ beat: 0, bpm }];
    const tempoEvents: Array<{ beat: number; bpm: number }> = [];
    for (let i = 0; i < sortedTempoMap.length; i++) {
      const point = sortedTempoMap[i];
      const previous = i > 0 ? sortedTempoMap[i - 1] : null;
      const curve = (point as { curve?: string }).curve === "linear" ? "linear" : "step";
      if (
        curve === "linear" &&
        previous &&
        point.beat > previous.beat + 1e-9 &&
        Math.abs(point.bpm - previous.bpm) > 1e-6
      ) {
        // MIDI has no "tempo ramp" event: write intermediate tempo events along
        // the linear segment so a DAW reproduces the accelerando/ritardando.
        const span = point.beat - previous.beat;
        const steps = Math.max(1, Math.ceil(span * 4));
        for (let step = 0; step <= steps; step++) {
          const t = step / steps;
          const beat = previous.beat + span * t;
          const value = previous.bpm + (point.bpm - previous.bpm) * t;
          tempoEvents.push({ beat, bpm: value });
        }
      } else {
        tempoEvents.push({ beat: point.beat, bpm: point.bpm });
      }
    }
    const tempos = tempoEvents
      .sort((a, b) => a.beat - b.beat)
      .filter((event, index, list) => {
        if (index === 0) return true;
        const previous = list[index - 1];
        return Math.abs(previous.beat - event.beat) > 1e-9 || Math.abs(previous.bpm - event.bpm) > 1e-6;
      })
      .map((t) => ({
        tick: Math.max(0, Math.round(t.beat * ticksPerBeat)),
        bpm: Math.max(20, Math.min(300, Math.round(t.bpm * 1000) / 1000 || bpm)),
      }));
    tracks.push({
      index: 0,
      name: "CrateLab Conductor",
      notes: [],
      tempos,
      timeSignatures: [{ tick: 0, numerator: sig.numerator, denominator: sig.denominator }],
      markers,
      programChanges: [],
    });
  }

  const hasSolo = state.tracks.some((t) => t.solo);
  let nextChannel = 0;
  let melodicChannelCount = 0;
  const allocChannel = (): number => {
    for (let i = 0; i < 16; i++) {
      const candidate = nextChannel;
      nextChannel = (nextChannel + 1) % 16;
      if (candidate !== GM_DRUM_CHANNEL) return candidate;
    }
    return 0;
  };

  for (const track of state.tracks) {
    if (state.respectMute !== false) {
      if (track.muted) continue;
      if (hasSolo && !track.solo) continue;
    }
    const mutedBars = new Set(state.respectMute === false ? [] : track.mutedBars || []);
    const notes: SmfNote[] = [];
    const programChanges: SmfTrack["programChanges"] = [];
    let ch = GM_DRUM_CHANNEL;
    if (track.type !== "drums") {
      ch = allocChannel();
      melodicChannelCount += 1;
      const program = midiProgramForTrackInstrument(track.instrument);
      if (program !== undefined) {
        programChanges.push({ tick: 0, channel: ch, program: Math.max(0, Math.min(127, Math.round(program))) });
      }
    }

    if (track.type === "sampler") {
      for (const ev of track.events || []) {
        if (ev.beatStart >= bars * perBar - 1e-6) continue;
        if (mutedBars.has(Math.floor(ev.beatStart / perBar))) continue;
        const note = Math.max(
          0,
          Math.min(127, SAMPLER_EXPORT_BASE_NOTE + (ev.sliceIndex || 0) + (ev.chromaticOffset || 0))
        );
        notes.push({
          tick: Math.round(ev.beatStart * ticksPerBeat),
          durationTicks: Math.max(1, Math.round(ev.durationBeats * ticksPerBeat)),
          note,
          velocity: Math.max(1, Math.min(127, Math.round((ev.velocity ?? 1) * (ev.gain ?? 1) * 127))),
          channel: ch,
        });
      }
    } else if (track.type === "drums" && track.drumGrid) {
      const muted = new Set(track.mutedDrums || []);
      const total = totalBeats(bars, sig);
      for (let b = 0; b < bars; b++) {
        if (mutedBars.has(b)) continue;
        for (let s = 0; s < steps; s++) {
          const beat = b * perBar + s / 4;
          if (beat >= total) break;
          for (const lane of Object.keys(track.drumGrid) as DrumLaneId[]) {
            if (muted.has(lane)) continue;
            const arr = track.drumGrid[lane];
            if (!arr || arr.length === 0) continue;
            const index = (b * steps + s) % arr.length;
            const cell = arr[index];
            if (!cell) continue;
            const dynamics = track.drumDynamics?.[lane];
            const velArr = dynamics?.velocity;
            const offsetArr = dynamics?.offsetSteps;
            const probabilityArr = dynamics?.probability;
            const probability =
              probabilityArr && probabilityArr.length > 0
                ? probabilityArr[index % probabilityArr.length]
                : 1;
            if (probability <= 0) continue;
            const velocity =
              velArr && velArr.length > 0
                ? Math.round(127 * Math.max(0.02, Math.min(1, velArr[index % velArr.length])))
                : 100;
            const offsetTicks = Math.round(
              (offsetArr && offsetArr.length > 0
                ? offsetArr[index % offsetArr.length]
                : 0) * ticksPerStep
            );
            notes.push({
              tick: Math.max(0, Math.round(beat * ticksPerBeat) + offsetTicks),
              durationTicks: Math.max(1, Math.round(ticksPerStep / 2)),
              note: drumLaneToMidiNote(lane),
              velocity,
              channel: GM_DRUM_CHANNEL,
            });
          }
        }
      }
    } else if (track.type === "synth") {
      for (const step of track.synthSteps || []) {
        const beat = step.step * 0.25;
        if (beat >= bars * perBar) continue;
        if (mutedBars.has(Math.floor(beat / perBar))) continue;
        for (const hit of expandSynthNote(step, track.id, step.step)) {
          const hitBeat = beat + hit.offsetSteps * 0.25;
          if (hitBeat < 0 || hitBeat >= bars * perBar) continue;
          notes.push({
            tick: Math.max(0, Math.round(hitBeat * ticksPerBeat)),
            durationTicks: Math.max(1, Math.round(hit.lengthSteps * ticksPerStep)),
            note: Math.max(0, Math.min(127, Math.round(hit.midi))),
            velocity: Math.max(1, Math.min(127, Math.round(hit.velocity * 127))),
            channel: ch,
          });
        }
      }
    }

    if (notes.length === 0) continue;
    tracks.push({
      index: tracks.length,
      name: track.name || `${track.type} ${tracks.length}`,
      channel: ch,
      notes,
      tempos: [],
      timeSignatures: [],
      markers: [],
      programChanges,
      sourceTrackId: track.id,
    });
    trackNotes[track.name || track.id] = notes.length;
  }

  if (tracks.length === 0) warnings.push("Arrangement has no audible notes to export");
  if (melodicChannelCount > 15) {
    warnings.push(
      `${melodicChannelCount} melodic tracks exceed the 15 available MIDI channels; some channels are shared`
    );
  }
  if ((state.tracks || []).some((t) => t.type === "sampler")) {
    warnings.push(
      "Sampler tracks export as slice-keyed notes (C1 + slice index); audio content itself is not embedded in MIDI."
    );
  }

  return {
    file: { format: (tracks.length > 1 ? 1 : 0) as 0 | 1, ppq, tracks, warnings: [] },
    trackNotes,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Import plan
// ---------------------------------------------------------------------------

export interface MidiImportPlan {
  bpm?: number;
  /** All tempo changes found, expressed in beats (playback still uses the first). */
  tempoMap: { beat: number; bpm: number }[];
  timeSignature?: TimeSignature;
  bars: number;
  markers: { beat: number; name: string; kind: "marker" | "section" }[];
  synthTracks: { name: string; steps: SynthStep[]; channel: number; program?: number }[];
  drumTracks: { name: string; grid: DrumStepGrid; bars: number }[];
  warnings: string[];
  stats: { notes: number; importedNotes: number; droppedNotes: number; tracks: number };
}

export interface MidiImportOptions {
  /** Cap on imported length (default 128 bars, the sequencer maximum). */
  maxBars?: number;
  /** Fallback tempo when the file has none. */
  defaultBpm?: number;
  /** Force a file to be interpreted as drums (single-track/format 0 files). */
  forceDrums?: boolean;
  /** Meter used when the file contains no time-signature meta event. */
  fallbackTimeSignature?: TimeSignature;
}

/**
 * Turn a parsed SMF into CrateLab material: NovaSynth note lists, a drum grid,
 * tempo/meter/markers, and a warning list for anything dropped. Never mutates
 * project state — the caller decides how to merge the plan.
 */
export function planMidiImport(file: SmfFile, options: MidiImportOptions = {}): MidiImportPlan {
  const maxBars = Math.max(1, Math.min(128, options.maxBars ?? 128));
  const warnings = [...file.warnings];

  const tempos = file.tracks.flatMap((t) => t.tempos).sort((a, b) => a.tick - b.tick);
  const timeSigs = file.tracks.flatMap((t) => t.timeSignatures).sort((a, b) => a.tick - b.tick);
  const bpm = tempos[0]?.bpm;
  if (tempos.length > 1) {
    warnings.push(
      `${tempos.length} tempo changes found; notes keep their beat positions and the tempo events import as a step tempo map`
    );
  }
  if (file.format === 2) {
    warnings.push("Format 2 MIDI stores independent patterns; imported tracks start together at bar 1");
  }
  const timeSignature = timeSigs[0]
    ? normalizeTimeSignature({ numerator: timeSigs[0].numerator, denominator: timeSigs[0].denominator })
    : options.fallbackTimeSignature
      ? normalizeTimeSignature(options.fallbackTimeSignature)
      : undefined;
  const sig = normalizeTimeSignature(timeSignature);
  const perBar = beatsPerBar(sig);
  const steps = stepsPerBar(sig);

  const markers: MidiImportPlan["markers"] = [];
  const smpteTempo = bpm ?? options.defaultBpm ?? 120;
  const ppq = Math.max(1, file.ppq || 480);
  const tickToBeat = (tick: number): number => {
    if (file.smpte) {
      const fps = file.smpteFps || 30;
      const tpf = file.ticksPerFrame || 80;
      // SMPTE ticks are absolute time; convert seconds -> beats at the file tempo.
      return (tick / (fps * tpf)) * (smpteTempo / 60);
    }
    return tick / ppq;
  };
  for (const track of file.tracks) {
    for (const m of track.markers) {
      const beat = Math.max(0, tickToBeat(m.tick));
      const isSection = /^\[.*\]$/.test(m.name) || /intro|verse|chorus|drop|bridge|outro|hook/i.test(m.name);
      markers.push({
        beat: Math.max(0, beat),
        name: m.name.replace(/^\[|\]$/g, ""),
        kind: isSection ? "section" : "marker",
      });
    }
  }
  markers.sort((a, b) => a.beat - b.beat);

  const synthTracks: MidiImportPlan["synthTracks"] = [];
  const drumTracks: MidiImportPlan["drumTracks"] = [];
  let importedNotes = 0;
  let droppedNotes = 0;
  let offGrid = 0;
  let totalNotes = 0;

  const tickToStep = (tick: number) => tickToBeat(tick) * 4;

  for (const track of file.tracks) {
    if (track.notes.length === 0) continue;
    const noteChannels = new Set(track.notes.map((n) => n.channel));
    // A track is percussion-only when every note is on the GM drum channel.
    // Multi-channel (format 0) tracks must be split per channel instead: keying
    // the whole track from `track.channel` misclassified merged songs whose
    // first event happened to be a drum hit.
    const percussive =
      options.forceDrums || (noteChannels.size === 1 && noteChannels.has(GM_DRUM_CHANNEL));
    const byChannel = new Map<number, SmfNote[]>();
    for (const note of track.notes) {
      const isDrumChannel = note.channel === GM_DRUM_CHANNEL;
      const key = percussive || isDrumChannel ? GM_DRUM_CHANNEL : note.channel;
      const list = byChannel.get(key) || [];
      list.push(note);
      byChannel.set(key, list);
    }

    for (const [channel, notes] of byChannel) {
      totalNotes += notes.length;
      if (channel === GM_DRUM_CHANNEL) {
        const used = notes
          .map((n) => {
            const lane = midiNoteToDrumLane(n.note);
            if (!lane) droppedNotes++;
            return lane;
          })
          .filter((l): l is DrumLaneId => Boolean(l));
        if (used.length === 0) continue;
        const maxStep = notes.reduce((max, n) => Math.max(max, Math.round(tickToStep(n.tick))), 0);
        const barsUsed = Math.max(1, Math.min(maxBars, Math.ceil((maxStep + 1) / steps)));
        const grid: DrumStepGrid = {
          kick: new Array(barsUsed * steps).fill(false),
          sub808: new Array(barsUsed * steps).fill(false),
          snare: new Array(barsUsed * steps).fill(false),
          hatClosed: new Array(barsUsed * steps).fill(false),
          hatOpen: new Array(barsUsed * steps).fill(false),
          perc: new Array(barsUsed * steps).fill(false),
        };
        for (const note of notes) {
          const lane = midiNoteToDrumLane(note.note);
          if (!lane) continue;
          const step = Math.round(tickToStep(note.tick));
          if (step < 0 || step >= barsUsed * steps) {
            droppedNotes++;
            continue;
          }
          grid[lane][step] = true;
          importedNotes++;
        }
        drumTracks.push({
          name: track.name || (drumTracks.length === 0 ? "Imported Drums" : `Imported Drums ${drumTracks.length + 1}`),
          grid,
          bars: barsUsed,
        });
        continue;
      }

      const targetBars = Math.max(
        1,
        Math.min(
          maxBars,
          Math.ceil(
            (notes.reduce((max, n) => Math.max(max, Math.round(tickToStep(n.tick))), 0) + 1) / steps
          )
        )
      );
      const dedupe = new Map<string, SynthStep>();
      for (const note of notes) {
        if (note.note < 12 || note.note > 108) {
          droppedNotes++;
          continue;
        }
        const rawStep = tickToStep(note.tick);
        const step = Math.round(rawStep);
        if (Math.abs(rawStep - step) > 0.2) offGrid++;
        if (step < 0 || step >= targetBars * steps) {
          droppedNotes++;
          continue;
        }
        const lengthSteps = Math.max(1, Math.round(tickToStep(note.durationTicks)));
        const key = `${step}:${note.note}`;
        const existing = dedupe.get(key);
        const velocity = Math.max(0.05, Math.min(1, note.velocity / 127));
        if (!existing) {
          dedupe.set(key, { step, midi: note.note, velocity, lengthSteps });
          importedNotes++;
        } else if (velocity > existing.velocity) {
          existing.velocity = velocity;
        }
      }
      if (dedupe.size === 0) continue;
      const name =
        track.name ||
        (synthTracks.length === 0 ? "Imported MIDI" : `Imported MIDI ${synthTracks.length + 1}`);
      // Program changes can live on the same track (format 1) or on a shared
      // conductor/merged track (format 0): search both, earliest tick first.
      const programChangesForChannel = [
        ...track.programChanges.filter((pc) => pc.channel === channel),
        ...file.tracks
          .filter((candidate) => candidate !== track)
          .flatMap((candidate) => candidate.programChanges.filter((pc) => pc.channel === channel)),
      ].sort((a, b) => a.tick - b.tick);
      synthTracks.push({
        name,
        channel,
        steps: Array.from(dedupe.values()).sort((a, b) => a.step - b.step || a.midi - b.midi),
        ...(programChangesForChannel.length > 0
          ? { program: programChangesForChannel[0].program }
          : {}),
      });
    }
  }

  // Arrangement length: cover every imported note plus anything already in use.
  let maxBeat = 0;
  for (const st of synthTracks) for (const n of st.steps) maxBeat = Math.max(maxBeat, n.step * 0.25 + (n.lengthSteps ?? 1) * 0.25);
  for (const dt of drumTracks) maxBeat = Math.max(maxBeat, dt.bars * perBar);
  for (const m of markers) maxBeat = Math.max(maxBeat, m.beat);
  const bars = Math.max(1, Math.min(maxBars, Math.ceil(maxBeat / perBar - 1e-6)));

  if (offGrid > 0) {
    warnings.push(`${offGrid} note(s) were not on the 16th grid and were quantized`);
  }
  if (droppedNotes > 0) {
    warnings.push(`${droppedNotes} note(s) were outside the supported range/length and skipped`);
  }
  if (synthTracks.length === 0 && drumTracks.length === 0) {
    warnings.push("No importable notes found (only MIDI CC/meta events?)");
  }
  const bpmOut = bpm ?? options.defaultBpm;
  if (!bpm) warnings.push("No tempo event found; keeping the project tempo");

  return {
    bpm: bpmOut,
    tempoMap: tempos.map((t) => ({ beat: tickToBeat(t.tick), bpm: t.bpm })),
    timeSignature,
    bars,
    markers,
    synthTracks,
    drumTracks,
    warnings,
    stats: { notes: totalNotes, importedNotes, droppedNotes, tracks: file.tracks.length },
  };
}

/** Convert a sampler clip to a note number (kept next to the export mapping). */
export function samplerEventToMidiNote(ev: SequencerEvent): number {
  return Math.max(0, Math.min(127, SAMPLER_EXPORT_BASE_NOTE + (ev.sliceIndex || 0) + (ev.chromaticOffset || 0)));
}
