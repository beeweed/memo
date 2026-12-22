import { Router } from "express";
import {
  createInstruction,
  deleteInstruction,
  instructionsDir,
  instructionsRegistryFile,
  listInstructions,
  updateInstruction,
} from "../../instructions/index.ts";

export const instructionsRouter = Router();

function sendError(res: import("express").Response, err: unknown) {
  const message = (err as Error).message || "Custom instructions request failed.";
  res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
}

instructionsRouter.get("/", async (_req, res, next) => {
  try {
    const instructions = await listInstructions();
    res.json({ instructions, dir: instructionsDir(), registryFile: instructionsRegistryFile(), count: instructions.length });
  } catch (err) {
    next(err);
  }
});

instructionsRouter.post("/", async (req, res) => {
  try {
    const { name, description, instructions } = req.body ?? {};
    const record = await createInstruction({ name, description, instructions });
    res.status(201).json({ instruction: record, instructions: await listInstructions() });
  } catch (err) {
    sendError(res, err);
  }
});

instructionsRouter.patch("/:id", async (req, res) => {
  try {
    const { name, description, instructions } = req.body ?? {};
    const record = await updateInstruction(req.params.id, { name, description, instructions });
    res.json({ instruction: record, instructions: await listInstructions() });
  } catch (err) {
    sendError(res, err);
  }
});

instructionsRouter.delete("/:id", async (req, res) => {
  try {
    await deleteInstruction(req.params.id);
    res.json({ deleted: true, instructions: await listInstructions() });
  } catch (err) {
    sendError(res, err);
  }
});
