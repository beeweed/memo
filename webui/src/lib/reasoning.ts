/**
 * Reasoning effort tokens shared by Settings and the composer's model picker.
 *
 * Built-ins cover the values every provider understands. Users can add their own tokens
 * (for example `minimal` or `xhigh`); the list is stored in settings so it is reusable
 * across chats, providers and devices.
 */

export const BUILTIN_REASONING_EFFORTS = ["default", "low", "medium", "high", "max"] as const;

export const MAX_REASONING_EFFORT_CHARS = 64;

/** A saved custom effort is a short single token; whitespace would break provider payloads. */
export function isValidReasoningEffort(value: string): boolean {
  const effort = value.trim();
  return Boolean(effort) && effort.length <= MAX_REASONING_EFFORT_CHARS && !/\s/.test(effort);
}

/** Normalize whatever the API stored into a clean, de-duplicated list. */
export function normalizeCustomReasoningEfforts(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const effort = entry.trim();
    if (!isValidReasoningEffort(effort)) continue;
    const key = effort.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(effort);
  }
  return out;
}

export function isBuiltinReasoningEffort(value: string): boolean {
  return (BUILTIN_REASONING_EFFORTS as readonly string[]).includes(value);
}

/** What the composer chip and picker trigger show. `default` reads as "inherits". */
export function reasoningEffortLabel(value: string | null | undefined): string {
  const effort = value?.trim();
  return effort && effort !== "default" ? effort : "Default";
}
