import test from "node:test";
import assert from "node:assert/strict";

import {
  controllerName,
  formatMidiEvent,
  midiNoteId,
  noteName,
  parseMidiMessage,
  type MidiEvent,
} from "../../src/midi/messages";
import {
  CONTROLLER_PRESETS,
  applyMidiCurve,
  controllerPresetMappings,
  scaleMidiValue,
  sanitizeMidiMapping,
  type MidiCcMapping,
} from "../../src/midi/controllers";
import {
  DEFAULT_MPE_CONFIG,
  MpeTracker,
  isMpeMemberChannel,
  mpeMasterChannel,
  mpeMemberChannels,
} from "../../src/midi/mpe";
import { MidiClockTracker } from "../../src/midi/clock";
import { MidiMonitor } from "../../src/midi/monitor";
import {
  MIDI_MAPPING_STORAGE_KEY,
  MidiMappingStore,
} from "../../src/midi/mappingStore";
import {
  MidiRouter,
  type MidiExpression,
  type MidiPlayedNote,
  type MidiPlayedNoteOff,
  type MidiRouterSink,
  type MidiTransportEvent,
} from "../../src/midi/router";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    raw: map,
  };
}

function event(overrides: Partial<MidiEvent>): MidiEvent {
  return {
    type: "noteOn",
    channel: 0,
    data1: 60,
    data2: 100,
    timestamp: 0,
    raw: [],
    ...overrides,
  };
}

/* -------------------------------------------------------------------------- */
/* Parsing                                                                     */
/* -------------------------------------------------------------------------- */

test("parses channel notes, CC, bend and pressure", () => {
  const on = parseMidiMessage([0x90, 60, 100], 10)!;
  assert.equal(on.type, "noteOn");
  assert.equal(on.channel, 0);
  assert.equal(on.note, 60);
  assert.equal(on.velocity, 100 / 127);
  assert.equal(noteName(60), "C4");

  const zeroVelocity = parseMidiMessage([0x95, 64, 0], 11)!;
  assert.equal(zeroVelocity.type, "noteOff");
  assert.equal(zeroVelocity.channel, 5);

  const cc = parseMidiMessage([0xb2, 74, 64], 12)!;
  assert.equal(cc.type, "controlChange");
  assert.equal(cc.controller, 74);
  assert.equal(cc.value, 64);
  assert.equal(cc.normalized, 64 / 127);
  assert.equal(controllerName(74), "Cutoff");

  const bend = parseMidiMessage([0xe0, 0x00, 0x40], 13)!;
  assert.equal(bend.type, "pitchBend");
  assert.equal(bend.bend, 0);
  const bent = parseMidiMessage([0xe0, 0x00, 0x60], 14)!;
  assert.ok((bent.bend ?? 0) > 0.49 && (bent.bend ?? 0) <= 0.5);

  const pressure = parseMidiMessage([0xd3, 80], 15)!;
  assert.equal(pressure.type, "channelPressure");
  assert.equal(pressure.channel, 3);
  assert.equal(pressure.normalized, 80 / 127);

  const poly = parseMidiMessage([0xa1, 67, 55], 16)!;
  assert.equal(poly.type, "polyPressure");
  assert.equal(poly.note, 67);
  assert.equal(poly.normalized, 55 / 127);

  const program = parseMidiMessage([0xc4, 12], 17)!;
  assert.equal(program.type, "programChange");
  assert.equal(program.program, 12);
});

test("parses system clock, transport and song position", () => {
  assert.equal(parseMidiMessage([0xf8])!.type, "clock");
  assert.equal(parseMidiMessage([0xfa])!.type, "start");
  assert.equal(parseMidiMessage([0xfb])!.type, "continue");
  assert.equal(parseMidiMessage([0xfc])!.type, "stop");
  const position = parseMidiMessage([0xf2, 0x10, 0x20])!;
  assert.equal(position.type, "songPosition");
  assert.equal(position.position, (0x20 << 7) | 0x10);
  assert.equal(parseMidiMessage([0xfe])!.type, "activeSensing");
  assert.equal(parseMidiMessage([0xf0, 0x7e])!.type, "sysex");
});

test("rejects malformed messages instead of guessing", () => {
  assert.equal(parseMidiMessage([]), null);
  assert.equal(parseMidiMessage([60, 100, 127]), null);
  assert.equal(parseMidiMessage([0x90, 60]), null);
  assert.equal(parseMidiMessage([0xf2, 1]), null);
});

test("formats monitor labels with channel, note and controller names", () => {
  const label = formatMidiEvent(event({ type: "noteOn", note: 60, velocity: 96 / 127 }));
  assert.match(label, /C4 on/);
  assert.match(label, /vel 96/);
  assert.match(label, /ch 1/);
  assert.match(formatMidiEvent(event({ type: "controlChange", controller: 7, value: 100 })), /Channel Volume/);
  assert.equal(midiNoteId(2, 60), "2:60");
});

/* -------------------------------------------------------------------------- */
/* MPE                                                                         */
/* -------------------------------------------------------------------------- */

test("MPE member channels follow the selected zone", () => {
  const lower = { ...DEFAULT_MPE_CONFIG, enabled: true, zone: "lower" as const, memberCount: 4 };
  assert.deepEqual(mpeMemberChannels(lower), [1, 2, 3, 4]);
  assert.equal(mpeMasterChannel(lower), 0);
  assert.equal(isMpeMemberChannel(lower, 0), false);
  assert.equal(isMpeMemberChannel(lower, 3), true);
  const upper = { ...lower, zone: "upper" as const, memberCount: 3 };
  assert.deepEqual(mpeMemberChannels(upper), [12, 13, 14]);
  assert.equal(mpeMasterChannel(upper), 15);
});

test("MPE tracks per-note bend, pressure and slide", () => {
  const tracker = new MpeTracker({
    ...DEFAULT_MPE_CONFIG,
    enabled: true,
    memberCount: 4,
    bendRangeSemitones: 48,
  });
  const on = tracker.handle(
    event({ type: "noteOn", channel: 1, note: 64, velocity: 100 / 127 })
  );
  assert.equal(on[0].kind, "noteOn");
  const bend = tracker.handle(event({ type: "pitchBend", channel: 1, bend: 0.25 }));
  assert.equal(bend[0].kind, "expression");
  if (bend[0].kind === "expression") assert.ok(Math.abs((bend[0].bendCents ?? 0) - 1200) < 1e-6);

  const pressure = tracker.handle(
    event({ type: "channelPressure", channel: 1, normalized: 0.8 })
  );
  assert.equal(pressure[0].kind, "expression");
  if (pressure[0].kind === "expression") assert.equal(pressure[0].pressure, 0.8);

  const slide = tracker.handle(
    event({ type: "controlChange", channel: 1, controller: 74, normalized: 0.3 })
  );
  assert.equal(slide[0].kind, "expression");
  if (slide[0].kind === "expression") assert.equal(slide[0].timbre, 0.3);

  // Master-channel bend stays global, not per-note.
  const global = tracker.handle(event({ type: "pitchBend", channel: 0, bend: -0.1 }));
  assert.equal(global[0].kind, "globalBend");

  const off = tracker.handle(event({ type: "noteOff", channel: 1, note: 64 }));
  assert.equal(off[0].kind, "noteOff");
  assert.equal(tracker.active().length, 0);
});

test("MPE note replacement releases the previous note on that channel", () => {
  const tracker = new MpeTracker({ ...DEFAULT_MPE_CONFIG, enabled: true, memberCount: 4 });
  tracker.handle(event({ type: "noteOn", channel: 1, note: 60 }));
  const second = tracker.handle(event({ type: "noteOn", channel: 1, note: 67 }));
  assert.equal(second[0].kind, "noteOff");
  assert.equal(second[1].kind, "noteOn");
  assert.equal(tracker.active().length, 1);
  assert.equal(tracker.active()[0].note, 67);
});

/* -------------------------------------------------------------------------- */
/* Clock                                                                       */
/* -------------------------------------------------------------------------- */

function feedClock(tracker: MidiClockTracker, bpm: number, pulses: number) {
  const interval = 60000 / (bpm * 24);
  let time = 0;
  let state = tracker.handleStart(0);
  for (let i = 0; i < pulses; i++) {
    time += interval;
    state = tracker.handleClock(time);
  }
  return state;
}

test("clock estimates 120 and 90 BPM from pulse spacing", () => {
  const fast = new MidiClockTracker();
  const state120 = feedClock(fast, 120, 72);
  assert.ok(Math.abs(state120.bpm - 120) < 0.6, `bpm ${state120.bpm}`);
  assert.equal(state120.confident, true);
  assert.ok(Math.abs(state120.beatsSinceStart - 72 / 24) < 1e-6);

  const slow = new MidiClockTracker();
  const state90 = feedClock(slow, 90, 72);
  assert.ok(Math.abs(state90.bpm - 90) < 0.6, `bpm ${state90.bpm}`);
});

test("clock ignores jitter spikes and rejects out-of-range tempos", () => {
  const tracker = new MidiClockTracker({ minBpm: 40, maxBpm: 240 });
  const interval = 60000 / (120 * 24);
  tracker.handleStart(0);
  let t = 0;
  for (let i = 0; i < 24; i++) {
    t += interval;
    tracker.handleClock(t);
  }
  const stable = tracker.getBpm();
  t += 0.001; // a 1 ms USB jitter is fine
  tracker.handleClock(t);
  assert.ok(Math.abs(tracker.getBpm() - stable) < 2);

  const impossible = new MidiClockTracker({ minBpm: 60, maxBpm: 180 });
  impossible.handleStart(0);
  impossible.handleClock(1);
  impossible.handleClock(2); // 500 BPM > max
  assert.equal(impossible.getBpm(), 0);
});

test("clock start/stop/song-position maintain transport state", () => {
  const tracker = new MidiClockTracker();
  const started = tracker.handleStart(100);
  assert.equal(started.running, true);
  tracker.handleSongPosition(8); // 2 quarter notes
  assert.equal(tracker.state().beatsSinceStart, 2);
  const stopped = tracker.handleStop();
  assert.equal(stopped.running, false);
  tracker.handleContinue(500);
  assert.equal(tracker.state().running, true);
});

/* -------------------------------------------------------------------------- */
/* Monitor                                                                     */
/* -------------------------------------------------------------------------- */

test("monitor keeps a bounded ring with labels and stats", () => {
  const monitor = new MidiMonitor(3);
  let notified = 0;
  const off = monitor.subscribe(() => notified++);
  for (let i = 0; i < 5; i++) {
    monitor.record(event({ type: "noteOn", note: 60 + i, velocity: 1 }));
  }
  assert.equal(monitor.snapshot().length, 3);
  assert.match(monitor.snapshot()[2].text, /E4 on/);
  assert.deepEqual(monitor.stats(), { total: 3, noteOn: 3, noteOff: 0, cc: 0 });
  assert.equal(notified, 5);
  monitor.clear();
  assert.equal(monitor.snapshot().length, 0);
  off();
});

/* -------------------------------------------------------------------------- */
/* Controller presets and mapping store                                        */
/* -------------------------------------------------------------------------- */

test("controller presets are well-formed and cover real device CCs", () => {
  assert.ok(CONTROLLER_PRESETS.length >= 5);
  const ids = new Set<string>();
  for (const preset of CONTROLLER_PRESETS) {
    assert.ok(!ids.has(preset.id), preset.id);
    ids.add(preset.id);
    assert.ok(preset.mappings.length > 0, preset.id);
    for (const mapping of preset.mappings) {
      assert.ok(mapping.cc >= 0 && mapping.cc <= 127, `${preset.id} CC ${mapping.cc}`);
      assert.ok(mapping.min < mapping.max, `${preset.id} ${mapping.id} range`);
      assert.ok(mapping.label.length > 0);
    }
  }
  const mpk = CONTROLLER_PRESETS.find((preset) => preset.id === "akai-mpk-mini-mk3")!;
  const knobs = mpk.mappings.filter((mapping) => mapping.cc >= 70 && mapping.cc <= 77);
  assert.equal(knobs.length, 8);
  const nano = CONTROLLER_PRESETS.find((preset) => preset.id === "korg-nanokontrol2")!;
  assert.ok(nano.mappings.some((mapping) => mapping.cc === 0 && mapping.target.kind === "trackParam"));
  assert.ok(nano.mappings.some((mapping) => mapping.cc === 41 && mapping.target.kind === "transport"));
  const mpe = CONTROLLER_PRESETS.find((preset) => preset.id === "generic-mpe")!;
  assert.equal(mpe.mpe?.enabled, true);
  assert.equal(mpe.mpe?.bendRangeSemitones, 48);
});

test("CC curves and scaling are monotonic and bounded", () => {
  assert.equal(applyMidiCurve(0.5, "linear"), 0.5);
  assert.ok(applyMidiCurve(0.5, "exp") < 0.5);
  assert.ok(applyMidiCurve(0.5, "log") > 0.5);
  const mapping: MidiCcMapping = controllerPresetMappings("generic").find(
    (item) => item.cc === 74
  )!;
  const low = scaleMidiValue(mapping, 0);
  const high = scaleMidiValue(mapping, 1);
  assert.equal(low, mapping.min);
  assert.equal(high, mapping.max);
  const mid = scaleMidiValue(mapping, 0.5);
  assert.ok(mid > low && mid < high);
});

test("sanitizeMidiMapping rejects impossible CCs and targets", () => {
  assert.equal(sanitizeMidiMapping({ cc: 200, target: { kind: "macro", macroId: "tone" } }), null);
  assert.equal(sanitizeMidiMapping({ cc: 1, target: { kind: "nope" } }), null);
  assert.equal(
    sanitizeMidiMapping({ cc: 1, target: { kind: "instrumentParam", param: "filterCutoff", min: 200, max: 100 } })
      ?.max,
    100
  );
  const clean = sanitizeMidiMapping({
    cc: 7,
    channel: 99,
    target: { kind: "trackParam", param: "volume" },
    min: 0,
    max: 1,
    curve: "weird",
    label: "x",
  })!;
  assert.equal(clean.channel, 15);
  assert.equal(clean.curve, "linear");
});

test("mapping store loads defaults, persists learn and survives reload", () => {
  const storage = memoryStorage();
  const store = new MidiMappingStore(storage);
  const initial = store.snapshot();
  assert.equal(initial.presetId, "generic");
  assert.ok(initial.mappings.length >= 5);
  assert.equal(initial.snapNotes, false);

  store.beginLearn({ kind: "macro", macroId: "tone" }, null, "Learn tone");
  const learned = store.completeLearn(2, 22)!;
  assert.equal(learned.cc, 22);
  assert.equal(learned.channel, 2);
  assert.equal(learned.target.kind, "macro");
  assert.ok(store.getMapping(2, 22));

  const reloaded = new MidiMappingStore(storage);
  assert.ok(reloaded.getMapping(2, 22), "mapping did not persist");
  assert.equal(reloaded.snapshot().mappings.length, initial.mappings.length + 1);

  reloaded.setSnapNotes(true);
  reloaded.setSnapSettings({ key: 2, scale: "major", strength: 0.5 });
  const snapReload = new MidiMappingStore(storage).snapshot();
  assert.equal(snapReload.snapNotes, true);
  assert.equal(snapReload.snapSettings.key, 2);
  assert.equal(snapReload.snapSettings.scale, "major");
  assert.equal(snapReload.snapSettings.strength, 0.5);

  reloaded.applyPreset("generic-mpe");
  assert.equal(reloaded.snapshot().mpe.enabled, true);
  assert.ok(reloaded.snapshot().mpe.memberCount === 15);

  const removed = reloaded.removeMapping(reloaded.snapshot().mappings[0].id);
  assert.equal(removed.mappings.length, reloaded.snapshot().mappings.length);
});

test("mapping store channel-specific assignments win and invalid storage falls back", () => {
  const storage = memoryStorage();
  storage.setItem(MIDI_MAPPING_STORAGE_KEY, "{not json");
  const store = new MidiMappingStore(storage);
  assert.equal(store.snapshot().presetId, "generic");

  store.setMappings([
    {
      id: "any",
      cc: 1,
      channel: null,
      target: { kind: "macro", macroId: "tone" },
      min: 0,
      max: 1,
      curve: "linear",
      label: "any",
    },
    {
      id: "ch2",
      cc: 1,
      channel: 2,
      target: { kind: "trackParam", param: "volume" },
      min: 0,
      max: 1.5,
      curve: "linear",
      label: "ch2",
    },
  ]);
  assert.equal(store.getMapping(2, 1)?.id, "ch2");
  assert.equal(store.getMapping(4, 1)?.id, "any");
});

/* -------------------------------------------------------------------------- */
/* Router                                                                      */
/* -------------------------------------------------------------------------- */

class RecordingSink implements MidiRouterSink {
  notes: MidiPlayedNote[] = [];
  offs: MidiPlayedNoteOff[] = [];
  expressions: MidiExpression[] = [];
  controls: Array<{ mapping: MidiCcMapping; value: number; normalized: number }> = [];
  transports: MidiTransportEvent[] = [];
  clockBeats: number[] = [];
  noteOn(note: MidiPlayedNote) {
    this.notes.push(note);
  }
  noteOff(note: MidiPlayedNoteOff) {
    this.offs.push(note);
  }
  expression(update: MidiExpression) {
    this.expressions.push(update);
  }
  control(mapping: MidiCcMapping, value: number, normalized: number) {
    this.controls.push({ mapping, value, normalized });
  }
  transport(action: MidiTransportEvent) {
    this.transports.push(action);
  }
  clock(state: { beatsSinceStart: number }) {
    this.clockBeats.push(state.beatsSinceStart);
  }
}

test("router plays notes, matches note-off and applies scale snap", () => {
  const store = new MidiMappingStore(memoryStorage());
  store.setSnapNotes(true);
  const monitor = new MidiMonitor();
  const sink = new RecordingSink();
  const router = new MidiRouter({
    store,
    monitor,
    clock: new MidiClockTracker(),
    sink,
    snapNote: (midi) => (midi === 61 ? 62 : midi),
  });
  router.handle([0x90, 61, 100], 1, "Test Keys");
  assert.equal(sink.notes.length, 1);
  assert.equal(sink.notes[0].id, "0:61");
  assert.equal(sink.notes[0].midi, 62);
  assert.equal(sink.notes[0].sourceMidi, 61);
  router.handle([0x80, 61, 0], 2);
  assert.deepEqual(sink.offs[0], { id: "0:61", channel: 0, midi: 61 });
  assert.equal(monitor.snapshot().length, 2);
  assert.equal(monitor.snapshot()[0].source, "Test Keys");
});

test("router maps CCs to targets and respects channel priority", () => {
  const store = new MidiMappingStore(memoryStorage());
  const sink = new RecordingSink();
  const router = new MidiRouter({ store, sink });
  router.handle([0xb0, 7, 127], 1);
  assert.equal(sink.controls.length, 1);
  assert.equal(sink.controls[0].mapping.cc, 7);
  assert.equal(sink.controls[0].value, 1.5);
  router.handle([0xb0, 1, 64], 2);
  assert.equal(sink.controls[1].mapping.target.kind, "macro");
});

test("router learn rebinds an existing CC and emits the learned mapping", () => {
  const storage = memoryStorage();
  const store = new MidiMappingStore(storage);
  const sink = new RecordingSink();
  const router = new MidiRouter({ store, sink });
  router.handle([0xb0, 7, 64], 1);
  assert.equal(sink.controls[0].mapping.target.kind, "trackParam");

  store.beginLearn({ kind: "instrumentParam", param: "filterCutoff", min: 200, max: 8000 });
  router.handle([0xb0, 7, 64], 2);
  const learned = sink.controls[1];
  assert.equal(learned.mapping.target.kind, "instrumentParam");
  assert.ok(learned.value > 200 && learned.value < 8000);
  assert.equal(store.getLearnTarget(), null);
  assert.equal(new MidiMappingStore(storage).getMapping(0, 7)?.target.kind, "instrumentParam");
});

test("router routes MPE expression per note and ignores master bend for note ids", () => {
  const storage = memoryStorage();
  const store = new MidiMappingStore(storage);
  store.setMpe({ enabled: true, memberCount: 4, bendRangeSemitones: 48 });
  const sink = new RecordingSink();
  const router = new MidiRouter({ store, sink });
  router.handle([0x91, 64, 100], 1); // member ch 2
  assert.equal(sink.notes[0].id, "1:64");
  router.handle([0xe1, 0x00, 0x60], 2); // per-note bend up
  assert.equal(sink.expressions[0].id, "1:64");
  assert.ok((sink.expressions[0].bendCents ?? 0) > 0);
  router.handle([0xd1, 100], 3); // channel pressure
  assert.equal(sink.expressions[1].id, "1:64");
  assert.ok((sink.expressions[1].pressure ?? 0) > 0.7);
  router.handle([0xe0, 0x00, 0x40], 4); // master bend centre
  assert.equal(sink.expressions[2].id, undefined);
  router.handle([0x81, 64, 0], 5);
  assert.equal(sink.offs[0].id, "1:64");
});

test("router handles transport CCs and MIDI clock", () => {
  const store = new MidiMappingStore(memoryStorage());
  store.applyPreset("korg-nanokontrol2");
  const sink = new RecordingSink();
  const clock = new MidiClockTracker();
  const router = new MidiRouter({ store, sink, clock });
  router.handle([0xb0, 41, 127], 1); // play
  assert.deepEqual(sink.transports, ["play"]);
  router.handle([0xb0, 41, 0], 2); // release does not stop
  assert.deepEqual(sink.transports, ["play"]);
  router.handle([0xb0, 42, 127], 3); // stop
  assert.deepEqual(sink.transports, ["play", "stop"]);
  const interval = 60000 / (120 * 24);
  for (let i = 0; i < 48; i++) router.handle([0xf8], 10 + i * interval);
  assert.ok(Math.abs(clock.getBpm() - 120) < 1);
  assert.ok(sink.clockBeats.length === 48);
});

test("router applies non-MPE aftertouch and pitch bend globally", () => {
  const store = new MidiMappingStore(memoryStorage());
  const sink = new RecordingSink();
  const router = new MidiRouter({ store, sink });
  router.handle([0x90, 60, 100], 1);
  router.handle([0xe0, 0x00, 0x60], 2);
  assert.equal(sink.expressions[0].id, undefined);
  assert.ok((sink.expressions[0].bendCents ?? 0) > 90);
  router.handle([0xd0, 127], 3);
  assert.equal(sink.expressions[1].pressure, 1);
  router.handle([0xa0, 60, 64], 4);
  assert.equal(sink.expressions[2].midi, 60);
  assert.ok((sink.expressions[2].pressure ?? 0) > 0.49);
});
