import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CONTROLLER_PRESETS,
  bindingsForPreset,
  findBinding,
  getControllerPreset,
  learnBinding,
  loadControllerSettings,
  matchControllerPreset,
  parseMidiMessage,
  resolveMidiEvent,
  sanitizeControllerSettings,
  saveControllerSettings,
  scaleBindingValue,
} from "./controllerPresets";

describe("MIDI controller parsing and mapping", () => {
  it("parses CC, note-on and note-off messages", () => {
    assert.deepEqual(parseMidiMessage([0xb0, 70, 100]), {
      type: "cc",
      number: 70,
      channel: 0,
      value: 100,
      status: 0xb0,
    });
    assert.deepEqual(parseMidiMessage([0x95, 38, 120]), {
      type: "note",
      number: 38,
      channel: 5,
      value: 120,
      status: 0x95,
    });
    assert.equal(parseMidiMessage([0x85, 38, 64])?.value, 0);
    assert.equal(parseMidiMessage([0xf8]), null);
    assert.equal(parseMidiMessage([0x90]), null);
  });

  it("finds channel-agnostic bindings and ignores note-offs for triggers", () => {
    const preset = getControllerPreset("generic-8");
    const cc = parseMidiMessage([0xb2, 70, 127])!;
    assert.equal(findBinding(preset.bindings, cc)?.id, "gen-vol");
    const noteOn = parseMidiMessage([0x90, 36, 100])!;
    assert.equal(findBinding(preset.bindings, noteOn)?.mode, "trigger");
    const noteOff = parseMidiMessage([0x80, 36, 0])!;
    assert.equal(findBinding(preset.bindings, noteOff), null);
  });

  it("scales absolute parameters including exponential cutoff", () => {
    const preset = getControllerPreset("generic-8");
    const volume = preset.bindings.find((binding) => binding.id === "gen-vol")!;
    assert.equal(scaleBindingValue(volume, 0), 0);
    assert.equal(scaleBindingValue(volume, 127), 1.4);
    assert.ok(Math.abs(scaleBindingValue(volume, 64) - 0.7055) < 0.01);

    const pan = preset.bindings.find((binding) => binding.id === "gen-pan")!;
    assert.ok(Math.abs(scaleBindingValue(pan, 64)) < 0.02);
    assert.equal(scaleBindingValue(pan, 0), -1);
    assert.equal(scaleBindingValue(pan, 127), 1);

    const cutoff = preset.bindings.find((binding) => binding.id === "gen-cutoff")!;
    assert.equal(Math.round(scaleBindingValue(cutoff, 0)), 40);
    assert.equal(Math.round(scaleBindingValue(cutoff, 127)), 18000);
    const mid = scaleBindingValue(cutoff, 64);
    assert.ok(mid > 500 && mid < 3000, `mid cutoff ${mid}`);
  });

  it("resolves actions for track, master, transport, slice and drum targets", () => {
    const generic = getControllerPreset("generic-8");
    const action = resolveMidiEvent(generic.bindings, parseMidiMessage([0xb0, 71, 0])!);
    assert.equal(action?.target.kind, "track");
    assert.equal(action?.target.kind === "track" ? action.target.param : "", "pan");
    const pad = resolveMidiEvent(generic.bindings, parseMidiMessage([0x90, 40, 127])!);
    assert.equal(pad?.target.kind, "slice");
    assert.equal(pad?.target.kind === "slice" ? pad.target.index : -1, 4);
    const play = resolveMidiEvent(generic.bindings, parseMidiMessage([0x90, 90, 64])!);
    assert.equal(play?.target.kind, "transport");
    assert.equal(play?.target.kind === "transport" ? play.target.action : "", "play");

    const mpk = getControllerPreset("akai-mpk-mini");
    const kick = resolveMidiEvent(mpk.bindings, parseMidiMessage([0x99, 44, 100])!);
    assert.equal(kick?.target.kind, "drum");
    assert.equal(kick?.target.kind === "drum" ? kick.target.lane : "", "kick");

    const nano = getControllerPreset("korg-nanokontrol2");
    const fader = resolveMidiEvent(nano.bindings, parseMidiMessage([0xb0, 3, 127])!);
    assert.equal(fader?.target.kind, "trackIndex");
    assert.equal(fader?.target.kind === "trackIndex" ? fader.target.index : -1, 3);
    assert.equal(fader?.value, 1.4);
  });

  it("learns overrides and replaces the old mapping", () => {
    const preset = getControllerPreset("generic-8");
    const settings = sanitizeControllerSettings({ presetId: preset.id });
    const learned = learnBinding(settings, "gen-vol", { type: "cc", number: 11, channel: 2 });
    const learnedTwice = learnBinding(learned, "gen-vol", { type: "cc", number: 12 });
    assert.equal(learnedTwice.overrides.length, 1);
    const bindings = bindingsForPreset(preset, learnedTwice.overrides);
    const binding = bindings.find((entry) => entry.id === "gen-vol")!;
    assert.deepEqual(binding.message, { type: "cc", number: 12 });
    assert.equal(resolveMidiEvent(bindings, parseMidiMessage([0xb0, 11, 100])!), null);
    assert.ok(resolveMidiEvent(bindings, parseMidiMessage([0xb0, 12, 100])!));
  });

  it("sanitizes bad settings and persists locally", () => {
    assert.deepEqual(sanitizeControllerSettings(null), {
      presetId: CONTROLLER_PRESETS[0].id,
      deviceId: null,
      deviceName: null,
      overrides: [],
    });
    assert.equal(
      sanitizeControllerSettings({ presetId: "bogus" }).presetId,
      CONTROLLER_PRESETS[0].id
    );
    const cleaned = sanitizeControllerSettings({
      presetId: "korg-nanokontrol2",
      overrides: [
        { bindingId: "nk-fader-1", message: { type: "cc", number: 999 } },
        { bindingId: "bad", message: { type: "pitch", number: 1 } },
      ],
    });
    assert.equal(cleaned.presetId, "korg-nanokontrol2");
    assert.deepEqual(cleaned.overrides, []);

    const store = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    };
    const saved = { ...cleaned, deviceId: "dev-1", deviceName: "Launchkey 49" };
    saveControllerSettings(saved);
    assert.deepEqual(loadControllerSettings(), saved);
  });
});

describe("controller preset catalogue", () => {
  it("has unique ids, valid message numbers and unique bindings", () => {
    const ids = new Set<string>();
    for (const preset of CONTROLLER_PRESETS) {
      assert.ok(!ids.has(preset.id), `duplicate preset ${preset.id}`);
      ids.add(preset.id);
      assert.ok(preset.bindings.length >= 8, `${preset.id} bindings`);
      const bindingIds = new Set<string>();
      const messages = new Set<string>();
      for (const binding of preset.bindings) {
        assert.ok(!bindingIds.has(binding.id), `duplicate binding ${binding.id}`);
        bindingIds.add(binding.id);
        assert.ok(binding.message.number >= 0 && binding.message.number <= 127);
        assert.ok(["cc", "note"].includes(binding.message.type));
        const key = `${binding.message.type}:${binding.message.number}`;
        assert.ok(!messages.has(key), `${preset.id} duplicate message ${key}`);
        messages.add(key);
        assert.ok(binding.label.length > 0);
        assert.ok(binding.target.kind.length > 0);
      }
    }
    assert.ok(CONTROLLER_PRESETS.some((preset) => preset.vendor === "Korg"));
    assert.ok(CONTROLLER_PRESETS.every((preset) => preset.description.length > 20));
  });

  it("matches device names and falls back safely", () => {
    assert.equal(matchControllerPreset("Novation Launchkey 49 MIDI")?.id, "novation-launchkey");
    assert.equal(matchControllerPreset("nanoKONTROL2 SLIDER/KNOB")?.id, "korg-nanokontrol2");
    assert.equal(matchControllerPreset("MPK mini 3")?.id, "akai-mpk-mini");
    assert.equal(matchControllerPreset("Unknown Device"), null);
    assert.equal(getControllerPreset("none").id, CONTROLLER_PRESETS[0].id);
  });
});
