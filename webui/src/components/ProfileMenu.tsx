import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArchiveRestore, Check, ChevronUp, HardDrive, Info, Pencil, Plus, Settings, UserRound } from "lucide-react";
import type { Profile } from "../lib/types.ts";
import { ProfileAvatar } from "./ProfileAvatar.tsx";

interface Props {
  variant: "rail" | "footer";
  profiles: Profile[];
  activeProfile: Profile | null;
  onCreate: () => void;
  onEdit: () => void;
  onSwitch: (profile: Profile) => void;
}

/** The profile button at the bottom of the sidebar and the menu it opens. */
export function ProfileMenu({ variant, profiles, activeProfile, onCreate, onEdit, onSwitch }: Props) {
  const navigate = useNavigate();
  const location = useLocation();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; bottom: number }>({ left: 64, bottom: 60 });

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [open]);

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  const toggle = () => {
    const trigger = triggerRef.current;
    if (!trigger) {
      setOpen((value) => !value);
      return;
    }
    if (open) {
      setOpen(false);
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const app = document.querySelector(".app");
    const scale = app ? Number(getComputedStyle(app).zoom) || 1 : 1;
    const width = 330;
    const availableWidth = window.innerWidth / scale;
    if (variant === "rail") {
      const left = Math.max(12 / scale, Math.min((rect.right + 8) / scale, availableWidth - width - 12 / scale));
      setPosition({ left, bottom: Math.max(12 / scale, (window.innerHeight - rect.bottom) / scale) });
    } else {
      setPosition({
        left: Math.max(12 / scale, Math.min(rect.left / scale, availableWidth - width - 12 / scale)),
        bottom: (window.innerHeight - rect.top) / scale + 8,
      });
    }
    setOpen(true);
  };

  const go = (path: string) => {
    setOpen(false);
    navigate(path);
  };

  const switchTo = (profile: Profile) => {
    setOpen(false);
    onSwitch(profile);
  };

  return (
    <>
      {variant === "rail" ? (
        <button
          ref={triggerRef}
          type="button"
          className={`rail-btn profile-rail-btn${location.pathname === "/profile" ? " active" : ""}`}
          data-label="Profile"
          aria-label="Profile"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={toggle}
        >
          <ProfileAvatar profile={activeProfile} size={24} />
        </button>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          className="sidebar-profile"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={toggle}
          title={activeProfile ? `${activeProfile.name} · profile menu` : "Profile menu"}
        >
          <ProfileAvatar profile={activeProfile} size={30} />
          <span className="sidebar-profile-copy">
            <strong>{activeProfile?.name ?? "Profile"}</strong>
            <span>{activeProfile?.description || "Local workspace"}</span>
          </span>
          <ChevronUp size={15} className="sidebar-profile-chevron" />
        </button>
      )}

      {open && (
        <div
          ref={menuRef}
          className="profile-popover"
          style={{ left: position.left, bottom: position.bottom }}
          role="menu"
          aria-label="Profile menu"
        >
          <div className="profile-popover-head">
            <ProfileAvatar profile={activeProfile} size={42} />
            <div className="profile-popover-identity">
              <strong>{activeProfile?.name ?? "Profile"}</strong>
              <span>{activeProfile?.description || "Local workspace"}</span>
            </div>
            {activeProfile?.builtin && <span className="profile-badge">Default</span>}
          </div>

          <button type="button" role="menuitem" className="profile-menu-item" onClick={() => go("/profile")}>
            <UserRound size={17} />
            <span>Go to profile</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="profile-menu-item"
            disabled={!activeProfile}
            onClick={() => {
              setOpen(false);
              onEdit();
            }}
          >
            <Pencil size={17} />
            <span>Edit profile</span>
          </button>

          <div className="profile-popover-section">Switch profile</div>
          <div className="profile-popover-list">
            {profiles.map((profile) => (
              <button
                key={profile.id}
                type="button"
                role="menuitem"
                className={`profile-menu-item profile-menu-profile${profile.active ? " active" : ""}`}
                disabled={profile.active}
                onClick={() => switchTo(profile)}
                title={profile.active ? `${profile.name} is active` : `Switch to ${profile.name}`}
              >
                <ProfileAvatar profile={profile} size={22} />
                <span className="profile-menu-profile-name">{profile.name}</span>
                {profile.active ? <Check size={14} /> : <span className="profile-menu-switch">Switch</span>}
              </button>
            ))}
          </div>

          <button
            type="button"
            role="menuitem"
            className="profile-menu-item"
            onClick={() => {
              setOpen(false);
              onCreate();
            }}
          >
            <Plus size={17} />
            <span>Create profile</span>
          </button>

          <div className="profile-popover-sep" />
          <button type="button" role="menuitem" className="profile-menu-item" onClick={() => go("/settings?tab=storage")}>
            <HardDrive size={17} />
            <span>Storage</span>
          </button>
          <button type="button" role="menuitem" className="profile-menu-item" onClick={() => go("/settings?tab=backup")}>
            <ArchiveRestore size={17} />
            <span>Backup</span>
          </button>
          <button type="button" role="menuitem" className="profile-menu-item" onClick={() => go("/settings")}>
            <Settings size={17} />
            <span>Settings</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="profile-menu-item"
            onClick={() => go("/settings?tab=about")}
          >
            <Info size={17} />
            <span>About Mythopus</span>
          </button>
        </div>
      )}
    </>
  );
}
