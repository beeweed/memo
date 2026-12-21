import { useEffect, useRef, useState } from "react";

const PREFIX = "mythopus.draft.";

/** Drafts are per profile so a new profile opens with an empty composer. */
function scope(profileId?: string | null): string {
  // Before the profile id is known, use a neutral scope: a draft typed during startup must never
  // land in the default profile's key and follow the user into another profile.
  return profileId ? `${profileId}.` : "unscoped.";
}

export function homeDraftKey(profileId?: string | null): string {
  return `${PREFIX}${scope(profileId)}home`;
}

export function chatDraftKey(id: string, profileId?: string | null): string {
  return `${PREFIX}${scope(profileId)}chat.${id}`;
}

export function readDraft(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function writeDraft(key: string, value: string): void {
  // A draft typed before the profile id is known has no safe owner: never persist it under the
  // neutral scope, or the next profile would read it on startup.
  if (key.includes(".unscoped.")) return;
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Storage can be unavailable (private mode/quota); the composer still works in memory.
  }
}

export function clearDraft(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Ignore unavailable storage.
  }
}

/** Controlled textarea value that survives a refresh, keyed per page or chat. */
export function usePersistentDraft(key: string) {
  const [value, setValue] = useState(() => readDraft(key));
  const keyRef = useRef(key);

  useEffect(() => {
    if (keyRef.current !== key) {
      keyRef.current = key;
      setValue(readDraft(key));
      return;
    }
    writeDraft(key, value);
  }, [key, value]);

  return [value, setValue] as const;
}
