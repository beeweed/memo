import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = await mkdtemp(join(tmpdir(), "mythopus-failover-"));
process.env.MYTHOPUS_ROOT = root;

const { ensureDatadir } = await import("../datadir/index.ts");
const { db } = await import("../db/index.ts");
const { repo } = await import("../db/repo.ts");
const { resolveProvider, getModels } = await import("../providers/service.ts");
const {
  DEFAULT_COMBO_KEY,
  PROVIDER_COOLDOWN_MS,
  findCombo,
  isCoolingDown,
  listResilience,
  markProviderFailure,
  markProviderSuccess,
  normalizeFallbacks,
  resetResilience,
  saveCombos,
  saveFallbacks,
} = await import("./store.ts");
const { buildFailoverState } = await import("./plan.ts");
const { manager } = await import("../session/manager.ts");

ensureDatadir();
await db.init();

after(async () => {
  await manager.shutdown();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

async function seedProvider(id: string, modelId: string, complete = true) {
  await repo.upsertProvider({
    id,
    name: id,
    baseUrl: "http://127.0.0.1:9/v1",
    isCustom: true,
    enabled: true,
  });
  await repo.replaceModels(id, [
    {
      id: modelId,
      name: modelId,
      contextWindow: complete ? 100_000 : null,
      maxOutput: complete ? 8_000 : null,
      vision: complete ? true : null,
      source: "manual",
    },
  ]);
  const provider = await resolveProvider(id);
  const model = (await getModels(id)).find((item) => item.id === modelId)!;
  return { provider, model };
}

test("normalizeFallbacks drops invalid and duplicate entries", () => {
  assert.deepEqual(
    normalizeFallbacks([
      { providerId: "a", modelId: "one" },
      { providerId: "a", modelId: "one" },
      { providerId: "", modelId: "two" },
      { providerId: "b", modelId: "two" },
      null,
    ]),
    [
      { providerId: "a", modelId: "one" },
      { providerId: "b", modelId: "two" },
    ],
  );
});

test("a combo replaces the global fallback chain", async () => {
  const a = await seedProvider("prov_a", "model_a");
  const b = await seedProvider("prov_b", "model_b");
  await saveFallbacks([{ providerId: b.provider.id, modelId: b.model.id }]);
  const saved = await saveCombos([
    {
      id: "combo_one",
      name: "Combo one",
      logo: "layers",
      entries: [
        { providerId: b.provider.id, modelId: b.model.id },
        { providerId: a.provider.id, modelId: a.model.id },
      ],
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  assert.equal(saved[0]?.id, "combo_one");
  assert.equal((await findCombo("combo_one"))?.name, "Combo one");

  const state = await buildFailoverState(a.provider, a.model, "combo_one");
  assert.equal(state.mode, "combo");
  assert.equal(state.comboName, "Combo one");
  assert.deepEqual(
    state.chain.map((candidate) => `${candidate.provider.id}/${candidate.model.id}`),
    ["prov_b/model_b", "prov_a/model_a"],
  );

  await saveCombos([]);
  await saveFallbacks([]);
  await repo.setSetting(DEFAULT_COMBO_KEY, "");
});

test("incomplete candidates are skipped and the primary always stays available", async () => {
  const a = await seedProvider("prov_a2", "model_a2");
  const incomplete = await seedProvider("prov_c", "model_c", false);
  await saveFallbacks([
    { providerId: incomplete.provider.id, modelId: incomplete.model.id },
    { providerId: "missing", modelId: "nope" },
  ]);

  const state = await buildFailoverState(a.provider, a.model, null);
  assert.equal(state.mode, "fallback");
  assert.deepEqual(
    state.chain.map((candidate) => `${candidate.provider.id}/${candidate.model.id}`),
    ["prov_a2/model_a2"],
  );
  assert.deepEqual(
    state.skipped.map((entry) => entry.reason),
    ["incomplete", "missing"],
  );
  await saveFallbacks([]);
});

test("a quarantined provider is skipped while a healthy candidate remains", async () => {
  const a = await seedProvider("prov_a3", "model_a3");
  const b = await seedProvider("prov_b3", "model_b3");
  await saveFallbacks([{ providerId: b.provider.id, modelId: b.model.id }]);
  await resetResilience();

  await markProviderFailure(a.provider, a.model, "server", "boom");
  assert.equal(await listResilience().then((items) => items.length), 1);
  const failure = (await listResilience())[0];
  assert.equal(isCoolingDown(failure), true);
  assert.equal(isCoolingDown({ ...failure, at: Date.now() - PROVIDER_COOLDOWN_MS - 1 }), false);

  const degraded = await buildFailoverState(a.provider, a.model, null);
  assert.deepEqual(
    degraded.chain.map((candidate) => `${candidate.provider.id}/${candidate.model.id}`),
    ["prov_b3/model_b3"],
  );
  assert.ok(degraded.skipped.some((entry) => entry.providerId === "prov_a3" && entry.reason === "quarantined"));

  await markProviderFailure(b.provider, b.model, "rate_limit", "slow down");
  const allDown = await buildFailoverState(a.provider, a.model, null);
  assert.deepEqual(
    allDown.chain.map((candidate) => `${candidate.provider.id}/${candidate.model.id}`),
    ["prov_a3/model_a3", "prov_b3/model_b3"],
  );

  await markProviderSuccess(a.provider.id, a.model.id);
  assert.deepEqual(await listResilience().then((items) => items.map((item) => item.providerId)), ["prov_b3"]);
  await resetResilience();
  assert.equal((await listResilience()).length, 0);
  await saveFallbacks([]);
});

test("a chat inherits the default combo and an explicit model clears it", async () => {
  const a = await seedProvider("prov_a4", "model_a4");
  const b = await seedProvider("prov_b4", "model_b4");
  const combo = await saveCombos([
    {
      id: "combo_default",
      name: "Default combo",
      logo: "layers",
      entries: [{ providerId: a.provider.id, modelId: a.model.id }],
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  await repo.setSetting(DEFAULT_COMBO_KEY, combo[0].id);

  const inherited = await manager.create({ workspace: root, providerId: a.provider.id, modelId: a.model.id });
  assert.equal(inherited.comboId, "combo_default");

  const without = await manager.create({
    workspace: root,
    providerId: a.provider.id,
    modelId: a.model.id,
    comboId: null,
  });
  assert.equal(without.comboId, null);

  const changed = await manager.update(inherited.id, { providerId: b.provider.id, modelId: b.model.id });
  assert.equal(changed?.comboId, null);
  assert.equal((await manager.getOrLoad(inherited.id))?.comboId, null);

  await repo.setSetting(DEFAULT_COMBO_KEY, "");
  await saveCombos([]);
});
