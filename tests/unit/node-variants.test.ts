import test from "node:test";
import assert from "node:assert/strict";
import {
  FX_PRESETS,
  NODE_DEFINITIONS,
  PRESET_NODE_VARIANTS,
} from "../../src/audio/NodeDefinitions";

test("every FX preset node type and label is in the node library or preset flavors", () => {
  for (const preset of FX_PRESETS) {
    for (const node of preset.graph.nodes) {
      const def = NODE_DEFINITIONS[node.type];
      assert.ok(def, `preset ${preset.id} uses unknown node type ${node.type}`);
      if (node.type === "input" || node.type === "output") continue;
      if (!def.deletable) continue;
      assert.ok(
        PRESET_NODE_VARIANTS.some((v) => v.type === node.type && v.label === node.label),
        `preset ${preset.id} node "${node.label}" (${node.type}) missing from replaceable node library`
      );
    }
  }
});

test("preset node flavors have unique ids and valid parameter keys", () => {
  const ids = new Set<string>();
  for (const variant of PRESET_NODE_VARIANTS) {
    assert.ok(!ids.has(variant.id), `duplicate preset flavor id ${variant.id}`);
    ids.add(variant.id);
    const def = NODE_DEFINITIONS[variant.type];
    assert.ok(def, `flavor ${variant.id} has unknown type ${variant.type}`);
    assert.ok(def.deletable, `flavor ${variant.id} must be deletable/addable`);
    const validKeys = new Set(def.params.map((p) => p.key));
    for (const key of Object.keys(variant.params)) {
      assert.ok(validKeys.has(key), `flavor ${variant.id} has unknown param ${key}`);
    }
  }
  // Regression: Half-Time Pump from the Half-Time preset must be addable.
  assert.ok(
    PRESET_NODE_VARIANTS.some((v) => v.label === "Half-Time Pump"),
    "Half-Time Pump flavor is available"
  );
});
