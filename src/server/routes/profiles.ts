/** Profile management: create, edit, switch and delete local profiles. */

import { Router, type RequestHandler } from "express";
import {
  activateProfile,
  activeProfileId,
  createProfile,
  deleteProfile,
  listProfiles,
  profileLogoPath,
  updateProfile,
} from "../../profiles/index.ts";
import { scheduleServerRestart } from "../lifecycle.ts";

export const profilesRouter = Router();

function handle(status: number, handler: RequestHandler): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch((err) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      res.status(status).json({ error: (err as Error).message });
    });
  };
}

async function payload(activeId = activeProfileId()) {
  const listed = await listProfiles();
  const profiles = listed.map((profile) => ({ ...profile, active: profile.id === activeId }));
  return {
    profiles,
    activeProfileId: activeId,
    activeProfile: profiles.find((profile) => profile.id === activeId) ?? null,
  };
}

profilesRouter.get(
  "/",
  handle(500, async (_req, res) => {
    res.json(await payload());
  }),
);

profilesRouter.post(
  "/",
  handle(400, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const profile = await createProfile({
      name: body.name,
      description: body.description,
      logo: body.logo,
    });
    const activate = body.activate !== false;
    let restarting = false;
    if (activate) {
      await activateProfile(profile.id);
      restarting = true;
    }
    res.status(201).json({
      profile: { ...profile, active: activate },
      ...(await payload(activate ? profile.id : undefined)),
      restarting,
    });
    // Let the response flush before the process closes its listener.
    if (restarting) scheduleServerRestart();
  }),
);

profilesRouter.patch(
  "/:id",
  handle(400, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const profile = await updateProfile(String(req.params.id), {
      name: body.name,
      description: body.description,
      logo: body.logo,
    });
    res.json({ profile, ...(await payload()) });
  }),
);

profilesRouter.post(
  "/:id/activate",
  handle(400, async (req, res) => {
    const id = String(req.params.id);
    const profile = await activateProfile(id);
    res.json({
      ok: true,
      profile: { ...profile, active: true },
      ...(await payload(id)),
      restarting: true,
    });
    scheduleServerRestart();
  }),
);

profilesRouter.delete(
  "/:id",
  handle(400, async (req, res) => {
    await deleteProfile(String(req.params.id));
    res.json({ deleted: true, ...(await payload()) });
  }),
);

profilesRouter.get(
  "/:id/logo",
  handle(404, async (req, res) => {
    const file = await profileLogoPath(String(req.params.id));
    if (!file) {
      res.status(404).json({ error: "This profile has no logo." });
      return;
    }
    res.setHeader("cache-control", "public, max-age=300");
    res.sendFile(file, { dotfiles: "allow" }, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  }),
);
