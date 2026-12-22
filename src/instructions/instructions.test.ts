import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = await mkdtemp(join(tmpdir(), "mythopus-instructions-"));
process.env.MYTHOPUS_ROOT = root;

const { ensureDatadir, datadir } = await import("../datadir/index.ts");
const { db } = await import("../db/index.ts");
const {
  createInstruction,
  deleteInstruction,
  ensureInstructionStore,
  listInstructions,
  updateInstruction,
} = await import("./index.ts");

ensureDatadir();
await db.init();
await ensureInstructionStore();

test.after(async () => {
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("creates, lists and updates custom instructions", async () => {
  const created = await createInstruction({
    name: "House style",
    description: "How we write code",
    instructions: "Prefer small functions.",
  });
  assert.ok(created.id);
  assert.equal(created.name, "House style");
  const listed = await listInstructions();
  assert.equal(listed.length, 1);

  const updated = await updateInstruction(created.id, { instructions: "Prefer small pure functions." });
  assert.match(updated.instructions, /pure/);
  assert.equal((await listInstructions())[0].description, "How we write code");
});

test("rejects a duplicate name case-insensitively", async () => {
  await assert.rejects(
    () => createInstruction({ name: "house STYLE", instructions: "Other" }),
    /already exist/,
  );
});

test("requires a name and instructions", async () => {
  await assert.rejects(() => createInstruction({ name: "", instructions: "x" }), /name is required/);
  await assert.rejects(() => createInstruction({ name: "Empty", instructions: "   " }), /required/);
});

test("rejects renaming onto another instruction and unknown ids", async () => {
  const other = await createInstruction({ name: "Second", instructions: "Second body" });
  await assert.rejects(() => updateInstruction(other.id, { name: "House style" }), /already exist/);
  await assert.rejects(() => updateInstruction("missing", { name: "x" }), /not found/i);
  await assert.rejects(() => deleteInstruction("missing"), /not found/i);
});

test("deletes instructions", async () => {
  const target = (await listInstructions()).find((record) => record.name === "Second");
  assert.ok(target);
  await deleteInstruction(target.id);
  assert.ok(!(await listInstructions()).some((record) => record.name === "Second"));
});

test("adopts a hand-edited registry and drops invalid rows", async () => {
  await writeFile(
    datadir.instructionsFile,
    JSON.stringify({
      version: 1,
      updatedAt: Date.now(),
      instructions: [
        { id: "abcdefgh", name: "Hand written", instructions: "Keep it short." },
        { id: "broken", name: "", instructions: "" },
      ],
    }),
    "utf8",
  );
  const listed = await listInstructions();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, "Hand written");
});
