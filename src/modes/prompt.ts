import type { ModeRecord } from "./types.ts";

/** The block appended to the first user request after a mode becomes active. */
export function modeContextText(mode: Pick<ModeRecord, "name" | "description" | "instructions">): string {
  return [
    `[Active mode: ${mode.name}`,
    mode.description.trim() ? `Description: ${mode.description.trim()}` : "",
    "The user selected this mode for this chat. Follow these instructions until the mode changes:",
    mode.instructions.trim(),
    "]",
  ]
    .filter(Boolean)
    .join("\n");
}
