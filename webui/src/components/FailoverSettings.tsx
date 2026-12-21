import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Check, Layers, Pencil, Plus, RefreshCw, Star, Trash2 } from "lucide-react";
import { api } from "../lib/api.ts";
import type {
  Combo,
  FailoverConfig,
  FailoverEntry,
  ModelInfo,
  ProviderSummary,
} from "../lib/types.ts";

interface Props {
  providers: ProviderSummary[];
}

function isConnected(provider: ProviderSummary): boolean {
  if (!provider.enabled) return false;
  return provider.hasKey || provider.local === true || !provider.requiresKey;
}

function completeModel(model: ModelInfo): boolean {
  return model.contextWindow != null && model.maxOutput != null && model.vision != null;
}

function firstModel(models: ModelInfo[] | undefined): string {
  return models?.find(completeModel)?.id ?? "";
}

export function FailoverSettings({ providers }: Props) {
  const connected = useMemo(() => providers.filter(isConnected), [providers]);
  const [config, setConfig] = useState<FailoverConfig | null>(null);
  const [models, setModels] = useState<Record<string, ModelInfo[]>>({});
  const [fallbacks, setFallbacks] = useState<FailoverEntry[]>([]);
  const [draft, setDraft] = useState<{ id: string | null; name: string; logo: string; entries: FailoverEntry[] }>({
    id: null,
    name: "",
    logo: "layers",
    entries: [],
  });
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    const next = await api.failover();
    setConfig(next);
    setFallbacks(next.fallbacks);
    const ids = [
      ...new Set([...next.fallbacks, ...next.combos.flatMap((combo) => combo.entries)].map((entry) => entry.providerId)),
    ];
    const fetched = await Promise.all(
      ids.map(async (id) => {
        try {
          const res = await api.models(id);
          return [id, res.models] as const;
        } catch {
          return [id, [] as ModelInfo[]] as const;
        }
      }),
    );
    setModels(Object.fromEntries(fetched));
  };

  useEffect(() => {
    void load().catch((err) => setError((err as Error).message));
  }, []);

  const ensureModels = async (providerId: string): Promise<ModelInfo[]> => {
    if (!providerId) return [];
    const cached = models[providerId];
    if (cached) return cached;
    try {
      const res = await api.models(providerId);
      setModels((previous) => ({ ...previous, [providerId]: res.models }));
      return res.models;
    } catch {
      setModels((previous) => ({ ...previous, [providerId]: [] }));
      return [];
    }
  };

  const addEntry = async (entries: FailoverEntry[], onChange: (next: FailoverEntry[]) => void) => {
    let providerId = "";
    let list: ModelInfo[] = [];
    for (const provider of connected) {
      const loaded = await ensureModels(provider.id);
      if (!providerId) {
        providerId = provider.id;
        list = loaded;
      }
      if (loaded.some(completeModel)) {
        providerId = provider.id;
        list = loaded;
        break;
      }
    }
    onChange([...entries, { providerId, modelId: firstModel(list) }]);
  };

  const changeEntry = (entries: FailoverEntry[], index: number, patch: Partial<FailoverEntry>): FailoverEntry[] =>
    entries.map((entry, position) => (position === index ? { ...entry, ...patch } : entry));

  const moveEntry = (entries: FailoverEntry[], index: number, delta: number): FailoverEntry[] => {
    const target = index + delta;
    if (target < 0 || target >= entries.length) return entries;
    const copy = [...entries];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    return copy;
  };

  const saveFallbacks = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.saveFallbacks(fallbacks);
      setFallbacks(res.fallbacks);
      setConfig((previous) => (previous ? { ...previous, fallbacks: res.fallbacks } : previous));
      setNotice("Fallback chain saved.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveCombo = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const body = { name: draft.name.trim(), logo: draft.logo.trim() || "layers", entries: draft.entries };
      if (!body.name) throw new Error("Give the combo a name.");
      const res = draft.id ? await api.updateCombo(draft.id, body) : await api.createCombo(body);
      setConfig((previous) => (previous ? { ...previous, combos: res.combos } : previous));
      setEditing(false);
      setNotice(draft.id ? "Combo updated." : "Combo created.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removeCombo = async (combo: Combo) => {
    if (!window.confirm(`Delete the combo “${combo.name}”? Chats that used it keep their transcript and switch to the global fallback chain.`)) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.deleteCombo(combo.id);
      setConfig((previous) =>
        previous ? { ...previous, combos: res.combos, defaultCombo: res.defaultCombo } : previous,
      );
      if (draft.id === combo.id) setEditing(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const setDefault = async (comboId: string | null) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.setDefaultCombo(comboId);
      setConfig((previous) => (previous ? { ...previous, defaultCombo: res.defaultCombo } : previous));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const resetResilience = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.resetFailover();
      setConfig((previous) => (previous ? { ...previous, resilience: res.resilience } : previous));
      setNotice("Provider health reset. Every provider is eligible again.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const renderEntries = (
    entries: FailoverEntry[],
    onChange: (next: FailoverEntry[]) => void,
  ) => (
    <div className="failover-entries">
      {entries.map((entry, index) => {
        const providerModels = models[entry.providerId] ?? [];
        return (
          <div className="failover-entry" key={`${entry.providerId}:${entry.modelId}:${index}`}>
            <span className="failover-entry-index">{index + 1}</span>
            <select
              value={entry.providerId}
              aria-label={`Provider ${index + 1}`}
              onChange={(event) => {
                const providerId = event.target.value;
                const modelId = firstModel(models[providerId]);
                onChange(changeEntry(entries, index, { providerId, modelId }));
                if (!models[providerId]) {
                  void ensureModels(providerId).then((list) => {
                    const fallback = firstModel(list);
                    if (fallback) onChange(changeEntry(entries, index, { providerId, modelId: fallback }));
                  });
                }
              }}
            >
              {entry.providerId && !providers.some((provider) => provider.id === entry.providerId) && (
                <option value={entry.providerId}>{entry.providerId} (unavailable)</option>
              )}
              {providers.map((provider) => (
                <option key={provider.id} value={provider.id} disabled={!isConnected(provider)}>
                  {provider.name}
                  {isConnected(provider) ? "" : " (not connected)"}
                </option>
              ))}
            </select>
            <select
              value={entry.modelId}
              aria-label={`Model ${index + 1}`}
              onChange={(event) => onChange(changeEntry(entries, index, { modelId: event.target.value }))}
            >
              {entry.modelId && !providerModels.some((model) => model.id === entry.modelId) && (
                <option value={entry.modelId}>{entry.modelId} (unavailable)</option>
              )}
              {providerModels.length === 0 && <option value="">No model with complete metadata</option>}
              {providerModels.filter(completeModel).map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name ?? model.id}
                </option>
              ))}
            </select>
            <div className="failover-entry-actions">
              <button
                className="icon-btn"
                title="Move up"
                onClick={() => onChange(moveEntry(entries, index, -1))}
                disabled={index === 0}
              >
                <ArrowUp size={14} />
              </button>
              <button
                className="icon-btn"
                title="Move down"
                onClick={() => onChange(moveEntry(entries, index, 1))}
                disabled={index === entries.length - 1}
              >
                <ArrowDown size={14} />
              </button>
              <button
                className="icon-btn"
                title="Remove"
                onClick={() => onChange(entries.filter((_, position) => position !== index))}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        );
      })}
      <button
        className="btn"
        onClick={() => void addEntry(entries, onChange)}
        disabled={connected.length === 0}
      >
        <Plus size={14} /> Add candidate
      </button>
    </div>
  );

  return (
    <>
      <div className="settings-page-head">
        <div>
          <h2>Failover</h2>
          <p>Keep a run alive by moving to another provider or model when the active one fails.</p>
        </div>
        <button className="btn" onClick={() => void load()} disabled={busy}>
          <RefreshCw size={14} /> Reload
        </button>
      </div>

      {error && <div className="error-box">{error}</div>}
      {notice && (
        <div className="hint settings-reset-notice">
          <Check size={13} /> {notice}
        </div>
      )}

      <div className="settings-summary">
        <div className="settings-summary-item">
          <span>Connected providers</span>
          <strong>{connected.length}</strong>
        </div>
        <div className="settings-summary-item">
          <span>Combos</span>
          <strong>{config?.combos.length ?? 0}</strong>
        </div>
        <div className="settings-summary-item">
          <span>Cooling down</span>
          <strong>{config?.resilience.length ?? 0}</strong>
        </div>
      </div>

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>Global fallback chain</h3>
            <p>
              Used by every chat that does not select a combo, and by the memory agent, context compaction, sub-agents
              and team members. The active model is tried first.
            </p>
          </div>
          <button className="btn primary" onClick={() => void saveFallbacks()} disabled={busy}>
            Save chain
          </button>
        </div>
        <div className="settings-card-body">
          {renderEntries(fallbacks, setFallbacks)}
          <div className="hint">
            A provider must be connected (key saved, local, or no key required) and the model must have its context
            limit, output limit and vision support filled in.
          </div>
        </div>
      </section>

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>Combos</h3>
            <p>A combo is a named provider/model chain. Picking it on Home or in a chat drives failover for that run.</p>
          </div>
          <button
            className="btn"
            onClick={() => {
              setEditing(true);
              setError(null);
              setDraft({ id: null, name: "", logo: "layers", entries: [] });
              void addEntry([], (entries) => setDraft((previous) => ({ ...previous, entries })));
            }}
            disabled={busy || connected.length === 0}
          >
            <Plus size={14} /> New combo
          </button>
        </div>
        <div className="settings-card-body">
          <div className="field" style={{ maxWidth: 320 }}>
            <label>Default combo</label>
            <select
              value={config?.defaultCombo ?? ""}
              onChange={(event) => void setDefault(event.target.value || null)}
              disabled={busy}
            >
              <option value="">Global fallbacks only</option>
              {config?.combos.map((combo) => (
                <option key={combo.id} value={combo.id}>
                  {combo.name}
                </option>
              ))}
            </select>
            <div className="hint">New chats use this combo unless another one is picked.</div>
          </div>

          {config?.combos.length === 0 && <div className="hint">No combos yet.</div>}

          <div className="failover-combo-list">
            {config?.combos.map((combo) => (
              <div className="failover-combo" key={combo.id}>
                <div className="failover-combo-head">
                  <span className="failover-combo-name">
                    <Layers size={15} /> {combo.name}
                    {config.defaultCombo === combo.id && (
                      <span className="badge ok">
                        <Star size={11} /> default
                      </span>
                    )}
                  </span>
                  <div className="failover-entry-actions">
                    <button
                      className="icon-btn"
                      title="Edit combo"
                      onClick={() => {
                        setEditing(true);
                        setError(null);
                        setDraft({ id: combo.id, name: combo.name, logo: combo.logo, entries: combo.entries });
                      }}
                    >
                      <Pencil size={14} />
                    </button>
                    <button className="icon-btn" title="Delete combo" onClick={() => void removeCombo(combo)}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
                <div className="failover-combo-chain">
                  {combo.entries.map((entry) => {
                    const provider = providers.find((item) => item.id === entry.providerId);
                    const model = models[entry.providerId]?.find((item) => item.id === entry.modelId);
                    return (
                      <span key={`${entry.providerId}:${entry.modelId}`}>
                        {provider?.name ?? entry.providerId} · {model?.name ?? entry.modelId}
                      </span>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {editing && (
        <section className="settings-card">
          <div className="settings-card-head">
            <div>
              <h3>{draft.id ? "Edit combo" : "New combo"}</h3>
              <p>The first entry is tried first; each later entry is a failover candidate.</p>
            </div>
            <button className="btn" onClick={() => setEditing(false)} disabled={busy}>
              Cancel
            </button>
          </div>
          <div className="settings-card-body">
            <div className="field" style={{ maxWidth: 420 }}>
              <label>Combo name</label>
              <input
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                placeholder="Fast + reliable"
              />
            </div>
            {renderEntries(draft.entries, (entries) => setDraft((previous) => ({ ...previous, entries })))}
            <div className="settings-form-actions">
              <button className="btn primary" onClick={() => void saveCombo()} disabled={busy}>
                {busy ? "Saving…" : draft.id ? "Save combo" : "Create combo"}
              </button>
            </div>
          </div>
        </section>
      )}

      <section className="settings-card">
        <div className="settings-card-head">
          <div>
            <h3>Provider health</h3>
            <p>
              A provider that failed is skipped for a short cooldown instead of being tried again immediately. It
              returns automatically after the cooldown or a successful request.
            </p>
          </div>
          <button className="btn" onClick={() => void resetResilience()} disabled={busy || !config?.resilience.length}>
            <RefreshCw size={14} /> Reset health
          </button>
        </div>
        <div className="settings-card-body">
          {!config?.resilience.length && <div className="hint">No provider is cooling down.</div>}
          {config?.resilience.map((entry) => (
            <div className="failover-resilience" key={`${entry.providerId}:${entry.modelId}`}>
              <span>
                {entry.providerName} · {entry.modelName}
              </span>
              <span className="hint">
                {entry.errorClass} · {entry.count} failure(s) · {new Date(entry.at).toLocaleTimeString()}
              </span>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
