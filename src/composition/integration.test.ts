import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sanitizeLoadedArrangement } from "../arrangement/sanitize";
import { createTempoSchedule, scheduleSecondsBetween } from "../arrangement/tempoScheduling";
import { performanceRenderFingerprint } from "../audio/renderFingerprints";
import { createDefaultMixState, ensureMixState } from "../audio/MixerEngine";
import { buildArrangementSmf } from "../midi/arrangementMidi";
import { parseSmf, writeSmf } from "../midi/smf";
import type { DawTrack, TempoMap } from "../types";
import { expandSynthNote } from "./performance";
import { chordTrackDefaults } from "./chords";

function track(overrides: Partial<DawTrack> = {}): DawTrack {
  return {
    id: "t1",
    name: "Synth",
    type: "synth",
    color: "#fff",
    volume: 0.8,
    pan: 0,
    muted: false,
    solo: false,
    sendToFx: false,
    synthSteps: [{ step: 0, midi: 60, velocity: 0.8, lengthSteps: 4 }],
    ...overrides,
  };
}

describe("composition persistence sanitizers", () => {
  it("drops automation clips, macros, routes and links that reference deleted tracks", () => {
    const out = sanitizeLoadedArrangement({
      bpm: 94,
      bars: 4,
      tracks: [track()],
      automationClips: [
        {
          id: "keep",
          trackId: "t1",
          param: "volume",
          startBeat: 0,
          lengthBeats: 4,
          repeats: 2,
          enabled: true,
          points: [
            { id: "p1", beat: 0, value: 0.2, curve: "linear" },
            { id: "p2", beat: 9, value: 1, curve: "ease" },
          ],
        },
        {
          id: "drop-track",
          trackId: "missing",
          param: "volume",
          startBeat: 0,
          lengthBeats: 4,
          repeats: 1,
          enabled: true,
          points: [{ id: "p3", beat: 0, value: 1, curve: "linear" }],
        },
        {
          id: "drop-param",
          trackId: "t1",
          param: "bogus",
          startBeat: 0,
          lengthBeats: 4,
          repeats: 1,
          enabled: true,
          points: [{ id: "p4", beat: 0, value: 1, curve: "linear" }],
        },
      ],
      macros: [
        {
          id: "m1",
          name: "Tone",
          value: 2,
          targets: [
            { trackId: "t1", param: "filterCutoff", min: 200, max: 6000, curve: "log" },
            { trackId: "missing", param: "volume", min: 0, max: 1 },
          ],
        },
      ],
      modRoutes: [
        {
          id: "r1",
          enabled: true,
          source: { type: "macro", macroId: "m1" },
          targetTrackId: "t1",
          targetParam: "volume",
          amount: 0.4,
          mode: "add",
        },
        {
          id: "r2",
          enabled: true,
          source: { type: "macro", macroId: "missing" },
          targetTrackId: "t1",
          targetParam: "volume",
          amount: 0.4,
          mode: "add",
        },
      ],
      parameterLinks: [
        {
          id: "l1",
          enabled: true,
          sourceTrackId: "t1",
          sourceParam: "volume",
          targetTrackId: "t1",
          targetParam: "send",
          amount: 2,
        },
        {
          id: "l2",
          enabled: true,
          sourceTrackId: "missing",
          sourceParam: "volume",
          targetTrackId: "t1",
          targetParam: "send",
          amount: 0.2,
        },
      ],
      chordTrack: {
        ...chordTrackDefaults(),
        events: [
          { id: "c1", beat: 0, durationBeats: 4, root: 0, quality: "maj", inversion: 0, octave: 3 },
          { id: "c2", beat: 99, durationBeats: 4, root: 7, quality: "dom7", inversion: 1, octave: 3 },
        ],
      },
      grooveTemplates: [
        {
          id: "g1",
          name: "Groove",
          sizeCells: 4,
          cells: [
            { offsetSteps: 0.9, velocity: 2, hits: 1 },
            { offsetSteps: -0.9, velocity: -1, hits: 1 },
            { offsetSteps: 0, velocity: 0.5, hits: 0 },
            { offsetSteps: 0, velocity: 0.5, hits: 0 },
          ],
          source: "extract",
          createdAt: 10,
        },
        { id: "bad", name: "Bad", sizeCells: 4, cells: [], source: "extract", createdAt: 0 },
      ],
    });

    assert.equal(out.automationClips.length, 1);
    assert.equal(out.automationClips[0].id, "keep");
    // Clip points are local: a point past lengthBeats is clamped to the end.
    assert.equal(out.automationClips[0].points[1].beat, 4);
    assert.equal(out.macros.length, 1);
    assert.equal(out.macros[0].value, 1);
    assert.equal(out.macros[0].targets.length, 1);
    assert.deepEqual(out.modRoutes.map((route) => route.id), ["r1"]);
    assert.deepEqual(out.parameterLinks.map((link) => link.id), ["l1"]);
    assert.equal(out.parameterLinks[0].amount, 1);
    assert.deepEqual(out.chordTrack.events.map((event) => event.id), ["c1"]);
    assert.equal(out.grooveTemplates.length, 1);
    assert.equal(out.grooveTemplates[0].cells[0].offsetSteps, 0.5);
    assert.equal(out.grooveTemplates[0].cells[0].velocity, 1);
    assert.equal(out.grooveTemplates[0].cells[1].offsetSteps, -0.5);
    assert.equal(out.grooveTemplates[0].cells[1].velocity, 0.05);
  });
});

describe("composition follows the tempo map", () => {
  it("converts micro-timing offsets and gates into local seconds", () => {
    const notes = [{ step: 0, midi: 60, velocity: 0.8, lengthSteps: 4, offsetSteps: 0.5 }];
    const hit = expandSynthNote(notes[0], "t1", 0)[0];
    const slow: TempoMap = [{ beat: 0, bpm: 60, curve: "step" }];
    const fast: TempoMap = [{ beat: 0, bpm: 120, curve: "step" }];
    const slowSchedule = createTempoSchedule(slow, 60, 16);
    const fastSchedule = createTempoSchedule(fast, 120, 16);
    const slowOffset = scheduleSecondsBetween(slowSchedule, 0, hit.offsetSteps * 0.25);
    const fastOffset = scheduleSecondsBetween(fastSchedule, 0, hit.offsetSteps * 0.25);
    assert.ok(Math.abs(slowOffset - 0.125) < 1e-9);
    assert.ok(Math.abs(fastOffset - 0.0625) < 1e-9);
    const slowGate = scheduleSecondsBetween(
      slowSchedule,
      hit.offsetSteps * 0.25,
      hit.offsetSteps * 0.25 + hit.lengthSteps * 0.25
    );
    const fastGate = scheduleSecondsBetween(
      fastSchedule,
      hit.offsetSteps * 0.25,
      hit.offsetSteps * 0.25 + hit.lengthSteps * 0.25
    );
    assert.ok(Math.abs(slowGate - 1) < 1e-9);
    assert.ok(Math.abs(fastGate - 0.5) < 1e-9);
  });

  it("bakes ratchets and flams into MIDI export with per-hit timing", () => {
    const tracks = [
      track({
        synthSteps: [
          {
            step: 0,
            midi: 60,
            velocity: 0.8,
            lengthSteps: 4,
            ratchet: 4,
            probability: 1,
          },
        ],
      }),
    ];
    const { file, trackNotes } = buildArrangementSmf({
      bpm: 120,
      bars: 1,
      slices: [],
      tracks,
      timeSignature: { numerator: 4, denominator: 4 },
    });
    assert.equal(trackNotes.Synth, 4);
    const parsed = parseSmf(writeSmf(file));
    const exported = parsed.tracks.find((t) => t.name === "Synth")!;
    assert.deepEqual(
      exported.notes.map((note) => note.tick).sort((a, b) => a - b),
      [0, 120, 240, 360]
    );
  });
});

describe("render cache fingerprints include automation and composition state", () => {
  it("changes when clips, macros, routes or links change", () => {
    const tracks = [track()];
    const mix = ensureMixState(createDefaultMixState(tracks), tracks);
    const base = {
      bpm: 120,
      bars: 4,
      timeSignature: { numerator: 4, denominator: 4 },
      swing: 0,
      playbackSpeed: 1,
      slices: [],
      tracks,
      fxBuses: [],
      fxGraph: { nodes: [], connections: [] },
      mix,
      controllers: [],
      automation: [],
      drumKit: "trap-808",
    };
    const baseline = performanceRenderFingerprint(base);
    assert.notEqual(
      performanceRenderFingerprint({
        ...base,
        automationClips: [
          {
            id: "clip",
            trackId: "t1",
            param: "volume",
            startBeat: 0,
            lengthBeats: 4,
            repeats: 1,
            enabled: true,
            points: [{ id: "p", beat: 0, value: 0.5, curve: "linear" }],
          },
        ],
      }),
      baseline
    );
    assert.notEqual(
      performanceRenderFingerprint({
        ...base,
        macros: [{ id: "m", name: "M", value: 0.5, targets: [] }],
      }),
      baseline
    );
    assert.notEqual(
      performanceRenderFingerprint({
        ...base,
        parameterLinks: [
          {
            id: "l",
            enabled: true,
            sourceTrackId: "t1",
            sourceParam: "volume",
            targetTrackId: "t1",
            targetParam: "send",
            amount: 0.2,
          },
        ],
      }),
      baseline
    );
  });
});
