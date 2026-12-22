import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mythopus-context-attachment-"));
process.env.MYTHOPUS_ROOT = root;

const { ensureDatadir } = await import("../datadir/index.ts");
const { db } = await import("../db/index.ts");
const { repo } = await import("../db/repo.ts");
const { manager } = await import("./manager.ts");
const { newSessionId } = await import("../util/ids.ts");
const { ensureAttachedFilesStore } = await import("../attachments/index.ts");
const { eventsToConversation, materialize, contextAttachmentFor } = await import("./events.ts");

ensureDatadir();
await ensureAttachedFilesStore();
await db.init();

after(async () => {
  await manager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

async function seedSession() {
  const id = newSessionId();
  await repo.createSession({
    id,
    title: "Context attachment",
    workspace: root,
    providerId: null,
    modelId: null,
    contextWindow: null,
  });
  return id;
}

const items = [
  { kind: "skill", id: "pdf-forms", name: "pdf-forms", description: "Fill PDF forms" },
  { kind: "instruction", id: "ins_1", name: "House style", description: "" },
];

test("a message with `/` context emits one event and replays into the request", async () => {
  const id = await seedSession();
  const session = (await manager.getOrLoad(id))!;
  const rows: { seq: number; type: string; data: string; ts: number }[] = [];
  session.subscribe((row) => rows.push(row));

  const messageId = session.pushUserMessage(
    "Fill this form",
    [],
    "",
    undefined,
    undefined,
    { items, text: "[Attached context]\n### Skill: pdf-forms" },
  );

  const contextRows = rows.filter((row) => row.type === "context_attachment");
  assert.equal(contextRows.length, 1);
  const payload = JSON.parse(contextRows[0].data);
  assert.equal(payload.messageId, messageId);
  assert.deepEqual(payload.items.map((item: { id: string }) => item.id), ["pdf-forms", "ins_1"]);

  const conversation = eventsToConversation(rows);
  assert.equal(conversation.length, 1);
  assert.match(String(conversation[0].content), /Fill this form/);
  assert.match(String(conversation[0].content), /Attached context/);

  const view = materialize(rows).find((message) => message.id === messageId);
  assert.ok(view);
  assert.deepEqual(view.context?.map((item) => item.name), ["pdf-forms", "House style"]);

  assert.match(contextAttachmentFor(rows, messageId), /Skill: pdf-forms/);
  assert.equal(contextAttachmentFor(rows, "other-message"), "");
});

test("a message without context keeps the transcript and the request clean", async () => {
  const id = await seedSession();
  const session = (await manager.getOrLoad(id))!;
  const rows: { seq: number; type: string; data: string; ts: number }[] = [];
  session.subscribe((row) => rows.push(row));
  session.pushUserMessage("Plain message");
  assert.equal(rows.filter((row) => row.type === "context_attachment").length, 0);
  const conversation = eventsToConversation(rows);
  assert.equal(conversation[0].content, "Plain message");
});
