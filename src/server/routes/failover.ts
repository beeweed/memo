import { Router } from "express";
import { repo } from "../../db/repo.ts";
import { getModels } from "../../providers/service.ts";
import { newId } from "../../util/ids.ts";
import {
  DEFAULT_COMBO_KEY,
  getFailoverConfigView,
  normalizeFallbacks,
  resetResilience,
  saveCombos,
  saveFallbacks,
} from "../../failover/store.ts";
import { connectedProviders } from "../../failover/plan.ts";
import type { Combo, FailoverEntry } from "../../failover/types.ts";

export const failoverRouter = Router();

async function validateEntries(entries: FailoverEntry[]): Promise<string | null> {
  if (!entries.length) return "Add at least one provider and model.";
  const providers = new Map((await connectedProviders()).map((provider) => [provider.id, provider]));
  for (const entry of entries) {
    const provider = providers.get(entry.providerId);
    if (!provider) {
      return `Provider “${entry.providerId}” is not connected. Connect it in Settings → Models first.`;
    }
    const models = await getModels(entry.providerId).catch(() => []);
    const model = models.find((item) => item.id === entry.modelId);
    if (!model) return `Model “${entry.modelId}” is not available for provider “${provider.name}”.`;
    if (model.contextWindow == null || model.maxOutput == null || model.vision == null) {
      return `Model “${model.name ?? model.id}” is missing its context limit, output limit or vision support.`;
    }
  }
  return null;
}

failoverRouter.get("/", async (_req, res, next) => {
  try {
    const view = await getFailoverConfigView();
    const defaultCombo = (await repo.getSetting(DEFAULT_COMBO_KEY)) ?? null;
    res.json({ ...view, defaultCombo: defaultCombo || null });
  } catch (err) {
    next(err);
  }
});

failoverRouter.put("/fallbacks", async (req, res, next) => {
  try {
    const fallbacks = normalizeFallbacks(req.body?.fallbacks);
    if (fallbacks.length) {
      const error = await validateEntries(fallbacks);
      if (error) return res.status(400).json({ error });
    }
    res.json({ fallbacks: await saveFallbacks(fallbacks) });
  } catch (err) {
    next(err);
  }
});

failoverRouter.post("/combos", async (req, res, next) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (!name) return res.status(400).json({ error: "Give the combo a name." });
    const entries = normalizeFallbacks(req.body?.entries);
    const error = await validateEntries(entries);
    if (error) return res.status(400).json({ error });
    const { combos } = await getFailoverConfigView();
    if (combos.some((combo) => combo.name.toLowerCase() === name.toLowerCase())) {
      return res.status(409).json({ error: "A combo with this name already exists." });
    }
    const now = Date.now();
    const combo: Combo = {
      id: newId("combo"),
      name,
      logo: typeof req.body?.logo === "string" && req.body.logo.trim() ? req.body.logo.trim() : "layers",
      entries,
      createdAt: now,
      updatedAt: now,
    };
    const saved = await saveCombos([...combos, combo]);
    res.status(201).json({ combo: saved.find((item) => item.id === combo.id), combos: saved });
  } catch (err) {
    next(err);
  }
});

failoverRouter.patch("/combos/:id", async (req, res, next) => {
  try {
    const { combos } = await getFailoverConfigView();
    const existing = combos.find((combo) => combo.id === req.params.id);
    if (!existing) return res.status(404).json({ error: "Combo not found." });
    const name = req.body?.name === undefined ? existing.name : String(req.body.name).trim();
    if (!name) return res.status(400).json({ error: "Give the combo a name." });
    if (combos.some((combo) => combo.id !== existing.id && combo.name.toLowerCase() === name.toLowerCase())) {
      return res.status(409).json({ error: "A combo with this name already exists." });
    }
    const entries = req.body?.entries === undefined ? existing.entries : normalizeFallbacks(req.body.entries);
    const error = await validateEntries(entries);
    if (error) return res.status(400).json({ error });
    const updated: Combo = {
      ...existing,
      name,
      logo:
        req.body?.logo === undefined
          ? existing.logo
          : typeof req.body.logo === "string" && req.body.logo.trim()
            ? req.body.logo.trim()
            : "layers",
      entries,
      updatedAt: Date.now(),
    };
    const saved = await saveCombos(combos.map((combo) => (combo.id === existing.id ? updated : combo)));
    res.json({ combo: saved.find((combo) => combo.id === updated.id), combos: saved });
  } catch (err) {
    next(err);
  }
});

failoverRouter.delete("/combos/:id", async (req, res, next) => {
  try {
    const { combos } = await getFailoverConfigView();
    if (!combos.some((combo) => combo.id === req.params.id)) {
      return res.status(404).json({ error: "Combo not found." });
    }
    const saved = await saveCombos(combos.filter((combo) => combo.id !== req.params.id));
    if ((await repo.getSetting(DEFAULT_COMBO_KEY)) === req.params.id) {
      await repo.setSetting(DEFAULT_COMBO_KEY, "");
    }
    await repo.clearSessionCombo(req.params.id);
    const defaultCombo = (await repo.getSetting(DEFAULT_COMBO_KEY)) || null;
    res.json({ combos: saved, defaultCombo });
  } catch (err) {
    next(err);
  }
});

failoverRouter.put("/default-combo", async (req, res, next) => {
  try {
    const comboId = typeof req.body?.comboId === "string" && req.body.comboId.trim() ? req.body.comboId.trim() : "";
    if (comboId) {
      const { combos } = await getFailoverConfigView();
      if (!combos.some((combo) => combo.id === comboId)) {
        return res.status(404).json({ error: "Combo not found." });
      }
    }
    await repo.setSetting(DEFAULT_COMBO_KEY, comboId);
    res.json({ defaultCombo: comboId || null });
  } catch (err) {
    next(err);
  }
});

failoverRouter.post("/reset", async (req, res, next) => {
  try {
    const providerId = typeof req.body?.providerId === "string" ? req.body.providerId : undefined;
    const modelId = typeof req.body?.modelId === "string" ? req.body.modelId : undefined;
    res.json({ resilience: await resetResilience(providerId, modelId) });
  } catch (err) {
    next(err);
  }
});
