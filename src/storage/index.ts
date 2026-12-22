/**
 * Storage management and full-data backup for the whole installation.
 *
 * Everything the app writes lives under `<root>/.mythopus`, including every profile, so one
 * directory scan covers the entire storage report, the cleanup targets, the backup and the wipe.
 */
import { readdir, readFile, rm, stat, statfs, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { db } from "../db/index.ts";
import { datadir } from "../datadir/index.ts";
import { listProfiles } from "../profiles/index.ts";
import { createLogger } from "../util/logger.ts";
import { createZip, readZip, type ZipInputEntry } from "./zip.ts";

const log = createLogger("storage");

export type StorageCategoryId =
  | "database"
  | "uploads"
  | "attached-files"
  | "cache"
  | "logs"
  | "artifacts"
  | "slides"
  | "designs"
  | "knowledge"
  | "memory"
  | "skills"
  | "sub-agents"
  | "custom-agents"
  | "acp-agents"
  | "channels"
  | "voice"
  | "todos"
  | "modes"
  | "instructions"
  | "lsp"
  | "other";

interface CategoryDef {
  id: StorageCategoryId;
  label: string;
  description: string;
  /** Path relative to the profile's data directory. */
  rel: string;
  clearable: boolean;
}

const CATEGORY_DEFS: CategoryDef[] = [
  { id: "database", label: "Database", description: "Chats, events, settings, providers and API keys.", rel: "db", clearable: false },
  { id: "uploads", label: "Uploads", description: "Files you attached to chats.", rel: "uploads", clearable: true },
  { id: "attached-files", label: "Attached files", description: "Copies kept for the Attached files panel.", rel: "attached-files", clearable: true },
  { id: "cache", label: "Cache", description: "Model metadata, connector catalogues, voice list and OCR data.", rel: "cache", clearable: true },
  { id: "logs", label: "Logs", description: "Server and daemon log files.", rel: "logs", clearable: true },
  { id: "artifacts", label: "Artifacts", description: "Files saved with save_artifacts.", rel: "artifacts", clearable: false },
  { id: "slides", label: "Slides", description: "Slide projects and their HTML files.", rel: "slides", clearable: false },
  { id: "designs", label: "Designs", description: "Saved HTML designs.", rel: "designs", clearable: false },
  { id: "knowledge", label: "Knowledge", description: "Knowledge entries and their files.", rel: "knowledge", clearable: false },
  { id: "memory", label: "Memory", description: "Memory files the agent keeps across chats.", rel: "memory", clearable: false },
  { id: "skills", label: "Skills", description: "Installed agent skills.", rel: "skills", clearable: false },
  { id: "sub-agents", label: "Sub-agents", description: "Sub-agent definitions and finished run output.", rel: "sub-agent", clearable: false },
  { id: "custom-agents", label: "Custom agents", description: "Custom agent definitions and prompts.", rel: "custom-agent", clearable: false },
  { id: "acp-agents", label: "ACP agents", description: "External ACP agent output.", rel: "acp-agents", clearable: false },
  { id: "channels", label: "Channels", description: "Files delivered to Telegram, Slack, Discord and webchat.", rel: "channels", clearable: true },
  { id: "voice", label: "Voice", description: "The managed Piper environment, voices and generated clips.", rel: "voice", clearable: false },
  { id: "todos", label: "Todo lists", description: "Per-chat todo lists.", rel: "todos", clearable: true },
  { id: "modes", label: "Modes", description: "User-created modes.", rel: "modes", clearable: false },
  { id: "instructions", label: "Custom instructions", description: "Custom instruction sets.", rel: "instructions", clearable: false },
  { id: "lsp", label: "Language servers", description: "Language server overrides.", rel: "lsp", clearable: true },
  { id: "other", label: "Other", description: "Registry files and anything else in the data directory.", rel: "", clearable: false },
];

/** Cleanup targets that never hold user content. */
export const STORAGE_CLEAR_TARGETS: Record<string, { label: string; rel: string }> = {
  cache: { label: "Cache", rel: "cache" },
  logs: { label: "Logs", rel: "logs" },
  uploads: { label: "Uploads", rel: "uploads" },
  "attached-files": { label: "Attached files", rel: "attached-files" },
  todos: { label: "Todo lists", rel: "todos" },
  channels: { label: "Channel files", rel: "channels" },
  "sub-agent-output": { label: "Sub-agent run output", rel: "sub-agent/output" },
  "acp-agent-output": { label: "ACP agent run output", rel: "acp-agents/output" },
  "voice-audio": { label: "Generated voice clips", rel: "voice/audio" },
  lsp: { label: "Language server config", rel: "lsp" },
};

export interface StorageCategory {
  id: StorageCategoryId;
  label: string;
  description: string;
  bytes: number;
  files: number;
  /** A cleanup action exists for this category. */
  clearable: boolean;
  /** Cleanup key, when clearable. */
  clearKey?: string;
}

export interface StorageProfileUsage {
  id: string;
  name: string;
  path: string;
  bytes: number;
  files: number;
  active: boolean;
}

export interface StorageOverview {
  basePath: string;
  profileId: string;
  totalBytes: number;
  totalFiles: number;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  categories: StorageCategory[];
  profiles: StorageProfileUsage[];
  sharedBytes: number;
  sharedFiles: number;
}

interface SizeSummary {
  bytes: number;
  files: number;
}

async function summarize(path: string): Promise<SizeSummary> {
  const info = await stat(path).catch(() => null);
  if (!info) return { bytes: 0, files: 0 };
  if (info.isFile()) return { bytes: info.size, files: 1 };
  if (!info.isDirectory()) return { bytes: 0, files: 0 };
  let bytes = 0;
  let files = 0;
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) {
      const nested = await summarize(child);
      bytes += nested.bytes;
      files += nested.files;
    } else if (entry.isFile()) {
      const childInfo = await stat(child).catch(() => null);
      if (!childInfo) continue;
      bytes += childInfo.size;
      files += 1;
    }
  }
  return { bytes, files };
}

/** Sum a list of files/directories, ignoring the ones that do not exist. */
async function summarizeAll(paths: string[]): Promise<SizeSummary> {
  let bytes = 0;
  let files = 0;
  for (const path of paths) {
    const part = await summarize(path);
    bytes += part.bytes;
    files += part.files;
  }
  return { bytes, files };
}

function profileDirFor(id: string, profiles: { id: string; dataDir: string }[]): string {
  return profiles.find((profile) => profile.id === id)?.dataDir ?? datadir.path;
}

const SHARED_NAMES = new Set(["profiles.json", "active-profile", "profile-assets", "profiles", "daemon"]);

/** Files that belong to the installation rather than to the default profile. */
async function sharedPaths(): Promise<string[]> {
  const names = ["profiles.json", "active-profile", "profile-assets"];
  return names.map((name) => join(datadir.basePath, name));
}

/** Everything a profile owns, excluding the base-level shared entries. */
async function profilePaths(id: string, dataDir: string, isDefault: boolean): Promise<string[]> {
  if (!isDefault) return [dataDir];
  const entries = await readdir(datadir.basePath, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => !SHARED_NAMES.has(entry.name))
    .map((entry) => join(datadir.basePath, entry.name));
}

export async function storageOverview(): Promise<StorageOverview> {
  const profiles = await listProfiles().catch(() => []);
  const activeId = datadir.profileId;
  const activeDir = profileDirFor(activeId, profiles);
  const isDefault = activeId === "default";

  // A category covers the same folder in every profile, so the numbers match what a cleanup touches.
  const categories: StorageCategory[] = [];
  let accounted = { bytes: 0, files: 0 };
  for (const def of CATEGORY_DEFS) {
    if (!def.rel) continue;
    const size = await summarizeAll(profiles.map((profile) => join(profile.dataDir, def.rel)));
    accounted = { bytes: accounted.bytes + size.bytes, files: accounted.files + size.files };
    const clearKey = def.clearable
      ? Object.entries(STORAGE_CLEAR_TARGETS).find(([, target]) => target.rel === def.rel)?.[0]
      : undefined;
    categories.push({
      id: def.id,
      label: def.label,
      description: def.description,
      bytes: size.bytes,
      files: size.files,
      clearable: Boolean(clearKey),
      clearKey,
    });
  }

  const usage: StorageProfileUsage[] = [];
  for (const profile of profiles) {
    const size = await summarizeAll(
      await profilePaths(profile.id, profile.dataDir, profile.id === "default"),
    );
    usage.push({
      id: profile.id,
      name: profile.name,
      path: profile.dataDir,
      bytes: size.bytes,
      files: size.files,
      active: profile.id === activeId,
    });
  }

  const allProfiles = await summarizeAll(
    usage.map((entry) => entry.path).length ? usage.map((entry) => entry.path) : [activeDir],
  );
  categories.push({
    id: "other",
    label: "Other",
    description: "Registry files and anything else in the data directory.",
    bytes: Math.max(0, allProfiles.bytes - accounted.bytes),
    files: Math.max(0, allProfiles.files - accounted.files),
    clearable: false,
  });

  const shared = await summarizeAll(await sharedPaths());
  let diskFreeBytes: number | null = null;
  let diskTotalBytes: number | null = null;
  try {
    const fsInfo = await statfs(datadir.basePath);
    diskFreeBytes = Number(fsInfo.bavail) * Number(fsInfo.bsize);
    diskTotalBytes = Number(fsInfo.blocks) * Number(fsInfo.bsize);
  } catch {
    // Platforms without statfs simply show the totals without free space.
  }

  const totalBytes = usage.reduce((sum, entry) => sum + entry.bytes, 0) + shared.bytes;
  const totalFiles = usage.reduce((sum, entry) => sum + entry.files, 0) + shared.files;
  return {
    basePath: datadir.basePath,
    profileId: activeId,
    totalBytes,
    totalFiles,
    diskFreeBytes,
    diskTotalBytes,
    categories,
    profiles: usage,
    sharedBytes: shared.bytes,
    sharedFiles: shared.files,
  };
}

export interface ClearResult {
  cleared: string[];
  freedBytes: number;
  overview: StorageOverview;
}

/** Delete one disposable category in every profile (or only one profile). */
export async function clearStorage(key: string, profileId?: string): Promise<ClearResult> {
  const target = STORAGE_CLEAR_TARGETS[key];
  if (!target) throw new Error("Unknown storage category.");
  const profiles = await listProfiles().catch(() => []);
  const targets = profiles.filter((profile) => !profileId || profile.id === profileId);
  if (profileId && !targets.length) throw new Error("Profile not found.");
  let freedBytes = 0;
  const cleared: string[] = [];
  for (const profile of targets) {
    const path = join(profile.dataDir, ...target.rel.split("/"));
    const size = await summarize(path);
    if (!size.files) continue;
    try {
      await rm(path, { recursive: true, force: true });
    } catch (err) {
      // A file locked by another process (Windows) must not fail the whole cleanup.
      log.warn(`could not clear ${path}: ${(err as Error).message}`);
      continue;
    }
    freedBytes += size.bytes;
    cleared.push(`${profile.name}: ${target.label}`);
    log.info(`cleared ${target.rel} for profile ${profile.id} (${size.bytes} bytes)`);
  }
  return { cleared, freedBytes, overview: await storageOverview() };
}

const BACKUP_EXCLUDES = new Set([
  "logs",
  "cache",
  "daemon",
  "voice/env",
  "voice/site-packages",
  "voice/audio",
]);

/** True for a path inside an excluded folder, in the base data dir or in any profile tree. */
function backupSkip(relativePath: string): boolean {
  const name = relativePath.split("/").pop() ?? "";
  if (name === "backup-manifest.json") return true;
  if (name.endsWith(".sqlite-wal") || name.endsWith(".sqlite-shm") || name.endsWith(".part")) return true;
  return relativePath.split("/").some((_, index, parts) => BACKUP_EXCLUDES.has(parts.slice(index).join("/")));
}

async function collectBackupFiles(dir: string, prefix: string, out: ZipInputEntry[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (backupSkip(rel)) continue;
    if (entry.isDirectory()) {
      await collectBackupFiles(full, rel, out);
    } else if (entry.isFile()) {
      const data = await readFile(full).catch(() => null);
      if (data) out.push({ path: rel, data });
    }
  }
}

export interface BackupFile {
  buffer: Buffer;
  filename: string;
  bytes: number;
  entries: number;
}

/** Snapshot the whole installation (every profile) into one ZIP archive. */
export async function createBackup(): Promise<BackupFile> {
  // Fold the WAL back into the database so the archive only needs the main file.
  await db.exec("PRAGMA wal_checkpoint(TRUNCATE)").catch((err) => {
    log.warn(`checkpoint before backup failed: ${(err as Error).message}`);
  });
  const entries: ZipInputEntry[] = [];
  await collectBackupFiles(datadir.basePath, "", entries);
  const manifest = {
    app: "mythopus",
    version: 1,
    createdAt: new Date().toISOString(),
    root: datadir.root,
    profileId: datadir.profileId,
    entries: entries.length,
  };
  entries.push({ path: "backup-manifest.json", data: Buffer.from(JSON.stringify(manifest, null, 2), "utf8") });
  const buffer = createZip(entries);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return { buffer, filename: `mythopus-backup-${stamp}.zip`, bytes: buffer.length, entries: entries.length };
}

export interface RestorePlan {
  stagingDir: string;
  entries: number;
  bytes: number;
}

/**
 * Unpack an uploaded backup into a staging directory next to the data directory. The caller
 * validates it, then asks the server to swap it in and restart.
 */
export async function stageRestore(buffer: Buffer): Promise<RestorePlan> {
  const entries = readZip(buffer);
  if (!entries.length) throw new Error("That backup is empty.");
  const stagingDir = `${datadir.basePath}.restore-${Date.now()}`;
  await mkdir(stagingDir, { recursive: true });
  const root = resolve(stagingDir);
  let files = 0;
  let bytes = 0;
  try {
    for (const entry of entries) {
      const target = resolve(root, entry.path);
      if (target !== root && !target.startsWith(root + sep)) {
        throw new Error(`The backup contains an unsafe path: ${entry.path}`);
      }
      if (entry.directory) {
        await mkdir(target, { recursive: true });
        continue;
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, entry.data);
      files += 1;
      bytes += entry.data.length;
    }
    await assertRestorable(stagingDir);
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
  return { stagingDir, entries: files, bytes };
}

/** A backup is restorable when it holds this app's database or profile registry. */
async function assertRestorable(dir: string): Promise<void> {
  const dbDir = join(dir, "db");
  const dbEntries = await readdir(dbDir).catch(() => []);
  const hasDatabase = dbEntries.some((name) => name.endsWith(".sqlite"));
  const profiles = await stat(join(dir, "profiles.json")).catch(() => null);
  const memory = await stat(join(dir, "memory", "memory.json")).catch(() => null);
  if (!hasDatabase && !profiles && !memory) {
    throw new Error(
      "That ZIP does not look like a Mythopus backup: it has no database, profiles.json or memory store.",
    );
  }
}

/** Delete every profile's data. The daemon folder is kept so the supervisor keeps working. */
export async function wipeData(): Promise<void> {
  const entries = await readdir(datadir.basePath, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name === "daemon") continue;
    await rm(join(datadir.basePath, entry.name), { recursive: true, force: true });
  }
  log.warn("deleted every profile and all application data");
}

/** Human-readable path of a profile relative to the data root, for the storage page. */
export function relativeProfilePath(path: string): string {
  const rel = relative(datadir.basePath, path);
  return rel ? rel.split(sep).join("/") : ".";
}
