import { useCallback, useEffect, useRef, useState, type UIEvent } from "react";
import { Check, ImagePlus, Loader2, Shuffle } from "lucide-react";
import { api } from "../lib/api.ts";
import type { GeneratedLogo, Profile } from "../lib/types.ts";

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
const LOGO_BATCH = 24;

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
  /** One request at a time: scrolling and shuffling must not race each other. */
  const loadingRef = useRef(false);
  const gridRef = useRef<HTMLDivElement>(null);
  /** Bumped on every open so a fetch from a closed dialog cannot touch the next one. */
  const sessionRef = useRef(0);
  const openRef = useRef(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [logo, setLogo] = useState<string | null>(null);
  const [logoSeed, setLogoSeed] = useState<string | null>(null);
  const [logoMode, setLogoMode] = useState<"generated" | "upload">("generated");
  const [logos, setLogos] = useState<GeneratedLogo[]>([]);
  const [logosLoading, setLogosLoading] = useState(false);
  const [activate, setActivate] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Ask the server for another batch of generated designs. */
  const loadLogos = useCallback(async (reset: boolean): Promise<GeneratedLogo[]> => {
    if (loadingRef.current) return [];
    loadingRef.current = true;
    setLogosLoading(true);
    try {
      const res = await api.generatedLogos(LOGO_BATCH);
      setLogos((previous) => {
        const base = reset ? [] : previous;
        const seen = new Set(base.map((entry) => entry.seed));
        return [...base, ...res.logos.filter((entry) => !seen.has(entry.seed))];
      });
      return res.logos;
    } catch (err) {
      setError((err as Error).message);
      return [];
    } finally {
      loadingRef.current = false;
      setLogosLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      openRef.current = false;
      return;
    }
    // StrictMode runs this effect twice for one open; both runs belong to the same dialog session,
    // so the second one must not invalidate the first run's batch.
    const fresh = !openRef.current;
    openRef.current = true;
    if (fresh) sessionRef.current += 1;
    const session = sessionRef.current;
    setName(profile?.name ?? "");
    setDescription(profile?.description ?? "");
    setLogo(null);
    setLogoSeed(null);
    setLogoMode("generated");
    setLogos([]);
    setLogosLoading(false);
    loadingRef.current = false;
    setActivate(true);
    setBusy(false);
    setError(null);
    void loadLogos(true).then((batch) => {
      // A new profile starts with a logo already chosen; editing keeps the current one until the
      // user picks a replacement.
      if (session !== sessionRef.current || mode !== "create" || !batch.length) return;
      setLogoSeed((current) => current ?? batch[0].seed);
    });
  }, [open, profile, mode, loadLogos]);

  /** Keep the grid scrollable: a batch that fits entirely would never fire the scroll handler. */
  useEffect(() => {
    if (!open || logosLoading) return;
    const element = gridRef.current;
    if (!element || element.scrollHeight > element.clientHeight + 4) return;
    if (logos.length >= LOGO_BATCH * 10) return;
    void loadLogos(false);
  }, [open, logos, logosLoading, loadLogos]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  const seedUrl = logoSeed ? `/api/profiles/logos/${logoSeed}.png` : null;
  const currentLogo = profile?.logoUrl ?? null;
  // The active tab decides which source is saved; the other one is kept so switching back is free.
  const chosen = logoMode === "generated" ? logoSeed : logo;
  const preview = logoMode === "generated" ? seedUrl ?? currentLogo : logo ?? currentLogo;
  const canSubmit = Boolean(name.trim()) && (mode === "edit" || Boolean(chosen)) && !busy;

  const pickLogo = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const dataUrl = await readLogo(file);
      setLogo(dataUrl);
      setLogoSeed(null);
      setLogoMode("upload");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const selectSeed = (seed: string) => {
    setLogoSeed(seed);
    setLogo(null);
    setError(null);
  };

  const shuffle = () => {
    const session = sessionRef.current;
    setLogos([]);
    void loadLogos(true).then((batch) => {
      if (session !== sessionRef.current || !batch.length) return;
      // A new profile always has a logo selected, so the grid never shows nothing chosen.
      if (mode === "create") setLogoSeed(batch[0].seed);
    });
  };

  const onGridScroll = (event: UIEvent<HTMLDivElement>) => {
    const element = event.currentTarget;
    if (element.scrollHeight - element.scrollTop - element.clientHeight < 96) void loadLogos(false);
  };

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    const logoPatch = logoMode === "generated" ? (logoSeed ? { logoSeed } : {}) : logo ? { logo } : {};
    try {
      if (mode === "create") {
        if (!chosen) throw new Error("Choose a generated logo or upload an image.");
        const res = await api.createProfile({
          name: name.trim(),
          description: description.trim(),
          ...logoPatch,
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
        ...logoPatch,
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
          <span className="profile-logo-preview-box" aria-hidden="true">
            {preview ? (
              <span className="profile-logo-preview">
                <img src={preview} alt="" />
              </span>
            ) : (
              <span className="profile-logo-placeholder">
                <ImagePlus size={22} />
              </span>
            )}
          </span>
          <div className="profile-logo-copy">
            <strong>Profile logo</strong>
            <span>
              {mode === "create"
                ? "Pick a generated logo or upload your own."
                : "Pick a new logo, or leave it to keep the current one."}
            </span>
            <div className="profile-logo-tabs" role="group" aria-label="Logo source">
              <button
                type="button"
                className={logoMode === "generated" ? "active" : ""}
                aria-pressed={logoMode === "generated"}
                onClick={() => setLogoMode("generated")}
                disabled={busy}
              >
                Generated
              </button>
              <button
                type="button"
                className={logoMode === "upload" ? "active" : ""}
                aria-pressed={logoMode === "upload"}
                onClick={() => setLogoMode("upload")}
                disabled={busy}
              >
                Upload
              </button>
            </div>
          </div>
        </div>

        {logoMode === "generated" ? (
          <div className="profile-logo-generator">
            <div className="profile-logo-generator-head">
              <span>Scroll for more generated logos.</span>
              <button type="button" className="btn" onClick={shuffle} disabled={busy || logosLoading}>
                <Shuffle size={13} /> Shuffle
              </button>
            </div>
            <div
              className="profile-logo-grid"
              ref={gridRef}
              role="group"
              aria-label="Generated logos"
              tabIndex={0}
              onScroll={onGridScroll}
            >
              {logos.map((entry) => {
                const selected = entry.seed === logoSeed;
                return (
                  <button
                    key={entry.seed}
                    type="button"
                    className={`profile-logo-tile${selected ? " selected" : ""}`}
                    aria-pressed={selected}
                    aria-label={selected ? "Selected logo" : "Use this logo"}
                    title={selected ? "Selected" : "Use this logo"}
                    onClick={() => selectSeed(entry.seed)}
                    disabled={busy}
                  >
                    <img src={entry.url} alt="" loading="lazy" />
                    {selected && (
                      <span className="profile-logo-check">
                        <Check size={12} />
                      </span>
                    )}
                  </button>
                );
              })}
              {logosLoading && (
                <span className="profile-logo-loading" role="status" aria-live="polite">
                  <Loader2 size={16} className="spin" />
                </span>
              )}
            </div>
          </div>
        ) : (
          <div className="profile-logo-upload">
            <button type="button" className="btn" onClick={() => fileRef.current?.click()} disabled={busy}>
              {logo ? "Choose another image" : "Choose image"}
            </button>
            <span className="hint">PNG, JPEG, WebP or GIF, up to 2 MB.</span>
          </div>
        )}

        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          hidden
          onChange={(event) => void pickLogo(event.target.files?.[0])}
        />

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
