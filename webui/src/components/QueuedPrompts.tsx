import { ListOrdered, X } from "lucide-react";
import type { QueuedPrompt } from "../lib/types.ts";
import { PromptContextIcon } from "./PromptContext.tsx";

interface Props {
  items: QueuedPrompt[];
  onRemove: (id: string) => void;
}

export function QueuedPrompts({ items, onRemove }: Props) {
  if (!items.length) return null;

  return (
    <div className="queued-prompts" aria-label="Queued prompts">
      <div className="queued-prompts-head">
        <ListOrdered size={13} />
        <span>Queued</span>
        <span className="queued-prompts-count">{items.length}</span>
      </div>
      <div className="queued-prompts-list">
        {items.map((item, index) => (
          <div className="queued-prompt" key={item.id}>
            <span className="queued-prompt-index">{index + 1}</span>
            <span className="queued-prompt-text" title={item.text}>
              {item.text || "Attachments only"}
            </span>
            {item.attachments.length > 0 && (
              <span className="queued-prompt-files">
                {item.attachments.length} file{item.attachments.length === 1 ? "" : "s"}
              </span>
            )}
            {item.context?.length ? (
              <span className="queued-prompt-context" title={item.context.map((entry) => entry.name).join(", ")}>
                {item.context.slice(0, 3).map((entry) => (
                  <PromptContextIcon key={`${entry.kind}:${entry.id}`} item={entry} size={12} />
                ))}
                {item.context.length > 3 && <span>+{item.context.length - 3}</span>}
              </span>
            ) : null}
            <button
              type="button"
              className="queued-prompt-remove"
              onClick={() => onRemove(item.id)}
              title="Remove from queue"
              aria-label={`Remove queued prompt ${index + 1}`}
            >
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
