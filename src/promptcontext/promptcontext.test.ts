import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = await mkdtemp(join(tmpdir(), "mythopus-prompt-context-"));
process.env.MYTHOPUS_ROOT = root;

const { ensureDatadir } = await import("../datadir/index.ts");
const { db } = await import("../db/index.ts");
const { ensureSkillsStore, createSkillFromContent } = await import("../skills/index.ts");
const { ensureMemoryStore, createMemory } = await import("../memory/index.ts");
const { ensureKnowledgeStore, createKnowledge } = await import("../knowledge/index.ts");
const { ensureSubAgentStore, createSubAgent } = await import("../subagents/store.ts");
const { ensureInstructionStore, createInstruction } = await import("../instructions/index.ts");
const { listPromptContext, resolvePromptContext } = await import("./index.ts");

ensureDatadir();
await db.init();
await ensureSkillsStore();
await ensureMemoryStore();
await ensureKnowledgeStore();
await ensureSubAgentStore();
await ensureInstructionStore();

await createSkillFromContent({
  name: "pdf-forms",
  description: "Fill PDF forms",
  content: "# PDF forms\n\nUse pdftk to fill forms.",
});
await createMemory({ filename: "project.md", description: "Project facts", content: "The API lives on port 1000." });
await createKnowledge({
  name: "Billing runbook",
  useWhen: "When billing breaks",
  items: [{ kind: "text", name: "notes.md", content: "Restart the billing worker." }],
});
await createSubAgent({ name: "researcher", description: "Finds sources", systemPrompt: "You research." });
await createInstruction({ name: "House style", description: "Code style", instructions: "Prefer small functions." });

test.after(async () => {
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("lists attachable context, hiding built-in memory files", async () => {
  const { groups, count } = await listPromptContext();
  const byKind = new Map(groups.map((group) => [group.kind, group]));
  assert.ok(count >= 5);
  assert.deepEqual(byKind.get("skill")?.items.map((item) => item.id), ["pdf-forms"]);
  assert.deepEqual(byKind.get("memory")?.items.map((item) => item.name), ["project"]);
  assert.deepEqual(byKind.get("subagent")?.items.map((item) => item.id), ["researcher"]);
  assert.deepEqual(byKind.get("instruction")?.items.map((item) => item.name), ["House style"]);
  assert.equal(byKind.get("knowledge")?.items.length, 1);
  assert.equal(byKind.get("connector")?.items.length, 0);
});

test("resolves each kind into a model block", async () => {
  const { groups } = await listPromptContext();
  const pick = (kind: string) => groups.find((group) => group.kind === kind)!.items[0];
  const resolved = await resolvePromptContext([
    { kind: "skill", id: pick("skill").id },
    { kind: "memory", id: pick("memory").id },
    { kind: "subagent", id: pick("subagent").id },
    { kind: "knowledge", id: pick("knowledge").id },
    { kind: "instruction", id: pick("instruction").id },
  ]);
  assert.equal(resolved.items.length, 5);
  assert.match(resolved.text, /Attached context for this request/);
  assert.match(resolved.text, /Skill: pdf-forms/);
  assert.match(resolved.text, /pdftk/);
  assert.match(resolved.text, /Memory file: project/);
  assert.match(resolved.text, /port 1000/);
  assert.match(resolved.text, /Sub-agent: researcher/);
  assert.match(resolved.text, /call_sub_agents/);
  assert.match(resolved.text, /Knowledge: Billing runbook/);
  assert.match(resolved.text, /Restart the billing worker/);
  assert.match(resolved.text, /Custom instructions: House style/);
});

test("dedupes selections and skips unknown ids", async () => {
  const { groups } = await listPromptContext();
  const skill = groups.find((group) => group.kind === "skill")!.items[0];
  const resolved = await resolvePromptContext([
    { kind: "skill", id: skill.id },
    { kind: "skill", id: skill.id },
    { kind: "skill", id: "does-not-exist" },
    { kind: "not-a-kind", id: "x" },
    null,
    { kind: "memory", id: "" },
  ]);
  assert.equal(resolved.items.length, 1);
  assert.equal(resolved.text.match(/Skill: pdf-forms/g)?.length, 1);
});

test("returns an empty block for no selections", async () => {
  assert.deepEqual(await resolvePromptContext(undefined), { items: [], text: "" });
  assert.deepEqual(await resolvePromptContext([]), { items: [], text: "" });
});
