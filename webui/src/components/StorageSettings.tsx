import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArchiveRestore,
  Download,
  HardDrive,
  Loader2,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import { api, formatBytes } from "../lib/api.ts";
import type { StorageCategory, StorageOverview } from "../lib/types.ts";

const RESTORE_POLL_MS = 2000;
const RESTORE_TIMEOUT_MS = 5 * 60 * 1000;

/** Poll `/api/health` until the restarted server answers again. */
async function waitForRestart(): Promise<void> {
  const started = Date.now();
  await new Promise((resolve) => setTimeout(resolve, 2500));
  while (Date.now() - started < RESTORE_TIMEOUT_MS) {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      if (res.ok) return;
    } catch {
      // The server is still down; keep waiting.
    }
    await new Promise((resolve) => setTimeout(resolve, RESTORE_POLL_MS));
  }
  throw new Error("The server did not come back. Restart Mythopus manually.");
}

function useOverview() {
  const [overview, setOverview] = useState<StorageOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setOverview(await api.storage());
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { overview, setOverview, error, setError, loading, refresh };
}

function SummaryStrip({ overview }: { overview: StorageOverview }) {
  const free = overview.diskFreeBytes;
  const total = overview.diskTotalBytes;
  const profileCount = overview.profiles.length;
  return (
    <div className="settings-summary">
      <div className="settings-summary-item">
        <span>Total data</span>
        <strong>{formatBytes(overview.totalBytes)}</strong>
      </div>
      <div className="settings-summary-item">
        <span>Files</span>
        <strong>
          {overview.totalFiles.toLocaleString()} file{overview.totalFiles === 1 ? "" : "s"} · {profileCount}{" "}
          profile{profileCount === 1 ? "" : "s"}
        </strong>
      </div>
      <div className="settings-summary-item">
        <span>{free != null && total ? "Disk free" : "Data directory"}</span>
        <strong title={overview.basePath}>
          {free != null && total ? `${formatBytes(free)} of ${formatBytes(total)}` : overview.basePath}
        </strong>
      </div>
    </div>
  );
}

function CategoryRow({
  category,
  busy,
  onClear,
}: {
  category: StorageCategory;
  busy: boolean;
  onClear: (category: StorageCategory) => void;
}) {
  return (
    <div className="storage-row">
      <div className="storage-row-copy">
        <strong>{category.label}</strong>
        <span>{category.description}</span>
      </div>
      <span className="storage-row-size">{formatBytes(category.bytes)}</span>
      <span className="storage-row-files">
        {category.files.toLocaleString()} file{category.files === 1 ? "" : "s"}
      </span>
      {category.clearable ? (
        <button
          className="btn small"
          disabled={busy || category.bytes === 0}
          onClick={() => onClear(category)}
          title={`Delete ${category.label.toLowerCase()} in every profile`}
        >
          Clear
        </button>
      ) : (
        <span className="storage-row-lock">Keep</span>
      )}
    </div>
  );
}

/** Settings → Storage: what the installation uses and what can be cleaned up. */
export function StorageSettings() {
  const { overview, setOverview, error, setError, loading, refresh } = useOverview();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);

  const clear = async (category: StorageCategory) => {
    if (!category.clearKey) return;
    if (!window.confirm(`Delete ${category.label.toLowerCase()} in every profile? Chats and settings are kept.`)) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.clearStorage(category.clearKey);
      setOverview(res.overview);
      setNotice(`Freed ${formatBytes(res.freedBytes)}.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const deleteAll = async () => {
    if (confirmText !== "DELETE ALL DATA") return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteAllData(confirmText);
      await waitForRestart();
      window.location.href = "/";
    } catch (err) {
      setError((err as Error).message);
      setDeleting(false);
    }
  };

  if (loading && !overview) {
    return (
      <div className="settings-empty">
        <Loader2 size={16} className="pc-spin" /> Measuring storage…
      </div>
    );
  }

  return (
    <>
      <div className="settings-page-head">
        <div>
          <h2>Storage</h2>
          <p>Everything Mythopus keeps on this machine, including every profile, and what can be cleaned up.</p>
        </div>
        <button className="btn" onClick={() => void refresh()} disabled={loading || busy}>
          <RefreshCw size={15} /> {loading ? "Measuring…" : "Recalculate"}
        </button>
      </div>

      {error && <div className="error-box">{error}</div>}
      {notice && <div className="settings-notice">{notice}</div>}
      {overview && <SummaryStrip overview={overview} />}

      {overview && (
        <div className="settings-card">
          <div className="settings-card-head">
            <div>
              <h3>By category</h3>
              <p>
                Categories marked <strong>Clear</strong> hold disposable files and are removed in every profile. Chats,
                memory, knowledge, artifacts, skills and settings are never touched by a cleanup.
              </p>
            </div>
          </div>
          <div className="settings-card-body storage-rows">
            {overview.categories.map((category) => (
              <CategoryRow key={category.id} category={category} busy={busy} onClear={(c) => void clear(c)} />
            ))}
          </div>
        </div>
      )}

      {overview && (
        <div className="settings-card">
          <div className="settings-card-head">
            <div>
              <h3>Profiles</h3>
              <p>Each profile keeps its own database, files and settings inside the data directory.</p>
            </div>
          </div>
          <div className="settings-card-body storage-rows">
            {overview.profiles.map((profile) => (
              <div key={profile.id} className="storage-row">
                <div className="storage-row-copy">
                  <strong>
                    {profile.name}
                    {profile.active && <span className="profile-badge">Active</span>}
                  </strong>
                  <span title={profile.path}>{profile.path}</span>
                </div>
                <span className="storage-row-size">{formatBytes(profile.bytes)}</span>
                <span className="storage-row-files">{profile.files.toLocaleString()} files</span>
                <span className="storage-row-lock">{profile.id === "default" ? "Built-in" : "Profile"}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {overview && overview.sharedBytes > 0 && (
        <div className="settings-card">
          <div className="settings-card-head">
            <div>
              <h3>Installation files</h3>
              <p>The profile registry, the active-profile marker and uploaded profile logos.</p>
            </div>
            <span className="storage-row-size">{formatBytes(overview.sharedBytes)}</span>
          </div>
        </div>
      )}

      <div className="settings-card danger-card">
        <div className="settings-card-head">
          <div>
            <h3>
              <AlertTriangle size={16} /> Delete all data
            </h3>
            <p>
              Removes every profile, chat, provider, key, memory file, skill, artifact and setting on this machine.
              The server restarts with a fresh installation. This cannot be undone — download a backup first.
            </p>
          </div>
        </div>
        <div className="settings-card-body">
          <div className="auto-row">
            <label className="field">
              <span>Type “DELETE ALL DATA” to confirm</span>
              <input
                value={confirmText}
                onChange={(event) => setConfirmText(event.target.value)}
                placeholder="DELETE ALL DATA"
                disabled={deleting}
              />
            </label>
            <button
              className="btn danger"
              disabled={confirmText !== "DELETE ALL DATA" || deleting}
              onClick={() => void deleteAll()}
            >
              {deleting ? <Loader2 size={15} className="pc-spin" /> : <Trash2 size={15} />}
              {deleting ? "Deleting…" : "Delete all data"}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

/** Settings → Backup: download a full ZIP backup or restore one. */
export function BackupSettings() {
  const { overview, error, setError } = useOverview();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const download = () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    // The route streams the archive; a plain navigation lets the browser save it.
    const link = document.createElement("a");
    link.href = `/api/storage/backup`;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => {
      setBusy(false);
      setNotice("The backup download started. Keep the .zip file somewhere safe.");
    }, 1200);
  };

  const restore = async (file: File) => {
    if (
      !window.confirm(
        "Restore this backup? The current data is moved aside, the backup replaces it and Mythopus restarts. " +
          "Every profile in the archive is restored.",
      )
    ) {
      return;
    }
    setRestoring(true);
    setRestoreError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/storage/restore", {
        method: "POST",
        headers: { "content-type": "application/zip" },
        body: file,
      });
      const text = await res.text();
      const data = text ? (JSON.parse(text) as { error?: string }) : null;
      if (!res.ok) throw new Error(data?.error ?? `Restore failed (${res.status}).`);
      await waitForRestart();
      window.location.href = "/";
    } catch (err) {
      setRestoreError((err as Error).message);
      setRestoring(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <>
      <div className="settings-page-head">
        <div>
          <h2>Backup</h2>
          <p>
            One ZIP archive with the whole installation: every profile, chats, providers and keys, memory, skills,
            knowledge, artifacts, slides, designs and custom instructions.
          </p>
        </div>
      </div>

      {error && <div className="error-box">{error}</div>}
      {notice && <div className="settings-notice">{notice}</div>}
      {restoring && (
        <div className="settings-notice">
          <Loader2 size={15} className="pc-spin" /> Restoring the backup and restarting the server…
        </div>
      )}
      {restoreError && <div className="error-box">{restoreError}</div>}
      {overview && <SummaryStrip overview={overview} />}

      <div className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>
              <Download size={16} /> Download a backup
            </h3>
            <p>
              Writes a <code>.zip</code> file to this machine. Logs, the model-metadata cache, generated voice clips and
              the managed Piper environment are left out because they are rebuilt on demand.
            </p>
          </div>
          <button className="btn primary" onClick={download} disabled={busy || restoring}>
            <HardDrive size={15} /> {busy ? "Preparing…" : "Backup now"}
          </button>
        </div>
      </div>

      <div className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>
              <ArchiveRestore size={16} /> Restore a backup
            </h3>
            <p>
              Upload a Mythopus backup <code>.zip</code>. The current data directory is moved aside
              (<code>.mythopus.replaced-…</code>) and the archive is unpacked in its place, then the server restarts.
            </p>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            className="storage-file-input"
            disabled={restoring}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void restore(file);
            }}
          />
          <button className="btn" disabled={restoring} onClick={() => fileRef.current?.click()}>
            <Upload size={15} /> Choose backup file
          </button>
        </div>
        <div className="settings-card-body">
          <div className="hint">
            Restoring replaces every profile. A backup from a newer version may include data this version does not
            understand; keep the moved-aside folder until you are sure everything is back.
          </div>
        </div>
      </div>
    </>
  );
}
