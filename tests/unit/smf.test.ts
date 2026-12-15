import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PPQ,
  base64ToBytes,
  bytesToBase64,
  encodeSmf,
  midiNoteToName,
  parseSmf,
} from "../../src/midi/smf";
import {
  arrangementToSmf,
  emptyDrumGrid,
  smfToDrumGrid,
  smfToSynthSteps,
} from "../../src/agent/midiProject";
import { createDefaultDawTracks } from "../../src/audio/DawTransport";

function vlq(value: number): number[] {
  let v = value;
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function smfFile(trackBytes: number[], ppq = 96, format = 0): Uint8Array {
  return new Uint8Array([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6,
    (format >> 8) & 0xff, format & 0xff,
    0, 1,
    (ppq >> 8) & 0xff, ppq & 0xff,
    0x4d, 0x54, 0x72, 0x6b,
    (trackBytes.length >>> 24) & 0xff,
    (trackBytes.length >>> 16) & 0xff,
    (trackBytes.length >>> 8) & 0xff,
    trackBytes.length & 0xff,
    ...trackBytes,
  ]);
}

test("SMF round-trips tempo, time signature, channels, notes and durations", () => {
  const bytes = encodeSmf({
    bpm: 96,
    ppq: 480,
    tracks: [
      {
        name: "Lead",
        channel: 0,
        program: 81,
        notes: [
          { tick: 0, durationTicks: 240, midi: 60, velocity: 0.8 },
          { tick: 480, durationTicks: 120, midi: 64, velocity: 0.5 },
        ],
      },
      {
        name: "Drums",
        channel: 9,
        notes: [{ tick: 120, durationTicks: 60, midi: 36, velocity: 1 }],
      },
    ],
  });
  const parsed = parseSmf(bytes);
  assert.equal(parsed.format, 1);
  assert.equal(parsed.ppq, 480);
  assert.equal(parsed.bpm, 96);
  assert.deepEqual(parsed.timeSignature, { numerator: 4, denominator: 4 });
  assert.equal(parsed.durationTicks, 600);

  const lead = parsed.tracks.find((t) => t.name === "Lead");
  assert.ok(lead);
  assert.equal(lead!.channel, 0);
  assert.equal(lead!.program, 81);
  assert.equal(lead!.notes.length, 2);
  assert.deepEqual(
    lead!.notes.map((n) => [n.tick, n.durationTicks, n.midi, Math.round(n.velocity * 127)]),
    [
      [0, 240, 60, 102],
      [480, 120, 64, 64],
    ]
  );

  const drums = parsed.tracks.find((t) => t.name === "Drums");
  assert.ok(drums);
  assert.equal(drums!.channel, 9);
  assert.equal(drums!.notes[0].midi, 36);
});

test("SMF parser understands running status and note-on velocity 0 as note-off", () => {
  const track = [
    0, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, // tempo 500000 = 120 BPM
    0, 0x90, 0x3c, 0x64, // note on C4
    ...vlq(96), 0x3c, 0x00, // running status note on vel 0 -> off after 96 ticks
    0, 0xff, 0x2f, 0x00,
  ];
  const parsed = parseSmf(smfFile(track));
  assert.equal(parsed.bpm, 120);
  assert.equal(parsed.ppq, 96);
  assert.equal(parsed.tracks[0].notes.length, 1);
  const note = parsed.tracks[0].notes[0];
  assert.equal(note.tick, 0);
  assert.equal(note.durationTicks, 96);
  assert.equal(note.midi, 60);
  assert.equal(Math.round(note.velocity * 127), 100);
});

test("SMF parser skips stray system realtime/common bytes without desync", () => {
  const track = [
    0, 0xf8, // stray timing clock
    0, 0x90, 0x3c, 0x64,
    ...vlq(96), 0x3c, 0x00,
    0, 0xff, 0x2f, 0x00,
  ];
  const parsed = parseSmf(smfFile(track));
  assert.equal(parsed.tracks[0].notes.length, 1);
  assert.equal(parsed.tracks[0].notes[0].durationTicks, 96);
});

test("SMF parser reads meta track names and time signatures", () => {
  const track = [
    0, 0xff, 0x03, 0x05, 0x44, 0x72, 0x75, 0x6d, 0x73, // "Drums"
    0, 0xff, 0x58, 0x04, 0x03, 0x03, 24, 8, // 3/8
    0, 0xff, 0x2f, 0x00,
  ];
  const parsed = parseSmf(smfFile(track));
  assert.equal(parsed.tracks[0].name, "Drums");
  assert.deepEqual(parsed.timeSignature, { numerator: 3, denominator: 8 });
});

test("SMF parser rejects malformed files with actionable errors", () => {
  assert.throws(() => parseSmf(new Uint8Array(4)), /too small/);
  assert.throws(() => parseSmf(new Uint8Array(20)), /MThd/);
  const smpte = smfFile([0, 0xff, 0x2f, 0], 96);
  smpte[12] = 0xe7;
  smpte[13] = 0x28;
  assert.throws(() => parseSmf(smpte), /SMPTE/);
  const badRunning = smfFile([0, 0x3c, 0x64, 0, 0xff, 0x2f, 0]);
  assert.throws(() => parseSmf(badRunning), /running status/);
  const truncated = smfFile([0x81]);
  assert.throws(() => parseSmf(truncated), /VLQ|variable-length|end of MIDI/);
});

test("base64 helpers round-trip binary bytes", () => {
  const bytes = Uint8Array.from([0, 1, 2, 127, 128, 200, 255, 77]);
  const b64 = bytesToBase64(bytes);
  assert.deepEqual(Array.from(base64ToBytes(b64)), Array.from(bytes));
  assert.deepEqual(Array.from(base64ToBytes(`data:audio/midi;base64,${b64}`)), Array.from(bytes));
  assert.equal(base64ToBytes("   ").length, 0);
});

test("MIDI note names cover octaves", () => {
  assert.equal(midiNoteToName(0), "C-1");
  assert.equal(midiNoteToName(60), "C4");
  assert.equal(midiNoteToName(69), "A4");
  assert.equal(midiNoteToName(127), "G9");
});

test("arrangementToSmf exports sampler, synth and GM drum tracks", () => {
  const tracks = createDefaultDawTracks();
  tracks[0].events = [
    { id: "e1", sliceIndex: 0, beatStart: 0, durationBeats: 0.5, chromaticOffset: 2, velocity: 0.9 },
    { id: "e2", sliceIndex: 1, beatStart: 2.5, durationBeats: 0.5, chromaticOffset: 0, velocity: 0.7 },
  ];
  const project = arrangementToSmf(tracks, 96, 480);
  const sampler = project.tracks.find((t) => t.name === "Main Chops");
  assert.ok(sampler);
  assert.equal(sampler!.notes.length, 2);
  assert.equal(sampler!.notes[0].tick, 0);
  assert.equal(sampler!.notes[0].midi, 62);
  assert.equal(sampler!.notes[1].tick, 2.5 * 480);

  const synth = project.tracks.find((t) => t.name === "Moog 808 Bass");
  assert.ok(synth);
  assert.equal(synth!.notes.length, 3);
  assert.equal(synth!.notes[0].midi, 41);

  const drums = project.tracks.find((t) => t.name === "Main Drums");
  assert.ok(drums);
  assert.equal(drums!.channel, 9);
  assert.ok(drums!.notes.some((n) => n.midi === 36));
  assert.ok(drums!.notes.every((n) => n.channel === 9));
});

test("smfToSynthSteps picks the densest melodic track and quantizes to 16ths", () => {
  const parsed = parseSmf(
    encodeSmf({
      bpm: 100,
      ppq: 480,
      tracks: [
        { name: "Conductor", channel: 0, notes: [] },
        { name: "Melody", channel: 0, notes: [{ tick: 120, durationTicks: 240, midi: 67, velocity: 0.8 }] },
        { name: "Drums", channel: 9, notes: [{ tick: 0, durationTicks: 60, midi: 36, velocity: 1 }] },
      ],
    })
  );
  const { steps, summary } = smfToSynthSteps(parsed, 64);
  assert.equal(summary.trackName, "Melody");
  assert.equal(steps.length, 1);
  assert.equal(steps[0].step, 1);
  assert.equal(steps[0].midi, 67);
  assert.equal(steps[0].lengthSteps, 2);
  assert.ok(Math.abs(steps[0].velocity - 0.8) < 0.01);
  assert.equal(summary.bpm, 100);
  assert.equal(summary.skippedNotes, 0);
});

test("smfToDrumGrid maps GM notes onto six lanes and respects the bar limit", () => {
  const parsed = parseSmf(
    encodeSmf({
      bpm: 90,
      tracks: [
        {
          name: "Drums",
          channel: 9,
          notes: [
            { tick: 0, durationTicks: 60, midi: 36, velocity: 1 }, // kick
            { tick: 480 / 4, durationTicks: 60, midi: 38, velocity: 1 }, // snare at 16th 1
            { tick: 480 / 2, durationTicks: 60, midi: 42, velocity: 1 }, // closed hat at 16th 2
            { tick: 480 * 100, durationTicks: 60, midi: 46, velocity: 1 }, // out of range
            { tick: 0, durationTicks: 60, midi: 60, velocity: 1 }, // melodic -> unmapped
          ],
        },
      ],
    })
  );
  const { grid, unmapped, summary } = smfToDrumGrid(parsed, 1);
  assert.ok(grid);
  assert.equal(grid!.kick[0], true);
  assert.equal(grid!.snare[1], true);
  assert.equal(grid!.hatClosed[2], true);
  assert.equal(summary.noteCount, 3);
  assert.ok(unmapped >= 1);
  assert.equal(grid!.kick.length, 16);
});

test("smfToDrumGrid aggregates drum notes split across multiple channel-10 tracks", () => {
  const parsed = parseSmf(
    encodeSmf({
      bpm: 90,
      tracks: [
        { name: "Kick", channel: 9, notes: [{ tick: 0, durationTicks: 60, midi: 36, velocity: 1 }] },
        { name: "Snare", channel: 9, notes: [{ tick: 480 / 2, durationTicks: 60, midi: 38, velocity: 1 }] },
        { name: "Hats", channel: 9, notes: [{ tick: 480 / 4, durationTicks: 60, midi: 42, velocity: 1 }] },
      ],
    })
  );
  const { grid, summary } = smfToDrumGrid(parsed, 1);
  assert.ok(grid);
  assert.equal(grid!.kick[0], true);
  assert.equal(grid!.hatClosed[1], true);
  assert.equal(grid!.snare[2], true);
  assert.equal(summary.noteCount, 3);
});

test("empty drum grid always has six lanes of at least one bar", () => {
  const grid = emptyDrumGrid(2);
  assert.equal(Object.keys(grid).length, 6);
  for (const lane of Object.values(grid)) assert.equal(lane.length, 32);
  assert.equal(emptyDrumGrid(0).kick.length, 16);
  assert.equal(emptyDrumGrid(999).kick.length, 512);
});
