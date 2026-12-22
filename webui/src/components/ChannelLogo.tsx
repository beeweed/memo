import { useEffect, useState } from "react";
import { Gamepad2, Globe, Hash, MessageCircle, MessagesSquare, Send } from "lucide-react";
import { Logo } from "./Logo.tsx";
import type { ChannelKind } from "../lib/types.ts";

export const CHANNEL_ICONS: Record<ChannelKind, typeof Send> = {
  telegram: Send,
  whatsapp: MessageCircle,
  wechat: MessagesSquare,
  discord: Gamepad2,
  slack: Hash,
  webchat: Globe,
};

/**
 * The channel's real mark. The backend fetches and caches the brand icon
 * (`/api/channels/logos/:kind`) so the browser never hotlinks a brand site; the built-in
 * webchat shows the Mythopus mark, and a failed request falls back to the per-kind glyph.
 */
export function ChannelLogo({ kind, size = 34 }: { kind: ChannelKind; size?: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [kind]);

  const Icon = CHANNEL_ICONS[kind] ?? Globe;
  return (
    <span className={`channel-icon ${kind}`} style={{ width: size, height: size }} aria-hidden="true">
      {kind === "webchat" ? (
        <Logo size={Math.round(size * 0.58)} />
      ) : failed ? (
        <Icon size={Math.round(size * 0.53)} />
      ) : (
        <img src={`/api/channels/logos/${kind}`} alt="" loading="lazy" onError={() => setFailed(true)} />
      )}
    </span>
  );
}
