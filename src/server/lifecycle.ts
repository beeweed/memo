/** Allows a route to restart the server after switching the active profile. */

export interface ShutdownOptions {
  /** Exit the process after closing (default true). */
  exit?: boolean;
  /** Start a detached replacement process (ignored under the daemon, which restarts its child). */
  respawn?: boolean;
}

type Shutdown = (reason: string, options?: ShutdownOptions) => Promise<void>;

let shutdownFn: Shutdown | null = null;
let restartTimer: NodeJS.Timeout | null = null;

export function setServerShutdown(fn: Shutdown): void {
  shutdownFn = fn;
}

/** Give the HTTP response time to flush, then close and restart with the new active profile. */
export function scheduleServerRestart(delayMs = 500): void {
  if (restartTimer) return;
  restartTimer = setTimeout(() => {
    restartTimer = null;
    if (!shutdownFn) return;
    void shutdownFn("profile switch", { respawn: true }).catch(() => {
      process.exit(1);
    });
  }, delayMs);
  restartTimer.unref?.();
}
