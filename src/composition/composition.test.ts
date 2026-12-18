import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { DawTrack, SynthStep } from "../types";
import { generateProgression, chordEventsToSteps, detectChordsFromSteps, padChords, chordTrackDefaults } from "./chords";
import {
  applyGroove,
  extractGroove,
  GROOVE_PRESETS,
  humanizeSteps,
  quantizeSteps,
  applyNoteSwing,
  setNoteProbability,
  applyGrooveToDrums,
} from "./groove";
import { arpeggiate, strumSteps, repeatSteps, fitStepsToScale } from "./transform";
import { chordMidiNotes, chordSymbol, detectChord, diatonicChords, parseChordSymbol } from "./theory";
import { drumHitAt, expandSynthNote, notePlays } from "./performance";

function straightSixteenths(velocity = 0.7): SynthStep[] {
  return Array.from({ length: 16 }, (_, step) => ({
    step,
    midi: 60,
    velocity,
    lengthSteps: 1,
  }));
}

describe("chord theory and detection", () => {
  it("parses and formats chord symbols", () => {
    const cases: Array<[string, number, string]> = [
      ["C", 0, "maj"],
      ["Cm", 0, "min"],
      ["F#m7", 6, "min7"],
      ["Bbmaj7", 10, "maj7"],
      ["G7", 7, "dom7"],
      ["Dm7b5", 2, "m7b5"],
      ["Asus4", 9, "sus4"],
      ["Cadd9", 0, "add9"],
      ["Bdim", 11, "dim"],
      ["F/A", 5, "maj"],
    ];
    for (const [text, root, quality] of cases) {
      const parsed = parseChordSymbol(text);
      assert.ok(parsed, `${text} should parse`);
      assert.equal(parsed.root, root, `${text} root`);
      assert.equal(parsed.quality, quality, `${text} quality`);
    }
    assert.equal(chordSymbol(0, "maj7"), "Cmaj7");
    assert.equal(chordSymbol(2, "min7", 1, 5), "Dm7/F");
    assert.equal(parseChordSymbol("not a chord"), null);
  });

  it("voices chords with inversions that stay ordered", () => {
    const root = chordMidiNotes({ root: 0, quality: "maj7", inversion: 0, octave: 3 });
    const inv1 = chordMidiNotes({ root: 0, quality: "maj7", inversion: 1, octave: 3 });
    assert.deepEqual(root, [48, 52, 55, 59]);
    assert.deepEqual(inv1, [52, 55, 59, 60]);
    for (let i = 1; i < inv1.length; i++) assert.ok(inv1[i] >= inv1[i - 1]);
  });

  it("detects the intended chord from its notes", () => {
    const detected = detectChord([48, 52, 55]);
    assert.ok(detected);
    assert.equal(detected.root, 0);
    assert.equal(detected.quality, "maj");
    assert.ok(detected.confidence > 0.5);

    const minor9 = chordMidiNotes({ root: 9, quality: "min9", inversion: 0, octave: 3 });
    const detectedMinor = detectChord(minor9);
    assert.ok(detectedMinor);
    assert.equal(detectedMinor.root, 9);
    // A 5-note min9 can be heard as min7 with an added 9; both share the root.
    assert.ok(["min9", "min7"].includes(detectedMinor.quality));
  });

  it("builds the diatonic chords of a key", () => {
    const chords = diatonicChords(0, "major", false);
    assert.deepEqual(
      chords.map((c) => chordSymbol(c.root, c.quality)),
      ["C", "Dm", "Em", "F", "G", "Am", "Bdim"]
    );
    assert.deepEqual(
      chords.map((c) => c.roman),
      ["I", "ii", "iii", "IV", "V", "vi", "vii°"]
    );
    const minor = diatonicChords(9, "minor", false);
    assert.deepEqual(
      minor.map((c) => chordSymbol(c.root, c.quality)),
      ["Am", "Bdim", "C", "Dm", "Em", "F", "G"]
    );
  });
});

describe("chord generation", () => {
  it("generates the same progression deterministically", () => {
    const options = {
      key: 0,
      scale: "major",
      presetId: "pop-1564",
      bars: 4,
      seed: "unit-test",
      octave: 3,
    } as const;
    const a = generateProgression(options);
    const b = generateProgression(options);
    assert.deepEqual(a, b);
    assert.deepEqual(
      a.events.map((event) => chordSymbol(event.root, event.quality)),
      ["C", "G", "Am", "F"]
    );
    assert.ok(a.events.every((event) => event.quality === "maj" || event.quality === "min"));
    assert.ok(a.events.every((event) => event.durationBeats === 4));
  });

  it("voice-leads chords and clamps to the requested length", () => {
    const generated = generateProgression({
      key: 0,
      scale: "major",
      presetId: "pop-1564",
      bars: 8,
      octave: 3,
      inversionStrategy: "voiceLead",
    });
    assert.equal(generated.events.length, 8);
    // Voice leading chooses inversions beyond root position at least once.
    assert.ok(generated.inversions.some((inv) => inv > 0));
    assert.ok(generated.events.every((event) => event.beat + event.durationBeats <= 8 * 4));
  });

  it("writes real notes for hold, pulse and arpeggio rhythms", () => {
    const generated = generateProgression({
      key: 0,
      scale: "major",
      presetId: "pop-1564",
      bars: 4,
      octave: 3,
    });
    const hold = chordEventsToSteps(generated.events, { rhythm: "hold", totalSteps: 64 });
    assert.equal(hold.length, 12); // 4 chords x 3 tones
    assert.ok(hold.every((note) => note.lengthSteps === 16));

    const pulse = chordEventsToSteps(generated.events, {
      rhythm: "pulse",
      pulseSteps: 4,
      totalSteps: 64,
    });
    assert.ok(pulse.length > hold.length);
    assert.ok(pulse.every((note) => note.lengthSteps <= 4));

    const arp = chordEventsToSteps(generated.events, {
      rhythm: "arpUp",
      pulseSteps: 1,
      totalSteps: 64,
    });
    assert.equal(arp.length, 64); // one arp note per 16th
    const firstFour = arp.slice(0, 4).map((note) => note.midi);
    assert.deepEqual(firstFour, [...firstFour].sort((a, b) => a - b));
  });

  it("detects a generated progression back from its piano-roll notes", () => {
    const generated = generateProgression({
      key: 0,
      scale: "major",
      presetId: "pop-1564",
      bars: 4,
      octave: 3,
    });
    const steps = chordEventsToSteps(generated.events, { rhythm: "hold", totalSteps: 64 });
    const detected = detectChordsFromSteps(steps, { windowBeats: 4, minConfidence: 0.3 });
    assert.equal(detected.length, 4);
    assert.deepEqual(
      detected.map((event) => chordSymbol(event.root, event.quality)),
      ["C", "G", "Am", "F"]
    );
  });

  it("exposes real pads for degrees and chord sets", () => {
    const state = chordTrackDefaults();
    const degrees = padChords({ ...state, padMode: "degrees" });
    assert.equal(degrees.length, 7);
    assert.deepEqual(
      degrees.map((pad) => pad.symbol),
      ["C", "Dm", "Em", "F", "G", "Am", "Bdim"]
    );
    const set = padChords({ ...state, padMode: "set", activeSetId: "set-pop-c" });
    assert.deepEqual(
      set.map((pad) => `${pad.root}:${pad.quality}`),
      ["0:maj", "7:maj", "9:min", "5:maj"]
    );
    assert.ok(set.every((pad) => pad.notes.length >= 3));
  });
});

describe("groove editing", () => {
  it("round-trips a groove template through apply and extract", () => {
    for (const preset of GROOVE_PRESETS) {
      const notes = straightSixteenths(0.65).slice(0, preset.sizeCells);
      const applied = applyGroove(notes, preset, { strength: 1 });
      const extracted = extractGroove(applied, { sizeCells: preset.sizeCells });
      assert.equal(extracted.cells.length, preset.cells.length, preset.name);
      for (let i = 0; i < preset.cells.length; i++) {
        assert.ok(
          Math.abs(extracted.cells[i].offsetSteps - preset.cells[i].offsetSteps) < 1e-6,
          `${preset.name} cell ${i} offset ${extracted.cells[i].offsetSteps} vs ${preset.cells[i].offsetSteps}`
        );
        assert.ok(
          Math.abs(extracted.cells[i].velocity - preset.cells[i].velocity) < 1e-6,
          `${preset.name} cell ${i} velocity`
        );
      }
    }
  });

  it("round-trips an extracted humanized groove", () => {
    const humanized = humanizeSteps(straightSixteenths(0.8), {
      timingSteps: 0.2,
      velocity: 0.15,
      seed: "groove-roundtrip",
    });
    const extracted = extractGroove(humanized, { sizeCells: 16 });
    assert.equal(extracted.cells.reduce((sum, cell) => sum + cell.hits, 0), 16);
    const applied = applyGroove(straightSixteenths(0.8), extracted, { strength: 1 });
    const reExtracted = extractGroove(applied, { sizeCells: 16 });
    for (let i = 0; i < 16; i++) {
      assert.ok(
        Math.abs(extracted.cells[i].offsetSteps - reExtracted.cells[i].offsetSteps) < 1e-6,
        `cell ${i} offset`
      );
      assert.ok(
        Math.abs(extracted.cells[i].velocity - reExtracted.cells[i].velocity) < 1e-6,
        `cell ${i} velocity`
      );
    }
  });

  it("quantizes with variable strength and swing", () => {
    const offGrid: SynthStep[] = [{ step: 0, midi: 60, velocity: 0.8, lengthSteps: 1, offsetSteps: 0.4 }];
    const half = quantizeSteps(offGrid, { gridSteps: 1, strength: 0.5 });
    assert.equal(half[0].step, 0);
    assert.ok(Math.abs((half[0].offsetSteps || 0) - 0.2) < 1e-9);

    const full = quantizeSteps(offGrid, { gridSteps: 1, strength: 1 });
    assert.equal(full[0].step, 0);
    assert.equal(full[0].offsetSteps ?? 0, 0);

    const swung = quantizeSteps([{ step: 1, midi: 60, velocity: 0.8, lengthSteps: 1 }], {
      gridSteps: 1,
      strength: 1,
      swing: 0.5,
    });
    assert.equal(swung[0].step, 1);
    assert.ok(Math.abs((swung[0].offsetSteps || 0) - 0.25) < 1e-9);
  });

  it("humanizes deterministically from a seed", () => {
    const notes = straightSixteenths(0.8);
    const a = humanizeSteps(notes, { timingSteps: 0.1, velocity: 0.2, seed: "same" });
    const b = humanizeSteps(notes, { timingSteps: 0.1, velocity: 0.2, seed: "same" });
    const c = humanizeSteps(notes, { timingSteps: 0.1, velocity: 0.2, seed: "different" });
    assert.deepEqual(a, b);
    assert.notDeepEqual(a, c);
    assert.ok(a.every((note) => note.velocity >= 0.05 && note.velocity <= 1));
    assert.ok(a.some((note) => Math.abs(note.offsetSteps || 0) > 1e-6));
  });

  it("applies per-note swing only to offbeat 16ths", () => {
    const swung = applyNoteSwing(straightSixteenths(0.8), 0.5);
    assert.equal(swung[0].offsetSteps ?? 0, 0);
    assert.ok(Math.abs((swung[1].offsetSteps || 0) - 0.25) < 1e-9);
    assert.equal(swung[2].offsetSteps ?? 0, 0);
  });

  it("writes groove timing and velocity onto drum steps", () => {
    const grid = {
      kick: new Array(16).fill(false),
      sub808: new Array(16).fill(false),
      snare: new Array(16).fill(false),
      hatClosed: new Array(16).fill(false),
      hatOpen: new Array(16).fill(false),
      perc: new Array(16).fill(false),
    };
    grid.hatClosed[1] = true;
    grid.hatClosed[3] = true;
    const preset = GROOVE_PRESETS.find((g) => g.id === "preset-mpc58")!;
    const dynamics = applyGrooveToDrums(grid, preset, {}, { strength: 1 });
    const hats = dynamics.hatClosed!;
    assert.ok(Math.abs((hats.offsetSteps![1] || 0) - preset.cells[1].offsetSteps) < 1e-9);
    assert.ok(Math.abs((hats.offsetSteps![3] || 0) - preset.cells[3].offsetSteps) < 1e-9);
    assert.ok(Math.abs((hats.velocity![1] || 0) - (0.9 + (preset.cells[1].velocity - 0.9))) < 1e-9);
  });
});

describe("note transforms", () => {
  const chord: SynthStep[] = [
    { step: 0, midi: 60, velocity: 0.8, lengthSteps: 8 },
    { step: 0, midi: 64, velocity: 0.8, lengthSteps: 8 },
    { step: 0, midi: 67, velocity: 0.8, lengthSteps: 8 },
  ];

  it("arpeggiates deterministically in every direction", () => {
    const up = arpeggiate(chord, { pattern: "up", rateSteps: 1, octaves: 1, startStep: 0, endStep: 8 });
    assert.equal(up.notesGenerated, 8);
    assert.deepEqual(up.steps.map((n) => n.midi), [60, 64, 67, 60, 64, 67, 60, 64]);
    const down = arpeggiate(chord, { pattern: "down", rateSteps: 1, startStep: 0, endStep: 6 });
    assert.deepEqual(down.steps.map((n) => n.midi), [67, 64, 60, 67, 64, 60]);
    const randomA = arpeggiate(chord, { pattern: "random", rateSteps: 1, startStep: 0, endStep: 8, seed: "s" });
    const randomB = arpeggiate(chord, { pattern: "random", rateSteps: 1, startStep: 0, endStep: 8, seed: "s" });
    assert.deepEqual(randomA.steps, randomB.steps);
  });

  it("starts arp notes above the held chord pitch range", () => {
    const arp = arpeggiate(chord, { pattern: "up", octaves: 2, rateSteps: 2, startStep: 0, endStep: 12 });
    assert.deepEqual([...new Set(arp.steps.map((n) => n.midi))], [60, 64, 67, 72, 76, 79]);
  });

  it("strums chord notes in order with deterministic velocities", () => {
    const up = strumSteps(chord, { spreadSteps: 0.1, order: "up", velocitySpread: 0, seed: "s" });
    const byMidi = [...up].sort((a, b) => a.midi - b.midi);
    assert.ok(Math.abs((byMidi[0].offsetSteps || 0) - 0) < 1e-9);
    assert.ok(Math.abs((byMidi[1].offsetSteps || 0) - 0.1) < 1e-9);
    assert.ok(Math.abs((byMidi[2].offsetSteps || 0) - 0.2) < 1e-9);
    const down = strumSteps(chord, { spreadSteps: 0.1, order: "down", velocitySpread: 0, seed: "s" });
    const highFirst = [...down].sort((a, b) => b.midi - a.midi);
    assert.ok(Math.abs((highFirst[0].offsetSteps || 0) - 0) < 1e-9);
  });

  it("repeats notes at a division with decaying velocity", () => {
    const repeated = repeatSteps([{ step: 0, midi: 60, velocity: 1, lengthSteps: 1 }], {
      divisionSteps: 2,
      repeats: 3,
      velocityDecay: 0.1,
      toStep: 16,
    });
    const steps = repeated.map((n) => n.step).sort((a, b) => a - b);
    assert.deepEqual(steps, [0, 2, 4, 6]);
    const echo = repeated.find((n) => n.step === 4)!;
    assert.ok(echo.velocity < 1);
  });

  it("fits notes to a scale", () => {
    const notes: SynthStep[] = [
      { step: 0, midi: 61, velocity: 0.8, lengthSteps: 1 }, // C#
      { step: 1, midi: 63, velocity: 0.8, lengthSteps: 1 }, // D#
    ];
    const fitted = fitStepsToScale(notes, { root: 0, scale: "major", mode: "nearest" });
    assert.ok([60, 62, 64, 65, 67, 69, 71].includes(fitted[0].midi));
    assert.ok([60, 62, 64, 65, 67, 69, 71].includes(fitted[1].midi));
  });
});

describe("playback expansion", () => {
  it("resolves probability deterministically per song step", () => {
    const note: SynthStep = { step: 4, midi: 60, velocity: 0.8, lengthSteps: 1, probability: 0 };
    assert.equal(notePlays(note, "track", 4), false);
    const always: SynthStep = { ...note, probability: 1 };
    assert.equal(notePlays(always, "track", 4), true);

    const half: SynthStep = { ...note, probability: 0.5 };
    const results = Array.from({ length: 32 }, (_, i) => notePlays(half, "track", i * 4));
    assert.deepEqual(results, Array.from({ length: 32 }, (_, i) => notePlays(half, "track", i * 4)));
    assert.ok(results.some(Boolean) && results.some((v) => !v));
  });

  it("expands ratchets and flams into scheduled hits", () => {
    const ratchet = expandSynthNote(
      { step: 0, midi: 60, velocity: 0.8, lengthSteps: 4, ratchet: 4 },
      "t",
      0
    );
    assert.equal(ratchet.length, 4);
    assert.deepEqual(
      ratchet.map((hit) => Math.round(hit.offsetSteps * 100) / 100),
      [0, 1, 2, 3]
    );
    const flam = expandSynthNote(
      { step: 0, midi: 60, velocity: 0.8, lengthSteps: 2, flam: 0.25 },
      "t",
      0
    );
    assert.equal(flam.length, 2);
    assert.equal(flam[0].offsetSteps, -0.25);
    assert.ok(flam[0].velocity < flam[1].velocity);
  });

  it("reads drum dynamics and probability", () => {
    const track: DawTrack = {
      id: "drums",
      name: "Drums",
      type: "drums",
      color: "#fff",
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: false,
      drumGrid: {
        kick: [true, false, false, false],
        sub808: [false, false, false, false],
        snare: [false, false, false, false],
        hatClosed: [false, false, false, false],
        hatOpen: [false, false, false, false],
        perc: [false, false, false, false],
      },
      drumDynamics: {
        kick: { velocity: [0.4, 1, 1, 1], offsetSteps: [0.05, 0, 0, 0], probability: [1, 1, 1, 1] },
      },
    };
    const hit = drumHitAt(track, "kick", 0, 0);
    assert.ok(hit);
    assert.equal(hit.velocity, 0.4);
    assert.equal(hit.offsetSteps, 0.05);
    assert.equal(drumHitAt(track, "kick", 1, 1), null);
    const never: DawTrack = {
      ...track,
      drumDynamics: { kick: { probability: [0, 1, 1, 1] } },
    };
    assert.equal(drumHitAt(never, "kick", 0, 0), null);
  });

  it("bakes probability metadata without touching other notes", () => {
    const notes = straightSixteenths(0.8);
    const withProbability = setNoteProbability(notes, 0.5, { fromStep: 4, toStep: 8 });
    assert.equal(withProbability.filter((n) => n.probability === 0.5).length, 4);
    assert.equal(withProbability.filter((n) => n.probability === undefined).length, 12);
  });
});
