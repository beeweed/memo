import { Router } from "express";
import { listPromptContext } from "../../promptcontext/index.ts";

export const promptContextRouter = Router();

/** Everything the `/` palette can attach to one message. */
promptContextRouter.get("/", async (_req, res, next) => {
  try {
    res.json(await listPromptContext());
  } catch (err) {
    next(err);
  }
});
