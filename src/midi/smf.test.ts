import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseSmf, writeSmf, summarizeSmf, SmfFile, SmfTrack } from "./smf";

function vlqBytes(value: number): number[] {
  const stack: number[] = [value & 0x7f];
  let rest = value >>> 7;
  while (rest > 0) {
    stack.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  return stack.reverse();
}

function smf(ppq: number, format: number, trackBodies: number[][]): Uint8Array {
  const out: number[] = [];
  const u32 = (v: number) => out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  const u16 = (v: number) => out.push((v >>> 8) & 255, v & 255);
  out.push(0x4d, 0x54, 0x68, 0x64);
  u32(6);
  u16(format);
  u16(trackBodies.length);
  u16(ppq);
  for (const body of trackBodies) {
    out.push(0x4d, 0x54, 0x72, 0x6b);
    u32(body.length);
    out.push(...body);
  }
  return Uint8Array.from(out);
}

function emptyTrack(): SmfTrack {
  return {
    index: 0,
    notes: [],
    tempos: [],
    timeSignatures: [],
    markers: [],
    programChanges: [],
  };
}

describe("SMF writer", () => {
  it("writes a format 0 file for a single track and round-trips notes", () => {
    const track = emptyTrack();
    track.name = "Lead";
    track.notes = [
      { tick: 0, durationTicks: 480, note: 60, velocity: 100, channel: 0 },
      { tick: 240, durationTicks: 120, note: 64, velocity: 80, channel: 0 },
      { tick: 960, durationTicks: 480, note: 67, velocity: 127, channel: 2 },
    ];
    const bytes = writeSmf({ format: 0, ppq: 480, tracks: [track], warnings: [] });
    const parsed = parseSmf(bytes);
    assert.equal(parsed.format, 0);
    assert.equal(parsed.ppq, 480);
    assert.equal(parsed.tracks.length, 1);
    assert.equal(parsed.tracks[0].name, "Lead");
    assert.equal(parsed.tracks[0].notes.length, 3);
    const sorted = parsed.tracks[0].notes.slice().sort((a, b) => a.tick - b.tick || a.note - b.note);
    assert.deepEqual(
      sorted.map((n) => [n.tick, n.note, n.velocity, n.channel]),
      [
        [0, 60, 100, 0],
        [240, 64, 80, 0],
        [960, 67, 127, 2],
      ]
    );
    assert.ok(sorted.every((n) => n.durationTicks > 0));
  });

  it("writes format 1 with tempo, meter, markers and multiple tracks", () => {
    const conductor = emptyTrack();
    conductor.name = "Conductor";
    conductor.tempos = [{ tick: 0, bpm: 93.75 }];
    conductor.timeSignatures = [{ tick: 0, numerator: 7, denominator: 8 }];
    conductor.markers = [
      { tick: 0, name: "Intro" },
      { tick: 1920, name: "Drop" },
    ];
    const bass = emptyTrack();
    bass.name = "Bass";
    bass.notes = [{ tick: 0, durationTicks: 960, note: 33, velocity: 90, channel: 1 }];
    const drums = emptyTrack();
    drums.name = "Drums";
    drums.notes = [
      { tick: 0, durationTicks: 60, note: 36, velocity: 110, channel: 9 },
      { tick: 480, durationTicks: 60, note: 38, velocity: 100, channel: 9 },
    ];
    const file: SmfFile = {
      format: 1,
      ppq: 960,
      tracks: [conductor, bass, drums],
      warnings: [],
    };
    const parsed = parseSmf(writeSmf(file));
    assert.equal(parsed.format, 1);
    assert.equal(parsed.ppq, 960);
    assert.equal(parsed.tracks.length, 3);
    assert.equal(parsed.tracks[0].tempos[0].bpm, 93.75);
    assert.deepEqual(parsed.tracks[0].timeSignatures[0], { tick: 0, numerator: 7, denominator: 8 });
    assert.deepEqual(parsed.tracks[0].markers.map((m) => m.name), ["Intro", "Drop"]);
    assert.equal(parsed.tracks[1].notes[0].note, 33);
    assert.equal(parsed.tracks[2].notes.length, 2);
    assert.ok(parsed.tracks[2].notes.every((n) => n.channel === 9));
  });

  it("preserves independent durations for overlapping same-pitch notes", () => {
    const track = emptyTrack();
    track.notes = [
      { tick: 0, durationTicks: 240, note: 60, velocity: 80, channel: 0 },
      { tick: 120, durationTicks: 240, note: 60, velocity: 90, channel: 0 },
    ];
    const parsed = parseSmf(writeSmf({ format: 0, ppq: 480, tracks: [track], warnings: [] }));
    const notes = parsed.tracks[0].notes.slice().sort((a, b) => a.tick - b.tick);
    assert.equal(notes.length, 2);
    assert.equal(notes[0].tick, 0);
    assert.equal(notes[0].durationTicks, 240);
    assert.equal(notes[1].tick, 120);
    assert.equal(notes[1].durationTicks, 240);
  });

  it("clamps out-of-range values instead of corrupting the file", () => {
    const track = emptyTrack();
    track.notes = [
      { tick: -10, durationTicks: 0, note: 200, velocity: 999, channel: 20 },
    ];
    const parsed = parseSmf(writeSmf({ format: 0, ppq: 480, tracks: [track], warnings: [] }));
    const note = parsed.tracks[0].notes[0];
    assert.ok(note);
    assert.ok(note.tick >= 0);
    assert.ok(note.note <= 127);
    assert.ok(note.velocity <= 127);
    assert.ok(note.channel <= 15);
  });
});

describe("SMF parser", () => {
  it("decodes running status and note-on velocity 0 as note-off", () => {
    const body: number[] = [];
    // track name meta
    body.push(0, 0xff, 0x03, 3, 0x52, 0x53, 0x54);
    // note on C4 vel 100
    body.push(0, 0x90, 60, 100);
    // running status: note on E4
    body.push(...vlqBytes(240), 64, 90);
    // running status note-on with velocity 0 = note off for C4
    body.push(...vlqBytes(240), 60, 0);
    // explicit note-off E4 at +240
    body.push(...vlqBytes(240), 0x80, 64, 0);
    // end of track
    body.push(0, 0xff, 0x2f, 0);
    const parsed = parseSmf(smf(480, 0, [body]));
    const notes = parsed.tracks[0].notes.slice().sort((a, b) => a.tick - b.tick);
    assert.equal(notes.length, 2);
    assert.equal(notes[0].note, 60);
    assert.equal(notes[0].tick, 0);
    assert.equal(notes[0].durationTicks, 480);
    assert.equal(notes[1].note, 64);
    assert.equal(notes[1].tick, 240);
    assert.equal(notes[1].durationTicks, 480);
    assert.equal(parsed.tracks[0].name, "RST");
  });

  it("reads tempo and time signature meta events at their ticks", () => {
    const body: number[] = [];
    const tempoMeta = (micros: number) => [
      0xff,
      0x51,
      3,
      (micros >> 16) & 255,
      (micros >> 8) & 255,
      micros & 255,
    ];
    body.push(0, ...tempoMeta(500000));
    body.push(...vlqBytes(480), ...tempoMeta(400000));
    body.push(0, 0xff, 0x58, 4, 3, 2, 24, 8); // 3/4
    body.push(0, 0xff, 0x2f, 0);
    const parsed = parseSmf(smf(480, 0, [body]));
    assert.equal(parsed.tracks[0].tempos.length, 2);
    assert.equal(parsed.tracks[0].tempos[0].bpm, 120);
    assert.equal(parsed.tracks[0].tempos[1].bpm, 150);
    assert.deepEqual(parsed.tracks[0].timeSignatures[0], { tick: 480, numerator: 3, denominator: 4 });
  });

  it("rejects non-MIDI data with a descriptive error", () => {
    assert.throws(() => parseSmf(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14])), /Not a Standard MIDI File/);
  });

  it("rejects truncated files instead of hanging", () => {
    const bytes = smf(480, 0, [[0, 0x90, 60]]);
    assert.throws(() => parseSmf(bytes), /Unexpected end of MIDI data/);
  });

  it("warns about SMPTE division and still parses notes", () => {
    const body = [0, 0x90, 60, 100, ...vlqBytes(100), 0x80, 60, 0, 0, 0xff, 0x2f, 0];
    const bytes = smf(0xe728, 0, [body]); // SMPTE division bits set
    const parsed = parseSmf(bytes);
    assert.equal(parsed.smpte, true);
    assert.equal(parsed.ppq, 480);
    assert.ok(parsed.warnings.some((w) => /SMPTE/.test(w)));
    assert.equal(parsed.tracks[0].notes.length, 1);
  });

  it("summarizes files for agents", () => {
    const track = emptyTrack();
    track.name = "Keys";
    track.notes = [{ tick: 0, durationTicks: 480, note: 60, velocity: 90, channel: 0 }];
    track.tempos = [{ tick: 0, bpm: 100 }];
    track.timeSignatures = [{ tick: 0, numerator: 4, denominator: 4 }];
    track.markers = [{ tick: 0, name: "Intro" }];
    const summary = summarizeSmf(parseSmf(writeSmf({ format: 0, ppq: 480, tracks: [track], warnings: [] })));
    assert.equal(summary.format, 0);
    assert.equal(summary.ppq, 480);
    assert.equal(summary.noteCount, 1);
    assert.equal(summary.bpm, 100);
    assert.equal(summary.timeSignature, "4/4");
    assert.deepEqual(summary.markers, ["Intro"]);
    assert.ok(summary.durationTicks >= 480);
  });
});
