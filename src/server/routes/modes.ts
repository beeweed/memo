import { Router } from "express";
import {
  createMode,
  deleteMode,
  listModes,
  modesDir,
  modesRegistryFile,
  updateMode,
} from "../../modes/store.ts";

export const modesRouter = Router();

modesRouter.get("/", async (_req, res, next) => {
  try {
    const modes = await listModes();
    res.json({ modes, dir: modesDir(), registryFile: modesRegistryFile(), count: modes.length });
  } catch (err) {
    next(err);
  }
});

modesRouter.post("/", async (req, res, next) => {
  try {
    const { name, description, instructions, agent, pinned } = req.body ?? {};
    const mode = await createMode({ name, description, instructions, agent, pinned });
    res.status(201).json({ mode, modes: await listModes() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

modesRouter.patch("/:id", async (req, res, next) => {
  try {
    const { name, description, instructions, agent, pinned } = req.body ?? {};
    const mode = await updateMode(req.params.id, { name, description, instructions, agent, pinned });
    res.json({ mode, modes: await listModes() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

modesRouter.delete("/:id", async (req, res, next) => {
  try {
    await deleteMode(req.params.id);
    res.json({ deleted: true, modes: await listModes() });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});
