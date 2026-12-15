import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildArrangementSmf, planMidiImport, samplerEventToMidiNote, drumLaneToMidiNote, midiNoteToDrumLane } from "./arrangementMidi";
import { parseSmf, writeSmf, SmfFile, SmfTrack } from "./smf";
import { DawTrack, SequencerEvent, SynthStep } from "../types";

function baseTrack(overrides: Partial<DawTrack>): DawTrack {
  return {
    id: overrides.id || "t",
    name: overrides.name || "Track",
    type: overrides.type || "synth",
    color: "#fff",
    volume: 1,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    ...overrides,
  };
}

function smoothTrack(): SmfTrack {
  return {
    index: 0,
    notes: [],
    tempos: [],
    timeSignatures: [],
    markers: [],
    programChanges: [],
  };
}

describe("arrangement MIDI export", () => {
  it("exports tempo, meter, markers and per-track notes in a format 1 file", () => {
    const events: SequencerEvent[] = [
      { id: "e1", sliceIndex: 2, beatStart: 0, durationBeats: 1, chromaticOffset: 0, velocity: 0.8 },
      { id: "e2", sliceIndex: 1, beatStart: 4, durationBeats: 2, chromaticOffset: 3, velocity: 0.5, gain: 0.5 },
      { id: "e3", sliceIndex: 0, beatStart: 6, durationBeats: 1, chromaticOffset: 0, velocity: 1 },
    ];
    const synthSteps: SynthStep[] = [
      { step: 0, midi: 36, velocity: 0.8, lengthSteps: 4 },
      { step: 8, midi: 40, velocity: 0.7, lengthSteps: 2 },
    ];
    const tracks: DawTrack[] = [
      baseTrack({ id: "s1", name: "Chops", type: "sampler", events }),
      baseTrack({
        id: "d1",
        name: "Drums",
        type: "drums",
        drumGrid: {
          kick: [true, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false],
          sub808: new Array(16).fill(false),
          snare: [false, false, false, false, true, false, false, false, false, false, false, false, true, false, false, false],
          hatClosed: new Array(16).fill(true),
          hatOpen: new Array(16).fill(false),
          perc: new Array(16).fill(false),
        },
      }),
      baseTrack({ id: "y1", name: "Bass", type: "synth", synthVoice: "moog808", synthSteps }),
      baseTrack({ id: "y2", name: "Muted Pad", type: "synth", muted: true, synthSteps }),
    ];
    const { file, trackNotes, warnings } = buildArrangementSmf({
      bpm: 94,
      bars: 2,
      slices: [{ index: 0 }, { index: 1 }, { index: 2 }],
      tracks,
      markers: [
        { id: "m1", beat: 0, name: "Intro", kind: "section" },
        { id: "m2", beat: 4, name: "Drop", kind: "marker" },
      ],
      timeSignature: { numerator: 4, denominator: 4 },
    });
    assert.equal(file.format, 1);
    // conductor + 3 audible tracks (muted pad skipped)
    assert.equal(file.tracks.length, 4);
    assert.equal(trackNotes["Chops"], 3);
    assert.equal(trackNotes["Drums"], 40);
    assert.equal(trackNotes["Bass"], 2);
    assert.ok(warnings.some((w) => /Sampler tracks export/.test(w)));

    const parsed = parseSmf(writeSmf(file));
    assert.equal(parsed.format, 1);
    assert.equal(parsed.ppq, 480);
    assert.equal(parsed.tracks[0].tempos[0].bpm, 94);
    assert.deepEqual(parsed.tracks[0].timeSignatures[0], { tick: 0, numerator: 4, denominator: 4 });
    assert.deepEqual(parsed.tracks[0].markers.map((m) => m.name), ["[Intro]", "Drop"]);

    const chopTrack = parsed.tracks.find((t) => t.name === "Chops");
    assert.ok(chopTrack);
    const chopNotes = chopTrack!.notes.slice().sort((a, b) => a.tick - b.tick);
    assert.equal(chopNotes.length, 3);
    assert.equal(chopNotes[0].note, 36 + 2);
    // fourth-beat clip: slice 1 + chromatic 3, velocity 0.5*gain 0.5
    const second = chopNotes.find((n) => n.tick === 4 * 480);
    assert.ok(second);
    assert.equal(second!.note, 36 + 1 + 3);
    assert.equal(second!.velocity, Math.max(1, Math.round(0.5 * 0.5 * 127)));
    assert.equal(second!.durationTicks, 2 * 480);

    const drumTrack = parsed.tracks.find((t) => t.name === "Drums");
    assert.ok(drumTrack);
    assert.ok(drumTrack!.notes.every((n) => n.channel === 9));
    assert.ok(drumTrack!.notes.some((n) => n.note === 36));
    assert.ok(drumTrack!.notes.some((n) => n.note === 38));

    const bass = parsed.tracks.find((t) => t.name === "Bass");
    assert.ok(bass);
    assert.deepEqual(
      bass!.notes.slice().sort((a, b) => a.tick - b.tick).map((n) => [n.tick, n.note, n.durationTicks]),
      [
        [0, 36, 4 * 120],
        [8 * 120, 40, 2 * 120],
      ]
    );
  });

  it("honors solo and muted bars, and clamps tempo/ppq", () => {
    const events: SequencerEvent[] = [
      { id: "a", sliceIndex: 0, beatStart: 0, durationBeats: 1, chromaticOffset: 0, velocity: 1 },
      { id: "b", sliceIndex: 0, beatStart: 4, durationBeats: 1, chromaticOffset: 0, velocity: 1 },
    ];
    const { file } = buildArrangementSmf({
      bpm: 1,
      bars: 2,
      slices: [{ index: 0 }],
      tracks: [
        baseTrack({ id: "s", name: "S", type: "sampler", solo: true, events, mutedBars: [1] }),
        baseTrack({ id: "o", name: "Other", type: "synth", synthSteps: [{ step: 0, midi: 60, velocity: 1, lengthSteps: 1 }] }),
      ],
      ppq: 5,
    });
    const parsed = parseSmf(writeSmf(file));
    assert.ok(parsed.ppq >= 24);
    const tempo = parsed.tracks[0].tempos[0].bpm;
    assert.ok(tempo >= 20);
    const names = parsed.tracks.map((t) => t.name);
    assert.ok(names.includes("S"));
    assert.ok(!names.includes("Other"));
    const s = parsed.tracks.find((t) => t.name === "S")!;
    assert.equal(s.notes.length, 1); // bar 2 muted
    assert.equal(s.notes[0].tick, 0);
  });

  it("exports a 3/4 arrangement with 12-step bars", () => {
    const { file } = buildArrangementSmf({
      bpm: 120,
      bars: 2,
      slices: [{ index: 0 }],
      tracks: [
        baseTrack({
          id: "d",
          name: "Waltz",
          type: "drums",
          drumGrid: {
            kick: [true, ...new Array(11).fill(false)],
            sub808: new Array(12).fill(false),
            snare: [false, false, false, false, true, ...new Array(7).fill(false)],
            hatClosed: new Array(12).fill(true),
            hatOpen: new Array(12).fill(false),
            perc: new Array(12).fill(false),
          },
        }),
      ],
      timeSignature: { numerator: 3, denominator: 4 },
    });
    const parsed = parseSmf(writeSmf(file));
    assert.deepEqual(parsed.tracks[0].timeSignatures[0], { tick: 0, numerator: 3, denominator: 4 });
    const drums = parsed.tracks.find((t) => t.name === "Waltz")!;
    // 2 bars * 12 steps: hats every step + kick + snare per bar
    assert.equal(drums.notes.length, 2 * 12 + 2 + 2);
  });
});

describe("MIDI import planning", () => {
  function makeMidi(): SmfFile {
    const conductor = smoothTrack();
    conductor.tempos = [{ tick: 0, bpm: 128 }];
    conductor.timeSignatures = [{ tick: 0, numerator: 4, denominator: 4 }];
    conductor.markers = [
      { tick: 0, name: "Intro" },
      { tick: 3840, name: "Chorus" },
    ];
    const melody = smoothTrack();
    melody.name = "Lead";
    melody.notes = [
      { tick: 0, durationTicks: 240, note: 60, velocity: 100, channel: 0 },
      { tick: 60, durationTicks: 240, note: 62, velocity: 80, channel: 0 }, // half-16th off-grid
      { tick: 480, durationTicks: 240, note: 64, velocity: 90, channel: 0 },
      { tick: 480, durationTicks: 240, note: 64, velocity: 120, channel: 0 }, // duplicate
      { tick: 960, durationTicks: 240, note: 3, velocity: 90, channel: 0 }, // out of range
      { tick: 1920, durationTicks: 480, note: 67, velocity: 70, channel: 0 },
    ];
    const drums = smoothTrack();
    drums.name = "Drums";
    drums.notes = [
      { tick: 0, durationTicks: 60, note: 36, velocity: 110, channel: 9 },
      { tick: 480, durationTicks: 60, note: 38, velocity: 100, channel: 9 },
      { tick: 240, durationTicks: 60, note: 42, velocity: 90, channel: 9 },
      { tick: 720, durationTicks: 60, note: 46, velocity: 90, channel: 9 },
      { tick: 960, durationTicks: 60, note: 999, velocity: 90, channel: 9 }, // invalid, filtered
    ];
    return { format: 1, ppq: 480, tracks: [conductor, melody, drums], warnings: [] };
  }

  it("imports tempo, meter, markers, synth notes and a drum grid", () => {
    const plan = planMidiImport(makeMidi());
    assert.equal(plan.bpm, 128);
    assert.deepEqual(plan.timeSignature, { numerator: 4, denominator: 4 });
    assert.equal(plan.synthTracks.length, 1);
    const lead = plan.synthTracks[0];
    assert.equal(lead.name, "Lead");
    // duplicate merged, out-of-range dropped
    assert.deepEqual(
      lead.steps.map((s) => [s.step, s.midi, s.velocity]),
      [
        [0, 60, 100 / 127],
        [1, 62, 80 / 127],
        [4, 64, 120 / 127],
        [16, 67, 70 / 127],
      ]
    );
    assert.equal(plan.drumTracks.length, 1);
    const grid = plan.drumTracks[0].grid;
    assert.equal(grid.kick[0], true);
    assert.equal(grid.snare[4], true);
    assert.equal(grid.hatClosed[2], true);
    assert.equal(grid.hatOpen[6], true);
    assert.ok(plan.markers.some((m) => m.name === "Chorus" && m.kind === "section"));
    assert.ok(plan.warnings.some((w) => /16th grid/.test(w)));
    assert.ok(plan.warnings.some((w) => /skipped/.test(w)));
    assert.equal(plan.stats.droppedNotes, 2); // note 3 + drum note 999
    assert.equal(plan.stats.importedNotes, 4 + 4);
  });

  it("splits a merged format-0 track by channel", () => {
    const merged = smoothTrack();
    merged.name = "Combined";
    // Drums-first merged track: the old heuristic treated the whole file as drums.
    merged.channel = 9;
    merged.notes = [
      { tick: 0, durationTicks: 120, note: 36, velocity: 100, channel: 9 },
      { tick: 240, durationTicks: 120, note: 60, velocity: 100, channel: 0 },
    ];
    const plan = planMidiImport({ format: 0, ppq: 480, tracks: [merged], warnings: [] });
    assert.equal(plan.drumTracks.length, 1);
    assert.equal(plan.synthTracks.length, 1);
    assert.equal(plan.synthTracks[0].steps[0].midi, 60);
  });

  it("caps imported length at maxBars", () => {
    const track = smoothTrack();
    track.notes = [{ tick: 0, durationTicks: 120, note: 60, velocity: 100, channel: 0 }];
    for (let i = 1; i < 100; i++) {
      track.notes.push({ tick: i * 1920, durationTicks: 120, note: 60, velocity: 100, channel: 0 });
    }
    const plan = planMidiImport(
      { format: 0, ppq: 480, tracks: [track], warnings: [] },
      { maxBars: 4 }
    );
    assert.equal(plan.bars, 4);
    assert.ok(plan.synthTracks[0].steps.every((s) => s.step < 4 * 16));
  });

  it("uses the project meter when the file has no time signature", () => {
    const track = smoothTrack();
    track.notes = [
      { tick: 0, durationTicks: 120, note: 60, velocity: 100, channel: 0 },
      { tick: 11 * 120, durationTicks: 120, note: 64, velocity: 100, channel: 0 },
      { tick: 12 * 120, durationTicks: 120, note: 67, velocity: 100, channel: 0 },
    ];
    const plan = planMidiImport(
      { format: 0, ppq: 480, tracks: [track], warnings: [] },
      { fallbackTimeSignature: { numerator: 3, denominator: 4 } }
    );
    // 3/4 = 12 steps per bar; the 13th step opens bar 2.
    assert.deepEqual(plan.timeSignature, { numerator: 3, denominator: 4 });
    assert.equal(plan.bars, 2);
    assert.deepEqual(
      plan.synthTracks[0].steps.map((n) => n.step),
      [0, 11, 12]
    );
  });

  it("converts SMPTE-timed notes to musical beats", () => {
    const track = smoothTrack();
    track.notes = [
      { tick: 0, durationTicks: 1000, note: 60, velocity: 100, channel: 0 },
      { tick: 1000, durationTicks: 500, note: 64, velocity: 100, channel: 0 },
    ];
    const conductor = smoothTrack();
    conductor.tempos = [{ tick: 0, bpm: 120 }];
    const plan = planMidiImport({
      format: 1,
      ppq: 480,
      smpte: true,
      smpteFps: 25,
      ticksPerFrame: 40,
      tracks: [conductor, track],
      warnings: [],
    });
    // 25 fps * 40 ticks = 1000 ticks/second; at 120 BPM one second = 2 beats.
    assert.deepEqual(
      plan.synthTracks[0].steps.map((n) => n.step),
      [0, 8]
    );
    assert.ok(plan.synthTracks[0].steps[0].lengthSteps === 8);
  });

  it("handles empty/meta-only files without throwing", () => {
    const conductor = smoothTrack();
    conductor.tempos = [{ tick: 0, bpm: 90 }];
    const plan = planMidiImport({ format: 1, ppq: 480, tracks: [conductor], warnings: [] });
    assert.equal(plan.synthTracks.length, 0);
    assert.equal(plan.drumTracks.length, 0);
    assert.equal(plan.bars, 1);
    assert.ok(plan.warnings.some((w) => /No importable notes/.test(w)));
  });

  it("forceDrums maps every note to the percussion lanes", () => {
    const track = smoothTrack();
    track.notes = [
      { tick: 0, durationTicks: 60, note: 60, velocity: 90, channel: 0 },
      { tick: 120, durationTicks: 60, note: 61, velocity: 90, channel: 0 },
    ];
    const plan = planMidiImport(fileOf(track), { forceDrums: true });
    assert.equal(plan.drumTracks.length, 1);
    assert.equal(plan.synthTracks.length, 0);
    assert.equal(plan.drumTracks[0].grid.perc[0], true);
  });
});

function fileOf(track: SmfTrack): SmfFile {
  return { format: 0, ppq: 480, tracks: [track], warnings: [] };
}

describe("instrument mapping", () => {
  it("maps drum lanes and GM notes both ways", () => {
    assert.equal(drumLaneToMidiNote("kick"), 36);
    assert.equal(midiNoteToDrumLane(36), "kick");
    assert.equal(midiNoteToDrumLane(38), "snare");
    assert.equal(midiNoteToDrumLane(42), "hatClosed");
    assert.equal(midiNoteToDrumLane(46), "hatOpen");
    assert.equal(midiNoteToDrumLane(60), "perc");
    assert.equal(midiNoteToDrumLane(10), null);
  });

  it("maps sampler clips to C1 + slice + chromatic offset", () => {
    assert.equal(
      samplerEventToMidiNote({
        id: "x",
        sliceIndex: 5,
        beatStart: 0,
        durationBeats: 1,
        chromaticOffset: -2,
        velocity: 1,
      }),
      36 + 5 - 2
    );
    assert.equal(
      samplerEventToMidiNote({
        id: "x",
        sliceIndex: 127,
        beatStart: 0,
        durationBeats: 1,
        chromaticOffset: 12,
        velocity: 1,
      }),
      127
    );
  });
});

describe("MIDI round-trip", () => {
  it("preserves notes through export -> import -> export", () => {
    const synthSteps: SynthStep[] = [
      { step: 0, midi: 60, velocity: 0.8, lengthSteps: 4 },
      { step: 8, midi: 64, velocity: 0.6, lengthSteps: 2 },
      { step: 16, midi: 67, velocity: 1, lengthSteps: 1 },
      { step: 24, midi: 72, velocity: 0.4, lengthSteps: 8 },
    ];
    const grid = {
      kick: [true, ...new Array(15).fill(false)],
      sub808: new Array(16).fill(false),
      snare: [false, false, false, false, true, ...new Array(11).fill(false)],
      hatClosed: [false, true, false, true, false, true, false, true, false, true, false, true, false, true, false, true],
      hatOpen: new Array(16).fill(false),
      perc: new Array(16).fill(false),
    };
    const first = buildArrangementSmf({
      bpm: 110,
      bars: 2,
      slices: [{ index: 0 }],
      tracks: [
        baseTrack({ id: "s", name: "Lead", type: "synth", synthSteps }),
        baseTrack({ id: "d", name: "Drums", type: "drums", drumGrid: grid }),
      ],
      markers: [{ id: "m", beat: 0, name: "Intro", kind: "section" }],
      timeSignature: { numerator: 4, denominator: 4 },
    });
    const parsed = parseSmf(writeSmf(first.file));
    const plan = planMidiImport(parsed);
    assert.equal(plan.bpm, 110);
    assert.equal(plan.synthTracks.length, 1);
    assert.deepEqual(
      plan.synthTracks[0].steps.map((n) => [n.step, n.midi, n.lengthSteps]),
      synthSteps.map((n) => [n.step, n.midi, n.lengthSteps])
    );
    assert.equal(plan.drumTracks.length, 1);
    assert.equal(plan.drumTracks[0].grid.kick[0], true);
    assert.equal(plan.drumTracks[0].grid.snare[4], true);

    // Rebuild a state from the import plan and export again.
    const second = buildArrangementSmf({
      bpm: plan.bpm!,
      bars: plan.bars,
      slices: [{ index: 0 }],
      tracks: [
        baseTrack({ id: "s2", name: "Lead", type: "synth", synthSteps: plan.synthTracks[0].steps }),
        baseTrack({ id: "d2", name: "Drums", type: "drums", drumGrid: plan.drumTracks[0].grid }),
      ],
      timeSignature: plan.timeSignature,
      markers: [],
    });
    const parsedSecond = parseSmf(writeSmf(second.file));
    const noteSet = (f: typeof parsed) =>
      f.tracks
        .filter((t) => t.name !== "CrateLab Conductor")
        .flatMap((t) => t.notes.map((n) => [n.tick, n.note, n.durationTicks, n.velocity]))
        .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    assert.deepEqual(noteSet(parsedSecond), noteSet(parsed));
    assert.equal(parsedSecond.tracks[0].tempos[0].bpm, 110);
  });

  it("writes a tempo map when provided", () => {
    const { file } = buildArrangementSmf({
      bpm: 120,
      bars: 4,
      slices: [{ index: 0 }],
      tracks: [
        baseTrack({
          id: "s",
          name: "Lead",
          type: "synth",
          synthSteps: [
            { step: 0, midi: 60, velocity: 1, lengthSteps: 2 },
            { step: 32, midi: 62, velocity: 1, lengthSteps: 2 },
          ],
        }),
      ],
      tempoMap: [
        { beat: 0, bpm: 90 },
        { beat: 8, bpm: 120 },
      ],
    });
    const parsed = parseSmf(writeSmf(file));
    assert.deepEqual(
      parsed.tracks[0].tempos.map((t) => [t.tick, t.bpm]),
      [
        [0, 90],
        [8 * 480, 120],
      ]
    );
  });

  it("warns about multiple tempo changes on import but keeps note beats", () => {
    const conductor = smoothTrack();
    conductor.tempos = [
      { tick: 0, bpm: 100 },
      { tick: 1920, bpm: 140 },
    ];
    const melody = smoothTrack();
    melody.notes = [
      { tick: 0, durationTicks: 240, note: 60, velocity: 100, channel: 0 },
      { tick: 1920, durationTicks: 240, note: 64, velocity: 100, channel: 0 },
    ];
    const plan = planMidiImport({ format: 1, ppq: 480, tracks: [conductor, melody], warnings: [] });
    assert.equal(plan.bpm, 100);
    assert.deepEqual(
      plan.tempoMap.map((t) => [t.beat, t.bpm]),
      [
        [0, 100],
        [4, 140],
      ]
    );
    assert.ok(plan.warnings.some((w) => /tempo changes/.test(w)));
    assert.deepEqual(
      plan.synthTracks[0].steps.map((n) => n.step),
      [0, 16]
    );
  });
});
