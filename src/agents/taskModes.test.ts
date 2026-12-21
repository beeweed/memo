import assert from "node:assert/strict";
import test from "node:test";
import { normalizeTaskMode, taskModeSection, TASK_MODES } from "./taskModes.ts";

test("there are exactly three task modes", () => {
  assert.deepEqual(
    TASK_MODES.map((mode) => mode.id),
    ["default", "plan", "ask"],
  );
});

test("unknown values fall back to default", () => {
  assert.equal(normalizeTaskMode("plan"), "plan");
  assert.equal(normalizeTaskMode("ask"), "ask");
  assert.equal(normalizeTaskMode("default"), "default");
  assert.equal(normalizeTaskMode("something-else"), "default");
  assert.equal(normalizeTaskMode(null), "default");
});

test("plan first requires a comprehensive plan before changes", async () => {
  const text = await taskModeSection("plan");
  assert.match(text, /comprehensive plan/i);
  assert.match(text, /todo_write/);
  assert.match(text, /before you change any file/i);
  assert.match(text, /submit_plan/);
  assert.match(text, /Phase 5 — Verify and report/);
});

test("ask mode disables tools and forbids claiming to have run them", async () => {
  const text = await taskModeSection("ask");
  assert.match(text, /All tools are disabled/i);
  assert.match(text, /Never claim to have inspected a file/i);
  assert.match(text, /Do not call tools/i);
  assert.match(text, /switch to \*\*Default\*\* or \*\*Plan first\*\*/i);
});

test("default mode is normal execution", async () => {
  const text = await taskModeSection("default");
  assert.match(text, /Normal execution/i);
  assert.match(text, /Verify/i);
  assert.match(text, /Do not claim to have run a command/i);
});

test("all three prompts are substantial and loaded from the markdown file", async () => {
  for (const mode of TASK_MODES) {
    const text = await taskModeSection(mode.id);
    assert.ok(text.length > 700, `${mode.id} prompt is too short: ${text.length}`);
    assert.match(text, new RegExp(`# Current task mode: ${mode.label.replace(" first", "")}`, "i"));
  }
});
