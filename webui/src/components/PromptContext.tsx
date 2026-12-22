import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ArrowLeft,
  BookOpen,
  Bot,
  Brain,
  Check,
  Loader2,
  Plug,
  ScrollText,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { api } from "../lib/api.ts";
import type { PromptContextGroup, PromptContextItem, PromptContextKind, PromptContextSelection } from "../lib/types.ts";
import { McpIcon } from "./McpIcon.tsx";

type KindIcon = (props: { size?: number; className?: string }) => ReactNode;

const KIND_ICONS: Record<PromptContextKind, KindIcon> = {
  instruction: ScrollText,
  skill: Sparkles,
  memory: Brain,
  subagent: Bot,
  knowledge: BookOpen,
  mcp: McpIcon,
  connector: Plug,
};

const KIND_HINTS: Record<PromptContextKind, string> = {
  instruction: "Send its instructions with this message.",
  skill: "Send the skill file with this message.",
  memory: "Send the memory file content with this message.",
  subagent: "Tell the agent it may call this sub-agent.",
  knowledge: "Send the entry guide and files with this message.",
  mcp: "Tell the agent to use this MCP server.",
  connector: "Tell the agent to use this connected app.",
};

/** The icon for a context kind, or the connector's own logo when it has one. */
export function PromptContextIcon({ item, size = 15 }: { item: PromptContextItem; size?: number }) {
  const Icon = KIND_ICONS[item.kind] ?? Sparkles;
  if (item.logoUrl) {
    return (
      <img
        className="pc-logo"
        src={item.logoUrl}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        onError={(event) => {
          (event.currentTarget as HTMLImageElement).style.display = "none";
        }}
      />
    );
  }
  return <Icon size={size} />;
}

export interface PromptContextPaletteOptions {
  value: string;
  onChange: (value: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  enabled?: boolean;
  /** Controlled attachments; when omitted the hook keeps its own list. */
  items?: PromptContextItem[];
  onItemsChange?: (items: PromptContextItem[]) => void;
}

export interface PromptContextPalette {
  /** Attached items, in the order the user picked them. */
  items: PromptContextItem[];
  selections: PromptContextSelection[];
  remove: (item: PromptContextItem) => void;
  clear: () => void;
  /** Call after a textarea change with the new text and caret. */
  detect: (text: string, caret: number | null) => void;
  /** Call from the textarea's onKeyDown; returns true when the palette handled the key. */
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** Menu element to render above the textarea. */
  menu: ReactNode;
}

interface Trigger {
  /** Index of the `/` that opened the palette. */
  start: number;
  query: string;
}

/**
 * `/` palette shared by the chat composer and the automation prompt box: pick skills, memory
 * files, sub-agents, knowledge, MCP servers, connectors and custom instructions.
 */
export function usePromptContextPalette({
  value,
  onChange,
  textareaRef,
  enabled = true,
  items: controlledItems,
  onItemsChange,
}: PromptContextPaletteOptions): PromptContextPalette {
  const [ownItems, setOwnItems] = useState<PromptContextItem[]>([]);
  const items = controlledItems ?? ownItems;
  const setItems = useCallback(
    (next: PromptContextItem[] | ((current: PromptContextItem[]) => PromptContextItem[])) => {
      const value = typeof next === "function" ? next(controlledItems ?? ownItems) : next;
      if (controlledItems === undefined) setOwnItems(value);
      onItemsChange?.(value);
    },
    [controlledItems, onItemsChange, ownItems],
  );
  const [trigger, setTrigger] = useState<Trigger | null>(null);
  const [groups, setGroups] = useState<PromptContextGroup[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<"category" | "items">("category");
  const [activeKind, setActiveKind] = useState<PromptContextKind | null>(null);
  const [index, setIndex] = useState(0);
  const [search, setSearch] = useState("");
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    if (groups || loading) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.promptContext();
      setGroups(res.groups);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [groups, loading]);

  const close = useCallback(
    (strip = false) => {
      if (strip && trigger) {
        onChange(value.slice(0, trigger.start).replace(/\s+$/, ""));
      }
      setTrigger(null);
      setStage("category");
      setActiveKind(null);
      setSearch("");
      setIndex(0);
    },
    [onChange, trigger, value],
  );

  const open = Boolean(trigger) || stage === "items";

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target)) return;
      if (textareaRef.current === target) return;
      close();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [close, open, textareaRef]);

  useEffect(() => {
    if (stage === "items") searchRef.current?.focus();
  }, [stage, activeKind]);

  const detect = useCallback(
    (text: string, caret: number | null) => {
      if (!enabled) return;
      const position = caret ?? text.length;
      const before = text.slice(0, position);
      const match = /(^|\s)\/([^\s/]*)$/.exec(before);
      if (!match) {
        if (trigger) close();
        return;
      }
      const query = match[2];
      setTrigger({ start: position - query.length - 1, query });
      setStage("category");
      setActiveKind(null);
      setSearch("");
      setIndex(0);
    },
    [close, enabled, trigger],
  );

  const pick = useCallback(
    (item: PromptContextItem) => {
      const start = trigger?.start ?? null;
      if (start !== null) onChange(value.slice(0, start).replace(/\s+$/, ""));
      setItems((prev) =>
        prev.some((entry) => entry.kind === item.kind && entry.id === item.id) ? prev : [...prev, item],
      );
      setTrigger(null);
      setStage("category");
      setActiveKind(null);
      setSearch("");
      setIndex(0);
      window.setTimeout(() => textareaRef.current?.focus(), 0);
    },
    [onChange, setItems, textareaRef, trigger, value],
  );

  const remove = useCallback(
    (item: PromptContextItem) => {
      setItems((prev) => prev.filter((entry) => !(entry.kind === item.kind && entry.id === item.id)));
    },
    [setItems],
  );

  const clear = useCallback(() => setItems([]), [setItems]);

  const query = trigger?.query ?? "";
  const categories = useMemo(() => {
    const list = (groups ?? []).filter((group) => group.items.length > 0);
    if (!query.trim()) return list;
    const needle = query.trim().toLowerCase();
    return list.filter((group) => group.label.toLowerCase().includes(needle));
  }, [groups, query]);

  const activeGroup = groups?.find((group) => group.kind === activeKind) ?? null;
  const filteredItems = useMemo(() => {
    const list = activeGroup?.items ?? [];
    const needle = search.trim().toLowerCase();
    if (!needle) return list;
    return list.filter(
      (item) =>
        item.name.toLowerCase().includes(needle) ||
        item.description.toLowerCase().includes(needle) ||
        (item.hint ?? "").toLowerCase().includes(needle),
    );
  }, [activeGroup, search]);

  useEffect(() => {
    setIndex((current) => Math.min(current, Math.max(0, categories.length - 1)));
  }, [categories.length]);

  const openCategory = useCallback(
    (group: PromptContextGroup) => {
      if (trigger) onChange(value.slice(0, trigger.start).replace(/\s+$/, ""));
      setTrigger(null);
      setActiveKind(group.kind);
      setStage("items");
      setSearch("");
      setIndex(0);
    },
    [onChange, trigger, value],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (!trigger) return false;
      if (stage === "items") return false;
      const total = categories.length;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (!total) return true;
        event.preventDefault();
        setIndex((current) => {
          const next = event.key === "ArrowDown" ? current + 1 : current - 1;
          return (next + total) % total;
        });
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        if (!total) return true;
        event.preventDefault();
        const group = categories[Math.min(index, total - 1)];
        if (group) openCategory(group);
        return true;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        close(true);
        return true;
      }
      if (event.key === "Backspace" && !query) {
        setTrigger(null);
        return false;
      }
      return false;
    },
    [categories, close, index, openCategory, query, stage, trigger],
  );

  const menu = useMemo(() => {
    if (!open) return null;
    if (loading && !groups) {
      return (
        <div className="pc-menu" role="dialog" aria-label="Attach context" ref={menuRef}>
          <div className="pc-empty">
            <Loader2 size={16} className="pc-spin" /> Loading…
          </div>
        </div>
      );
    }
    if (error) {
      return (
        <div className="pc-menu" role="dialog" aria-label="Attach context" ref={menuRef}>
          <div className="pc-empty">{error}</div>
        </div>
      );
    }
    if (stage === "items" && activeGroup) {
      return (
        <div className="pc-menu" role="dialog" aria-label={`Attach ${activeGroup.label}`} ref={menuRef}>
          <div className="pc-head">
            <button
              type="button"
              className="pc-back"
              onClick={() => {
                setStage("category");
                setActiveKind(null);
                setSearch("");
                textareaRef.current?.focus();
              }}
              title="Back"
            >
              <ArrowLeft size={14} />
            </button>
            <span className="pc-title">{activeGroup.label}</span>
            <span className="pc-count">{activeGroup.items.length}</span>
            <button type="button" className="pc-close" onClick={() => close(true)} title="Close" aria-label="Close">
              <X size={14} />
            </button>
          </div>
          <label className="pc-search">
            <Search size={14} />
            <input
              ref={searchRef}
              value={search}
              placeholder={`Search ${activeGroup.label.toLowerCase()}…`}
              onChange={(event) => {
                setSearch(event.target.value);
                setIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const total = filteredItems.length;
                  if (!total) return;
                  setIndex((current) => {
                    const next = event.key === "ArrowDown" ? current + 1 : current - 1;
                    return (next + total) % total;
                  });
                  return;
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  const item = filteredItems[Math.min(index, Math.max(0, filteredItems.length - 1))];
                  if (item) pick(item);
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  close(true);
                }
                if (event.key === "Backspace" && !search) {
                  setStage("category");
                  setActiveKind(null);
                }
              }}
            />
          </label>
          <div className="pc-list" role="listbox" aria-label={activeGroup.label}>
            {filteredItems.map((item, itemIndex) => {
              const attached = items.some((entry) => entry.kind === item.kind && entry.id === item.id);
              return (
                <button
                  key={`${item.kind}:${item.id}`}
                  type="button"
                  role="option"
                  aria-selected={itemIndex === index}
                  className={`pc-item${itemIndex === index ? " active" : ""}`}
                  onMouseEnter={() => setIndex(itemIndex)}
                  onClick={() => pick(item)}
                >
                  <span className="pc-item-icon">
                    <PromptContextIcon item={item} />
                  </span>
                  <span className="pc-item-copy">
                    <strong>{item.name}</strong>
                    <span>{item.description || item.hint || KIND_HINTS[item.kind]}</span>
                  </span>
                  {attached && <Check size={14} className="pc-check" />}
                </button>
              );
            })}
            {!filteredItems.length && <div className="pc-empty">Nothing matches “{search}”.</div>}
          </div>
        </div>
      );
    }
    return (
      <div className="pc-menu" role="dialog" aria-label="Attach context" ref={menuRef}>
        <div className="pc-head">
          <span className="pc-title">Attach context</span>
          <span className="pc-count">{query ? `“${query}”` : "type to filter"}</span>
          <button type="button" className="pc-close" onClick={() => close(true)} title="Close" aria-label="Close">
            <X size={14} />
          </button>
        </div>
        <div className="pc-list" role="listbox" aria-label="Context kinds">
          {categories.map((group, groupIndex) => {
            const Icon = KIND_ICONS[group.kind] ?? Sparkles;
            return (
              <button
                key={group.kind}
                type="button"
                role="option"
                aria-selected={groupIndex === index}
                className={`pc-item${groupIndex === index ? " active" : ""}`}
                onMouseEnter={() => setIndex(groupIndex)}
                onClick={() => openCategory(group)}
              >
                <span className="pc-item-icon">
                  <Icon size={15} />
                </span>
                <span className="pc-item-copy">
                  <strong>{group.label}</strong>
                  <span>{KIND_HINTS[group.kind]}</span>
                </span>
                <span className="pc-count">{group.items.length}</span>
              </button>
            );
          })}
          {!categories.length && (
            <div className="pc-empty">
              Nothing to attach yet. Create a skill, memory file, sub-agent, knowledge entry, MCP server or
              custom instruction first.
            </div>
          )}
        </div>
      </div>
    );
  }, [
    activeGroup,
    categories,
    close,
    error,
    filteredItems,
    groups,
    index,
    items,
    loading,
    open,
    openCategory,
    pick,
    query,
    search,
    stage,
    textareaRef,
    trigger,
  ]);

  return {
    items,
    selections: items.map((item) => ({ kind: item.kind, id: item.id })),
    remove,
    clear,
    detect,
    onKeyDown,
    menu,
  };
}

/** Chips for the items attached to the next message. */
export function PromptContextChips({
  items,
  onRemove,
  disabled,
}: {
  items: PromptContextItem[];
  onRemove: (item: PromptContextItem) => void;
  disabled?: boolean;
}) {
  if (!items.length) return null;
  return (
    <div className="pc-chips" aria-label="Attached context">
      {items.map((item) => (
        <span key={`${item.kind}:${item.id}`} className="pc-chip" title={item.description || item.name}>
          <PromptContextIcon item={item} size={13} />
          <span className="pc-chip-name">{item.name}</span>
          <span className="pc-chip-kind">{item.kind}</span>
          {!disabled && (
            <button type="button" onClick={() => onRemove(item)} title="Remove" aria-label={`Remove ${item.name}`}>
              <X size={11} />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

/** A plain textarea with the `/` palette and chips, used by the automation editor. */
export function PromptContextTextarea({
  value,
  onChange,
  items,
  onItemsChange,
  placeholder,
  rows,
  className,
  disabled,
  enabled = true,
}: {
  value: string;
  onChange: (value: string) => void;
  items: PromptContextItem[];
  onItemsChange: (items: PromptContextItem[]) => void;
  placeholder?: string;
  rows?: number;
  className?: string;
  disabled?: boolean;
  enabled?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const palette = usePromptContextPalette({
    value,
    onChange,
    textareaRef: ref,
    enabled: enabled && !disabled,
    items,
    onItemsChange,
  });
  return (
    <div className="pc-anchor">
      <PromptContextChips items={items} onRemove={palette.remove} disabled={disabled} />
      <textarea
        ref={ref}
        className={className}
        value={value}
        rows={rows}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.value);
          palette.detect(event.target.value, event.target.selectionStart);
        }}
        onKeyDown={(event) => {
          palette.onKeyDown(event);
        }}
      />
      {palette.menu}
    </div>
  );
}
