import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = await mkdtemp(join(tmpdir(), "mythopus-modes-"));
process.env.MYTHOPUS_ROOT = root;

const { ensureDatadir } = await import("../datadir/index.ts");
const { createCustomAgent, ensureCustomAgentStore } = await import("../customagents/store.ts");
const {
  createMode,
  deleteMode,
  ensureModeStore,
  getMode,
  listModes,
  updateMode,
} = await import("./store.ts");
const { modeContextText } = await import("./prompt.ts");
const { eventsToConversation, modeContextFor } = await import("../session/events.ts");
const { db } = await import("../db/index.ts");
const { manager } = await import("../session/manager.ts");

ensureDatadir();
await db.init();
await ensureCustomAgentStore();
await createCustomAgent({ name: "reviewer", description: "Reviews code", systemPrompt: "You review code." });
await createCustomAgent({ name: "writer", description: "Writes docs", systemPrompt: "You write docs." });
await ensureModeStore();

test.after(async () => {
  await manager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("creates a mode with a custom agent and instructions", async () => {
  const mode = await createMode({
    name: "Review",
    description: "Review a change",
    instructions: "Read the diff before answering.",
    agent: "reviewer",
  });
  assert.equal(mode.name, "Review");
  assert.equal(mode.agent, "reviewer");
  assert.equal(mode.agentAvailable, true);
  assert.equal(mode.pinned, false);
  assert.match(mode.id, /^mode_/);
  assert.equal((await getMode(mode.id))?.instructions, "Read the diff before answering.");
});

test("pinning one mode moves it first and unpins the previous one", async () => {
  const first = await createMode({
    name: "First",
    instructions: "First instructions",
    agent: "reviewer",
    pinned: true,
  });
  const second = await createMode({
    name: "Second",
    instructions: "Second instructions",
    agent: "writer",
    pinned: true,
  });
  const modes = await listModes();
  assert.equal(modes[0].id, second.id);
  assert.equal(modes.find((mode) => mode.id === first.id)?.pinned, false);
  assert.equal(modes.filter((mode) => mode.pinned).length, 1);
});

test("updates fields and rejects a duplicate name case-insensitively", async () => {
  const mode = await createMode({
    name: "Edit me",
    instructions: "Original",
    agent: "writer",
  });
  const updated = await updateMode(mode.id, {
    name: "Edited",
    description: "Now with a description",
    instructions: "Updated instructions",
    agent: "reviewer",
  });
  assert.equal(updated.name, "Edited");
  assert.equal(updated.description, "Now with a description");
  assert.equal(updated.agent, "reviewer");

  await assert.rejects(
    () => createMode({ name: "edited", instructions: "Duplicate", agent: "writer" }),
    /already exists/,
  );
});

test("requires an existing custom agent and real instructions", async () => {
  await assert.rejects(
    () => createMode({ name: "Missing agent", instructions: "Do work", agent: "nobody" }),
    /not found/i,
  );
  await assert.rejects(
    () => createMode({ name: "No instructions", instructions: "   ", agent: "writer" }),
    /instructions are required/i,
  );
});

test("deletes a mode", async () => {
  const mode = await createMode({ name: "Temporary", instructions: "Temporary", agent: "writer" });
  await deleteMode(mode.id);
  assert.equal(await getMode(mode.id), null);
  await assert.rejects(() => deleteMode(mode.id), /not found/i);
});

test("a chat stores the task mode and activates the mode's agent", async () => {
  const mode = await createMode({
    name: "Review chat",
    instructions: "Review the change.",
    agent: "reviewer",
  });
  const session = await manager.create({ workspace: root, taskMode: "ask", modeId: mode.id });
  assert.equal(session.taskMode, "ask");
  assert.equal(session.modeId, mode.id);
  assert.equal(session.customAgent, "reviewer");

  const updated = await manager.update(session.id, { taskMode: "plan", modeId: null });
  assert.equal(updated?.taskMode, "plan");
  assert.equal(updated?.modeId, null);
  assert.equal(updated?.customAgent, null);
});

test("mode context is replayed as part of the user turn", () => {
  const text = modeContextText({
    name: "Review",
    description: "Review a change",
    instructions: "Read the diff before answering.",
  });
  assert.match(text, /Active mode: Review/);
  assert.match(text, /Read the diff before answering\./);

  const events = [
    {
      seq: 1,
      type: "mode_context",
      data: JSON.stringify({ messageId: "m1", modeId: "mode_1", modeName: "Review", text }),
      ts: 1,
    },
    { seq: 2, type: "user_message", data: JSON.stringify({ messageId: "m1", text: "Check this" }), ts: 2 },
  ];
  const conversation = eventsToConversation(events);
  assert.equal(conversation.length, 1);
  assert.match(String(conversation[0].content), /Check this/);
  assert.match(String(conversation[0].content), /Read the diff before answering\./);
  assert.deepEqual(modeContextFor(events, "m1"), { modeId: "mode_1", text });
});
