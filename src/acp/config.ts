import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { env } from "../util/env.ts";

/**
 * Bridge between the app and the ACP process.
 *
 * Editors spawn `npx --yes mythopus` from an arbitrary project folder, so the ACP agent cannot
 * guess where the app keeps its database. The app writes this file on boot and whenever the ACP
 * settings change; the ACP process reads it to reuse the same providers, keys and models.
 */
export interface AcpConfig {
  version: 1;
  /** Folder that contains `.mythopus/`. */
  root: string;
  dataDir: string;
  /** Default workspace for ACP sessions that do not send a `cwd`. */
  workspace: string;
  /** Custom agent name, or null for the default agent. */
  agent: string | null;
  providerId: string | null;
  modelId: string | null;
  updatedAt: number;
}

export function acpConfigPath(): string {
  const explicit = env("ACP_CONFIG");
  if (explicit) return resolve(explicit);
  return join(homedir(), ".mythopus", "acp.json");
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function parseAcpConfig(raw: unknown): AcpConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const root = asString(data.root);
  if (!root) return null;
  return {
    version: 1,
    root,
    dataDir: asString(data.dataDir) ?? join(root, ".mythopus"),
    workspace: asString(data.workspace) ?? root,
    agent: asString(data.agent),
    providerId: asString(data.providerId),
    modelId: asString(data.modelId),
    updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : 0,
  };
}

/** Config files written by an earlier release, most recent first. */
function previousAcpConfigPaths(): string[] {
  try {
    return readdirSync(homedir(), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith(".") && entry.name !== ".mythopus")
      .map((entry) => join(homedir(), entry.name, "acp.json"))
      .filter((path) => existsSync(path))
      .toSorted((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  } catch {
    return [];
  }
}

export function readAcpConfig(path = acpConfigPath()): AcpConfig | null {
  const config = parseAcpConfig(readJson(path));
  if (config || path !== acpConfigPath()) return config;
  for (const previous of previousAcpConfigPaths()) {
    const fallback = parseAcpConfig(readJson(previous));
    if (fallback) return fallback;
  }
  return null;
}

export function writeAcpConfig(config: Omit<AcpConfig, "version" | "updatedAt">, path = acpConfigPath()): AcpConfig {
  const next: AcpConfig = { version: 1, updatedAt: Date.now(), ...config };
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  renameSync(temp, path);
  return next;
}

export interface ResolvedAcpRoot {
  root: string;
  dataDir: string;
  source: "env" | "config" | "workspace" | "home";
  configFile: string;
}

/** Any hidden datadir holding a SQLite database, including one from an earlier release. */
function hasDatabase(root: string): boolean {
  try {
    return readdirSync(root, { withFileTypes: true }).some((entry) => {
      if (!entry.isDirectory() || !entry.name.startsWith(".")) return false;
      const dbDir = join(root, entry.name, "db");
      return existsSync(dbDir) && readdirSync(dbDir).some((name) => name.endsWith(".sqlite"));
    });
  } catch {
    return false;
  }
}

/** Nearest ancestor (including `from`) that already holds an app database. */
function findWorkspaceRoot(from: string): string | null {
  let dir = resolve(from);
  while (true) {
    if (hasDatabase(dir)) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Where the ACP process finds the app data, in order: `MYTHOPUS_ROOT`, the config file the app
 * wrote, an app database above the editor's working directory, then `~/.mythopus`.
 */
export function resolveAcpRoot(cwd = process.cwd()): ResolvedAcpRoot {
  const configFile = acpConfigPath();
  const envRoot = asString(env("ROOT"));
  if (envRoot) {
    const root = resolve(envRoot);
    return { root, dataDir: join(root, ".mythopus"), source: "env", configFile };
  }
  const config = readAcpConfig(configFile);
  if (config && existsSync(config.dataDir)) {
    return { root: config.root, dataDir: config.dataDir, source: "config", configFile };
  }
  const workspaceRoot = findWorkspaceRoot(cwd);
  if (workspaceRoot) {
    return { root: workspaceRoot, dataDir: join(workspaceRoot, ".mythopus"), source: "workspace", configFile };
  }
  if (config) {
    return { root: config.root, dataDir: config.dataDir, source: "config", configFile };
  }
  const home = join(homedir(), ".mythopus");
  // A pre-rename home datadir is migrated by the datadir bootstrap on this first start.
  if (hasDatabase(homedir())) return { root: homedir(), dataDir: home, source: "home", configFile };
  return { root: home, dataDir: home, source: "home", configFile };
}
