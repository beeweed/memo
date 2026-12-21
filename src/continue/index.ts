import type { ChatMessage } from "../providers/types.ts";
import { repo } from "../db/repo.ts";

/** Statuses a user can resume: stopped by them, by the app, or by a provider failure. */
export const CONTINUE_STATUSES = new Set(["aborted", "interrupted", "error"]);

export function isContinuableStatus(status: string | null | undefined): boolean {
  return status != null && CONTINUE_STATUSES.has(status);
}

/** Settings → Preferences → Continue after stop. On unless the user turns it off. */
export async function loadContinueEnabled(): Promise<boolean> {
  const raw = await repo.getSetting("continue_enabled");
  if (raw === null || raw === "") return true;
  try {
    return JSON.parse(raw) !== false;
  } catch {
    return raw !== "false";
  }
}

/**
 * A stop can land between an assistant tool-call message and its tool results. The next model
 * request would then be invalid, so fill every unanswered call with an explicit aborted result.
 */
export function repairConversationForContinue(messages: ChatMessage[]): number {
  let lastAssistant = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "assistant") {
      lastAssistant = i;
      break;
    }
  }
  if (lastAssistant === -1) return 0;
  const assistant = messages[lastAssistant];
  if (!assistant.tool_calls?.length) return 0;

  const answered = new Set<string>();
  let end = lastAssistant + 1;
  while (end < messages.length && messages[end].role === "tool") {
    const id = messages[end].tool_call_id;
    if (id) answered.add(id);
    end++;
  }
  const missing = assistant.tool_calls.filter((call) => !answered.has(call.id));
  if (!missing.length) return 0;
  messages.splice(
    end,
    0,
    ...missing.map((call) => ({
      role: "tool" as const,
      tool_call_id: call.id,
      content: "Aborted before execution.",
    })),
  );
  return missing.length;
}
