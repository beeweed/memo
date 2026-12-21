import type { Profile } from "../lib/types.ts";
import { Logo } from "./Logo.tsx";

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ""}${parts[parts.length - 1][0] ?? ""}`.toUpperCase();
}

/** A profile's uploaded logo, with the app mark for the built-in profile and initials as a fallback. */
export function ProfileAvatar({
  profile,
  size = 28,
  className = "",
}: {
  profile: Profile | null;
  size?: number;
  className?: string;
}) {
  const style = { width: size, height: size, borderRadius: Math.max(6, Math.round(size * 0.28)) };
  if (profile?.logoUrl) {
    return (
      <span className={`profile-avatar ${className}`.trim()} style={style}>
        <img src={profile.logoUrl} alt="" loading="lazy" />
      </span>
    );
  }
  if (!profile || profile.builtin) {
    return (
      <span className={`profile-avatar profile-avatar-mark ${className}`.trim()} style={style}>
        <Logo size={Math.round(size * 0.64)} />
      </span>
    );
  }
  return (
    <span
      className={`profile-avatar profile-avatar-initials ${className}`.trim()}
      style={{ ...style, fontSize: Math.max(9, Math.round(size * 0.34)) }}
    >
      {initials(profile.name)}
    </span>
  );
}
