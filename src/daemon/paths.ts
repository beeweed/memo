/** Filesystem layout for daemon state. Lives next to the app data so a backup of `.mythopus/` keeps it. */

import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { env } from "../util/env.ts";

export interface DaemonPaths {
  root: string;
  dir: string;
  logs: string;
  serverLog: string;
  supervisorLog: string;
  bootLog: string;
  statusFile: string;
  lockFile: string;
  heartbeatFile: string;
}

export function resolveRoot(value?: string | null): string {
  return resolve(value || env("ROOT") || process.cwd());
}

export function daemonPaths(root = resolveRoot()): DaemonPaths {
  const dir = join(root, ".mythopus", "daemon");
  const logs = join(dir, "logs");
  return {
    root,
    dir,
    logs,
    serverLog: join(logs, "server.log"),
    supervisorLog: join(logs, "supervisor.log"),
    bootLog: join(logs, "boot.log"),
    statusFile: join(dir, "status.json"),
    lockFile: join(dir, "supervisor.lock"),
    heartbeatFile: join(dir, "heartbeat"),
  };
}

export function ensureDaemonDirs(paths: DaemonPaths): void {
  mkdirSync(paths.dir, { recursive: true });
  mkdirSync(paths.logs, { recursive: true });
}
