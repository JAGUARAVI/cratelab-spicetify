import test from "node:test";
import assert from "node:assert/strict";
import { NODE_DEFINITIONS, FX_PRESETS } from "../../src/audio/NodeDefinitions";
import {
  FX_CATEGORY_LABELS,
  FX_CATEGORY_ORDER,
  FX_MANUAL_ENTRIES,
  FX_MANUAL_RECIPES,
  FX_NODE_COUNT,
  FX_SIGNAL_FLOW_STEPS,
} from "../../src/ui/fxManual";
import type { NodeCategory } from "../../src/types";

test("every FX node has in-app manual copy and a known category", () => {
  assert.equal(FX_NODE_COUNT, Object.keys(NODE_DEFINITIONS).length);
  for (const [type, def] of Object.entries(NODE_DEFINITIONS)) {
    const entry = FX_MANUAL_ENTRIES[type as keyof typeof FX_MANUAL_ENTRIES];
    assert.ok(entry, `missing manual entry for ${type}`);
    assert.ok(entry.summary.trim().length > 8, `${type} summary too short`);
    assert.ok(entry.use.trim().length > 8, `${type} usage copy too short`);
    assert.ok(FX_CATEGORY_ORDER.includes(def.category as NodeCategory), `${type} category missing from order`);
  }
});

test("manual categories and recipes stay present and ordered", () => {
  assert.equal(FX_CATEGORY_ORDER.length, 6);
  for (const category of FX_CATEGORY_ORDER) {
    assert.ok(FX_CATEGORY_LABELS[category], `missing label for ${category}`);
  }
  assert.ok(FX_SIGNAL_FLOW_STEPS.length >= 3);
  assert.ok(FX_MANUAL_RECIPES.length >= 5);
  assert.ok(FX_MANUAL_RECIPES.some((recipe) => /parallel compression/i.test(recipe.name)));
  assert.ok(FX_PRESETS.length >= 8);
});
