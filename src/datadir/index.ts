import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { env } from "../util/env.ts";

/**
 * Mythopus datadir. Created next to where the user started the application:
 *   <cwd>/.mythopus/{db,uploads,skills,cache,logs}
 * MYTHOPUS_ROOT overrides the root (useful when the launcher runs from another folder).
 *
 * Profiles live in the same base directory:
 *   .mythopus/profiles.json          registry (shared by every profile)
 *   .mythopus/active-profile         id of the profile this process should use
 *   .mythopus/profiles/<id>/         a profile's complete datadir
 *   .mythopus/profile-assets/<id>/   profile logos (shared so the picker can show them)
 *
 * The default profile maps to the base datadir itself, so an existing installation keeps its
 * data without a migration. Any other profile gets an empty directory and therefore a fresh app.
 *
 * A datadir written by an earlier release is adopted on first start: the previous folder is
 * renamed, and its database file is renamed too, so an upgrade never loses chats.
 */
const ROOT = resolve(env("ROOT") ?? process.cwd());
const BASE_DATA_DIR = join(ROOT, ".mythopus");
/** Files that prove a hidden folder is an application datadir. */
const DATA_DIR_MARKERS = [join("memory", "memory.json"), join("skills", "skills.json")];
const ACTIVE_PROFILE_FILE = join(BASE_DATA_DIR, "active-profile");
const PROFILES_DIR = join(BASE_DATA_DIR, "profiles");
const PROFILE_ASSETS_DIR = join(BASE_DATA_DIR, "profile-assets");
const PROFILE_ID_PATTERN = /^[a-z0-9]{8,32}$/;
const DEFAULT_PROFILE_ID = "default";

function readActiveProfileId(): string {
  const explicit = env("PROFILE")?.trim();
  if (explicit) {
    return explicit === DEFAULT_PROFILE_ID || PROFILE_ID_PATTERN.test(explicit) ? explicit : DEFAULT_PROFILE_ID;
  }
  try {
    const value = readFileSync(ACTIVE_PROFILE_FILE, "utf8").trim();
    if (value === DEFAULT_PROFILE_ID) return value;
    if (!PROFILE_ID_PATTERN.test(value)) return DEFAULT_PROFILE_ID;
    // A deleted profile must not strand the app on an orphan directory.
    const registry = JSON.parse(readFileSync(join(BASE_DATA_DIR, "profiles.json"), "utf8")) as {
      profiles?: { id?: string }[];
    };
    if (Array.isArray(registry.profiles) && registry.profiles.some((profile) => profile.id === value)) return value;
    return DEFAULT_PROFILE_ID;
  } catch {
    return DEFAULT_PROFILE_ID;
  }
}

const PROFILE_ID = readActiveProfileId();
const DATA_DIR = PROFILE_ID === DEFAULT_PROFILE_ID ? BASE_DATA_DIR : join(PROFILES_DIR, PROFILE_ID);
const DATABASE_FILE = join(DATA_DIR, "db", "mythopus.sqlite");

export const datadir = {
  root: ROOT,
  basePath: BASE_DATA_DIR,
  profileId: PROFILE_ID,
  profiles: PROFILES_DIR,
  profileAssets: PROFILE_ASSETS_DIR,
  activeProfileFile: ACTIVE_PROFILE_FILE,
  path: DATA_DIR,
  db: join(DATA_DIR, "db"),
  uploads: join(DATA_DIR, "uploads"),
  cache: join(DATA_DIR, "cache"),
  logs: join(DATA_DIR, "logs"),
  skills: join(DATA_DIR, "skills"),
  skillsFile: join(DATA_DIR, "skills", "skills.json"),
  artifacts: join(DATA_DIR, "artifacts"),
  artifactsFile: join(DATA_DIR, "artifacts", "artifacts.json"),
  attachedFiles: join(DATA_DIR, "attached-files"),
  channels: join(DATA_DIR, "channels"),
  memory: join(DATA_DIR, "memory"),
  memoryFile: join(DATA_DIR, "memory", "memory.json"),
  knowledge: join(DATA_DIR, "knowledge"),
  knowledgeFile: join(DATA_DIR, "knowledge", "knowledge.json"),
  slides: join(DATA_DIR, "slides"),
  slidesFile: join(DATA_DIR, "slides", "slides.json"),
  todos: join(DATA_DIR, "todos"),
  designs: join(DATA_DIR, "designs"),
  designsFile: join(DATA_DIR, "designs", "designs.json"),
  subAgents: join(DATA_DIR, "sub-agent"),
  subAgentsFile: join(DATA_DIR, "sub-agent", "sub-agent.json"),
  subAgentsOutput: join(DATA_DIR, "sub-agent", "output"),
  acpAgents: join(DATA_DIR, "acp-agents"),
  acpOutput: join(DATA_DIR, "acp-agents", "output"),
  customAgents: join(DATA_DIR, "custom-agent"),
  customAgentsFile: join(DATA_DIR, "custom-agent", "custom-agent.json"),
  modes: join(DATA_DIR, "modes"),
  modesFile: join(DATA_DIR, "modes", "modes.json"),
  instructions: join(DATA_DIR, "instructions"),
  instructionsFile: join(DATA_DIR, "instructions", "instructions.json"),
  composioCacheFile: join(DATA_DIR, "cache", "composio-toolkits.json"),
  lsp: join(DATA_DIR, "lsp"),
  lspFile: join(DATA_DIR, "lsp", "lsp.json"),
  databaseFile: DATABASE_FILE,
  defaultWorkspace: ROOT,
};

function looksLikeDataDir(dir: string): boolean {
  const dbDir = join(dir, "db");
  if (!existsSync(dbDir)) return false;
  if (!readdirSync(dbDir).some((name) => name.endsWith(".sqlite"))) return false;
  return DATA_DIR_MARKERS.every((marker) => existsSync(join(dir, marker)));
}

/**
 * Datadirs written by earlier releases, most recently used first. The previous folder name is not
 * hard-coded — the application has been renamed more than once — so any hidden sibling holding this
 * app's stores is a candidate.
 */
function previousDataDirs(): string[] {
  let entries;
  try {
    entries = readdirSync(ROOT, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(".") && entry.name !== ".mythopus")
    .map((entry) => join(ROOT, entry.name))
    .filter(looksLikeDataDir)
    .toSorted((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
}

function adoptPreviousDataDir(): void {
  if (existsSync(DATA_DIR)) return;
  const [previous] = previousDataDirs();
  if (!previous) return;
  try {
    renameSync(previous, DATA_DIR);
  } catch {
    // Cross-device or permission failure: keep the previous folder and copy its contents.
    cpSync(previous, DATA_DIR, { recursive: true, force: false, errorOnExist: false });
  }
}

/** Rename a database written by an earlier release to the current file name. */
function adoptPreviousDatabase(): void {
  if (existsSync(DATABASE_FILE)) return;
  const dbDir = join(DATA_DIR, "db");
  let names: string[];
  try {
    names = readdirSync(dbDir).filter((name) => name.endsWith(".sqlite"));
  } catch {
    return;
  }
  const previous = names
    .map((name) => join(dbDir, name))
    .toSorted((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  if (!previous) return;
  for (const suffix of ["", "-wal", "-shm"]) {
    const from = previous + suffix;
    const to = DATABASE_FILE + suffix;
    if (existsSync(from) && !existsSync(to)) renameSync(from, to);
  }
}

export function ensureDatadir(): void {
  // Pre-rename data belongs to the default profile only; a new profile must start empty.
  // Adopt before creating the base folder so an existing install is renamed, not copied.
  if (PROFILE_ID === DEFAULT_PROFILE_ID) {
    adoptPreviousDataDir();
  }
  mkdirSync(BASE_DATA_DIR, { recursive: true });
  mkdirSync(PROFILES_DIR, { recursive: true });
  mkdirSync(PROFILE_ASSETS_DIR, { recursive: true });
  for (const dir of [
    DATA_DIR,
    datadir.db,
    datadir.uploads,
    datadir.cache,
    datadir.logs,
    datadir.skills,
    datadir.artifacts,
    datadir.attachedFiles,
    datadir.memory,
    datadir.knowledge,
    datadir.slides,
    datadir.todos,
    datadir.designs,
    datadir.subAgents,
    datadir.subAgentsOutput,
    datadir.acpAgents,
    datadir.acpOutput,
    datadir.customAgents,
    datadir.modes,
    datadir.instructions,
    datadir.lsp,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  if (PROFILE_ID === DEFAULT_PROFILE_ID) {
    adoptPreviousDatabase();
  }
}
