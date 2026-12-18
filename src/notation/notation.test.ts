import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DawTrack, SynthStep } from "../types";
import { buildArrangementSmf } from "../midi/arrangementMidi";
import { parseSmf, writeSmf } from "../midi/smf";
import {
  buildScoreFromArrangement,
  decomposeDuration,
  keySignatureAlterations,
  keySignatureFromString,
  scoreFromSmf,
  scoreToSmf,
  spellPitch,
} from "./scoreModel";
import {
  addScoreNote,
  applyScoreToTracks,
  removeScoreNote,
  scorePartToDrumGrid,
  scorePartToSynthSteps,
  summarizeScore,
  transposeScorePart,
  updateScoreNote,
} from "./scoreEdit";
import { layoutScore, pitchFromStaffStep, notationSegmentsForNote } from "./scoreLayout";
import { scoreToMusicXml } from "./musicxml";
import { scoreToSvg } from "./scoreSvg";

function track(overrides: Partial<DawTrack> & { id: string }): DawTrack {
  return {
    name: overrides.name || overrides.id,
    type: "synth",
    color: "#fff",
    volume: 1,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    ...overrides,
  };
}

function arrangementTracks(): DawTrack[] {
  const synthSteps: SynthStep[] = [
    { step: 0, midi: 60, velocity: 0.8, lengthSteps: 4 },
    { step: 8, midi: 64, velocity: 0.6, lengthSteps: 2 },
    { step: 16, midi: 67, velocity: 1, lengthSteps: 8 },
  ];
  return [
    track({ id: "lead", name: "Lead", type: "synth", synthSteps }),
    track({
      id: "drums",
      name: "Drums",
      type: "drums",
      drumGrid: {
        kick: [true, false, false, false, false, false, false, false, true, ...new Array(7).fill(false)],
        sub808: new Array(16).fill(false),
        snare: [false, false, false, false, true, ...new Array(11).fill(false)],
        hatClosed: new Array(16).fill(false),
        hatOpen: new Array(16).fill(false),
        perc: new Array(16).fill(false),
      },
    }),
  ];
}

describe("notation key signatures and spelling", () => {
  it("parses major/minor labels into circle-of-fifths positions", () => {
    assert.equal(keySignatureFromString("F Minor").fifths, -4);
    assert.equal(keySignatureFromString("F Minor").mode, "minor");
    assert.equal(keySignatureFromString("C# major").fifths, 7);
    assert.equal(keySignatureFromString("Bb").fifths, -2);
    assert.equal(keySignatureFromString("D# minor").fifths, 6);
    assert.equal(keySignatureFromString("nonsense").fifths, 0);
  });

  it("spells accidentals with the key signature preference", () => {
    assert.equal(keySignatureAlterations(-4).B, -1);
    assert.equal(keySignatureAlterations(-4).A, -1);
    assert.equal(keySignatureAlterations(2).F, 1);
    assert.equal(spellPitch(61, 2).letter, "C");
    assert.equal(spellPitch(61, 2).alter, 1);
    assert.equal(spellPitch(61, -4).letter, "D");
    assert.equal(spellPitch(61, -4).alter, -1);
    assert.equal(spellPitch(60, 0).octave, 4);
    assert.equal(spellPitch(59, 0).letter, "B");
    assert.equal(spellPitch(59, 0).octave, 3);
  });

  it("decomposes arbitrary durations into notatable segments with ties", () => {
    const segments = decomposeDuration(2.25);
    assert.equal(segments.reduce((sum, s) => sum + s.durationBeats, 0), 2.25);
    assert.ok(segments.length >= 2);
    assert.equal(segments[0].tie, segments.length > 1);
    const odd = decomposeDuration(0.4);
    assert.ok(odd.reduce((sum, s) => sum + s.durationBeats, 0) >= 0.375);
    assert.ok(odd.every((s) => s.type.length > 0));
  });
});

describe("notation MIDI round-trip", () => {
  it("builds a score from the arrangement, then round-trips through SMF", () => {
    const score = buildScoreFromArrangement(
      { bpm: 96, bars: 2, slices: [], tracks: arrangementTracks() },
      { title: "Round Trip", key: "F Minor" }
    );
    assert.equal(score.parts.length, 2);
    assert.equal(score.bpm, 96);
    assert.equal(score.key.fifths, -4);
    assert.equal(score.parts[0].trackId, "lead");
    assert.equal(score.parts[0].notes.length, 3);
    assert.equal(score.parts[1].percussion, true);

    const file = scoreToSmf(score);
    assert.equal(file.format, 1);
    assert.deepEqual(file.tracks[0].keySignatures?.[0], { tick: 0, fifths: -4, mode: "minor" });
    const parsed = parseSmf(writeSmf(file));
    const rewritten = scoreFromSmf(parsed, { title: "Round Trip" });
    assert.equal(rewritten.parts.length, 2);
    assert.deepEqual(
      rewritten.parts[0].notes.map((n) => [n.pitch, n.beat, n.durationBeats, n.velocity]),
      score.parts[0].notes.map((n) => [n.pitch, n.beat, n.durationBeats, n.velocity])
    );
    assert.equal(rewritten.key.fifths, -4);
    assert.equal(rewritten.key.mode, "minor");
    assert.equal(rewritten.bpm, 96);
    assert.deepEqual(rewritten.timeSignature, { numerator: 4, denominator: 4 });
    assert.ok(rewritten.parts[1].percussion);
  });

  it("round-trips markers as sections and preserves 3/4 bars", () => {
    const score = buildScoreFromArrangement({
      bpm: 120,
      bars: 2,
      slices: [],
      tracks: arrangementTracks(),
      timeSignature: { numerator: 3, denominator: 4 },
      markers: [
        { beat: 0, name: "Intro", kind: "section" },
        { beat: 3, name: "Drop", kind: "marker" },
      ],
    });
    score.timeSignature = { numerator: 3, denominator: 4 };
    const parsed = parseSmf(writeSmf(scoreToSmf(score)));
    const back = scoreFromSmf(parsed);
    assert.deepEqual(back.timeSignature, { numerator: 3, denominator: 4 });
    assert.deepEqual(
      back.markers.map((m) => [m.name, m.kind, m.beat]),
      [
        ["Intro", "section", 0],
        ["Drop", "marker", 3],
      ]
    );
  });

  it("splits long notes at bar lines into tied notation segments", () => {
    const segments = notationSegmentsForNote(
      { id: "n", pitch: 60, beat: 3, durationBeats: 3, velocity: 100, voice: 0 },
      { numerator: 4, denominator: 4 }
    );
    assert.ok(segments.length >= 2);
    assert.equal(segments[0].beat, 3);
    assert.ok(segments[0].tieToNext);
    assert.equal(segments[1].beat, 4);
    assert.ok(segments[1].tieFromPrev);
    assert.equal(segments.reduce((sum, s) => sum + s.duration, 0), 3);
  });

  it("round-trips a variable tempo map through the score and MIDI export", () => {
    const score = buildScoreFromArrangement(
      {
        bpm: 96,
        bars: 2,
        slices: [],
        tracks: arrangementTracks(),
        tempoMap: [
          { beat: 0, bpm: 96 },
          { beat: 4, bpm: 120 },
        ],
      },
      { title: "Tempo Map Score" }
    );
    assert.equal(score.bpm, 96);
    assert.deepEqual(
      score.tempoMap?.map((point) => [point.beat, point.bpm]),
      [
        [0, 96],
        [4, 120],
      ]
    );
    const parsed = parseSmf(writeSmf(scoreToSmf(score)));
    const tempos = parsed.tracks.flatMap((t) => t.tempos).sort((a, b) => a.tick - b.tick);
    assert.equal(tempos.length, 2);
    assert.equal(tempos[1].bpm, 120);
    const back = scoreFromSmf(parsed);
    assert.deepEqual(
      back.tempoMap?.map((point) => [point.beat, point.bpm]),
      [
        [0, 96],
        [4, 120],
      ]
    );
    const xml = scoreToMusicXml(score);
    assert.match(xml, /<sound tempo="120"\/>/);
  });
});

describe("score editing and arrangement application", () => {
  it("adds, edits, transposes and removes notes immutably", () => {
    const base = buildScoreFromArrangement({ bpm: 94, bars: 2, slices: [], tracks: arrangementTracks() });
    const partId = base.parts[0].id;
    const added = addScoreNote(base, partId, { beat: 2, pitch: 72, durationBeats: 0.5, velocity: 90 });
    assert.ok(added.note);
    assert.equal(added.score.parts[0].notes.length, base.parts[0].notes.length + 1);
    assert.equal(base.parts[0].notes.length, 3, "original score is untouched");
    const edited = updateScoreNote(added.score, partId, added.note!.id, { pitch: 74, durationBeats: 1 });
    const editedNote = edited.parts[0].notes.find((n) => n.id === added.note!.id)!;
    assert.equal(editedNote.pitch, 74);
    assert.equal(editedNote.durationBeats, 1);
    const transposed = transposeScorePart(edited, partId, 3);
    assert.ok(transposed.parts[0].notes.every((n, i) => n.pitch === edited.parts[0].notes[i].pitch + 3));
    const removed = removeScoreNote(transposed, partId, added.note!.id);
    assert.equal(removed.parts[0].notes.length, base.parts[0].notes.length);
  });

  it("applies edited score parts back to synth steps and drum grids", () => {
    const score = buildScoreFromArrangement({ bpm: 94, bars: 2, slices: [], tracks: arrangementTracks() });
    const partId = score.parts[0].id;
    const added = addScoreNote(score, partId, { beat: 3, pitch: 69, durationBeats: 0.75, velocity: 100 });
    const parts = added.score.parts.map((part) =>
      part.trackId === "lead"
        ? {
            ...part,
            notes: part.notes.map((note) =>
              note.pitch === 64 ? { ...note, pitch: 65 } : note
            ),
          }
        : part
    );
    const result = applyScoreToTracks({ ...added.score, parts }, arrangementTracks());
    assert.equal(result.updated, 2);
    const lead = result.tracks.find((t) => t.id === "lead")!;
    assert.ok(lead.synthSteps?.some((s) => s.step === 12 && s.midi === 69));
    assert.ok(lead.synthSteps?.some((s) => s.midi === 65));
    const drums = result.tracks.find((t) => t.id === "drums")!;
    assert.equal(drums.drumGrid?.kick[0], true);
    assert.equal(drums.drumGrid?.snare[4], true);
    assert.deepEqual(summarizeScore(score).parts.map((p) => p.notes), [3, 6]);
  });

  it("converts drum parts and synth parts without track ids", () => {
    const score = buildScoreFromArrangement({ bpm: 120, bars: 2, slices: [], tracks: arrangementTracks() });
    const drums = score.parts[1];
    const grid = scorePartToDrumGrid(drums, 2);
    assert.equal(grid.kick.length, 32);
    assert.equal(grid.kick[0], true);
    const synth = scorePartToSynthSteps(score.parts[0]);
    assert.deepEqual(synth.map((s) => s.step), [0, 8, 16]);
  });

  it("does not rewrite sampler clips when a sampler part is applied", () => {
    const sampler: DawTrack = {
      id: "samp",
      name: "Sampler",
      type: "sampler",
      color: "#fff",
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      sendToFx: false,
      events: [{ sliceIndex: 0, beatStart: 0, durationBeats: 1, chromaticOffset: 0 }],
    };
    const score = {
      title: "Sampler Score",
      bpm: 120,
      timeSignature: { numerator: 4, denominator: 4 },
      key: { fifths: 0, mode: "major" as const },
      ppq: 480,
      bars: 2,
      markers: [],
      warnings: [],
      parts: [
        {
          id: "part-0",
          trackId: "samp",
          name: "Sampler",
          channel: 0,
          clef: "treble" as const,
          percussion: false,
          notes: [{ id: "n1", pitch: 36, beat: 0, durationBeats: 1, velocity: 100, voice: 0 }],
        },
      ],
    };
    const result = applyScoreToTracks(score, [sampler]);
    assert.equal(result.updated, 0);
    assert.equal(result.skipped, 1);
    assert.ok(result.warnings.some((warning) => /sampler slices/.test(warning)));
    assert.deepEqual(result.tracks[0], sampler, "sampler events remain untouched");
  });
});

describe("score layout, SVG and MusicXML export", () => {
  it("lays out every note on a staff with measurable geometry", () => {
    const score = buildScoreFromArrangement({ bpm: 94, bars: 2, slices: [], tracks: arrangementTracks() });
    const layout = layoutScore(score, { measuresPerSystem: 2, pageWidth: 900 });
    assert.ok(layout.systems.length >= 1);
    assert.equal(layout.notes.length >= score.parts.reduce((n, p) => n + p.notes.length, 0), true);
    for (const note of layout.notes) {
      assert.ok(Number.isFinite(note.x) && Number.isFinite(note.y));
      assert.ok(note.x > 0 && note.x < layout.width);
      assert.ok(note.y > 0 && note.y < layout.height);
      assert.ok(note.segment.type.length > 0);
    }
    assert.equal(pitchFromStaffStep(0, "treble"), 64, "E4 sits on the treble bottom line");
    assert.equal(pitchFromStaffStep(0, "bass"), 43, "G2 sits on the bass bottom line");
  });

  it("exports deterministic SVG and a complete MusicXML document", () => {
    const score = buildScoreFromArrangement(
      { bpm: 100, bars: 2, slices: [], tracks: arrangementTracks(), markers: [{ beat: 4, name: "Hook", kind: "section" }] },
      { title: "Export Test", key: "F Minor" }
    );
    const svg = scoreToSvg(score);
    assert.match(svg, /^<svg xmlns=/);
    assert.match(svg, /Export Test/);
    assert.ok((svg.match(/<ellipse|<path/g) || []).length > 10);
    assert.match(svg, /♯|♭/);
    assert.match(svg, /Hook/);
    const svgAgain = scoreToSvg(score);
    assert.equal(svg, svgAgain, "same score must render identically");

    const keyGlyphs = [...svg.matchAll(/<text x="[^"]*" y="([\d.]+)" font-size="15"[^>]*>[♯♭]<\/text>/g)];
    assert.ok(keyGlyphs.length >= 1, "key signature glyphs render");
    for (const glyph of keyGlyphs) {
      const y = Number(glyph[1]);
      assert.ok(y > 60 && y < 220, `key signature stays on the staff (y=${y})`);
    }

    const xml = scoreToMusicXml(score, { composer: "CrateLab" });
    assert.match(xml, /<\?xml version="1.0"/);
    assert.match(xml, /<score-partwise version="4.0">/);
    assert.match(xml, /<fifths>-4<\/fifths>/);
    assert.match(xml, /<mode>minor<\/mode>/);
    assert.match(xml, /<time><beats>4<\/beats><beat-type>4<\/beat-type><\/time>/);
    assert.match(xml, /<part id="P1">/);
    assert.match(xml, /<part id="P2">/);
    assert.ok((xml.match(/<measure number=/g) || []).length >= 4);
    assert.ok((xml.match(/<note>/g) || []).length >= 6);
    assert.match(xml, /<unpitched>/);
    assert.match(xml, /<words>Hook<\/words>/);
    assert.equal((xml.match(/<backup>/g) || []).length >= 0, true);
  });
});

describe("notation guard rails", () => {
  it("honours the arrangement length even after the last note", () => {
    const score = buildScoreFromArrangement({
      bpm: 94,
      bars: 8,
      slices: [],
      tracks: [
        track({
          id: "short",
          name: "Short",
          type: "synth",
          synthSteps: [{ step: 0, midi: 60, velocity: 0.8, lengthSteps: 1 }],
        }),
      ],
    });
    assert.equal(score.bars, 8);
    assert.equal(score.parts[0].notes.length, 1);
  });

  it("handles an empty arrangement without throwing", () => {
    const score = buildScoreFromArrangement({
      bpm: 94,
      bars: 1,
      slices: [],
      tracks: [track({ id: "empty", name: "Empty", type: "synth", synthSteps: [] })],
    });
    assert.equal(score.parts.length, 0);
    assert.ok(score.warnings.length > 0);
    const svg = scoreToSvg(score);
    assert.match(svg, /<svg/);
    const xml = scoreToMusicXml(score);
    assert.match(xml, /<part-list>/);
    assert.doesNotMatch(xml, /<part id=/);
    applyScoreToTracks(score, []);
    layoutScore(score);
  });

  it("keeps the score exporter consistent with the MIDI exporter", () => {
    const arrangement = buildArrangementSmf({
      bpm: 94,
      bars: 2,
      slices: [],
      tracks: arrangementTracks(),
      respectMute: false,
    });
    const score = buildScoreFromArrangement(
      { bpm: 94, bars: 2, slices: [], tracks: arrangementTracks() },
      { respectMute: false }
    );
    const scoreNotes = score.parts.reduce((sum, part) => sum + part.notes.length, 0);
    const midiNotes = arrangement.file.tracks
      .filter((t) => t.name !== "CrateLab Conductor")
      .reduce((sum, t) => sum + t.notes.length, 0);
    assert.equal(scoreNotes, midiNotes);
  });
});
