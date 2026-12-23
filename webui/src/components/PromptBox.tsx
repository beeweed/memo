import { useEffect, useRef, useState } from "react";
import { api, formatBytes } from "../lib/api.ts";
import { isMobileInput } from "../lib/device.ts";
import type { Attachment, Combo, Mode, PromptContextItem, PromptContextSelection, TaskMode } from "../lib/types.ts";
import {
  ArrowUp,
  ChevronDown,
  Folder,
  FolderOpen,
  Layers,
  ListChecks,
  ListPlus,
  MessageCircle,
  Paperclip,
  Pin,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { ModelPicker } from "./ModelPicker.tsx";
import { Logo } from "./Logo.tsx";
import { PromptContextChips, usePromptContextPalette } from "./PromptContext.tsx";
import { ProviderLogo, type ProviderLogoSource } from "./ProviderLogo.tsx";
import { StopPebble } from "./StopPebble.tsx";
import { WorkspacePicker } from "./WorkspacePicker.tsx";

interface Props {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (text: string, attachments: Attachment[], context?: PromptContextSelection[]) => void;
  busy?: boolean;
  onAbort?: () => void;
  workspace: string;
  onWorkspaceChange: (path: string) => void;
  providerId: string | null;
  providerName?: string | null;
  provider?: ProviderLogoSource | null;
  modelId: string | null;
  onModelSelect: (providerId: string, modelId: string) => void;
  combos?: Combo[];
  comboId?: string | null;
  onComboSelect?: (comboId: string | null) => void;
  taskMode?: TaskMode;
  onTaskModeChange?: (mode: TaskMode) => void;
  modes?: Mode[];
  modeId?: string | null;
  onModeSelect?: (modeId: string | null) => void;
  onPinMode?: (mode: Mode) => void;
  onOpenSettings: () => void;
  uploadSession: string;
  placeholder?: string;
  autoFocus?: boolean;
  /** Show the `/` palette. Off for team chats, which do not accept attached context. */
  contextPalette?: boolean;
  /** Reload the parent's settings after the model picker saves an LLM setting. */
  onSettingsChanged?: () => void;
  /** Attached context items, when the caller owns the state (the automation prompt box). */
  contextItems?: PromptContextItem[];
  onContextChange?: (items: PromptContextItem[]) => void;
}

export function PromptBox({
  value,
  onChange,
  onSubmit,
  busy,
  onAbort,
  workspace,
  onWorkspaceChange,
  providerId,
  providerName,
  provider,
  modelId,
  onModelSelect,
  combos = [],
  comboId = null,
  onComboSelect,
  taskMode = "default",
  onTaskModeChange,
  modes = [],
  modeId = null,
  onModeSelect,
  onPinMode,
  onOpenSettings,
  uploadSession,
  placeholder,
  autoFocus,
  contextPalette = true,
  contextItems,
  onContextChange,
  onSettingsChanged,
}: Props) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const mobileInput = useRef(isMobileInput()).current;
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const palette = usePromptContextPalette({
    value,
    onChange,
    textareaRef: textarea,
    enabled: contextPalette,
    items: contextItems,
    onItemsChange: onContextChange,
  });
  const attachedContext = contextPalette ? palette.items : [];
  const workspaceName = (() => {
    const path = workspace.trim();
    if (!path) return "Select workspace";
    const trimmed = path.replace(/[\\/]+$/, "");
    if (!trimmed) return path;
    const parts = trimmed.split(/[\\/]/);
    return parts[parts.length - 1] || trimmed;
  })();

  useEffect(() => {
    if (autoFocus) textarea.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [value]);

  useEffect(() => {
    if (!addMenuOpen) return;
    const close = () => setAddMenuOpen(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAddMenuOpen(false);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [addMenuOpen]);

  const upload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    setError(null);
    try {
      const res = await api.upload(uploadSession, Array.from(files));
      setAttachments((prev) => [...prev, ...res.attachments]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
      if (folderInput.current) folderInput.current.value = "";
    }
  };

  const hasContent = Boolean(value.trim() || attachments.length || attachedContext.length);
  const selectedMode = modes.find((mode) => mode.id === modeId) ?? null;
  // Default mode is the autonomous general-purpose agent, so its chip carries the app mark rather
  // than a generic glyph; Plan and Ask keep the icons that name their contract.
  const taskModeIcon = () =>
    taskMode === "plan" ? <ListChecks size={15} /> : taskMode === "ask" ? <MessageCircle size={15} /> : <Logo size={18} />;

  const submit = () => {
    if (!hasContent) return;
    onSubmit(value.trim(), attachments, palette.selections);
    setAttachments([]);
    if (contextPalette) palette.clear();
  };

  const closePickers = () => {
    setPickerOpen(false);
    setModelPickerOpen(false);
    setAddMenuOpen(false);
  };

  return (
    <div className="prompt-wrap">
      <div className="prompt-workspace-row">
        <button
          type="button"
          className="prompt-workspace"
          title={workspace ? `Workspace: ${workspace}` : "Choose a workspace"}
          aria-label={workspace ? `Change workspace, current ${workspace}` : "Choose a workspace"}
          aria-haspopup="dialog"
          aria-expanded={pickerOpen}
          onClick={(e) => {
            e.stopPropagation();
            setAddMenuOpen(false);
            setModelPickerOpen(false);
            setPickerOpen((open) => !open);
          }}
        >
          <FolderOpen size={20} aria-hidden="true" />
          <span className="prompt-workspace-name">{workspaceName}</span>
          <ChevronDown className="prompt-workspace-chevron" size={18} aria-hidden="true" />
        </button>
      </div>

      <div
        className="prompt"
        onClick={(e) => {
          e.stopPropagation();
          if (!(e.target as HTMLElement).closest(".add-menu-wrap")) setAddMenuOpen(false);
        }}
      >
        {modeId && onModeSelect && (
          <div className="prompt-mode-tag" title={selectedMode?.description || "Active mode"}>
            <Sparkles size={12} />
            <span>{selectedMode?.name ?? "Deleted mode"}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onModeSelect(null);
              }}
              title="Clear mode"
              aria-label="Clear mode"
            >
              <X size={11} />
            </button>
          </div>
        )}

        {contextPalette && <PromptContextChips items={attachedContext} onRemove={palette.remove} />}

        {attachments.length > 0 && (
          <div className="attachments">
            {attachments.map((a) => (
              <span key={a.id} className="attachment" title={a.path}>
                <Paperclip size={14} />
                <span>{a.name}</span>
                <span style={{ color: "#5c5c5c" }}>{formatBytes(a.size)}</span>
                <button onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))} title="Remove">
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        <textarea
          ref={textarea}
          value={value}
          placeholder={placeholder ?? "Give the agent a task…  Type / to attach context"}
          onChange={(e) => {
            onChange(e.target.value);
            palette.detect(e.target.value, e.target.selectionStart);
          }}
          onKeyDown={(e) => {
            if (palette.onKeyDown(e)) return;
            if (e.key === "Enter" && !e.shiftKey && !mobileInput) {
              e.preventDefault();
              submit();
            }
          }}
          onKeyUp={(e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
              palette.detect(value, e.currentTarget.selectionStart);
            }
          }}
        />

        {palette.menu}

        <div className="prompt-bar">
          <input ref={fileInput} type="file" hidden onChange={(e) => void upload(e.target.files)} />
          <input
            ref={folderInput}
            type="file"
            hidden
            multiple
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            onChange={(e) => void upload(e.target.files)}
          />

          <div className="add-menu-wrap">
            <button
              className="icon-btn"
              title="Add files"
              aria-label="Add files"
              aria-haspopup="menu"
              aria-expanded={addMenuOpen}
              onClick={(e) => {
                e.stopPropagation();
                setAddMenuOpen((open) => !open);
              }}
              disabled={uploading}
            >
              <Paperclip size={19} />
            </button>
            {addMenuOpen && (
              <div className="add-menu" role="menu">
                <button
                  role="menuitem"
                  onClick={() => {
                    setAddMenuOpen(false);
                    fileInput.current?.click();
                  }}
                >
                  <Paperclip size={17} />
                  <span>Upload file</span>
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    setAddMenuOpen(false);
                    folderInput.current?.click();
                  }}
                >
                  <Folder size={17} />
                  <span>Upload folder</span>
                </button>
              </div>
            )}
          </div>

          {onTaskModeChange && (
            <label className="chip task-mode-chip" title="How the agent should work on this request">
              {taskModeIcon()}
              <select
                value={taskMode}
                onChange={(event) => onTaskModeChange(event.target.value as TaskMode)}
                aria-label="Task mode"
              >
                <option value="default">Default</option>
                <option value="plan">Plan first</option>
                <option value="ask">Ask</option>
              </select>
            </label>
          )}

          {(combos.length > 0 || comboId) && onComboSelect && (
            <label className="chip combo-chip" title="Provider combo for this chat">
              <Layers size={16} />
              <select
                value={comboId ?? ""}
                onChange={(event) => onComboSelect(event.target.value || null)}
                aria-label="Provider combo"
              >
                <option value="">Global fallbacks</option>
                {comboId && !combos.some((combo) => combo.id === comboId) && (
                  <option value={comboId}>Deleted combo</option>
                )}
                {combos.map((combo) => (
                  <option key={combo.id} value={combo.id}>
                    {combo.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          <button
            className="chip"
            onClick={(e) => {
              e.stopPropagation();
              setAddMenuOpen(false);
              setPickerOpen(false);
              setModelPickerOpen((open) => !open);
            }}
            title={provider ? `${provider.name} · ${modelId ?? "Select model"}` : "Change model"}
          >
            {provider && <ProviderLogo provider={provider} size={18} />}
            <span className="chip-label">{modelId ?? "Select model"}</span>
          </button>

          <div className="prompt-actions">
            {busy && hasContent && (
              <button
                type="button"
                className="queue-btn"
                onClick={submit}
                disabled={uploading}
                title="Add to queue"
                aria-label="Add to queue"
              >
                <ListPlus size={15} />
                <span>Add to queue</span>
              </button>
            )}
            {busy ? (
              <button
                type="button"
                className="send-btn stop"
                onClick={() => onAbort?.()}
                title="Stop agent"
                aria-label="Stop agent"
              >
                <StopPebble />
                <Square className="stop-glyph" size={19} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                className="send-btn"
                onClick={submit}
                disabled={!hasContent}
                title="Send message"
                aria-label="Send message"
              >
                <ArrowUp size={19} />
              </button>
            )}
          </div>
        </div>
      </div>

      {modes.length > 0 && onModeSelect && (
        <div className="prompt-modes" role="group" aria-label="Modes">
          {modes.map((mode) => (
            <div
              key={mode.id}
              className={`mode-block${mode.id === modeId ? " active" : ""}${mode.pinned ? " pinned" : ""}`}
            >
              <button
                type="button"
                className="mode-block-main"
                onClick={() => onModeSelect(mode.id === modeId ? null : mode.id)}
                title={mode.description || `Use ${mode.name}`}
                aria-pressed={mode.id === modeId}
              >
                {mode.name}
              </button>
              {onPinMode && (
                <button
                  type="button"
                  className="mode-pin"
                  onClick={(event) => {
                    event.stopPropagation();
                    onPinMode(mode);
                  }}
                  title={mode.pinned ? "Unpin mode" : "Pin mode first"}
                  aria-label={mode.pinned ? `Unpin ${mode.name}` : `Pin ${mode.name} first`}
                  aria-pressed={mode.pinned}
                >
                  <Pin size={9} fill={mode.pinned ? "currentColor" : "none"} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {(pickerOpen || modelPickerOpen) && (
        <div className="picker-overlay" onClick={closePickers}>
          <div className={`picker-shell${modelPickerOpen ? " wide" : ""}`} onClick={(e) => e.stopPropagation()}>
            {pickerOpen && (
              <WorkspacePicker
                current={workspace}
                onPick={(path) => {
                  onWorkspaceChange(path);
                  setPickerOpen(false);
                }}
                onClose={() => setPickerOpen(false)}
              />
            )}
            {modelPickerOpen && (
              <ModelPicker
                providerId={providerId}
                providerName={providerName}
                currentModelId={modelId}
                onPick={(nextProviderId, nextModelId) => {
                  onModelSelect(nextProviderId, nextModelId);
                  setModelPickerOpen(false);
                }}
                onClose={() => setModelPickerOpen(false)}
                onManage={() => {
                  setModelPickerOpen(false);
                  onOpenSettings();
                }}
                onSettingsChanged={onSettingsChanged}
              />
            )}
          </div>
        </div>
      )}

      {(error || uploading) && (
        <div className="hint" style={{ paddingTop: 6 }}>{uploading ? "Uploading…" : error}</div>
      )}
    </div>
  );
}
