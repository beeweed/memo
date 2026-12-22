import { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2 } from "lucide-react";
import { api } from "../lib/api.ts";
import type { Profile } from "../lib/types.ts";

interface Props {
  open: boolean;
  mode: "create" | "edit";
  profile?: Profile | null;
  onClose: () => void;
  onSaved: (profile: Profile) => void;
  onRestart: (profile: Profile, alreadyActivated: boolean) => Promise<void>;
}

const MAX_LOGO_BYTES = 2 * 1024 * 1024;
const LOGO_TYPES = /^image\/(png|jpe?g|webp|gif)$/i;

async function readLogo(file: File): Promise<string> {
  if (!LOGO_TYPES.test(file.type)) {
    throw new Error("Choose a PNG, JPEG, WebP or GIF image.");
  }
  if (file.size > MAX_LOGO_BYTES) {
    throw new Error("The profile logo must be 2 MB or smaller.");
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read that image."));
    reader.readAsDataURL(file);
  });
}

export function ProfileDialog({ open, mode, profile, onClose, onSaved, onRestart }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [logo, setLogo] = useState<string | null>(null);
  const [activate, setActivate] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(profile?.name ?? "");
    setDescription(profile?.description ?? "");
    setLogo(null);
    setActivate(true);
    setBusy(false);
    setError(null);
  }, [open, profile]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const preview = logo ?? profile?.logoUrl ?? null;
  const canSubmit = Boolean(name.trim()) && (mode === "edit" || Boolean(logo)) && !busy;

  const pickLogo = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      setLogo(await readLogo(file));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      if (mode === "create") {
        if (!logo) throw new Error("A profile logo is required.");
        const res = await api.createProfile({
          name: name.trim(),
          description: description.trim(),
          logo,
          activate,
        });
        onSaved(res.profile);
        onClose();
        if (res.restarting) await onRestart(res.profile, true);
        return;
      }
      if (!profile) throw new Error("Profile not found.");
      const res = await api.updateProfile(profile.id, {
        name: name.trim(),
        description: description.trim(),
        ...(logo ? { logo } : {}),
      });
      onSaved(res.profile);
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="confirm-overlay" onClick={() => !busy && onClose()}>
      <div
        className="confirm-dialog profile-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={mode === "create" ? "Create profile" : "Edit profile"}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="confirm-title">{mode === "create" ? "Create profile" : "Edit profile"}</div>
        <p className="profile-dialog-sub">
          {mode === "create"
            ? "A profile has its own chats, settings, memory and files. Start a new one for a clean slate."
            : "Update the name, description or logo of this profile."}
        </p>

        <div className="profile-logo-field">
          <button
            type="button"
            className="profile-logo-picker"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
            aria-label={preview ? "Change logo" : "Upload logo"}
            title={preview ? "Change logo" : "Upload logo"}
          >
            {preview ? (
              <span className="profile-logo-preview">
                <img src={preview} alt="" />
              </span>
            ) : (
              <span className="profile-logo-placeholder">
                <ImagePlus size={22} />
              </span>
            )}
          </button>
          <div className="profile-logo-copy">
            <strong>{preview ? "Profile logo" : "Upload a logo"}</strong>
            <span>{mode === "create" ? "Required." : preview ? "Leave it to keep the current logo." : "Optional."} PNG, JPEG, WebP or GIF, up to 2 MB.</span>
            <button type="button" className="btn" onClick={() => fileRef.current?.click()} disabled={busy}>
              {preview ? "Change image" : "Choose image"}
            </button>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            hidden
            onChange={(event) => void pickLogo(event.target.files?.[0])}
          />
        </div>

        <div className="field">
          <label htmlFor="profile-name">Profile name</label>
          <input
            id="profile-name"
            value={name}
            maxLength={60}
            autoFocus
            placeholder="Work, Personal, Client A…"
            onChange={(event) => setName(event.target.value)}
            disabled={busy}
            onKeyDown={(event) => {
              if (event.key === "Enter") void submit();
            }}
          />
        </div>

        <div className="field">
          <label htmlFor="profile-description">Description (optional)</label>
          <textarea
            id="profile-description"
            value={description}
            maxLength={300}
            rows={3}
            placeholder="What this profile is for"
            onChange={(event) => setDescription(event.target.value)}
            disabled={busy}
          />
        </div>

        {mode === "create" && (
          <label className="profile-switch-now">
            <input
              type="checkbox"
              className="switch"
              role="switch"
              checked={activate}
              onChange={(event) => setActivate(event.target.checked)}
              disabled={busy}
            />
            <span>
              <strong>Switch to this profile now</strong>
              <small>The app restarts with no chats, providers, keys or files from the current profile.</small>
            </span>
          </label>
        )}

        {error && <div className="error-box">{error}</div>}

        <div className="confirm-actions">
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={!canSubmit}>
            {busy ? <Loader2 size={15} className="spin" /> : null}
            {mode === "create" ? "Create profile" : "Save changes"}
          </button>
        </div>
      </div>
    </div>
  );
}
