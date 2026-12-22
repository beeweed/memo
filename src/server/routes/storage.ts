import { Router, raw } from "express";
import { clearStorage, createBackup, stageRestore, storageOverview } from "../../storage/index.ts";
import { scheduleServerRestart } from "../lifecycle.ts";

export const storageRouter = Router();

storageRouter.get("/", async (_req, res, next) => {
  try {
    res.json(await storageOverview());
  } catch (err) {
    next(err);
  }
});

storageRouter.post("/clear", async (req, res, next) => {
  try {
    const { category, profileId } = (req.body ?? {}) as { category?: unknown; profileId?: unknown };
    if (typeof category !== "string") return res.status(400).json({ error: "category is required" });
    const result = await clearStorage(category, typeof profileId === "string" ? profileId : undefined);
    res.json(result);
  } catch (err) {
    const message = (err as Error).message;
    res.status(/unknown|not found/i.test(message) ? 400 : 500).json({ error: message });
  }
});

storageRouter.get("/backup", async (_req, res, next) => {
  try {
    const backup = await createBackup();
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${backup.filename}"`);
    res.setHeader("Content-Length", String(backup.buffer.length));
    res.setHeader("Cache-Control", "no-store");
    res.end(backup.buffer);
  } catch (err) {
    next(err);
  }
});

// A backup can be large, so this route owns its own body parser and never sees the JSON parser.
storageRouter.post("/restore", raw({ type: () => true, limit: "512mb" }), async (req, res) => {
  try {
    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!buffer.length) return res.status(400).json({ error: "Upload a .zip backup file." });
    const plan = await stageRestore(buffer);
    res.json({ ok: true, restarting: true, entries: plan.entries, bytes: plan.bytes });
    scheduleServerRestart(1200, { replaceWith: plan.stagingDir });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

storageRouter.post("/delete-all", async (req, res) => {
  const confirm = String((req.body ?? {}).confirm ?? "");
  if (confirm !== "DELETE ALL DATA") {
    return res.status(400).json({ error: 'Type "DELETE ALL DATA" to confirm.' });
  }
  res.json({ ok: true, restarting: true });
  scheduleServerRestart(1200, { deleteData: true });
});
