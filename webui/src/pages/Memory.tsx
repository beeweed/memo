import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  Brain,
  Check,
  Copy,
  FileText,
  Pencil,
  Plus,
  Search,
  Settings2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api } from "../lib/api.ts";
import { plural } from "../lib/plural.ts";
import { copyText } from "../lib/clipboard.ts";
import type { MemoryFile, MemoryResponse } from "../lib/types.ts";

interface EditorState {
  mode: "create" | "edit";
  memory?: MemoryFile;
  filename: string;
  description: string;
  content: string;
  sendWithFirstRequest: boolean;
  loading?: boolean;
}

function formatDate(ts: number): string {
  if (!ts) return "—";
  return new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function MemoryPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<MemoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorBusy, setEditorBusy] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MemoryFile | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const contentInput = useRef<HTMLInputElement>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.memory());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (!editor && !deleteTarget) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (editor && !editorBusy) {
        setEditor(null);
        setEditorError(null);
      } else if (deleteTarget && !deleteBusy) {
        setDeleteTarget(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editor, deleteTarget, editorBusy, deleteBusy]);

  const files = data?.files ?? [];
  const filtered = useMemo(() => {
    const value = query.trim().toLowerCase();
    if (!value) return files;
    return files.filter(
      (file) =>
        file.filename.toLowerCase().includes(value) ||
        file.description.toLowerCase().includes(value) ||
        file.file.toLowerCase().includes(value),
    );
  }, [files, query]);

  const sentCount = files.filter((file) => file.sendWithFirstRequest).length;

  const openCreate = () => {
    setEditorError(null);
    setEditor({
      mode: "create",
      filename: "",
      description: "",
      content: "",
      sendWithFirstRequest: true,
    });
  };

  const openEdit = async (memory: MemoryFile) => {
    setEditorError(null);
    setEditor({
      mode: "edit",
      memory,
      filename: memory.filename,
      description: memory.description,
      content: "",
      sendWithFirstRequest: memory.sendWithFirstRequest,
      loading: true,
    });
    try {
      const detail = await api.memoryFile(memory.id);
      setEditor({
        mode: "edit",
        memory: detail.memory,
        filename: detail.memory.filename,
        description: detail.memory.description,
        content: detail.content,
        sendWithFirstRequest: detail.memory.sendWithFirstRequest,
      });
    } catch (err) {
      setEditorError((err as Error).message);
      setEditor((current) => (current ? { ...current, loading: false } : current));
    }
  };

  const closeEditor = () => {
    if (editorBusy) return;
    setEditor(null);
    setEditorError(null);
  };

  const pickContent = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      setEditor((current) =>
        current
          ? {
              ...current,
              content: text,
              filename: current.mode === "create" && !current.filename.trim() ? file.name : current.filename,
            }
          : current,
      );
    } catch (err) {
      setEditorError((err as Error).message);
    } finally {
      if (contentInput.current) contentInput.current.value = "";
    }
  };

  const saveEditor = async () => {
    if (!editor) return;
    const filename = editor.filename.trim();
    const description = editor.description.trim();
    if (!filename) return setEditorError("File name is required.");
    if (!description) return setEditorError("Description is required.");
    if (description.length > 300) return setEditorError("Description must be 300 characters or fewer.");
    setEditorBusy(true);
    setEditorError(null);
    try {
      if (editor.mode === "create") {
        const res = await api.createMemory({
          filename,
          description,
          content: editor.content,
          sendWithFirstRequest: editor.sendWithFirstRequest,
        });
        setData(res);
        setNotice(`Created “${res.memory.filename}”.`);
      } else if (editor.memory) {
        const res = await api.updateMemory(editor.memory.id, {
          filename: filename !== editor.memory.filename ? filename : undefined,
          description,
          content: editor.content,
          sendWithFirstRequest: editor.sendWithFirstRequest,
        });
        setData(res);
        setNotice(`Saved “${res.memory.filename}”.`);
      }
      setEditor(null);
    } catch (err) {
      setEditorError((err as Error).message);
    } finally {
      setEditorBusy(false);
    }
  };

  const toggleSend = async (memory: MemoryFile) => {
    setBusyId(memory.id);
    setError(null);
    setData((prev) =>
      prev
        ? {
            ...prev,
            files: prev.files.map((file) =>
              file.id === memory.id ? { ...file, sendWithFirstRequest: !file.sendWithFirstRequest } : file,
            ),
          }
        : prev,
    );
    try {
      const res = await api.updateMemory(memory.id, { sendWithFirstRequest: !memory.sendWithFirstRequest });
      setData(res);
    } catch (err) {
      setError((err as Error).message);
      await load();
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      const res = await api.deleteMemory(deleteTarget.id);
      setData(res);
      setNotice(`Deleted “${deleteTarget.filename}”.`);
      setDeleteTarget(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  };

  const copy = async (value: string, key: string) => {
    if (!(await copyText(value))) return;
    setCopied(key);
    window.setTimeout(() => setCopied(null), 1600);
  };

  return (
    <div className="page">
      <header className="page-topbar">
        <button className="page-back" onClick={() => navigate(-1)} title="Back">
          <ArrowLeft size={17} />
          <span>Back</span>
        </button>
        <div className="page-heading">
          <h1>Memory</h1>
          <p>Long-term state the agent reads and rewrites to evolve between sessions.</p>
        </div>
        <div className="page-topbar-actions">
          <button className="btn" onClick={() => navigate("/settings")}>
            <Settings2 size={15} /> Settings
          </button>
          <button className="btn primary" onClick={openCreate}>
            <Plus size={15} /> New file
          </button>
        </div>
      </header>

      <main className="page-body">
        <div className="page-inner">
          {error && <div className="error-box">{error}</div>}
          {notice && (
            <div className="skill-notice">
              <Check size={15} />
              <span>{notice}</span>
              <button type="button" className="skill-notice-close" onClick={() => setNotice(null)} title="Dismiss">
                <X size={13} />
              </button>
            </div>
          )}

          {data && !data.settings.enabled && (
            <div className="memory-banner">
              <Brain size={17} />
              <div>
                <strong>Memory is turned off</strong>
                <span>
                  Nothing is sent to the model and <code>memory_search</code> is hidden. Turn it back on in Settings →
                  Memory.
                </span>
              </div>
              <button className="btn" onClick={() => navigate("/settings")}>
                Open settings
              </button>
            </div>
          )}

          <section className="panel">
            <div className="panel-toolbar">
              <div className="search">
                <Search size={16} />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search memory files…"
                />
                {query && (
                  <button className="icon-btn" onClick={() => setQuery("")} title="Clear search">
                    <X size={14} />
                  </button>
                )}
              </div>
              <span className="panel-count">
                {filtered.length === files.length
                  ? `${plural(files.length, "file")} · ${sentCount} sent`
                  : `${filtered.length} of ${files.length}`}
              </span>
            </div>

            {loading ? (
              <div className="page-loading">
                <span className="spinner" />
                <span>Loading memory…</span>
              </div>
            ) : filtered.length === 0 ? (
              <div className="empty-state">
                <Brain size={22} />
                <strong>{files.length ? "No memory files match your search" : "No memory files yet"}</strong>
                <p>
                  {files.length
                    ? "Try a different name, description or path."
                    : "Mythopus creates MEMORY.md, USER.md, SOUL.md and TEMP-MEMORY.md automatically. Create another file here if the agent needs its own store."}
                </p>
                {!files.length && (
                  <div className="page-actions">
                    <button className="btn primary" onClick={openCreate}>
                      <Plus size={15} /> Create memory file
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="panel-body">
                {filtered.map((memory) => (
                  <div className="list-row" key={memory.id}>
                    <span className="list-row-icon">
                      <FileText size={15} />
                    </span>
                    <div className="list-row-main">
                      <div className="list-row-title">
                        <span className="list-row-name mono">{memory.filename}</span>
                        {memory.builtin ? <span className="tag">built-in</span> : <span className="tag">custom</span>}
                        {memory.sendWithFirstRequest ? (
                          <span className="tag ok">first request</span>
                        ) : (
                          <span className="tag warn">not sent</span>
                        )}
                      </div>
                      <p className="list-row-sub">{memory.description || "No description"}</p>
                      <div className="list-row-meta">
                        <span>Updated {formatDate(memory.updatedAt)}</span>
                        <span>·</span>
                        <code title={memory.file}>{memory.file}</code>
                      </div>
                    </div>
                    <div className="list-row-side">
                      <label className="memory-switch" title="Append this file to the first message of a chat">
                        <input
                          type="checkbox"
                          checked={memory.sendWithFirstRequest}
                          disabled={busyId === memory.id}
                          onChange={() => void toggleSend(memory)}
                        />
                        <span>Send first</span>
                      </label>
                      <div className="list-row-actions">
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => void copy(memory.file, memory.id)}
                          title="Copy file path"
                        >
                          {copied === memory.id ? <Check size={15} /> : <Copy size={15} />}
                        </button>
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => void openEdit(memory)}
                          title="Edit memory file"
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn skill-delete"
                          onClick={() => setDeleteTarget(memory)}
                          disabled={memory.builtin}
                          title={memory.builtin ? "Built-in files cannot be deleted" : "Delete memory file"}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="panel-foot">
              <span>Store</span>
              <code title={data?.dir}>{data?.dir ?? "—"}</code>
              <span>·</span>
              <span>memory.json</span>
            </div>
          </section>
        </div>
      </main>

      {editor && (
        <div className="confirm-overlay" onClick={closeEditor}>
          <div
            className="confirm-dialog skill-editor"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={editor.mode === "create" ? "New memory file" : "Edit memory file"}
          >
            <div className="details-head">
              <div>
                <div className="confirm-title">{editor.mode === "create" ? "New memory file" : "Edit memory file"}</div>
                <div className="details-subtitle">
                  The file is written to the memory folder and registered in <code>memory.json</code>.
                </div>
              </div>
              <button className="icon-btn" onClick={closeEditor} disabled={editorBusy} title="Close" aria-label="Close">
                <X size={16} />
              </button>
            </div>

            <div className="skill-editor-body">
              <div className="settings-form-grid">
                <div className="field">
                  <label>File name</label>
                  <input
                    autoFocus={editor.mode === "create"}
                    value={editor.filename}
                    onChange={(event) => setEditor({ ...editor, filename: event.target.value })}
                    placeholder="PROJECT-NOTES.md"
                    disabled={editorBusy || editor.loading || Boolean(editor.memory?.builtin)}
                  />
                </div>
                <div className="field">
                  <label>Description</label>
                  <input
                    value={editor.description}
                    onChange={(event) => setEditor({ ...editor, description: event.target.value })}
                    placeholder="What this file stores and why"
                    maxLength={300}
                    disabled={editorBusy || editor.loading}
                  />
                </div>
              </div>
              <div className="hint">
                Markdown files only. Built-in files keep their name. The description tells the agent why the file
                exists and is shown on this page.
              </div>

              <div className="field">
                <div className="memory-editor-head">
                  <label>Content</label>
                  <button
                    type="button"
                    className="btn tiny"
                    onClick={() => contentInput.current?.click()}
                    disabled={editorBusy || editor.loading}
                  >
                    <Upload size={13} /> Upload file content
                  </button>
                  <input
                    ref={contentInput}
                    type="file"
                    accept=".md,.markdown,.txt,text/markdown,text/plain"
                    hidden
                    onChange={(event) => void pickContent(event.target.files?.[0])}
                  />
                </div>
                <textarea
                  className="skill-textarea"
                  value={editor.content}
                  onChange={(event) => setEditor({ ...editor, content: event.target.value })}
                  placeholder={editor.loading ? "Loading…" : "# Notes\n\nDurable facts the agent should remember."}
                  disabled={editorBusy || editor.loading}
                  spellCheck={false}
                />
              </div>

              <label className="check-row">
                <input
                  type="checkbox"
                  checked={editor.sendWithFirstRequest}
                  onChange={(event) => setEditor({ ...editor, sendWithFirstRequest: event.target.checked })}
                  disabled={editorBusy || editor.loading}
                />
                <span>Send this file with the first request</span>
              </label>

              {editorError && <div className="error-box">{editorError}</div>}
            </div>

            <div className="details-actions">
              <button className="btn" onClick={closeEditor} disabled={editorBusy}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void saveEditor()} disabled={editorBusy || editor.loading}>
                {editorBusy ? "Saving…" : editor.mode === "create" ? "Create file" : "Save changes"}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="confirm-overlay" onClick={() => !deleteBusy && setDeleteTarget(null)}>
          <div className="confirm-dialog" onClick={(event) => event.stopPropagation()}>
            <div className="confirm-title">Delete memory file?</div>
            <div className="confirm-text">
              “{deleteTarget.filename}” and its content will be permanently deleted.
            </div>
            <div className="confirm-actions">
              <button className="btn" onClick={() => setDeleteTarget(null)} disabled={deleteBusy}>
                Cancel
              </button>
              <button className="btn danger" onClick={() => void confirmDelete()} disabled={deleteBusy}>
                {deleteBusy ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
