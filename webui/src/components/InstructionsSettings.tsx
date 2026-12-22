import { useEffect, useMemo, useState } from "react";
import { Pencil, Plus, ScrollText, Search, Trash2, X } from "lucide-react";
import { api } from "../lib/api.ts";
import type { InstructionRecord, InstructionsResponse } from "../lib/types.ts";

interface Form {
  id: string | null;
  name: string;
  description: string;
  instructions: string;
}

const EMPTY: Form = { id: null, name: "", description: "", instructions: "" };

/** Settings → Custom instructions: reusable instruction sets the `/` palette can attach. */
export function InstructionsSettings() {
  const [data, setData] = useState<InstructionsResponse | null>(null);
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    try {
      setData(await api.instructions());
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const list = useMemo(() => {
    const items = data?.instructions ?? [];
    const needle = query.trim().toLowerCase();
    if (!needle) return items;
    return items.filter(
      (item) =>
        item.name.toLowerCase().includes(needle) ||
        item.description.toLowerCase().includes(needle) ||
        item.instructions.toLowerCase().includes(needle),
    );
  }, [data, query]);

  const startEdit = (record: InstructionRecord) => {
    setError(null);
    setNotice(null);
    setForm({
      id: record.id,
      name: record.name,
      description: record.description,
      instructions: record.instructions,
    });
  };

  const save = async () => {
    if (!form) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (form.id) {
        const res = await api.updateInstruction(form.id, {
          name: form.name,
          description: form.description,
          instructions: form.instructions,
        });
        setData((current) => (current ? { ...current, instructions: res.instructions } : current));
        setNotice(`Saved “${res.instruction.name}”.`);
      } else {
        const res = await api.createInstruction({
          name: form.name,
          description: form.description,
          instructions: form.instructions,
        });
        setData((current) => (current ? { ...current, instructions: res.instructions } : current));
        setNotice(`Created “${res.instruction.name}”.`);
      }
      setForm(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (record: InstructionRecord) => {
    if (!window.confirm(`Delete the custom instructions “${record.name}”?`)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.deleteInstruction(record.id);
      setData((current) => (current ? { ...current, instructions: res.instructions } : current));
      if (form?.id === record.id) setForm(null);
      setNotice(`Deleted “${record.name}”.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="settings-page-head">
        <div>
          <h2>Custom instructions</h2>
          <p>
            Reusable instruction sets you can attach to a message with the <code>/</code> palette in the prompt box.
            The agent receives the instructions with that request.
          </p>
        </div>
        <button
          className="btn primary"
          onClick={() => {
            setError(null);
            setNotice(null);
            setForm({ ...EMPTY });
          }}
          disabled={Boolean(form)}
        >
          <Plus size={15} /> New instructions
        </button>
      </div>

      <div className="settings-summary">
        <div className="settings-summary-item">
          <span>Instruction sets</span>
          <strong>{data?.instructions.length ?? 0}</strong>
        </div>
        <div className="settings-summary-item wide">
          <span>Stored in</span>
          <strong title={data?.registryFile ?? undefined}>{data?.dir ?? "…"}</strong>
        </div>
      </div>

      {error && <div className="error-box">{error}</div>}
      {notice && <div className="settings-notice">{notice}</div>}

      {form && (
        <div className="settings-card">
          <div className="settings-card-head">
            <div>
              <h3>{form.id ? "Edit custom instructions" : "New custom instructions"}</h3>
              <p>Name and instructions are required. The description is optional and only shown in the palette.</p>
            </div>
            <button className="icon-btn" onClick={() => setForm(null)} title="Cancel" aria-label="Cancel">
              <X size={15} />
            </button>
          </div>
          <div className="settings-card-body">
            <div className="auto-row">
              <label className="field">
                <span>Name</span>
                <input
                  value={form.name}
                  maxLength={80}
                  placeholder="House style"
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                />
              </label>
              <label className="field">
                <span>Description (optional)</span>
                <input
                  value={form.description}
                  maxLength={200}
                  placeholder="How we write and review code"
                  onChange={(event) => setForm({ ...form, description: event.target.value })}
                />
              </label>
            </div>
            <label className="field">
              <span>Instructions</span>
              <textarea
                className="instruction-textarea"
                value={form.instructions}
                rows={10}
                placeholder="Always write TypeScript in strict mode. Prefer small functions. Never add a dependency without asking."
                onChange={(event) => setForm({ ...form, instructions: event.target.value })}
              />
            </label>
            <div className="settings-card-actions">
              <button className="btn" onClick={() => setForm(null)} disabled={busy}>
                Cancel
              </button>
              <button className="btn primary" onClick={() => void save()} disabled={busy}>
                {busy ? "Saving…" : form.id ? "Save changes" : "Create"}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="search">
        <Search size={16} />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search instructions…" />
        {query && (
          <button className="icon-btn" onClick={() => setQuery("")} title="Clear search">
            <X size={14} />
          </button>
        )}
      </div>

      <div className="instruction-list">
        {list.map((record) => (
          <div key={record.id} className="instruction-row">
            <span className="instruction-row-icon">
              <ScrollText size={16} />
            </span>
            <div className="instruction-row-copy">
              <strong>{record.name}</strong>
              <span>{record.description || record.instructions.slice(0, 120)}</span>
            </div>
            <div className="instruction-row-actions">
              <button className="icon-btn" onClick={() => startEdit(record)} title="Edit" aria-label="Edit">
                <Pencil size={15} />
              </button>
              <button
                className="icon-btn danger"
                onClick={() => void remove(record)}
                title="Delete"
                aria-label="Delete"
                disabled={busy}
              >
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        ))}
        {!list.length && (
          <div className="settings-empty">
            {data?.instructions.length
              ? "No instructions match your search."
              : "No custom instructions yet. Create one to attach it with / in the prompt box."}
          </div>
        )}
      </div>
    </>
  );
}
