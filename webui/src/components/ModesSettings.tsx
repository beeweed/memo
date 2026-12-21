import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bot, Pencil, Pin, Plus, Sparkles, Trash2, X } from "lucide-react";
import { api } from "../lib/api.ts";
import type { CustomAgent, Mode } from "../lib/types.ts";

interface Draft {
  id: string | null;
  name: string;
  description: string;
  instructions: string;
  agent: string;
}

const EMPTY_DRAFT: Draft = { id: null, name: "", description: "", instructions: "", agent: "" };

export function ModesSettings() {
  const navigate = useNavigate();
  const [modes, setModes] = useState<Mode[]>([]);
  const [agents, setAgents] = useState<CustomAgent[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    api
      .modes()
      .then((res) => setModes(res.modes))
      .catch((err) => setError((err as Error).message));
    api
      .customAgents()
      .then((res) => setAgents(res.customAgents))
      .catch(() => {});
  };

  useEffect(load, []);

  const openNew = () => {
    setError(null);
    setDraft({ ...EMPTY_DRAFT, agent: agents[0]?.name ?? "" });
  };

  const openEdit = (mode: Mode) => {
    setError(null);
    setDraft({
      id: mode.id,
      name: mode.name,
      description: mode.description,
      instructions: mode.instructions,
      agent: mode.agent,
    });
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      const body = {
        name: draft.name,
        description: draft.description,
        instructions: draft.instructions,
        agent: draft.agent,
      };
      const res = draft.id ? await api.updateMode(draft.id, body) : await api.createMode(body);
      setModes(res.modes);
      setDraft(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const togglePin = async (mode: Mode) => {
    setError(null);
    try {
      const res = await api.updateMode(mode.id, { pinned: !mode.pinned });
      setModes(res.modes);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const remove = async (mode: Mode) => {
    if (!window.confirm(`Delete the mode “${mode.name}”? Chats using it will fall back to their current agent.`)) {
      return;
    }
    setError(null);
    try {
      const res = await api.deleteMode(mode.id);
      setModes(res.modes);
      if (draft?.id === mode.id) setDraft(null);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const noAgents = agents.length === 0;

  return (
    <>
      <div className="settings-page-head">
        <div>
          <h2>Modes</h2>
          <p>
            A mode is a reusable instruction set plus the custom agent that should run with it. Select a mode
            under the prompt box to activate both.
          </p>
        </div>
        <button className="btn primary" onClick={openNew} disabled={noAgents}>
          <Plus size={15} /> New mode
        </button>
      </div>

      {error && <div className="error-box">{error}</div>}

      {noAgents && (
        <section className="settings-card">
          <div className="settings-card-body mode-empty">
            <Bot size={20} />
            <div>
              <strong>Create a custom agent first</strong>
              <p className="hint">Every mode activates a custom agent, so there must be at least one to choose.</p>
            </div>
            <button className="btn" onClick={() => navigate("/custom-agents")}>
              Open Custom agents
            </button>
          </div>
        </section>
      )}

      {draft && (
        <section className="settings-card">
          <div className="settings-card-head">
            <div>
              <h3>{draft.id ? "Edit mode" : "New mode"}</h3>
              <p>The instructions are sent once when the mode becomes active, then the conversation continues.</p>
            </div>
            <button className="icon-btn" onClick={() => setDraft(null)} aria-label="Close mode editor">
              <X size={16} />
            </button>
          </div>
          <div className="settings-card-body mode-form">
            <label className="field">
              <span>Name</span>
              <input
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                placeholder="Code reviewer"
                maxLength={60}
                autoFocus
              />
            </label>
            <label className="field">
              <span>Description (optional)</span>
              <input
                value={draft.description}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                placeholder="Reviews changes for correctness and security"
                maxLength={300}
              />
            </label>
            <label className="field">
              <span>Agent</span>
              <select
                value={draft.agent}
                onChange={(event) => setDraft({ ...draft, agent: event.target.value })}
              >
                <option value="">Choose a custom agent</option>
                {agents.map((agent) => (
                  <option key={agent.name} value={agent.name}>
                    {agent.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Agent instructions</span>
              <textarea
                className="mode-instructions"
                value={draft.instructions}
                onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
                placeholder="When this mode is active, start by reading the diff, then..."
                rows={8}
              />
            </label>
            <div className="settings-form-actions">
              <button className="btn" onClick={() => setDraft(null)}>
                Cancel
              </button>
              <button
                className="btn primary"
                onClick={() => void save()}
                disabled={saving || !draft.name.trim() || !draft.instructions.trim() || !draft.agent}
              >
                {saving ? "Saving…" : draft.id ? "Save changes" : "Create mode"}
              </button>
            </div>
          </div>
        </section>
      )}

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>Your modes</h3>
            <p>{modes.length === 0 ? "No modes yet." : `${modes.length} mode${modes.length === 1 ? "" : "s"}`}</p>
          </div>
          <Sparkles size={18} />
        </div>
        <div className="settings-card-body">
          {modes.length === 0 ? (
            <p className="hint">
              Create a mode to keep a set of instructions and a custom agent one click away in the prompt box.
            </p>
          ) : (
            <ul className="mode-settings-list">
              {modes.map((mode) => (
                <li key={mode.id} className="mode-settings-row">
                  <button
                    className={`mode-pin-btn${mode.pinned ? " active" : ""}`}
                    onClick={() => void togglePin(mode)}
                    title={mode.pinned ? "Unpin mode" : "Pin mode first"}
                    aria-label={mode.pinned ? `Unpin ${mode.name}` : `Pin ${mode.name} first`}
                    aria-pressed={mode.pinned}
                  >
                    <Pin size={14} fill={mode.pinned ? "currentColor" : "none"} />
                  </button>
                  <div className="mode-settings-main">
                    <div className="mode-settings-name">
                      {mode.name}
                      {mode.pinned && <span className="badge">pinned</span>}
                      {!mode.agentAvailable && <span className="badge warn">agent missing</span>}
                    </div>
                    {mode.description && <p>{mode.description}</p>}
                    <span className="mode-settings-agent">
                      <Bot size={12} /> {mode.agent}
                    </span>
                  </div>
                  <div className="mode-settings-actions">
                    <button className="icon-btn" onClick={() => openEdit(mode)} title="Edit mode" aria-label="Edit mode">
                      <Pencil size={15} />
                    </button>
                    <button className="icon-btn danger" onClick={() => void remove(mode)} title="Delete mode" aria-label="Delete mode">
                      <Trash2 size={15} />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </>
  );
}
