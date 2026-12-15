import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ARRANGEMENT_TEMPLATES, findTemplate } from "./templates";
import { beatsPerBar, normalizeTimeSignature } from "./meter";

describe("arrangement templates", () => {
  it("registers five unique, well-formed templates", () => {
    assert.equal(ARRANGEMENT_TEMPLATES.length, 5);
    assert.equal(new Set(ARRANGEMENT_TEMPLATES.map((t) => t.id)).size, 5);
    for (const t of ARRANGEMENT_TEMPLATES) {
      assert.ok(t.name.length > 0);
      assert.ok(t.bpm >= 40 && t.bpm <= 240);
      assert.ok(t.bars >= 1 && t.bars <= 32);
      assert.ok(t.swing >= 0 && t.swing <= 0.65);
      const sig = normalizeTimeSignature(t.timeSignature);
      assert.ok(sig.numerator >= 1);
      const total = t.bars * beatsPerBar(sig);
      for (const m of t.markers) {
        assert.ok(m.beat >= 0 && m.beat <= total, `${t.id}: marker outside song`);
      }
    }
  });

  it("builds complete, uniquely-identified tracks with musical content", () => {
    for (const template of ARRANGEMENT_TEMPLATES) {
      const tracks = template.build();
      assert.ok(tracks.length >= 3, `${template.id} should provide tracks`);
      assert.equal(
        new Set(tracks.map((t) => t.id)).size,
        tracks.length,
        `${template.id} ids must be unique`
      );
      assert.ok(tracks.some((t) => t.type === "sampler"));
      assert.ok(tracks.some((t) => t.type === "drums"));
      assert.ok(tracks.some((t) => t.type === "synth"));
      for (const t of tracks) {
        assert.ok(t.volume > 0 && t.volume <= 1.5);
        assert.ok(t.color.startsWith("#"));
        if (t.type === "drums") {
          assert.ok(t.drumGrid, `${template.id}: drums need a grid`);
          const lengths = Object.values(t.drumGrid!).map((a) => a.length);
          assert.equal(new Set(lengths).size, 1, `${template.id}: lane lengths aligned`);
          assert.ok(lengths[0] >= 12);
        }
        if (t.type === "synth") {
          assert.ok(t.synthVoice);
          assert.ok(Array.isArray(t.synthSteps));
          if (template.id !== "empty-8") {
            assert.ok((t.synthSteps || []).length > 0, `${template.id}: synth has notes`);
          }
        }
      }
    }
  });

  it("scopes template notes inside their arrangement length", () => {
    for (const template of ARRANGEMENT_TEMPLATES) {
      const totalSteps = template.bars * beatsPerBar(template.timeSignature) * 4;
      for (const track of template.build()) {
        for (const n of track.synthSteps || []) {
          assert.ok(n.step >= 0 && n.step < totalSteps, `${template.id}: note step in range`);
          assert.ok(n.midi >= 12 && n.midi <= 108);
          assert.ok(n.velocity > 0 && n.velocity <= 1);
        }
      }
    }
  });

  it("finds templates by id and returns null for unknown ids", () => {
    assert.equal(findTemplate("boombap-90")?.bpm, 90);
    assert.equal(findTemplate("waltz-3-4")?.timeSignature.numerator, 3);
    assert.equal(findTemplate("nope"), null);
  });
});
