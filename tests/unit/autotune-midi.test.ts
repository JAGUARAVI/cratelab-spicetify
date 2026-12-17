import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_AUTOTUNE_MIDI_SETTINGS,
  analyseAutotuneMidiNote,
  autotuneEffectiveStrength,
  autotuneMidiScaleLabel,
  autotuneMidiTarget,
  buildTargetTimelineFromSamplerEvents,
  buildTargetTimelineFromSynthSteps,
  buildTargetTimelineFromTrack,
  normalizeTargetNotes,
  parseTargetTimeline,
  samplerEventMidi,
  samplerEventWithMidi,
  sanitizeAutotuneMidiSettings,
  serializeTargetTimeline,
  snapAutotuneMidiNote,
  snapAutotuneSamplerEvents,
  snapAutotuneSynthSteps,
  synthStepKey,
  targetMidiAtBeat,
  targetNoteAtBeat,
  targetNoteLabel,
  targetTimelineDurationBeats,
  targetTransitionAtBeat,
  chordPitchClassesFromNotes,
} from "../../src/autotune/midi";
import {
  autotuneMidiFollowStore,
  autotuneMidiFollowTargetAtBeat,
  autotuneMidiFollowTransitionAtBeat,
  buildMidiFollowNotes,
  clearAutotuneMidiFollow,
  resetAutotuneMidiFollow,
  setAutotuneMidiFollowFromTrack,
} from "../../src/autotune/midiFollow";
import type { DawTrack, SequencerEvent, SynthStep } from "../../src/types";
import { midiTargetAtBeat } from "../../src/autotune/types";

const C_MAJOR = sanitizeAutotuneMidiSettings({
  mode: "scale",
  key: 0,
  scale: "major",
  strength: 1,
  rangeSemitones: 2,
  humanize: 0,
  transitionMs: 32,
});

function steps(): SynthStep[] {
  return [
    { step: 0, midi: 61, velocity: 0.8, lengthSteps: 4 },
    { step: 4, midi: 63, velocity: 0.5, lengthSteps: 2 },
    { step: 8, midi: 65, velocity: 0.7, lengthSteps: 1 },
  ];
}

function samplerEvents(): SequencerEvent[] {
  return [
    { id: "e1", sliceIndex: 0, beatStart: 0, durationBeats: 1, chromaticOffset: 1, velocity: 0.8 },
    { id: "e2", sliceIndex: 1, beatStart: 2, durationBeats: 1, chromaticOffset: -1, velocity: 0.7 },
  ];
}

function synthTrack(): DawTrack {
  return {
    id: "t1",
    name: "Keys",
    type: "synth",
    color: "#38bdf8",
    volume: 0.7,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    synthSteps: steps(),
  };
}

// ---------------------------------------------------------------------------
// Target selection and scale/chord awareness
// ---------------------------------------------------------------------------

test("autotune target selects the nearest scale note with upward ties", () => {
  // C#4 is one semitone from C and D in C major; ties resolve upward.
  assert.equal(autotuneMidiTarget(61, C_MAJOR), 62);
  // D#4 is one semitone from D and E; ties resolve upward.
  assert.equal(autotuneMidiTarget(63, C_MAJOR), 64);
  // D4 is already in the scale.
  assert.equal(autotuneMidiTarget(62, C_MAJOR), 62);
  // Scale degrees are preserved across octaves.
  assert.equal(autotuneMidiTarget(73.2, C_MAJOR), 74);
});

test("chord tones are additional targets and win exact ties", () => {
  const withChord = sanitizeAutotuneMidiSettings({ ...C_MAJOR, chordPitchClasses: [1] });
  // C# is not in C major, but it is a chord tone: leave it alone.
  assert.equal(autotuneMidiTarget(61, withChord), 61);
  // A note that is exactly between the scale and chord target prefers the chord.
  const tie = sanitizeAutotuneMidiSettings({
    ...C_MAJOR,
    key: 0,
    scale: "major",
    chordPitchClasses: [1],
  });
  assert.equal(autotuneMidiTarget(61, tie), 61);
});

test("chord tone bias pulls notes toward borrowed chords without changing scale-only mode", () => {
  // F4 is in C major (distance 0). With an E chord tone and bias 2, E (one
  // semitone below) becomes the target.
  const biased = sanitizeAutotuneMidiSettings({
    ...C_MAJOR,
    chordPitchClasses: [4],
    chordToneBias: 2,
  });
  assert.equal(autotuneMidiTarget(65, biased), 64);
  // Without chord awareness the scale target wins.
  assert.equal(autotuneMidiTarget(65, C_MAJOR), 65);
  // Bias 0 keeps the closer scale tone.
  const noBias = sanitizeAutotuneMidiSettings({ ...C_MAJOR, chordPitchClasses: [4] });
  assert.equal(autotuneMidiTarget(65, noBias), 65);
});

test("chromatic mode and out-of-range notes are left alone", () => {
  const chromatic = sanitizeAutotuneMidiSettings({ ...C_MAJOR, mode: "chromatic" });
  assert.equal(autotuneMidiTarget(61, chromatic), null);
  assert.equal(snapAutotuneMidiNote(61, chromatic), 61);
  assert.equal(analyseAutotuneMidiNote(61, chromatic).reason, "chromatic");

  const narrow = sanitizeAutotuneMidiSettings({ ...C_MAJOR, rangeSemitones: 0.5 });
  assert.equal(autotuneMidiTarget(61, narrow), null);
  assert.equal(snapAutotuneMidiNote(61, narrow), 61);
  assert.equal(analyseAutotuneMidiNote(61, narrow).reason, "out-of-range");
});

// ---------------------------------------------------------------------------
// Strength / range / humanize
// ---------------------------------------------------------------------------

test("strength interpolates the correction and keeps 50% neutral", () => {
  const half = sanitizeAutotuneMidiSettings({ ...C_MAJOR, strength: 0.5 });
  assert.equal(snapAutotuneMidiNote(61, half), 61); // tie keeps the original
  const justOverHalf = sanitizeAutotuneMidiSettings({ ...C_MAJOR, strength: 0.51 });
  assert.equal(snapAutotuneMidiNote(61, justOverHalf), 62);
  const none = sanitizeAutotuneMidiSettings({ ...C_MAJOR, strength: 0 });
  assert.equal(snapAutotuneMidiNote(61, none), 61);
  const full = sanitizeAutotuneMidiSettings({ ...C_MAJOR, strength: 1 });
  assert.equal(snapAutotuneMidiNote(61, full), 62);
});

test("strength is symmetric when the target is below the note", () => {
  const biased = sanitizeAutotuneMidiSettings({
    ...C_MAJOR,
    chordPitchClasses: [4],
    chordToneBias: 2,
    strength: 0.5,
  });
  // F4 -> E4 (below). A 50% correction is a tie, so the original stays.
  assert.equal(snapAutotuneMidiNote(65, biased), 65);
  const over = sanitizeAutotuneMidiSettings({ ...biased, strength: 0.6 });
  assert.equal(snapAutotuneMidiNote(65, over), 64);
});

test("correction range rejects notes that would move too far", () => {
  const wide = sanitizeAutotuneMidiSettings({ ...C_MAJOR, rangeSemitones: 2 });
  const narrow = sanitizeAutotuneMidiSettings({ ...C_MAJOR, rangeSemitones: 0.5 });
  assert.equal(snapAutotuneMidiNote(61, wide), 62);
  assert.equal(snapAutotuneMidiNote(61, narrow), 61);
  assert.equal(analyseAutotuneMidiNote(61, wide).distance, 1);
});

test("humanize is deterministic and relaxes sustained notes", () => {
  const humanized = sanitizeAutotuneMidiSettings({
    ...C_MAJOR,
    strength: 1,
    humanize: 1,
  });
  const sustained = { step: 0, startBeat: 0, midi: 61, durationBeats: 4 };
  const short = { step: 4, startBeat: 1, midi: 63, durationBeats: 0.25 };

  const effectiveSustained = autotuneEffectiveStrength(humanized, sustained);
  const effectiveShort = autotuneEffectiveStrength(humanized, short);
  assert.ok(effectiveSustained < 0.5, `sustained ${effectiveSustained}`);
  assert.ok(effectiveShort > 0.5, `short ${effectiveShort}`);

  // Sustained notes are left alone at maximum humanize; short notes still snap.
  assert.equal(snapAutotuneMidiNote(61, humanized, sustained), 61);
  assert.equal(snapAutotuneMidiNote(63, humanized, short), 64);

  // Identical inputs produce identical results (no Math.random anywhere).
  assert.equal(
    autotuneEffectiveStrength(humanized, sustained),
    autotuneEffectiveStrength(humanized, sustained)
  );
  assert.equal(
    snapAutotuneMidiNote(61, humanized, sustained),
    snapAutotuneMidiNote(61, humanized, sustained)
  );
  // Humanize 0 is exactly the configured strength.
  assert.equal(
    autotuneEffectiveStrength({ strength: 0.8, humanize: 0 }, sustained),
    0.8
  );
  // Zero strength can never be lifted by humanize jitter.
  assert.equal(
    autotuneEffectiveStrength({ strength: 0, humanize: 1 }, sustained),
    0
  );
});

// ---------------------------------------------------------------------------
// Synth transforms, collision handling and undo
// ---------------------------------------------------------------------------

test("synth scale-snap transforms a whole track deterministically without mutating input", () => {
  const input = steps();
  const snapshot = input.map((n) => ({ ...n, ...(n.pitchCurve ? { pitchCurve: n.pitchCurve.slice() } : {}) }));
  const result = snapAutotuneSynthSteps(input, C_MAJOR, { scope: "track" });

  assert.deepEqual(input, snapshot, "input must not be mutated");
  assert.equal(result.changed, 2);
  assert.equal(result.examined, 3);
  assert.equal(result.inTune, 1);
  assert.deepEqual(
    result.after.map((n) => [n.step, n.midi]),
    [
      [0, 62],
      [4, 64],
      [8, 65],
    ]
  );
  // The `before` snapshot is a real undo payload.
  assert.deepEqual(result.before, snapshot);

  const again = snapAutotuneSynthSteps(input, C_MAJOR, { scope: "track" });
  assert.deepEqual(again.after, result.after);
  assert.deepEqual(again.selection, result.selection);
});

test("synth apply is undoable by restoring the before snapshot", () => {
  const original = steps();
  const result = snapAutotuneSynthSteps(original, C_MAJOR, { scope: "track" });
  // Simulate the DAW undo stack: the track holds `after`, undo restores `before`.
  let trackNotes = result.after;
  assert.notDeepEqual(
    trackNotes.map((n) => n.midi),
    original.map((n) => n.midi)
  );
  trackNotes = result.before;
  assert.deepEqual(trackNotes, original);
  assert.notEqual(result.before, original, "the snapshot must not alias live state");
});

test("sampler apply exposes a before/after payload for the arrangement undo stack", () => {
  const original = samplerEvents();
  const result = snapAutotuneSamplerEvents(original, C_MAJOR, { scope: "track" });
  assert.deepEqual(result.before, original);
  assert.notEqual(result.after, result.before);
  assert.equal(result.after[0].chromaticOffset, 2);
  assert.equal(result.before[0].chromaticOffset, 1);
});

test("selection scope only transforms selected notes and returns new selection keys", () => {
  const input = steps();
  const result = snapAutotuneSynthSteps(input, C_MAJOR, {
    scope: "selection",
    selection: new Set([synthStepKey(input[0])]),
  });
  assert.equal(result.changed, 1);
  assert.equal(result.examined, 1);
  assert.deepEqual(
    result.after.map((n) => [n.step, n.midi]),
    [
      [0, 62],
      [4, 63],
      [8, 65],
    ]
  );
  assert.deepEqual(Array.from(result.selection), ["0:62"]);
});

test("selected notes win collisions with unselected notes", () => {
  const input: SynthStep[] = [
    { step: 0, midi: 61, velocity: 0.4, lengthSteps: 2 },
    { step: 0, midi: 62, velocity: 0.9, lengthSteps: 4 },
  ];
  const result = snapAutotuneSynthSteps(input, C_MAJOR, {
    scope: "selection",
    selection: new Set(["0:61"]),
  });
  assert.equal(result.after.length, 1);
  assert.equal(result.after[0].step, 0);
  assert.equal(result.after[0].midi, 62);
  // The louder/longer unselected note's musical weight is preserved.
  assert.equal(result.after[0].velocity, 0.9);
  assert.equal(result.after[0].lengthSteps, 4);
});

test("slide targets are snapped with the note and removed when they become a no-op", () => {
  const input: SynthStep[] = [
    { step: 0, midi: 61, velocity: 0.8, lengthSteps: 4, slideToMidi: 63, slideCurve: "exp" },
  ];
  const result = snapAutotuneSynthSteps(input, C_MAJOR, { scope: "track" });
  assert.equal(result.after[0].midi, 62);
  assert.equal(result.after[0].slideToMidi, 64);

  const noop: SynthStep[] = [
    { step: 0, midi: 61, velocity: 0.8, lengthSteps: 4, slideToMidi: 61, slideCurve: "exp" },
  ];
  const noopResult = snapAutotuneSynthSteps(noop, C_MAJOR, { scope: "track" });
  assert.equal(noopResult.after[0].midi, 62);
  assert.equal(noopResult.after[0].slideToMidi, undefined);
  assert.equal(noopResult.after[0].slideCurve, undefined);
});

// ---------------------------------------------------------------------------
// Sampler transforms
// ---------------------------------------------------------------------------

test("sampler chromatic offsets use the C4 MIDI identity and snap deterministically", () => {
  const events = samplerEvents();
  assert.equal(samplerEventMidi(events[0]), 61);
  assert.equal(samplerEventMidi(events[1]), 59);
  assert.equal(samplerEventWithMidi(events[0], 64).chromaticOffset, 4);

  const result = snapAutotuneSamplerEvents(events, C_MAJOR, { scope: "track" });
  assert.equal(result.changed, 1);
  assert.equal(result.after[0].chromaticOffset, 2); // C#4 -> D4
  assert.equal(result.after[1].chromaticOffset, -1); // B3 is in C major
  assert.deepEqual(events[0].chromaticOffset, 1, "input must not be mutated");
});

test("sampler selection only rewrites the chosen clip ids", () => {
  const events = samplerEvents();
  const result = snapAutotuneSamplerEvents(events, C_MAJOR, {
    scope: "selection",
    selection: new Set(["e1"]),
  });
  assert.equal(result.changed, 1);
  assert.equal(result.after[0].chromaticOffset, 2);
  assert.equal(result.after[1].chromaticOffset, -1);
  assert.deepEqual(Array.from(result.selection), ["e1"]);
});

// ---------------------------------------------------------------------------
// MIDI target timelines
// ---------------------------------------------------------------------------

test("target timelines are built from real notes only", () => {
  const notes = buildTargetTimelineFromSynthSteps(steps(), { transitionMs: 32 });
  assert.equal(notes.length, 3);
  assert.deepEqual(
    notes.map((n) => [n.startBeat, n.midi, n.durationBeats]),
    [
      [0, 61, 1],
      [1, 63, 0.5],
      [2, 65, 0.25],
    ]
  );
  assert.ok(notes.every((n) => n.source === "synth"));

  assert.deepEqual(buildTargetTimelineFromSynthSteps([]), []);
  const drums = buildTargetTimelineFromTrack({
    id: "d1",
    type: "drums",
    synthSteps: [],
    events: [],
  });
  assert.deepEqual(drums.notes, []);
  assert.equal(drums.source, "empty");
});

test("target lookup follows the active note and matches the shared helper", () => {
  const notes = buildTargetTimelineFromSynthSteps(steps());
  assert.equal(targetMidiAtBeat(notes, 0), 61);
  assert.equal(targetMidiAtBeat(notes, 0.99), 61);
  assert.equal(targetMidiAtBeat(notes, 1), 63);
  assert.equal(targetMidiAtBeat(notes, 2.1), 65);
  assert.equal(targetMidiAtBeat(notes, 2.25), null);
  // Non-overlapping material agrees with the shared contract.
  for (const beat of [0, 0.5, 1, 1.2, 2, 2.24]) {
    assert.equal(targetMidiAtBeat(notes, beat), midiTargetAtBeat(notes, beat));
  }
  assert.equal(targetNoteLabel({ midi: 61 }), "C#4");
});

test("overlapping target notes resolve to the latest start deterministically", () => {
  const notes = normalizeTargetNotes([
    { midi: 60, startBeat: 0, durationBeats: 4 },
    { midi: 64, startBeat: 1, durationBeats: 2 },
  ]);
  assert.equal(targetNoteAtBeat(notes, 1.5)?.midi, 64);
  assert.equal(targetNoteAtBeat(notes, 0.5)?.midi, 60);
  assert.equal(targetNoteAtBeat(notes, 3.5)?.midi, 60);
});

test("target transition exposes a real glide window from the previous note", () => {
  const notes = normalizeTargetNotes([
    { midi: 62, startBeat: 0, durationBeats: 1 },
    { midi: 64, startBeat: 1, durationBeats: 1 },
  ]);
  const entering = targetTransitionAtBeat(notes, 1.1, 120, 100);
  assert.ok(entering);
  assert.equal(entering!.fromMidi, 62);
  assert.equal(entering!.toMidi, 64);
  assert.ok(Math.abs(entering!.progress - 0.5) < 1e-9);
  assert.equal(entering!.entering, true);

  const settled = targetTransitionAtBeat(notes, 1.3, 120, 100);
  assert.equal(settled?.progress, 1);
  assert.equal(settled?.entering, false);
  assert.equal(targetTransitionAtBeat([], 0, 120), null);
});

test("sampler target timelines use the chromatic note identity and no synthetic notes", () => {
  const notes = buildTargetTimelineFromSamplerEvents(samplerEvents());
  assert.deepEqual(
    notes.map((n) => [n.startBeat, n.midi, n.durationBeats]),
    [
      [0, 61, 1],
      [2, 59, 1],
    ]
  );
  assert.ok(notes.every((n) => n.source === "sampler"));
  assert.equal(targetTimelineDurationBeats(notes), 3);
});

test("target timeline serialization round-trips through the compact node format", () => {
  const notes = buildTargetTimelineFromSynthSteps(steps());
  const json = serializeTargetTimeline(notes);
  const parsed = parseTargetTimeline(json);
  assert.deepEqual(
    parsed.map((n) => [n.midi, n.startBeat, n.durationBeats]),
    notes.map((n) => [n.midi, n.startBeat, n.durationBeats])
  );
  assert.deepEqual(parseTargetTimeline("not json"), []);
  assert.deepEqual(parseTargetTimeline(null), []);
});

test("chord pitch classes come from the actual selected notes", () => {
  assert.deepEqual(
    chordPitchClassesFromNotes([{ midi: 60 }, { midi: 64 }, { midi: 67 }, { midi: 72 }]),
    [0, 4, 7]
  );
  assert.deepEqual(chordPitchClassesFromNotes([{ midi: 61 }, { midi: 73 }]), [1]);
  assert.deepEqual(chordPitchClassesFromNotes([]), []);
});

test("timeline note labels and scale labels are human-readable", () => {
  assert.equal(autotuneMidiScaleLabel(C_MAJOR), "C Major");
  assert.equal(
    autotuneMidiScaleLabel({ mode: "scale", key: 9, scale: "minorPent" }),
    "A Minor Pentatonic"
  );
  assert.equal(
    autotuneMidiScaleLabel({ mode: "chromatic", key: 0, scale: "major" }),
    "Chromatic"
  );
  assert.equal(targetNoteLabel({ midi: 60 }), "C4");
});

// ---------------------------------------------------------------------------
// MIDI-follow target bus
// ---------------------------------------------------------------------------

test("MIDI-follow store publishes track targets and clears only for its owner", () => {
  resetAutotuneMidiFollow();
  let events = 0;
  const unsubscribe = autotuneMidiFollowStore.subscribe(() => {
    events += 1;
  });

  const snapshot = setAutotuneMidiFollowFromTrack(synthTrack(), {
    owner: "pianoroll:t1",
    enabled: true,
    source: "track",
    key: 0,
    scale: "major",
    mode: "scale",
    transitionMs: 32,
  });
  assert.equal(snapshot.active, true);
  assert.equal(snapshot.notes.length, 3);
  assert.equal(autotuneMidiFollowTargetAtBeat(0), 61);
  assert.equal(autotuneMidiFollowTargetAtBeat(1), 63);

  const transition = autotuneMidiFollowTransitionAtBeat(1.05, 120);
  assert.ok(transition);
  assert.equal(transition!.fromMidi, 61);
  assert.equal(transition!.toMidi, 63);

  // A different panel cannot clear this target.
  clearAutotuneMidiFollow("sampler:other");
  assert.equal(autotuneMidiFollowStore.getSnapshot().active, true);
  assert.equal(autotuneMidiFollowStore.getSnapshot().notes.length, 3);

  clearAutotuneMidiFollow("pianoroll:t1");
  assert.equal(autotuneMidiFollowStore.getSnapshot().active, false);
  assert.equal(autotuneMidiFollowStore.getSnapshot().notes.length, 0);
  assert.ok(events >= 2);
  unsubscribe();
});

test("MIDI-follow selection source publishes only selected notes", () => {
  resetAutotuneMidiFollow();
  const snapshot = setAutotuneMidiFollowFromTrack(synthTrack(), {
    owner: "pianoroll:t1",
    enabled: true,
    source: "selection",
    key: 0,
    scale: "major",
    mode: "scale",
    transitionMs: 32,
    selectedSynthKeys: new Set(["4:63"]),
  });
  assert.equal(snapshot.notes.length, 1);
  assert.equal(snapshot.notes[0].midi, 63);
  assert.equal(autotuneMidiFollowTargetAtBeat(1), 63);
  assert.equal(autotuneMidiFollowTargetAtBeat(0), null);

  // An empty selection is an explicit "no target", not a fallback to the track.
  const empty = setAutotuneMidiFollowFromTrack(synthTrack(), {
    owner: "pianoroll:t1",
    enabled: true,
    source: "selection",
    key: 0,
    scale: "major",
    mode: "scale",
    transitionMs: 32,
    selectedSynthKeys: new Set(),
  });
  assert.equal(empty.active, false);
  assert.equal(empty.notes.length, 0);
  assert.equal(autotuneMidiFollowTargetAtBeat(0), null);
  resetAutotuneMidiFollow();
});

test("MIDI-follow selection source publishes only selected sampler clips", () => {
  resetAutotuneMidiFollow();
  const sampler: Pick<DawTrack, "id" | "type" | "synthSteps" | "events"> = {
    id: "s1",
    type: "sampler",
    events: samplerEvents(),
  };
  const notes = buildMidiFollowNotes(sampler, {
    source: "selection",
    selectedEventIds: new Set(["e2"]),
  });
  assert.deepEqual(
    notes.map((n) => [n.startBeat, n.midi]),
    [[2, 59]]
  );
  const snapshot = setAutotuneMidiFollowFromTrack(sampler, {
    owner: "sampler:s1",
    enabled: true,
    source: "selection",
    key: 0,
    scale: "major",
    mode: "scale",
    transitionMs: 32,
    selectedEventIds: new Set(["e2"]),
  });
  assert.equal(snapshot.active, true);
  assert.equal(autotuneMidiFollowTargetAtBeat(2), 59);
  assert.equal(autotuneMidiFollowTargetAtBeat(0), null);
  resetAutotuneMidiFollow();
});

test("disabled MIDI-follow snapshots keep the notes but expose no target", () => {
  resetAutotuneMidiFollow();
  const snapshot = setAutotuneMidiFollowFromTrack(synthTrack(), {
    owner: "pianoroll:t1",
    enabled: false,
    source: "track",
    key: 0,
    scale: "major",
    mode: "scale",
    transitionMs: 32,
  });
  assert.equal(snapshot.notes.length, 3);
  assert.equal(snapshot.active, false);
  assert.equal(autotuneMidiFollowTargetAtBeat(0), null);
  assert.equal(autotuneMidiFollowTransitionAtBeat(0, 120), null);
  resetAutotuneMidiFollow();
});

test("sanitize clamps MIDI settings and rejects invalid scales", () => {
  const p = sanitizeAutotuneMidiSettings({
    key: 14,
    scale: "not-a-scale" as any,
    strength: 2,
    rangeSemitones: -3,
    humanize: 9,
    transitionMs: 999,
    transposeSemitones: -99,
    chordPitchClasses: [-1, 1, 13, 1.4],
    chordToneBias: 99,
  });
  assert.equal(p.key, 2);
  assert.equal(p.scale, DEFAULT_AUTOTUNE_MIDI_SETTINGS.scale);
  assert.equal(p.strength, 1);
  assert.equal(p.rangeSemitones, 0);
  assert.equal(p.humanize, 1);
  assert.equal(p.transitionMs, 250);
  assert.equal(p.transposeSemitones, -12);
  assert.deepEqual(p.chordPitchClasses, [1, 11]);
  assert.equal(p.chordToneBias, 2);
});
