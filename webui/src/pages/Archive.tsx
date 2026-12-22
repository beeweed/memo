import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Archive as ArchiveIcon, ArrowLeft, ArchiveRestore, MessageSquare } from "lucide-react";
import { api, formatTokens } from "../lib/api.ts";
import type { SessionSummary } from "../lib/types.ts";

interface Props {
  sessions: SessionSummary[];
  refreshSessions: () => void;
}

function timeAgo(ts: number): string {
  const seconds = Math.max(1, Math.round((Date.now() - ts) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function ArchivePage({ sessions, refreshSessions }: Props) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const archived = useMemo(
    () => sessions.filter((session) => session.archived).sort((a, b) => b.updatedAt - a.updatedAt),
    [sessions],
  );

  const unarchive = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await api.setArchived(id, false);
      refreshSessions();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="page">
      <header className="page-topbar">
        <button className="page-back" onClick={() => navigate(-1)} title="Back">
          <ArrowLeft size={17} />
          <span>Back</span>
        </button>
        <div className="page-heading">
          <h1>Archive</h1>
          <p>Chats you archived. Unarchive one to bring it back to the sidebar.</p>
        </div>
        <div className="page-topbar-actions">
          <span className="panel-count">
            {archived.length} archived
          </span>
        </div>
      </header>

      <main className="page-body">
        <div className="page-inner">
          {error && <div className="error-box">{error}</div>}

          {archived.length === 0 ? (
            <div className="empty-state">
              <ArchiveIcon size={26} />
              <strong>No archived chats</strong>
              <p>Archive a chat from its three-dot menu to keep it out of the sidebar.</p>
            </div>
          ) : (
            <section className="panel">
              <div className="panel-body archive-list">
              {archived.map((session) => (
                <div
                  className="list-row clickable"
                  key={session.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => navigate(`/chat/session=${session.id}`)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      navigate(`/chat/session=${session.id}`);
                    }
                  }}
                  title={session.title}
                >
                  <span className="list-row-icon">
                    <MessageSquare size={15} />
                  </span>
                  <span className="list-row-main">
                    <span className="list-row-title">
                      <span className="list-row-name">{session.title || "New chat"}</span>
                    </span>
                    <span className="list-row-meta">
                      <span className={`dot ${session.status}`} /> {session.status} · {timeAgo(session.updatedAt)} ·{" "}
                      {formatTokens(session.totalTokens)} tokens
                    </span>
                  </span>
                  <button
                    className="btn archive-restore"
                    onClick={(event) => {
                      event.stopPropagation();
                      void unarchive(session.id);
                    }}
                    disabled={busy === session.id}
                  >
                    <ArchiveRestore size={15} /> {busy === session.id ? "Restoring…" : "Unarchive"}
                  </button>
                </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
