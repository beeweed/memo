import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Check, Pencil, Plus, Trash2, UserRound } from "lucide-react";
import { api } from "../lib/api.ts";
import { useProfileRestart } from "../lib/useProfileRestart.tsx";
import type { Profile } from "../lib/types.ts";
import { ProfileAvatar } from "../components/ProfileAvatar.tsx";
import { ProfileDialog } from "../components/ProfileDialog.tsx";

interface Props {
  profiles: Profile[];
  activeProfile: Profile | null;
  refreshProfiles: () => void;
}

function formatDate(ts: number): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function ProfilePage({ profiles, activeProfile, refreshProfiles }: Props) {
  const navigate = useNavigate();
  const { restart, overlay } = useProfileRestart();
  const [editor, setEditor] = useState<{ mode: "create" | "edit"; profile?: Profile | null } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Profile | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const current = activeProfile ?? profiles.find((profile) => profile.active) ?? null;

  useEffect(() => {
    if (!deleteTarget || deleteBusy) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDeleteTarget(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [deleteTarget, deleteBusy]);

  const switchProfile = (profile: Profile) => {
    void restart(profile).catch(() => {});
  };

  const remove = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await api.deleteProfile(deleteTarget.id);
      setDeleteTarget(null);
      setNotice("Profile deleted.");
      refreshProfiles();
    } catch (err) {
      setDeleteError((err as Error).message);
    } finally {
      setDeleteBusy(false);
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
          <h1>Profile</h1>
          <p>Separate identities, each with its own chats, settings, memory and files.</p>
        </div>
        <div className="page-topbar-actions">
          <button className="btn primary" onClick={() => setEditor({ mode: "create" })}>
            <Plus size={15} /> Create profile
          </button>
        </div>
      </header>

      <main className="page-body">
        <div className="page-inner">
        {notice && <div className="profile-notice">{notice}</div>}

        {current ? (
          <section className="profile-hero">
            <ProfileAvatar profile={current} size={76} />
            <div className="profile-hero-copy">
              <div className="profile-hero-title">
                <h2>{current.name}</h2>
                {current.builtin && <span className="profile-badge">Default</span>}
                {current.active && (
                  <span className="profile-active-badge">
                    <Check size={12} /> Active
                  </span>
                )}
              </div>
              <p>{current.description || "No description yet."}</p>
              <span className="profile-hero-path" title={current.dataDir}>
                {current.dataDir}
              </span>
            </div>
            <div className="profile-hero-actions">
              <button className="btn" onClick={() => setEditor({ mode: "edit", profile: current })}>
                <Pencil size={15} /> Edit profile
              </button>
            </div>
          </section>
        ) : (
          <div className="empty-state">
            <UserRound size={22} />
            <strong>No profile loaded</strong>
            <p>Create a profile to start.</p>
          </div>
        )}

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Other profiles</h2>
              <p>Switching restarts Mythopus with that profile's data. A new profile starts empty.</p>
            </div>
          </div>
          <div className="panel-body profile-list">
            {profiles.filter((profile) => !profile.active).map((profile) => (
              <div key={profile.id} className={`profile-card${profile.active ? " active" : ""}`}>
                <ProfileAvatar profile={profile} size={44} />
                <div className="profile-card-copy">
                  <div className="profile-card-title">
                    <strong>{profile.name}</strong>
                    {profile.builtin && <span className="profile-badge">Default</span>}
                    {profile.active && <span className="profile-active-badge">Active</span>}
                  </div>
                  <p>{profile.description || "No description"}</p>
                  <span title={profile.dataDir}>{profile.dataDir}</span>
                </div>
                <div className="profile-card-actions">
                  <button className="btn primary" onClick={() => switchProfile(profile)}>
                    Switch
                  </button>
                  <button className="btn" onClick={() => setEditor({ mode: "edit", profile })}>
                    Edit
                  </button>
                  {!profile.builtin && (
                    <button
                      className="btn danger"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(profile);
                      }}
                      aria-label={`Delete ${profile.name}`}
                      title={`Delete ${profile.name}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  )}
                </div>
              </div>
            ))}
            {profiles.length <= 1 && (
              <div className="empty-state compact">
                <UserRound size={20} />
                <strong>Only the default profile</strong>
                <p>Create another profile to keep chats, settings and memory apart.</p>
              </div>
            )}
          </div>
        </section>

        {current && (
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Profile data</h2>
                <p>Everything this profile owns lives in its own folder and SQLite database.</p>
              </div>
            </div>
            <div className="panel-body">
              <dl className="settings-meta">
                <div>
                  <dt>Profile id</dt>
                  <dd>{current.id}</dd>
                </div>
                <div>
                  <dt>Data directory</dt>
                  <dd>{current.dataDir}</dd>
                </div>
                <div>
                  <dt>Created</dt>
                  <dd>{formatDate(current.createdAt)}</dd>
                </div>
                <div>
                  <dt>Updated</dt>
                  <dd>{formatDate(current.updatedAt)}</dd>
                </div>
              </dl>
            </div>
          </section>
        )}
        </div>
      </main>

      <ProfileDialog
        open={Boolean(editor)}
        mode={editor?.mode ?? "create"}
        profile={editor?.profile ?? null}
        onClose={() => setEditor(null)}
        onSaved={() => {
          refreshProfiles();
          setNotice(editor?.mode === "create" ? "Profile created." : "Profile updated.");
        }}
        onRestart={restart}
      />

      {deleteTarget && (
        <div className="confirm-overlay" onClick={() => !deleteBusy && setDeleteTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Delete “{deleteTarget.name}”?</div>
            <div className="confirm-text">
              Every chat, setting, memory file and artifact in this profile will be deleted. This cannot be undone.
            </div>
            {deleteError && <div className="error-box">{deleteError}</div>}
            <div className="confirm-actions">
              <button className="btn" onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => void remove()} disabled={deleteBusy}>
                {deleteBusy ? "Deleting…" : "Delete profile"}
              </button>
            </div>
          </div>
        </div>
      )}

      {overlay}
    </div>
  );
}
