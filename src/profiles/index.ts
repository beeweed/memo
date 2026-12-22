/** Profile registry, logo assets and the active-profile marker. */

import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { datadir } from "../datadir/index.ts";
import { Mutex } from "../util/async.ts";
import { newSessionId } from "../util/ids.ts";
import { createLogger } from "../util/logger.ts";
import { readJson } from "../util/store.ts";
import { generateIdenticon, normalizeLogoSeed, randomLogoSeed } from "./identicon.ts";

const log = createLogger("profiles");
const REGISTRY_VERSION = 1;
const DEFAULT_PROFILE_ID = "default";
const MAX_NAME = 60;
const MAX_DESCRIPTION = 300;
const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const PROFILE_ID_PATTERN = /^[a-z0-9]{8,32}$/;
const LOGO_FILE_PATTERN = /^logo\.(?:png|jpe?g|webp|gif)$/;

const LOGO_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

export interface ProfileRecord {
  id: string;
  name: string;
  description: string;
  /** File name inside `profile-assets/<id>/`, or null for the built-in default profile. */
  logo: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProfileView extends ProfileRecord {
  logoUrl: string | null;
  active: boolean;
  builtin: boolean;
  dataDir: string;
}

interface ProfileRegistry {
  version: number;
  updatedAt: number;
  profiles: ProfileRecord[];
}

export interface ProfileInput {
  name: unknown;
  description?: unknown;
  /** Uploaded image as a data URL. */
  logo?: unknown;
  /** Seed of a generated logo (see `identicon.ts`). */
  logoSeed?: unknown;
}

export interface ProfilePatch {
  name?: unknown;
  description?: unknown;
  logo?: unknown;
  logoSeed?: unknown;
}

const lock = new Mutex();

function registryFile(): string {
  return join(datadir.basePath, "profiles.json");
}

function activeFile(): string {
  return datadir.activeProfileFile;
}

function assetsDir(): string {
  return datadir.profileAssets;
}

function dataDirFor(id: string): string {
  return id === DEFAULT_PROFILE_ID ? datadir.basePath : join(datadir.profiles, id);
}

function defaultProfile(): ProfileRecord {
  return {
    id: DEFAULT_PROFILE_ID,
    name: "Default",
    description: "Your local Mythopus workspace.",
    logo: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

function normalizeName(raw: unknown): string {
  const name = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!name) throw new Error("Profile name is required.");
  if (name.length > MAX_NAME) throw new Error(`Profile name must be ${MAX_NAME} characters or fewer.`);
  return name;
}

function normalizeDescription(raw: unknown): string {
  const description = String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (description.length > MAX_DESCRIPTION) {
    throw new Error(`Profile description must be ${MAX_DESCRIPTION} characters or fewer.`);
  }
  return description;
}

function decodeLogo(raw: unknown): { buffer: Buffer; extension: string } {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("A profile logo is required.");
  }
  const match = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw.trim());
  if (!match) {
    throw new Error("Upload a PNG, JPEG, WebP or GIF image for the profile logo.");
  }
  const buffer = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  if (!buffer.length) throw new Error("The profile logo is empty.");
  if (buffer.length > MAX_LOGO_BYTES) throw new Error("The profile logo must be 2 MB or smaller.");
  return { buffer, extension: LOGO_TYPES[match[1].toLowerCase()] ?? "png" };
}

/**
 * Turn a create/update payload into logo bytes: an uploaded data URL wins, otherwise a generated
 * identicon is rendered from the chosen seed. Every logo is produced by the generator or supplied
 * by the user — nothing is bundled.
 */
function resolveLogoInput(input: { logo?: unknown; logoSeed?: unknown }): { buffer: Buffer; extension: string } {
  const upload = input.logo;
  if (typeof upload === "string" && upload.trim()) return decodeLogo(upload);
  if (input.logoSeed !== undefined && input.logoSeed !== null && String(input.logoSeed).trim() !== "") {
    return { buffer: generateIdenticon(normalizeLogoSeed(input.logoSeed)), extension: "png" };
  }
  throw new Error("Choose a generated logo or upload an image for the profile logo.");
}

/** Write a generated logo for a profile and return its file name. */
async function writeGeneratedLogo(id: string, seed: string): Promise<string> {
  const logoDirectory = join(assetsDir(), id);
  await mkdir(logoDirectory, { recursive: true });
  const logoFile = "logo.png";
  await writeFile(join(logoDirectory, logoFile), generateIdenticon(seed));
  return logoFile;
}

function normalizeRecord(entry: unknown): ProfileRecord | null {
  if (!entry || typeof entry !== "object") return null;
  const value = entry as Record<string, unknown>;
  const id = String(value.id ?? "").trim();
  if (id !== DEFAULT_PROFILE_ID && !PROFILE_ID_PATTERN.test(id)) return null;
  const name = String(value.name ?? "").trim();
  if (!name) return null;
  const createdAt = Number(value.createdAt ?? 0);
  const updatedAt = Number(value.updatedAt ?? createdAt);
  const logo = typeof value.logo === "string" ? value.logo.trim() : "";
  return {
    id,
    name: name.slice(0, MAX_NAME),
    description: String(value.description ?? "").slice(0, MAX_DESCRIPTION),
    logo: LOGO_FILE_PATTERN.test(logo) ? logo : null,
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
  };
}

async function readRegistry(): Promise<ProfileRegistry> {
  const parsed = await readJson<ProfileRegistry>(registryFile());
  const records = Array.isArray(parsed?.profiles)
    ? parsed.profiles.map(normalizeRecord).filter((record): record is ProfileRecord => Boolean(record))
    : [];
  return {
    version: REGISTRY_VERSION,
    updatedAt: Number(parsed?.updatedAt ?? 0) || Date.now(),
    profiles: records,
  };
}

async function writeRegistry(registry: ProfileRegistry): Promise<void> {
  await mkdir(datadir.basePath, { recursive: true });
  registry.version = REGISTRY_VERSION;
  registry.updatedAt = Date.now();
  const file = registryFile();
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
  await rm(file, { force: true });
  await rename(temp, file);
}

export function readActiveMarker(): string {
  try {
    return readFileSync(activeFile(), "utf8").trim() || DEFAULT_PROFILE_ID;
  } catch {
    return DEFAULT_PROFILE_ID;
  }
}

export async function writeActiveMarker(id: string): Promise<void> {
  await mkdir(datadir.basePath, { recursive: true });
  const temp = `${activeFile()}.${process.pid}.tmp`;
  await writeFile(temp, `${id}\n`, "utf8");
  await rm(activeFile(), { force: true });
  await rename(temp, activeFile());
}

/** The profile the running process is using. */
export function activeProfileId(): string {
  return datadir.profileId;
}

/** The name shown in `/api/health`; synchronous because the health route is synchronous. */
export function profileNameSync(id = datadir.profileId): string {
  try {
    const parsed = JSON.parse(readFileSync(registryFile(), "utf8")) as ProfileRegistry;
    const found = parsed.profiles?.find((profile) => profile.id === id);
    return found?.name ?? (id === DEFAULT_PROFILE_ID ? "Default" : "Profile");
  } catch {
    return id === DEFAULT_PROFILE_ID ? "Default" : "Profile";
  }
}

function toView(record: ProfileRecord): ProfileView {
  return {
    ...record,
    active: record.id === datadir.profileId,
    builtin: record.id === DEFAULT_PROFILE_ID,
    dataDir: dataDirFor(record.id),
    logoUrl: record.logo
      ? `/api/profiles/${encodeURIComponent(record.id)}/logo?v=${record.updatedAt || record.createdAt}`
      : null,
  };
}

async function ensureStoreUnlocked(): Promise<ProfileRegistry> {
  await mkdir(datadir.basePath, { recursive: true });
  await mkdir(datadir.profiles, { recursive: true });
  await mkdir(assetsDir(), { recursive: true });
  const registry = await readRegistry();
  let changed = false;

  if (!registry.profiles.some((profile) => profile.id === DEFAULT_PROFILE_ID)) {
    const now = Date.now();
    registry.profiles.unshift({ ...defaultProfile(), createdAt: now, updatedAt: now });
    changed = true;
  }
  // The default profile gets a generated logo on boot, so a fresh install already has an avatar.
  // A logo the user picked (uploaded or generated) is never replaced, and a logo file that went
  // missing is regenerated instead of leaving a broken image.
  const fallback = registry.profiles.find((profile) => profile.id === DEFAULT_PROFILE_ID);
  if (fallback) {
    const logoFile = fallback.logo ? join(assetsDir(), DEFAULT_PROFILE_ID, fallback.logo) : null;
    if (!logoFile || !existsSync(logoFile)) {
      const seed = randomLogoSeed();
      try {
        fallback.logo = await writeGeneratedLogo(DEFAULT_PROFILE_ID, seed);
        fallback.updatedAt = Date.now();
        changed = true;
        log.info(`generated a logo for the default profile (seed ${seed})`);
      } catch (err) {
        log.warn(`could not generate the default profile logo: ${(err as Error).message}`);
      }
    }
  }
  if (!existsSync(activeFile())) {
    await writeFile(activeFile(), `${DEFAULT_PROFILE_ID}\n`, "utf8");
  } else {
    const active = readActiveMarker();
    if (active !== DEFAULT_PROFILE_ID && !registry.profiles.some((profile) => profile.id === active)) {
      await writeFile(activeFile(), `${DEFAULT_PROFILE_ID}\n`, "utf8");
    }
  }
  if (changed) await writeRegistry(registry);
  return registry;
}

/** Create the registry, the logo directory and the active marker on boot. */
export async function ensureProfilesStore(): Promise<ProfileView[]> {
  return lock.run(async () => {
    const registry = await ensureStoreUnlocked();
    return registry.profiles.map(toView);
  });
}

export async function listProfiles(): Promise<ProfileView[]> {
  return lock.run(async () => {
    const registry = await ensureStoreUnlocked();
    return registry.profiles
      .map(toView)
      .toSorted(
        (a, b) =>
          Number(b.active) - Number(a.active) ||
          Number(b.builtin) - Number(a.builtin) ||
          a.createdAt - b.createdAt ||
          a.name.localeCompare(b.name),
      );
  });
}

export async function getProfile(id: string): Promise<ProfileView> {
  const profiles = await listProfiles();
  const profile = profiles.find((entry) => entry.id === id);
  if (!profile) throw new Error(`Profile “${id}” was not found.`);
  return profile;
}

export async function createProfile(input: ProfileInput): Promise<ProfileView> {
  return lock.run(async () => {
    const registry = await ensureStoreUnlocked();
    const name = normalizeName(input.name);
    const description = normalizeDescription(input.description);
    if (registry.profiles.some((profile) => profile.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`A profile named “${name}” already exists. Choose another name.`);
    }
    const decoded = resolveLogoInput(input);

    let id = newSessionId(16);
    while (registry.profiles.some((profile) => profile.id === id)) id = newSessionId(16);

    const directory = dataDirFor(id);
    const logoDirectory = join(assetsDir(), id);
    const logoFile = `logo.${decoded.extension}`;
    try {
      await mkdir(directory, { recursive: true });
      await mkdir(logoDirectory, { recursive: true });
      await writeFile(join(logoDirectory, logoFile), decoded.buffer);
    } catch (err) {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
      await rm(logoDirectory, { recursive: true, force: true }).catch(() => {});
      throw err;
    }

    const now = Date.now();
    const record: ProfileRecord = {
      id,
      name,
      description,
      logo: logoFile,
      createdAt: now,
      updatedAt: now,
    };
    registry.profiles.push(record);
    try {
      await writeRegistry(registry);
    } catch (err) {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
      await rm(logoDirectory, { recursive: true, force: true }).catch(() => {});
      throw err;
    }
    log.info(`created profile ${id} (${name})`);
    return toView(record);
  });
}

export async function updateProfile(id: string, patch: ProfilePatch): Promise<ProfileView> {
  return lock.run(async () => {
    const registry = await ensureStoreUnlocked();
    const record = registry.profiles.find((profile) => profile.id === id);
    if (!record) throw new Error("Profile not found.");

    const name = patch.name === undefined ? record.name : normalizeName(patch.name);
    const description =
      patch.description === undefined ? record.description : normalizeDescription(patch.description);
    if (
      registry.profiles.some(
        (profile) => profile.id !== id && profile.name.toLowerCase() === name.toLowerCase(),
      )
    ) {
      throw new Error(`A profile named “${name}” already exists. Choose another name.`);
    }

    let logo = record.logo;
    let oldLogo: string | null = null;
    if (patch.logo !== undefined || patch.logoSeed !== undefined) {
      const decoded = resolveLogoInput(patch);
      const logoDirectory = join(assetsDir(), id);
      const logoFile = `logo.${decoded.extension}`;
      await mkdir(logoDirectory, { recursive: true });
      await writeFile(join(logoDirectory, logoFile), decoded.buffer);
      oldLogo = record.logo && record.logo !== logoFile ? join(logoDirectory, record.logo) : null;
      logo = logoFile;
    }

    record.name = name;
    record.description = description;
    record.logo = logo;
    record.updatedAt = Date.now();
    await writeRegistry(registry);
    if (oldLogo) await rm(oldLogo, { force: true }).catch(() => {});
    return toView(record);
  });
}

export async function activateProfile(id: string): Promise<ProfileView> {
  return lock.run(async () => {
    const registry = await ensureStoreUnlocked();
    const record = registry.profiles.find((profile) => profile.id === id);
    if (!record) throw new Error("Profile not found.");
    await writeActiveMarker(id);
    log.info(`active profile set to ${id} (${record.name})`);
    // The running process still uses the old datadir until it restarts; the activation target is active.
    return { ...toView(record), active: true };
  });
}

export async function deleteProfile(id: string): Promise<void> {
  return lock.run(async () => {
    if (id === DEFAULT_PROFILE_ID) throw new Error("The default profile cannot be deleted.");
    const registry = await ensureStoreUnlocked();
    const record = registry.profiles.find((profile) => profile.id === id);
    if (!record) throw new Error("Profile not found.");
    if (id === datadir.profileId) {
      throw new Error("Switch to another profile before deleting this one.");
    }
    if (readActiveMarker() === id) {
      throw new Error("This profile is about to become active. Wait for the restart, then delete it.");
    }
    registry.profiles = registry.profiles.filter((profile) => profile.id !== id);
    await writeRegistry(registry);
    await rm(dataDirFor(id), { recursive: true, force: true }).catch(() => {});
    await rm(join(assetsDir(), id), { recursive: true, force: true }).catch(() => {});
    log.info(`deleted profile ${id}`);
  });
}

/** Absolute path of a profile logo, or null when the profile has none. */
export async function profileLogoPath(id: string): Promise<string | null> {
  const registry = await lock.run(async () => ensureStoreUnlocked());
  const record = registry.profiles.find((profile) => profile.id === id);
  if (!record?.logo || !LOGO_FILE_PATTERN.test(record.logo)) return null;
  const file = join(assetsDir(), id, record.logo);
  const info = await stat(file).catch(() => null);
  return info?.isFile() ? file : null;
}
