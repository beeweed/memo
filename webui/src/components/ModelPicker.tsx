import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  SlidersHorizontal,
  Thermometer,
  Trash2,
  X,
} from "lucide-react";
import { api, formatPrice, formatTokens } from "../lib/api.ts";
import type { ModelInfo, ProviderSummary, Settings } from "../lib/types.ts";
import {
  BUILTIN_REASONING_EFFORTS,
  isValidReasoningEffort,
  normalizeCustomReasoningEfforts,
  reasoningEffortLabel,
} from "../lib/reasoning.ts";
import { parseTokenLimit } from "../lib/limits.ts";
import { ProviderLogo } from "./ProviderLogo.tsx";

interface Props {
  providerId: string | null;
  providerName?: string | null;
  currentModelId: string | null;
  onPick: (providerId: string, modelId: string) => void;
  onClose: () => void;
  /** Opens the full Settings page for everything this popup does not cover. */
  onManage: () => void;
  /** Refresh the parent's settings after a save here. */
  onSettingsChanged?: () => void;
}

interface HeaderPair {
  key: string;
  value: string;
}

type ConfigActionId = "temperature" | "reasoning" | "provider" | "all";

const CONFIG_ACTIONS: {
  id: ConfigActionId;
  label: string;
  hint: string;
  keywords: string[];
}[] = [
  {
    id: "temperature",
    label: "Temperature",
    hint: "Default sampling temperature for every chat",
    keywords: ["temperature", "temp", "sampling", "creativity", "randomness"],
  },
  {
    id: "reasoning",
    label: "Reasoning effort",
    hint: "How hard the model thinks before answering",
    keywords: ["reasoning", "effort", "think", "thinking", "brain"],
  },
  {
    id: "provider",
    label: "Provider configuration",
    hint: "API key, base URL, headers and provider reasoning",
    keywords: ["provider", "config", "configuration", "api key", "key", "base url", "headers", "endpoint"],
  },
  {
    id: "all",
    label: "All LLM settings",
    hint: "Providers, models, preferences, context, retries and failover",
    keywords: ["settings", "preferences", "llm", "retries", "failover", "context", "all"],
  },
];

interface ModelResult {
  provider: ProviderSummary;
  model: ModelInfo;
}

const MAX_MODEL_ROWS = 400;
const MAX_SEARCH_RESULTS = 120;

function headersToPairs(headers: Record<string, string> | null | undefined): HeaderPair[] {
  return headers ? Object.entries(headers).map(([key, value]) => ({ key, value })) : [];
}

function pairsToHeaders(pairs: HeaderPair[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of pairs) if (pair.key.trim()) out[pair.key.trim()] = pair.value;
  return out;
}

export function modelIncomplete(model: ModelInfo): boolean {
  return model.contextWindow == null || model.maxOutput == null || model.vision == null;
}

function providerReady(provider: ProviderSummary): boolean {
  return provider.enabled && (provider.hasKey || provider.local || !provider.requiresKey);
}

/** Configured providers first, then ones with cached models, then the rest. */
function sortProviders(providers: ProviderSummary[], currentId: string | null): ProviderSummary[] {
  return [...providers].sort((a, b) => {
    if (a.id === currentId) return -1;
    if (b.id === currentId) return 1;
    const ready = Number(providerReady(b)) - Number(providerReady(a));
    if (ready) return ready;
    const models = (b.modelCount > 0 ? 1 : 0) - (a.modelCount > 0 ? 1 : 0);
    if (models) return models;
    return a.name.localeCompare(b.name);
  });
}

function providerSubtitle(provider: ProviderSummary): string {
  const url = provider.baseUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  const count = provider.modelCount === 1 ? "1 model" : `${provider.modelCount} models`;
  return `${url || provider.kind} · ${count}`;
}

function reasoningOptions(custom: string[], current: string | null): string[] {
  const out: string[] = [...BUILTIN_REASONING_EFFORTS];
  for (const effort of custom) {
    if (!out.some((value) => value.toLowerCase() === effort.toLowerCase())) out.push(effort);
  }
  const active = current?.trim();
  if (active && !out.some((value) => value.toLowerCase() === active.toLowerCase())) out.push(active);
  return out;
}

function HeaderRows({ pairs, onChange }: { pairs: HeaderPair[]; onChange: (pairs: HeaderPair[]) => void }) {
  const update = (index: number, patch: Partial<HeaderPair>) => {
    onChange(pairs.map((pair, i) => (i === index ? { ...pair, ...patch } : pair)));
  };
  return (
    <div className="stack llm-header-rows">
      {pairs.map((pair, index) => (
        <div className="row" key={index}>
          <div className="field">
            <input value={pair.key} placeholder="Header name" onChange={(e) => update(index, { key: e.target.value })} />
          </div>
          <div className="field">
            <input value={pair.value} placeholder="Header value" onChange={(e) => update(index, { value: e.target.value })} />
          </div>
          <button
            type="button"
            className="icon-btn"
            title="Remove header"
            aria-label="Remove header"
            onClick={() => onChange(pairs.filter((_, i) => i !== index))}
          >
            <X size={15} />
          </button>
        </div>
      ))}
      <button type="button" className="btn" onClick={() => onChange([...pairs, { key: "", value: "" }])}>
        <Plus size={15} /> Add header
      </button>
    </div>
  );
}

function ReasoningPopover({
  efforts,
  customEfforts,
  current,
  busy,
  error,
  newEffort,
  onNewEffort,
  onAdd,
  onRemove,
  onSelect,
  onClose,
}: {
  efforts: string[];
  customEfforts: string[];
  current: string | null;
  busy: boolean;
  error: string | null;
  newEffort: string;
  onNewEffort: (value: string) => void;
  onAdd: () => void;
  onRemove: (value: string) => void;
  onSelect: (value: string) => void;
  onClose: () => void;
}) {
  const customKeys = new Set(customEfforts.map((value) => value.toLowerCase()));
  return (
    <div className="llm-reasoning-pop" role="dialog" aria-label="Reasoning effort">
      <div className="llm-pop-head">
        <span className="llm-pop-title">Reasoning effort</span>
        <button className="icon-btn" onClick={onClose} title="Close" aria-label="Close reasoning effort">
          <X size={14} />
        </button>
      </div>
      <div className="llm-effort-list">
        {efforts.map((effort) => {
          const active = (current ?? "default").toLowerCase() === effort.toLowerCase();
          const removable = customKeys.has(effort.toLowerCase());
          return (
            <div className={`llm-effort${active ? " active" : ""}`} key={effort}>
              <button
                type="button"
                className="llm-effort-main"
                onClick={() => onSelect(effort)}
                disabled={busy}
                aria-pressed={active}
              >
                {active ? <Check size={14} /> : <span className="llm-effort-mark" aria-hidden="true" />}
                <span className="llm-effort-name">{effort === "default" ? "default" : effort}</span>
                {effort === "default" ? <span className="llm-effort-note">inherits provider</span> : null}
                {removable ? <span className="llm-effort-note">custom</span> : null}
              </button>
              {removable ? (
                <button
                  type="button"
                  className="icon-btn llm-effort-remove"
                  title={`Remove ${effort}`}
                  aria-label={`Remove ${effort}`}
                  onClick={() => onRemove(effort)}
                  disabled={busy}
                >
                  <X size={13} />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="llm-pop-divider" />
      <div className="llm-add-effort">
        <div className="field">
          <input
            value={newEffort}
            placeholder="Add a custom effort…"
            onChange={(event) => onNewEffort(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onAdd();
              }
            }}
          />
        </div>
        <button type="button" className="btn" onClick={onAdd} disabled={busy || !newEffort.trim()}>
          Add
        </button>
      </div>
      {error ? <div className="llm-pop-error">{error}</div> : null}
      <div className="hint">
        Sent as <code>reasoning_effort</code>. “default” inherits the provider setting; when both are default the field is
        omitted. Custom values are saved for every chat.
      </div>
    </div>
  );
}

function ProviderConfigPanel({
  provider,
  customEfforts,
  autoAdvanced,
  onAutoAdvancedHandled,
  onProviders,
  onKeySaved,
  onDeleted,
  onSettingsChanged,
}: {
  provider: ProviderSummary;
  customEfforts: string[];
  autoAdvanced?: boolean;
  onAutoAdvancedHandled?: () => void;
  onProviders: (providers: ProviderSummary[]) => void;
  onKeySaved: () => void;
  onDeleted: () => void;
  onSettingsChanged?: () => void;
}) {
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl);
  const [modelsUrl, setModelsUrl] = useState("");
  const [enabled, setEnabled] = useState(provider.enabled);
  const [headers, setHeaders] = useState<HeaderPair[]>(() => headersToPairs(provider.headers));
  const [reasoningEnabled, setReasoningEnabled] = useState(Boolean(provider.reasoningEnabled));
  const [reasoningEffort, setReasoningEffort] = useState(provider.reasoningEffort ?? "");
  const [advanced, setAdvanced] = useState(false);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!autoAdvanced) return;
    setAdvanced(true);
    onAutoAdvancedHandled?.();
  }, [autoAdvanced, onAutoAdvancedHandled]);

  useEffect(() => {
    let cancelled = false;
    api
      .providerConfig(provider.id)
      .then((config) => {
        if (cancelled) return;
        setBaseUrl(config.baseUrl);
        setModelsUrl(config.modelsUrl ?? "");
        setConfigLoaded(true);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(`Could not load the provider config: ${(err as Error).message}`);
      });
    return () => {
      cancelled = true;
    };
  }, [provider.id]);

  const apply = (providers: ProviderSummary[]) => {
    onProviders(providers);
    setNotice("Saved");
    window.setTimeout(() => setNotice(null), 1600);
  };

  const saveKey = async () => {
    const key = apiKey.trim();
    if (!key) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.updateProvider(provider.id, { apiKey: key });
      setApiKey("");
      apply(res.providers);
      onSettingsChanged?.();
      onKeySaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const removeKey = async () => {
    if (!window.confirm(`Remove the saved API key for ${provider.name}?`)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.updateProvider(provider.id, { apiKey: null });
      apply(res.providers);
      onSettingsChanged?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveConfig = async () => {
    if (!configLoaded) return;
    setBusy(true);
    setError(null);
    try {
      const effort = reasoningEffort.trim();
      const res = await api.updateProvider(provider.id, {
        baseUrl: baseUrl.trim(),
        modelsUrl: modelsUrl.trim() || null,
        enabled,
        headers: provider.isCustom ? pairsToHeaders(headers) : undefined,
        reasoningEnabled: provider.isCustom ? reasoningEnabled : undefined,
        reasoningEffort: provider.isCustom ? (reasoningEnabled ? effort || null : null) : undefined,
      });
      apply(res.providers);
      onSettingsChanged?.();
      onKeySaved();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const deleteProvider = async () => {
    if (!window.confirm(`Delete the custom provider “${provider.name}” and its cached models?`)) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteProvider(provider.id);
      onDeleted();
      onSettingsChanged?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const effortSuggestions = useMemo(
    () => reasoningOptions(customEfforts, provider.reasoningEffort),
    [customEfforts, provider.reasoningEffort],
  );

  return (
    <div className="llm-config">
      <div className="llm-key-row">
        <div className="field">
          <label>
            API key{" "}
            {provider.hasKey ? "(saved — leave blank to keep)" : provider.requiresKey ? "(required)" : "(optional)"}
          </label>
          <input
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={provider.hasKey ? "••••••••" : "sk-…"}
            autoComplete="off"
            onKeyDown={(event) => {
              if (event.key === "Enter") void saveKey();
            }}
          />
        </div>
        <button type="button" className="btn" onClick={() => void saveKey()} disabled={busy || !apiKey.trim()}>
          Save key
        </button>
        {provider.hasKey ? (
          <button type="button" className="btn" onClick={() => void removeKey()} disabled={busy}>
            Remove key
          </button>
        ) : null}
        <button
          type="button"
          className={`btn${advanced ? " primary" : ""}`}
          onClick={() => setAdvanced((value) => !value)}
          aria-expanded={advanced}
        >
          <SlidersHorizontal size={15} /> Config
        </button>
      </div>
      <div className="hint llm-key-hint">
        {provider.hasKey
          ? "A key is saved for this provider. Saving a new key replaces it."
          : provider.requiresKey
            ? "This provider needs a key before it can answer. Add one to fetch and use its models."
            : "No key is required for this provider."}
        {notice ? <span className="llm-saved"> · {notice}</span> : null}
      </div>

      {advanced ? (
        <div className="llm-advanced">
          <div className="row">
            <div className="field">
              <label>Base URL</label>
              <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://api.example.com/v1" />
            </div>
            <div className="field">
              <label>Models URL (optional)</label>
              <input
                value={modelsUrl}
                onChange={(event) => setModelsUrl(event.target.value)}
                placeholder="Defaults to {base}/models"
              />
            </div>
          </div>
          <label className="check-row">
            <input
              type="checkbox"
              className="switch"
              role="switch"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            <span>Provider enabled</span>
          </label>

          {provider.isCustom ? (
            <>
              <div className="spread">
                <span className="llm-section-label">Custom headers</span>
              </div>
              <HeaderRows pairs={headers} onChange={setHeaders} />
              <label className="check-row">
                <input
                  type="checkbox"
                  className="switch"
                  role="switch"
                  checked={reasoningEnabled}
                  onChange={(event) => setReasoningEnabled(event.target.checked)}
                />
                <span>Send a reasoning effort to this provider</span>
              </label>
              {reasoningEnabled ? (
                <div className="field llm-effort-field">
                  <label>Provider reasoning effort</label>
                  <input
                    list={`llm-provider-efforts-${provider.id}`}
                    value={reasoningEffort}
                    onChange={(event) => setReasoningEffort(event.target.value)}
                    placeholder="default"
                  />
                  <datalist id={`llm-provider-efforts-${provider.id}`}>
                    {effortSuggestions.map((effort) => (
                      <option key={effort} value={effort} />
                    ))}
                  </datalist>
                  <span className="hint">“default” inherits the global effort chosen in the corner of this popup.</span>
                </div>
              ) : null}
            </>
          ) : null}

          <div className="llm-form-actions">
            <button type="button" className="btn primary" onClick={() => void saveConfig()} disabled={busy || !configLoaded}>
              {busy ? "Saving…" : configLoaded ? "Save config" : "Loading config…"}
            </button>
            {provider.isCustom ? (
              <button type="button" className="btn danger" onClick={() => void deleteProvider()} disabled={busy}>
                <Trash2 size={15} /> Delete provider
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {error ? <div className="error-box">{error}</div> : null}
    </div>
  );
}

function AddProviderForm({ onCreated, onCancel }: { onCreated: (id: string) => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [modelsUrl, setModelsUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!name.trim() || !baseUrl.trim()) {
      setError("Name and base URL are required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { id } = await api.createProvider({
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || null,
        modelsUrl: modelsUrl.trim() || null,
      });
      onCreated(id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="llm-add-provider-form">
      <div className="llm-provider-head llm-form-head">
        <div>
          <div className="llm-section-label">New provider</div>
          <p className="hint">Any OpenAI-compatible endpoint. Models are fetched from its /models route.</p>
        </div>
      </div>
      <div className="row">
        <div className="field">
          <label>Name</label>
          <input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="My provider" />
        </div>
        <div className="field">
          <label>Base URL</label>
          <input
            value={baseUrl}
            onChange={(event) => setBaseUrl(event.target.value)}
            placeholder="https://api.example.com/v1"
          />
        </div>
      </div>
      <div className="row">
        <div className="field">
          <label>API key (optional)</label>
          <input
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder="sk-…"
            autoComplete="off"
          />
        </div>
        <div className="field">
          <label>Models URL (optional)</label>
          <input
            value={modelsUrl}
            onChange={(event) => setModelsUrl(event.target.value)}
            placeholder="Defaults to {base}/models"
          />
        </div>
      </div>
      <div className="llm-form-actions">
        <button type="button" className="btn primary" onClick={() => void submit()} disabled={busy}>
          {busy ? "Adding…" : "Add provider"}
        </button>
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
      {error ? <div className="error-box">{error}</div> : null}
      <div className="hint">
        After creating it, add the model IDs manually if the provider does not publish a /models list.
      </div>
    </div>
  );
}

function ModelRow({
  model,
  providerId,
  selected,
  autoEdit,
  onAutoEditHandled,
  onSelect,
  onModelsChanged,
}: {
  model: ModelInfo;
  providerId: string;
  selected: boolean;
  autoEdit: boolean;
  onAutoEditHandled: () => void;
  onSelect: (model?: ModelInfo) => void;
  onModelsChanged: (models: ModelInfo[]) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [context, setContext] = useState(model.contextWindow ? String(model.contextWindow) : "");
  const [output, setOutput] = useState(model.maxOutput ? String(model.maxOutput) : "");
  const [vision, setVision] = useState(model.vision === null ? "" : model.vision ? "yes" : "no");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectOnSave, setSelectOnSave] = useState(false);

  useEffect(() => {
    setContext(model.contextWindow ? String(model.contextWindow) : "");
    setOutput(model.maxOutput ? String(model.maxOutput) : "");
    setVision(model.vision === null ? "" : model.vision ? "yes" : "no");
  }, [model.id, model.contextWindow, model.maxOutput, model.vision]);

  useEffect(() => {
    if (!autoEdit) return;
    setEditing(true);
    setSelectOnSave(true);
    onAutoEditHandled();
  }, [autoEdit, onAutoEditHandled]);

  const incomplete = modelIncomplete(model);

  const save = async () => {
    const contextWindow = parseTokenLimit(context);
    if (!contextWindow) return setError("Context limit is required (e.g. 128k or 1m).");
    const maxOutput = parseTokenLimit(output);
    if (!maxOutput) return setError("Output limit is required (e.g. 8k).");
    if (vision !== "yes" && vision !== "no") return setError("Vision support is required. Choose Yes or No.");
    setSaving(true);
    setError(null);
    try {
      const res = await api.overrideModel(providerId, {
        modelId: model.id,
        contextWindow,
        maxOutput,
        vision: vision === "yes",
      });
      onModelsChanged(res.models);
      if (selectOnSave) {
        onSelect({ ...model, contextWindow, maxOutput, vision: vision === "yes" });
      } else setEditing(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`Remove manually added model “${model.id}”?`)) return;
    setSaving(true);
    setError(null);
    try {
      const res = await api.deleteModel(providerId, model.id);
      onModelsChanged(res.models);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`llm-model-item${editing ? " open" : ""}`}>
      <div className={`model-row${selected ? " selected" : ""}${incomplete ? " incomplete" : ""}`}>
        <button
          type="button"
          className="llm-model-main"
          onClick={() => onSelect()}
          title={
            incomplete
              ? "Set the context limit, output limit and vision support before selecting this model"
              : model.id
          }
          aria-current={selected ? "true" : undefined}
        >
          <span className="model-id">{model.name || model.id}</span>
          <span className="model-meta">
            {model.source === "manual" ? <span className="badge">manual</span> : null}
            {incomplete ? (
              <span className="badge warn" title="Set the context limit, output limit and vision support">
                needs metadata
              </span>
            ) : null}
            {incomplete ? null : model.contextWindow ? <span>{formatTokens(model.contextWindow)} ctx</span> : null}
            {incomplete ? null : model.maxOutput ? <span>{formatTokens(model.maxOutput)} out</span> : null}
            {incomplete ? null : model.vision ? <span>vision</span> : null}
            {model.inputPrice != null ? <span>{formatPrice(model.inputPrice)}/M</span> : null}
          </span>
          {selected ? <Check size={15} /> : null}
        </button>
        <div className="llm-model-actions">
          <button
            type="button"
            className="icon-btn"
            title="Edit context limit, output limit and vision"
            aria-label={`Edit ${model.id} metadata`}
            aria-expanded={editing}
            onClick={() => {
              setEditing((value) => !value);
              setSelectOnSave(false);
            }}
          >
            <SlidersHorizontal size={14} />
          </button>
          {model.source === "manual" ? (
            <button
              type="button"
              className="icon-btn"
              title="Remove manually added model"
              aria-label={`Remove ${model.id}`}
              onClick={() => void remove()}
              disabled={saving}
            >
              <Trash2 size={14} />
            </button>
          ) : null}
        </div>
      </div>
      {editing ? (
        <div className="llm-model-edit">
          <div className="row">
            <div className="field">
              <label>Context limit</label>
              <input value={context} onChange={(event) => setContext(event.target.value)} placeholder="e.g. 128k or 1m" />
            </div>
            <div className="field">
              <label>Output limit</label>
              <input value={output} onChange={(event) => setOutput(event.target.value)} placeholder="e.g. 8k" />
            </div>
            <div className="field llm-vision-field">
              <label>Vision</label>
              <select value={vision} onChange={(event) => setVision(event.target.value)}>
                <option value="">Select…</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </div>
          </div>
          <div className="llm-form-actions">
            <button type="button" className="btn primary" onClick={() => void save()} disabled={saving}>
              {saving ? "Saving…" : "Save metadata"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setEditing(false);
                setSelectOnSave(false);
              }}
              disabled={saving}
            >
              Cancel
            </button>
          </div>
          <div className="hint">All three fields are required before this model can be selected. k = thousands, m = millions.</div>
          {error ? <div className="error-box">{error}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

function ManualModelForm({
  providerId,
  onModelsChanged,
  onClose,
}: {
  providerId: string;
  onModelsChanged: (models: ModelInfo[]) => void;
  onClose: () => void;
}) {
  const [id, setId] = useState("");
  const [context, setContext] = useState("");
  const [output, setOutput] = useState("");
  const [vision, setVision] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    if (!id.trim()) return setError("Model ID is required.");
    const contextWindow = parseTokenLimit(context);
    if (!contextWindow) return setError("Context limit is required (e.g. 128k or 1m).");
    const maxOutput = parseTokenLimit(output);
    if (!maxOutput) return setError("Output limit is required (e.g. 8k).");
    setBusy(true);
    try {
      const res = await api.addModel(providerId, {
        modelId: id.trim(),
        contextWindow,
        maxOutput,
        vision,
      });
      onModelsChanged(res.models);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="llm-manual">
      <div className="llm-section-label">Add model manually</div>
      <div className="row">
        <div className="field">
          <label>Model ID</label>
          <input autoFocus value={id} onChange={(event) => setId(event.target.value)} placeholder="e.g. my-model-v1" />
        </div>
        <div className="field">
          <label>Context limit</label>
          <input value={context} onChange={(event) => setContext(event.target.value)} placeholder="128k or 1m" />
        </div>
        <div className="field">
          <label>Output limit</label>
          <input value={output} onChange={(event) => setOutput(event.target.value)} placeholder="8k" />
        </div>
      </div>
      <label className="check-row">
        <input type="checkbox" className="switch" role="switch" checked={vision} onChange={(event) => setVision(event.target.checked)} />
        <span>Vision support</span>
      </label>
      <div className="llm-form-actions">
        <button type="button" className="btn primary" onClick={() => void submit()} disabled={busy}>
          {busy ? "Adding…" : "Add model"}
        </button>
        <button type="button" className="btn" onClick={onClose} disabled={busy}>
          Cancel
        </button>
      </div>
      {error ? <div className="error-box">{error}</div> : null}
      <div className="hint">
        Required: model ID, context limit and output limit. Manual models survive “Fetch models”.
      </div>
    </div>
  );
}


export function ModelPicker({ providerId, providerName, currentModelId, onPick, onClose, onManage, onSettingsChanged }: Props) {
  const [providers, setProviders] = useState<ProviderSummary[]>([]);
  const [providersLoading, setProvidersLoading] = useState(true);
  const [providersError, setProvidersError] = useState<string | null>(null);
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null);
  const [modelsByProvider, setModelsByProvider] = useState<Record<string, ModelInfo[]>>({});
  const [loadingProviders, setLoadingProviders] = useState<Record<string, boolean>>({});
  const [providerErrors, setProviderErrors] = useState<Record<string, string | null>>({});
  const [query, setQuery] = useState("");
  const [addingProvider, setAddingProvider] = useState(false);
  const [addingModel, setAddingModel] = useState(false);
  const [autofocusModelId, setAutofocusModelId] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const [customEfforts, setCustomEfforts] = useState<string[]>([]);
  const [newEffort, setNewEffort] = useState("");
  const [effortError, setEffortError] = useState<string | null>(null);
  const [effortBusy, setEffortBusy] = useState(false);
  const [temperature, setTemperature] = useState("");
  const [temperatureError, setTemperatureError] = useState<string | null>(null);
  const [temperatureNotice, setTemperatureNotice] = useState<string | null>(null);
  const [temperatureBusy, setTemperatureBusy] = useState(false);
  const temperatureInputRef = useRef<HTMLInputElement>(null);
  const [configFocus, setConfigFocus] = useState<string | null>(null);

  const modelsRef = useRef<Record<string, ModelInfo[]>>({});
  const inflight = useRef(new Set<string>());
  const reasoningRef = useRef<HTMLDivElement | null>(null);
  const reasoningOpenRef = useRef(false);
  const temperatureTimer = useRef<number | null>(null);

  const storeModels = useCallback((id: string, models: ModelInfo[]) => {
    modelsRef.current[id] = models;
    setModelsByProvider((prev) => ({ ...prev, [id]: models }));
  }, []);

  const loadModels = useCallback(
    async (id: string, opts: { refresh?: boolean; silent?: boolean } = {}) => {
      if (!opts.refresh && modelsRef.current[id]) return;
      if (inflight.current.has(id)) return;
      inflight.current.add(id);
      setLoadingProviders((prev) => ({ ...prev, [id]: true }));
      if (!opts.silent) setProviderErrors((prev) => ({ ...prev, [id]: null }));
      try {
        const res = opts.refresh ? await api.refreshModels(id) : await api.models(id);
        storeModels(id, res.models);
        setProviderErrors((prev) => ({ ...prev, [id]: null }));
        if (opts.refresh) {
          const list = await api.providers().catch(() => null);
          if (list) setProviders(list.providers);
        }
      } catch (err) {
        if (!opts.silent) setProviderErrors((prev) => ({ ...prev, [id]: (err as Error).message }));
      } finally {
        inflight.current.delete(id);
        setLoadingProviders((prev) => {
          if (!prev[id]) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    },
    [storeModels],
  );

  const loadSettings = useCallback(async () => {
    try {
      const res = await api.settings();
      setSettings(res.settings);
      setCustomEfforts(normalizeCustomReasoningEfforts(res.settings.custom_reasoning_efforts));
      setTemperature(res.settings.temperature == null ? "" : String(res.settings.temperature));
      setSettingsError(null);
    } catch (err) {
      setSettingsError((err as Error).message);
    }
  }, []);

  const loadProviders = useCallback(
    async (preferredId?: string | null) => {
      setProvidersLoading(true);
      setProvidersError(null);
      try {
        const res = await api.providers();
        setProviders(res.providers);
        setSelectedProviderId((previous) => {
          const wanted = preferredId ?? previous ?? providerId;
          if (wanted && res.providers.some((provider) => provider.id === wanted)) return wanted;
          const ready =
            res.providers.find((provider) => provider.hasKey || provider.local || !provider.requiresKey) ??
            res.providers[0];
          return ready?.id ?? null;
        });
      } catch (err) {
        setProvidersError((err as Error).message);
      } finally {
        setProvidersLoading(false);
      }
    },
    [providerId],
  );

  useEffect(() => {
    void loadProviders();
    void loadSettings();
  }, [loadProviders, loadSettings]);

  useEffect(() => {
    if (selectedProviderId) void loadModels(selectedProviderId);
  }, [selectedProviderId, loadModels]);

  const prefetchKey = useMemo(
    () => providers.map((provider) => `${provider.id}:${provider.modelCount}`).join("|"),
    [providers],
  );

  useEffect(() => {
    if (!providers.length) return;
    let cancelled = false;
    const targets = providers.filter((provider) => provider.modelCount > 0).map((provider) => provider.id);
    void (async () => {
      for (let index = 0; index < targets.length && !cancelled; index += 4) {
        await Promise.all(targets.slice(index, index + 4).map((id) => (cancelled ? null : loadModels(id, { silent: true }))));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [prefetchKey, providers, loadModels]);

  useEffect(() => {
    reasoningOpenRef.current = reasoningOpen;
  }, [reasoningOpen]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (reasoningOpenRef.current) {
        setReasoningOpen(false);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (!reasoningOpen) return;
    const onDown = (event: PointerEvent) => {
      if (!reasoningRef.current?.contains(event.target as Node)) setReasoningOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [reasoningOpen]);

  useEffect(
    () => () => {
      if (temperatureTimer.current) window.clearTimeout(temperatureTimer.current);
    },
    [],
  );

  const orderedProviders = useMemo(() => sortProviders(providers, providerId), [providers, providerId]);
  const selectedProvider = providers.find((provider) => provider.id === selectedProviderId) ?? null;
  const q = query.trim().toLowerCase();

  const filteredProviders = useMemo(() => {
    if (!q) return orderedProviders;
    return orderedProviders.filter((provider) =>
      `${provider.name} ${provider.id} ${provider.baseUrl}`.toLowerCase().includes(q),
    );
  }, [orderedProviders, q]);

  const modelResults = useMemo<ModelResult[]>(() => {
    if (!q) return [];
    const out: ModelResult[] = [];
    for (const provider of orderedProviders) {
      const models = modelsByProvider[provider.id];
      if (!models?.length) continue;
      const providerHit = `${provider.name} ${provider.id} ${provider.baseUrl}`.toLowerCase().includes(q);
      for (const model of models) {
        if (providerHit || `${model.id} ${model.name ?? ""}`.toLowerCase().includes(q)) {
          out.push({ provider, model });
        }
        if (out.length >= MAX_SEARCH_RESULTS * 4) break;
      }
      if (out.length >= MAX_SEARCH_RESULTS * 4) break;
    }
    return out.slice(0, MAX_SEARCH_RESULTS);
  }, [q, orderedProviders, modelsByProvider]);

  const configResults = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (needle.length < 2) return [];
    return CONFIG_ACTIONS.filter(
      (action) =>
        (action.id !== "provider" || selectedProviderId) &&
        (action.label.toLowerCase().includes(needle) ||
          action.hint.toLowerCase().includes(needle) ||
          action.keywords.some((keyword) => keyword.includes(needle))),
    );
  }, [q, selectedProviderId]);

  const selectedModels = selectedProvider ? (modelsByProvider[selectedProvider.id] ?? []) : [];
  const selectedLoading = selectedProvider ? Boolean(loadingProviders[selectedProvider.id]) : false;
  const selectedError = selectedProvider ? (providerErrors[selectedProvider.id] ?? null) : null;
  const currentProvider = providers.find((provider) => provider.id === providerId) ?? null;
  const effort = settings?.reasoning_effort ?? null;
  const efforts = reasoningOptions(customEfforts, effort);
  const searching =
    q.length > 0 &&
    providers.some((provider) => provider.modelCount > 0 && !modelsByProvider[provider.id] && loadingProviders[provider.id]);

  const selectProvider = (id: string) => {
    setSelectedProviderId(id);
    setQuery("");
    setAddingProvider(false);
    setAddingModel(false);
    setAutofocusModelId(null);
    setConfigFocus(null);
  };

  const selectModel = (provider: ProviderSummary, model: ModelInfo) => {
    if (modelIncomplete(model)) {
      setQuery("");
      setAddingProvider(false);
      setSelectedProviderId(provider.id);
      setAutofocusModelId(model.id);
      return;
    }
    onPick(provider.id, model.id);
    onClose();
  };

  const clearAutofocus = useCallback(() => setAutofocusModelId(null), []);

  const runConfigAction = (id: ConfigActionId) => {
    if (id === "temperature") {
      setQuery("");
      requestAnimationFrame(() => temperatureInputRef.current?.focus());
      return;
    }
    if (id === "reasoning") {
      setQuery("");
      setReasoningOpen(true);
      return;
    }
    if (id === "provider") {
      if (!selectedProviderId) return;
      setConfigFocus(selectedProviderId);
      setQuery("");
      return;
    }
    onManage();
  };

  const handleProviderCreated = async (id: string) => {
    setAddingProvider(false);
    await loadProviders(id);
    setSelectedProviderId(id);
    setQuery("");
    void loadModels(id, { refresh: true });
    onSettingsChanged?.();
  };

  const handleProviderDeleted = (id: string) => {
    delete modelsRef.current[id];
    setModelsByProvider((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    void loadProviders();
    onSettingsChanged?.();
  };

  const handleModelsChanged = (id: string, models: ModelInfo[]) => {
    storeModels(id, models);
    setProviders((prev) => prev.map((provider) => (provider.id === id ? { ...provider, modelCount: models.length } : provider)));
    onSettingsChanged?.();
  };

  const saveReasoning = async (value: string) => {
    setEffortBusy(true);
    setEffortError(null);
    try {
      const res = await api.saveSettings({ reasoning_effort: value });
      setSettings((prev) => (prev ? { ...prev, reasoning_effort: res.settings.reasoning_effort } : prev));
      onSettingsChanged?.();
      setReasoningOpen(false);
    } catch (err) {
      setEffortError((err as Error).message);
    } finally {
      setEffortBusy(false);
    }
  };

  const saveCustomEfforts = async (next: string[]): Promise<boolean> => {
    setEffortBusy(true);
    setEffortError(null);
    try {
      const res = await api.saveSettings({ custom_reasoning_efforts: next });
      const normalized = normalizeCustomReasoningEfforts(res.settings.custom_reasoning_efforts ?? next);
      setCustomEfforts(normalized);
      setSettings((prev) => (prev ? { ...prev, custom_reasoning_efforts: normalized } : prev));
      onSettingsChanged?.();
      return true;
    } catch (err) {
      setEffortError((err as Error).message);
      return false;
    } finally {
      setEffortBusy(false);
    }
  };

  const addEffort = async () => {
    const value = newEffort.trim();
    if (!isValidReasoningEffort(value)) {
      setEffortError("Use one token without spaces, up to 64 characters.");
      return;
    }
    if (efforts.some((entry) => entry.toLowerCase() === value.toLowerCase())) {
      setEffortError(`“${value}” is already in the list.`);
      return;
    }
    if (await saveCustomEfforts([...customEfforts, value])) setNewEffort("");
  };

  const removeEffort = async (value: string) => {
    await saveCustomEfforts(customEfforts.filter((entry) => entry.toLowerCase() !== value.toLowerCase()));
  };

  const persistTemperature = async (raw: string) => {
    const current = settings?.temperature ?? null;
    if (raw.trim() === (current === null ? "" : String(current))) return;
    let value: number | null = null;
    if (raw.trim()) {
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) {
        setTemperatureError("Use a number from 0 to 2, or leave it empty.");
        return;
      }
      value = Math.round(parsed * 100) / 100;
    }
    setTemperatureBusy(true);
    setTemperatureError(null);
    try {
      const res = await api.saveSettings({ temperature: value });
      setSettings((prev) => (prev ? { ...prev, temperature: res.settings.temperature } : prev));
      setTemperature(value === null ? "" : String(value));
      onSettingsChanged?.();
      setTemperatureNotice("Saved");
      if (temperatureTimer.current) window.clearTimeout(temperatureTimer.current);
      temperatureTimer.current = window.setTimeout(() => setTemperatureNotice(null), 1600);
    } catch (err) {
      setTemperatureError((err as Error).message);
    } finally {
      setTemperatureBusy(false);
    }
  };

  const clearTemperature = () => {
    setTemperature("");
    void persistTemperature("");
  };


  return (
    <div className="model-picker llm-picker" role="dialog" aria-modal="true" aria-label="Models and providers">
      <header className="llm-head">
        <div className="llm-title">
          <span className="llm-title-text">Models &amp; providers</span>
          <span className="llm-sub">
            {currentProvider?.name ?? providerName ?? "No provider"} · {currentModelId ?? "no model"} ·{" "}
            {providers.length} provider{providers.length === 1 ? "" : "s"}
          </span>
        </div>
        <div className="llm-head-actions">
          <div className="llm-reasoning-wrap" ref={reasoningRef}>
            <button
              type="button"
              className={`llm-reasoning-trigger${reasoningOpen ? " open" : ""}`}
              onClick={() => setReasoningOpen((value) => !value)}
              aria-haspopup="dialog"
              aria-expanded={reasoningOpen}
              title="Global reasoning effort"
            >
              <Brain size={15} />
              <span>Reasoning</span>
              <strong>{reasoningEffortLabel(effort)}</strong>
              <ChevronDown size={13} />
            </button>
            {reasoningOpen ? (
              <ReasoningPopover
                efforts={efforts}
                customEfforts={customEfforts}
                current={effort}
                busy={effortBusy}
                error={effortError}
                newEffort={newEffort}
                onNewEffort={setNewEffort}
                onAdd={() => void addEffort()}
                onRemove={(value) => void removeEffort(value)}
                onSelect={(value) => void saveReasoning(value)}
                onClose={() => setReasoningOpen(false)}
              />
            ) : null}
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="Close" aria-label="Close">
            <X size={16} />
          </button>
        </div>
      </header>

      <div className="llm-search-bar">
        <Search size={16} />
        <input
          autoFocus
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setAddingProvider(false);
          }}
          placeholder="Search models, providers and settings…"
          aria-label="Search models, providers and settings"
        />
        {query ? (
          <button type="button" className="icon-btn" onClick={() => setQuery("")} title="Clear search" aria-label="Clear search">
            <X size={14} />
          </button>
        ) : null}
      </div>

      <div className="llm-body">
        <aside className="llm-sidebar">
          <div className="llm-sidebar-head">
            <span className="llm-section-label">Providers</span>
            <span className="llm-count">{providers.length}</span>
          </div>
          <div className="llm-provider-list">
            {providersLoading && !providers.length ? <div className="empty">Loading providers…</div> : null}
            {providersError ? <div className="error-box">{providersError}</div> : null}
            {filteredProviders.map((provider) => {
              const active = provider.id === selectedProviderId && !q;
              return (
                <button
                  type="button"
                  key={provider.id}
                  className={`llm-provider${active ? " active" : ""}`}
                  onClick={() => selectProvider(provider.id)}
                  aria-current={active ? "true" : undefined}
                  title={`${provider.name} — ${provider.baseUrl}`}
                >
                  <ProviderLogo provider={provider} size={24} />
                  <span className="llm-provider-text">
                    <span className="llm-provider-name">{provider.name}</span>
                    <span className="llm-provider-meta">{providerSubtitle(provider)}</span>
                  </span>
                  {provider.hasKey ? <span className="llm-status ok" title="API key saved" aria-hidden="true" /> : null}
                </button>
              );
            })}
            {!providersLoading && q && !filteredProviders.length ? (
              <div className="empty">No providers match.</div>
            ) : null}
          </div>
          <button
            type="button"
            className="btn llm-add-provider"
            onClick={() => {
              setAddingProvider(true);
              setQuery("");
            }}
            disabled={addingProvider}
          >
            <Plus size={15} /> Add provider
          </button>
        </aside>

        <section className="llm-main">
          {q ? (
            <div className="llm-search-results">
              <div className="llm-search-block">
                <div className="llm-section-label">Models · {modelResults.length}</div>
                {modelResults.map(({ provider, model }) => {
                  const selected = provider.id === providerId && model.id === currentModelId;
                  const incomplete = modelIncomplete(model);
                  return (
                    <div className={`llm-result${selected ? " selected" : ""}`} key={`${provider.id}:${model.id}`}>
                      <ProviderLogo provider={provider} size={22} />
                      <button type="button" className="llm-result-main" onClick={() => selectModel(provider, model)} title={model.id}>
                        <span className="model-id">{model.name || model.id}</span>
                        <span className="llm-result-sub">
                          {provider.name} · {model.id}
                        </span>
                      </button>
                      <span className="model-meta">
                        {incomplete ? <span className="badge warn">needs metadata</span> : null}
                        {incomplete ? null : model.contextWindow ? <span>{formatTokens(model.contextWindow)} ctx</span> : null}
                        {incomplete ? null : model.maxOutput ? <span>{formatTokens(model.maxOutput)} out</span> : null}
                        {incomplete ? null : model.vision ? <span>vision</span> : null}
                      </span>
                      {selected ? <Check size={15} /> : null}
                    </div>
                  );
                })}
                {!modelResults.length && searching ? <div className="empty">Loading models from providers…</div> : null}
                {!modelResults.length && !searching && !configResults.length ? (
                  <div className="empty">
                    {filteredProviders.length
                      ? `No models match “${query}”. ${filteredProviders.length} provider${filteredProviders.length === 1 ? "" : "s"} match — pick one in the sidebar.`
                      : `No models match “${query}”. Try another name, or add a model manually.`}
                  </div>
                ) : null}
              </div>
              {configResults.length ? (
                <div className="llm-search-block">
                  <div className="llm-section-label">Config · {configResults.length}</div>
                  {configResults.map((action) => (
                    <div className="llm-result" key={action.id}>
                      <span className="llm-result-icon" aria-hidden="true">
                        {action.id === "temperature" ? (
                          <Thermometer size={15} />
                        ) : action.id === "reasoning" ? (
                          <Brain size={15} />
                        ) : action.id === "provider" ? (
                          <SlidersHorizontal size={15} />
                        ) : (
                          <Settings2 size={15} />
                        )}
                      </span>
                      <button type="button" className="llm-result-main" onClick={() => runConfigAction(action.id)}>
                        <span className="model-id">{action.label}</span>
                        <span className="llm-result-sub">
                          {action.id === "provider" && selectedProvider
                            ? `${selectedProvider.name} · ${action.hint}`
                            : action.hint}
                        </span>
                      </button>
                      <ChevronRight size={15} />
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : addingProvider ? (
            <AddProviderForm onCreated={(id) => void handleProviderCreated(id)} onCancel={() => setAddingProvider(false)} />
          ) : providersLoading && !selectedProvider ? (
            <div className="llm-empty-state">
              <div className="empty">Loading providers…</div>
            </div>
          ) : selectedProvider ? (
            <div className="llm-provider-view">
              <div className="llm-provider-head">
                <ProviderLogo provider={selectedProvider} size={34} />
                <div className="llm-provider-title">
                  <div className="llm-provider-name-row">
                    <span className="llm-provider-name">{selectedProvider.name}</span>
                    {selectedProvider.isCustom ? <span className="badge">custom</span> : null}
                    {selectedProvider.local ? <span className="badge">local</span> : null}
                    {selectedProvider.hasKey ? (
                      <span className="badge ok">key</span>
                    ) : selectedProvider.requiresKey ? (
                      <span className="badge warn">no key</span>
                    ) : null}
                    {!selectedProvider.enabled ? <span className="badge warn">off</span> : null}
                  </div>
                  <span className="llm-provider-url" title={selectedProvider.baseUrl}>
                    {selectedProvider.baseUrl}
                  </span>
                </div>
                <div className="llm-provider-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void loadModels(selectedProvider.id, { refresh: true })}
                    disabled={selectedLoading}
                  >
                    <RefreshCw size={15} /> {selectedLoading ? "Fetching…" : "Fetch models"}
                  </button>
                </div>
              </div>

              <ProviderConfigPanel
                key={selectedProvider.id}
                provider={selectedProvider}
                customEfforts={customEfforts}
                autoAdvanced={configFocus === selectedProvider.id}
                onAutoAdvancedHandled={() => setConfigFocus(null)}
                onProviders={(list) => setProviders(list)}
                onKeySaved={() => void loadModels(selectedProvider.id, { refresh: true })}
                onDeleted={() => handleProviderDeleted(selectedProvider.id)}
                onSettingsChanged={onSettingsChanged}
              />

              <div className="llm-models-head">
                <span className="llm-section-label">
                  Models <span className="llm-count">{selectedModels.length}</span>
                </span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setAddingModel((value) => !value)}
                  aria-expanded={addingModel}
                >
                  <Plus size={15} /> Add model
                </button>
              </div>


              {selectedError ? <div className="error-box">{selectedError}</div> : null}
              {selectedLoading && !selectedModels.length ? <div className="empty">Loading models…</div> : null}
              {!selectedLoading && !selectedModels.length && !selectedError ? (
                <div className="empty">No models cached yet. Fetch them or add one manually.</div>
              ) : null}

              <div className="llm-model-list">
                {selectedModels.slice(0, MAX_MODEL_ROWS).map((model) => (
                  <ModelRow
                    key={model.id}
                    model={model}
                    providerId={selectedProvider.id}
                    selected={selectedProvider.id === providerId && model.id === currentModelId}
                    autoEdit={autofocusModelId === model.id}
                    onAutoEditHandled={clearAutofocus}
                    onSelect={(patched) => selectModel(selectedProvider, patched ?? model)}
                    onModelsChanged={(models) => handleModelsChanged(selectedProvider.id, models)}
                  />
                ))}
              </div>
              {selectedModels.length > MAX_MODEL_ROWS ? (
                <div className="hint">Showing the first {MAX_MODEL_ROWS} models. Search to narrow the list.</div>
              ) : null}

              {addingModel ? (
                <ManualModelForm
                  providerId={selectedProvider.id}
                  onModelsChanged={(models) => handleModelsChanged(selectedProvider.id, models)}
                  onClose={() => setAddingModel(false)}
                />
              ) : null}
            </div>
          ) : (
            <div className="llm-empty-state">
              <div className="llm-empty">
                <Brain size={22} />
                <h3>{providers.length ? "Choose a provider" : "No providers yet"}</h3>
                <p>
                  {providers.length
                    ? "Pick a provider on the left to choose a model."
                    : "Add an OpenAI-compatible provider to fetch models and start a chat."}
                </p>
                {providers.length ? null : (
                  <button type="button" className="btn primary" onClick={() => setAddingProvider(true)}>
                    <Plus size={15} /> Add provider
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      <footer className="llm-foot">
        <div className="llm-temp">
          <label htmlFor="llm-temperature">Temperature</label>
          <input
            id="llm-temperature"
            ref={temperatureInputRef}
            className="llm-temp-input"
            inputMode="decimal"
            value={temperature}
            onChange={(event) => setTemperature(event.target.value)}
            onBlur={() => void persistTemperature(temperature)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void persistTemperature(temperature);
              }
            }}
            placeholder="Default"
            title="Empty uses the provider default"
            disabled={temperatureBusy}
          />
          {settings?.temperature != null ? (
            <button type="button" className="llm-temp-reset" onClick={clearTemperature} disabled={temperatureBusy}>
              Use default
            </button>
          ) : null}
          {temperatureNotice ? <span className="llm-saved">{temperatureNotice}</span> : null}
          {temperatureError ? (
            <span className="llm-foot-error">{temperatureError}</span>
          ) : (
            <span className="llm-temp-hint">Applies to every chat</span>
          )}
        </div>
        <div className="llm-foot-actions">
          {settingsError ? <span className="llm-foot-error">{settingsError}</span> : null}
          <button type="button" className="btn" onClick={onManage}>
            All settings
          </button>
        </div>
      </footer>
    </div>
  );
}
