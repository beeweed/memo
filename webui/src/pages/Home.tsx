import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bot } from "lucide-react";
import { api } from "../lib/api.ts";
import { isMobileInput } from "../lib/device.ts";
import { clearDraft, homeDraftKey, usePersistentDraft } from "../lib/drafts.ts";
import type {
  Attachment,
  Combo,
  CustomAgent,
  Mode,
  PromptContextSelection,
  SettingsResponse,
  TaskMode,
} from "../lib/types.ts";
import { PromptBox } from "../components/PromptBox.tsx";
import { VersionBadge } from "../components/VersionBadge.tsx";

interface Props {
  settings: SettingsResponse | null;
  sidebarOpen: boolean;
  onOpenSettings: () => void;
  refreshSessions: () => void;
  refreshSettings: () => void;
}

export function Home({ settings, sidebarOpen, onOpenSettings, refreshSessions, refreshSettings }: Props) {
  const navigate = useNavigate();
  const mobileInput = useRef(isMobileInput()).current;
  const draftKey = homeDraftKey(settings?.profileId);
  const [text, setText] = usePersistentDraft(draftKey);
  const [workspace, setWorkspace] = useState(settings?.settings.default_workspace ?? "");
  const [customAgents, setCustomAgents] = useState<CustomAgent[]>([]);
  const [combos, setCombos] = useState<Combo[]>([]);
  const [defaultCombo, setDefaultCombo] = useState<string | null>(null);
  const [comboChoice, setComboChoice] = useState("");
  const [modes, setModes] = useState<Mode[]>([]);
  const [modeId, setModeId] = useState<string | null>(null);
  const [taskMode, setTaskMode] = useState<TaskMode>("default");
  const [agent, setAgent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .customAgents()
      .then((res) => setCustomAgents(res.customAgents))
      .catch(() => {});
    api
      .failover()
      .then((res) => {
        setCombos(res.combos);
        setDefaultCombo(res.defaultCombo);
      })
      .catch(() => {});
    api
      .modes()
      .then((res) => setModes(res.modes))
      .catch(() => {});
  }, []);

  const currentWorkspace = workspace || settings?.settings.default_workspace || "";
  const providerId = settings?.settings.default_provider ?? null;
  const modelId = settings?.settings.default_model ?? null;
  const provider = settings?.providers.find((p) => p.id === providerId) ?? null;
  const providerName = provider?.name ?? null;

  const submit = async (value: string, attachments: Attachment[], context: PromptContextSelection[] = []) => {
    if (!value && attachments.length === 0 && context.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const { session } = await api.createSession({
        workspace: currentWorkspace,
        providerId,
        modelId,
        comboId: comboChoice === "__none__" ? null : comboChoice || undefined,
        taskMode,
        modeId,
        customAgent: agent || null,
      });
      clearDraft(draftKey);
      refreshSessions();
      navigate(`/chat/session=${session.id}`, { state: { draft: value, attachments, context } });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const selectMode = (nextModeId: string | null) => {
    const previous = modes.find((mode) => mode.id === modeId) ?? null;
    const next = modes.find((mode) => mode.id === nextModeId) ?? null;
    setModeId(next?.id ?? null);
    if (next?.agentAvailable) setAgent(next.agent);
    else if (previous?.agent && previous.agent === agent) setAgent("");
  };

  const pinMode = async (mode: Mode) => {
    setError(null);
    try {
      const res = await api.updateMode(mode.id, { pinned: !mode.pinned });
      setModes(res.modes);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const changeModel = async (nextProviderId: string, nextModelId: string) => {
    setError(null);
    try {
      await api.saveSettings({ default_provider: nextProviderId, default_model: nextModelId });
      refreshSettings();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="home">
      {!sidebarOpen && (
        <div className="home-brand">
          <span className="home-brand-name">Mythopus</span>
          <VersionBadge />
        </div>
      )}

      <div className="home-inner">
        <div className="hero">
          <h1>What should Mythopus do?</h1>
        </div>

        {combos.length > 0 && (
          <div className="home-agent-row">
            <span className="home-agent-label">Combo</span>
            <select
              className="home-agent-select"
              value={comboChoice}
              onChange={(event) => setComboChoice(event.target.value)}
              aria-label="Choose the provider combo for this chat"
            >
              <option value="">
                {defaultCombo
                  ? `Default (${combos.find((combo) => combo.id === defaultCombo)?.name ?? "combo"})`
                  : "Global fallbacks"}
              </option>
              {combos.map((combo) => (
                <option key={combo.id} value={combo.id}>
                  {combo.name}
                </option>
              ))}
              {defaultCombo && <option value="__none__">Global fallbacks only</option>}
            </select>
          </div>
        )}

        {customAgents.length > 0 && (
          <div className="home-agent-row">
            <span className="home-agent-label">
              <Bot size={14} /> Agent
            </span>
            <select
              className="home-agent-select"
              value={agent}
              onChange={(event) => {
                const nextAgent = event.target.value;
                setAgent(nextAgent);
                const activeMode = modes.find((mode) => mode.id === modeId);
                if (activeMode && activeMode.agent !== nextAgent) setModeId(null);
              }}
              aria-label="Choose the agent for this chat"
            >
              <option value="">Default agent</option>
              {customAgents.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <PromptBox
          value={text}
          onChange={setText}
          onSubmit={submit}
          busy={false}
          workspace={currentWorkspace}
          onWorkspaceChange={(path) => {
            setWorkspace(path);
            void api.setDefaultWorkspace(path).then(refreshSettings);
          }}
          providerId={providerId}
          providerName={providerName}
          provider={provider}
          modelId={modelId}
          onModelSelect={(nextProviderId, nextModelId) => void changeModel(nextProviderId, nextModelId)}
          taskMode={taskMode}
          onTaskModeChange={setTaskMode}
          modes={modes}
          modeId={modeId}
          onModeSelect={selectMode}
          onPinMode={(mode) => void pinMode(mode)}
          onOpenSettings={onOpenSettings}
          uploadSession="unsorted"
          autoFocus
          onSettingsChanged={refreshSettings}
        />

        {error && <div className="error-box">{error}</div>}

        <div className="prompt-hint">
          {busy
            ? "Starting session…"
            : mobileInput
              ? "Tap send to submit"
              : "Enter to send · Shift+Enter for a new line"}
        </div>
      </div>
    </div>
  );
}
