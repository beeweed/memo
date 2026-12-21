import { useCallback, useState } from "react";
import { Loader2, RotateCw } from "lucide-react";
import { api } from "./api.ts";
import type { Profile } from "./types.ts";
import { ProfileAvatar } from "../components/ProfileAvatar.tsx";

interface HealthPayload {
  ok?: boolean;
  profile?: { id?: string; name?: string };
}

async function waitForProfile(id: string, timeoutMs = 60_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`/api/health?t=${Date.now()}`, { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as HealthPayload;
        if (data.ok && data.profile?.id === id) return true;
      }
    } catch {
      // The server is restarting.
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  return false;
}

function ProfileRestartOverlay({
  profile,
  error,
  onDismiss,
}: {
  profile: Profile;
  error: string | null;
  onDismiss: () => void;
}) {
  return (
    <div className="profile-restart-overlay" role="alertdialog" aria-modal="true" aria-label="Switching profile">
      <div className="profile-restart-card">
        <ProfileAvatar profile={profile} size={56} />
        {error ? (
          <>
            <strong>Could not switch to {profile.name}</strong>
            <p>{error}</p>
            <div className="profile-restart-actions">
              <button className="btn" onClick={onDismiss}>
                Close
              </button>
              <button className="btn primary" onClick={() => window.location.assign("/")}>
                <RotateCw size={15} /> Reload
              </button>
            </div>
          </>
        ) : (
          <>
            <strong>Starting {profile.name}…</strong>
            <p>Mythopus is switching profiles and starting fresh.</p>
            <span className="profile-restart-spinner">
              <Loader2 size={18} className="spin" />
            </span>
          </>
        )}
      </div>
    </div>
  );
}

/** Activate a profile, wait for the restarted server and land on a fresh Home screen. */
export function useProfileRestart() {
  const [state, setState] = useState<{ profile: Profile; error: string | null } | null>(null);

  const restart = useCallback(async (profile: Profile, alreadyActivated = false) => {
    setState({ profile, error: null });
    try {
      if (!alreadyActivated) await api.activateProfile(profile.id);
      if (!(await waitForProfile(profile.id))) {
        throw new Error("Mythopus did not come back with the new profile in time. Reload the page to continue.");
      }
      // A profile switch is a fresh app start: drop transient tab state (generated-UI form values,
      // terminal ids, browser history) so nothing from the previous profile is restored.
      try {
        window.sessionStorage.clear();
      } catch {
        // Storage can be unavailable; the reload still starts the new profile.
      }
      try {
        for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
          const key = window.localStorage.key(index);
          if (key?.startsWith("mythopus.draft.unscoped.")) window.localStorage.removeItem(key);
        }
      } catch {
        // Storage can be unavailable; drafts are still profile-scoped.
      }
      window.location.assign("/");
    } catch (err) {
      setState({ profile, error: (err as Error).message });
      throw err;
    }
  }, []);

  const dismiss = useCallback(() => setState(null), []);
  const overlay = state ? (
    <ProfileRestartOverlay profile={state.profile} error={state.error} onDismiss={dismiss} />
  ) : null;

  return { restart, overlay, state };
}
