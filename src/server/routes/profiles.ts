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
import { generateIdenticon, isLogoSeed, randomLogoSeed } from "../../profiles/identicon.ts";
import { scheduleServerRestart } from "../lifecycle.ts";

export const profilesRouter = Router();

const LOGO_BATCH_DEFAULT = 24;
const LOGO_BATCH_MAX = 60;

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

/**
 * A fresh batch of generated logos for the picker. The seeds are random, so scrolling the grid
 * keeps producing new designs; each one is rendered on demand by `/logos/:seed.png`.
 */
profilesRouter.get(
  "/logos",
  handle(500, async (req, res) => {
    const requested = Number(req.query.count ?? LOGO_BATCH_DEFAULT);
    const count = Number.isFinite(requested)
      ? Math.min(LOGO_BATCH_MAX, Math.max(1, Math.trunc(requested)))
      : LOGO_BATCH_DEFAULT;
    const logos = Array.from({ length: count }, () => {
      const seed = randomLogoSeed();
      return { seed, url: `/api/profiles/logos/${seed}.png` };
    });
    res.setHeader("cache-control", "no-store");
    res.json({ logos, count });
  }),
);

/** Render one generated logo. Deterministic and immutable, so it can be cached forever. */
profilesRouter.get(
  "/logos/:file",
  handle(404, async (req, res) => {
    const file = String(req.params.file);
    const seed = file.endsWith(".png") ? file.slice(0, -4) : "";
    if (!isLogoSeed(seed)) {
      res.status(400).json({ error: "Invalid logo id." });
      return;
    }
    const png = generateIdenticon(seed);
    res.setHeader("content-type", "image/png");
    res.setHeader("content-length", String(png.length));
    res.setHeader("cache-control", "public, max-age=31536000, immutable");
    res.send(png);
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
      logoSeed: body.logoSeed,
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
      logoSeed: body.logoSeed,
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
