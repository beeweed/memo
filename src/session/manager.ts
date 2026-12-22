import { db } from "../db/index.ts";
import { repo, type SessionRow } from "../db/repo.ts";
import { AgentSession, mergeRows } from "./session.ts";
import { Agent } from "../agents/agent.ts";
import { resolveProvider, getModels } from "../providers/service.ts";
import { newSessionId } from "../util/ids.ts";
import { publish, type SessionSummary } from "./bus.ts";
import {
  materialize,
  eventsToConversation,
  contextAttachmentFor,
  memoryContextFor,
  modeContextFor,
  readContextState,
  withPendingTail,
  type Attachment,
  type MessageView,
} from "./events.ts";
import { readRetryState } from "./retryState.ts";
import { killSessionShells } from "../tools/index.ts";
import { createLogger } from "../util/logger.ts";
import { getCustomAgent, readCustomAgentPrompt } from "../customagents/store.ts";
import {
  copyAttachedFiles,
  deleteSessionAttachedFiles,
  listAttachedFiles,
  type AttachedFileSeed,
} from "../attachments/index.ts";
import { cancelSessionUserInputs } from "../interaction/index.ts";
import { deleteSessionTodos } from "../todos/index.ts";
import type { ModelInfo } from "../providers/types.ts";
import { isContinuableStatus, loadContinueEnabled, repairConversationForContinue } from "../continue/index.ts";
import { buildFailoverState } from "../failover/plan.ts";
import { DEFAULT_COMBO_KEY, findCombo } from "../failover/store.ts";
import { getMode } from "../modes/store.ts";
import type { ModeView } from "../modes/types.ts";
import { normalizeTaskMode, type TaskMode } from "../agents/taskModes.ts";
import { resolvePromptContext } from "../promptcontext/index.ts";

const log = createLogger("manager");

function modeContextIdFromEvents(events: { type: string; data: string }[]): string | null {
  let modeId: string | null = null;
  for (const event of events) {
    if (event.type !== "mode_context") continue;
    try {
      const payload = JSON.parse(event.data);
      if (typeof payload.modeId === "string") modeId = payload.modeId;
    } catch {}
  }
  return modeId;
}

function attachedSeedsFromEvents(events: { type: string; data: unknown }[]): AttachedFileSeed[] {
  const seeds = new Map<string, AttachedFileSeed>();
  for (const event of events) {
    if (event.type !== "attached_files") continue;
    let data: unknown = event.data;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        continue;
      }
    }
    if (!data || typeof data !== "object") continue;
    const files = (data as { files?: unknown }).files;
    if (!Array.isArray(files)) continue;
    for (const file of files) {
      if (!file || typeof file !== "object") continue;
      const value = file as { id?: unknown; path?: unknown; createdAt?: unknown };
      if (typeof value.id !== "string" || typeof value.path !== "string" || !value.path) continue;
      seeds.set(value.id, {
        id: value.id,
        path: value.path,
        ...(typeof value.createdAt === "number" ? { createdAt: value.createdAt } : {}),
      });
    }
  }
  return [...seeds.values()];
}

const FLUSH_INTERVAL_MS = 2000;
const SNAPSHOT_EVENT_LIMIT = 500_000;

class SessionManager {
  private sessions = new Map<string, AgentSession>();
  /** One in-flight load per session id: concurrent callers must share one AgentSession. */
  private loads = new Map<string, Promise<AgentSession | null>>();
  private flushTimer: NodeJS.Timeout | null = null;
  private lastPersistedStatus = new Map<string, string>();
  private snapshotCache = new Map<string, { seq: number; messages: MessageView[] }>();

  async init() {
    const interrupted = await repo.markRunningInterrupted();
    for (const id of interrupted) publish({ type: "session_status", sessionId: id, status: "interrupted" });
    if (interrupted.length) log.info(`marked ${interrupted.length} session(s) as interrupted after restart`);
    this.flushTimer = setInterval(() => void this.flushAll(), FLUSH_INTERVAL_MS);
    this.flushTimer.unref?.();
  }

  private attach(session: AgentSession) {
    session.setFlushHook(() => void this.flushSession(session).catch(() => {}));
    this.sessions.set(session.id, session);
    return session;
  }

  async getOrLoad(id: string): Promise<AgentSession | null> {
    const existing = this.sessions.get(id);
    if (existing) return existing;
    // Two concurrent callers (snapshot/SSE + POST /messages) must never build two AgentSessions
    // for one id: the run would emit on an instance nobody subscribed to, and both instances
    // would write the same seq range.
    const inFlight = this.loads.get(id);
    if (inFlight) return inFlight;
    const load = this.loadSession(id).finally(() => this.loads.delete(id));
    this.loads.set(id, load);
    return load;
  }

  private async loadSession(id: string): Promise<AgentSession | null> {
    const row = await repo.getSession(id);
    if (!row) return null;
    const events = await repo.getEvents(id, 0, SNAPSHOT_EVENT_LIMIT);
    const attachedFiles = await listAttachedFiles(id);
    const concurrent = this.sessions.get(id);
    if (concurrent) return concurrent;
    const session = new AgentSession(row);
    session.conversation = eventsToConversation(events);
    session.attachedFiles = attachedFiles;
    session.applyContextState(readContextState(events));
    session.applyRetryState(readRetryState(events));
    session.modeContextId = modeContextIdFromEvents(events);
    return this.attach(session);
  }

  async create(input: {
    workspace: string;
    providerId?: string | null;
    modelId?: string | null;
    comboId?: string | null;
    taskMode?: TaskMode | null;
    modeId?: string | null;
    customAgent?: string | null;
    title?: string;
    contextWindow?: number | null;
    /** Automation that started this chat, so the sidebar and the automation page can link it. */
    scheduleId?: string | null;
    /** Channel conversation that owns this chat, so the agent hides in-app tools. */
    channelId?: string | null;
  }) {
    const id = newSessionId();
    const providerId = input.providerId ?? (await repo.getSetting("default_provider"));
    const modelId = input.modelId ?? (await repo.getSetting("default_model"));
    const comboRaw =
      input.comboId === undefined ? await repo.getSetting(DEFAULT_COMBO_KEY) : input.comboId;
    let comboId = comboRaw && comboRaw.trim() ? comboRaw : null;
    if (comboId && !(await findCombo(comboId))) comboId = null;
    const taskMode = normalizeTaskMode(input.taskMode);
    const mode = input.modeId ? await getMode(input.modeId).catch(() => null) : null;
    const modeId = mode?.id ?? null;
    let customAgent: string | null = null;
    if (mode?.agentAvailable) {
      customAgent = mode.agent;
    } else if (typeof input.customAgent === "string" && input.customAgent.trim()) {
      customAgent = (await getCustomAgent(input.customAgent.trim())).name;
    }
    let contextWindow = input.contextWindow ?? null;
    if (contextWindow == null && providerId && modelId) {
      const models = await getModels(providerId).catch(() => []);
      contextWindow = models.find((model) => model.id === modelId)?.contextWindow ?? null;
    }
    await repo.createSession({
      id,
      title: input.title?.trim() || "New chat",
      workspace: input.workspace,
      providerId,
      modelId,
      comboId,
      taskMode,
      modeId,
      customAgent,
      scheduleId: input.scheduleId ?? null,
      channelId: input.channelId ?? null,
      contextWindow,
    });
    const row = (await repo.getSession(id))!;
    const session = this.attach(new AgentSession(row));
    publish({ type: "session_created", sessionId: id });
    this.broadcastList().catch(() => {});
    return session;
  }

  async list(): Promise<SessionSummary[]> {
    const rows = await repo.listSessions(400);
    return rows.map((row) => {
      const live = this.sessions.get(row.id);
      return {
        id: row.id,
        title: live?.title ?? row.title,
        workspace: live?.workspace ?? row.workspace,
        status: live?.status ?? row.status,
        providerId: live?.providerId ?? row.provider_id,
        modelId: live?.modelId ?? row.model_id,
        comboId: live?.comboId ?? row.combo_id ?? null,
        taskMode: live?.taskMode ?? normalizeTaskMode(row.task_mode),
        modeId: live?.modeId ?? row.mode_id ?? null,
        customAgent: live?.customAgent ?? row.custom_agent ?? null,
        teamId: live?.teamId ?? row.team_id ?? null,
        scheduleId: live?.scheduleId ?? row.schedule_id ?? null,
        channelId: live?.channelId ?? row.channel_id ?? null,
        createdAt: row.created_at,
        updatedAt: live?.updatedAt ?? row.updated_at,
        totalTokens: live?.usage.total ?? row.total_tokens,
        contextWindow: live?.contextWindow ?? row.context_window,
        archived: live?.archived ?? row.archived === 1,
      };
    });
  }

  async setArchived(id: string, archived: boolean) {
    const session = await this.getOrLoad(id);
    if (!session) return null;
    session.archived = archived;
    session.updatedAt = Date.now();
    await repo.updateSession(id, { archived: archived ? 1 : 0 });
    session.attachedFiles = await listAttachedFiles(id);
    await this.broadcastList();
    return session.snapshot();
  }

  /** Full-text search across every session's event log. */
  async search(query: string, limit = 60, sessionId?: string) {
    const q = query.trim();
    if (!q) return [];
    const rows = await repo.searchEvents(q, Math.min(limit * 5, 500), sessionId);
    const results: {
      sessionId: string;
      title: string;
      messageId: string | null;
      role: "user" | "assistant" | "tool";
      snippet: string;
      ts: number;
      seq: number;
    }[] = [];
    const seen = new Set<string>();
    const toolMaps = new Map<string, Map<string, string>>();
    const eventsCache = new Map<string, Awaited<ReturnType<typeof repo.getEvents>>>();
    const visibleCache = new Map<string, Set<string>>();
    const lower = q.toLowerCase();

    const eventsFor = async (sid: string) => {
      let events = eventsCache.get(sid);
      if (!events) {
        events = await repo.getEvents(sid, 0, SNAPSHOT_EVENT_LIMIT);
        eventsCache.set(sid, events);
      }
      return events;
    };

    const visibleFor = async (sid: string) => {
      let visible = visibleCache.get(sid);
      if (!visible) {
        visible = new Set(materialize(await eventsFor(sid)).filter((message) => !message.superseded).map((message) => message.id));
        visibleCache.set(sid, visible);
      }
      return visible;
    };

    for (const row of rows) {
      let payload: any;
      try {
        payload = JSON.parse(row.data);
      } catch {
        continue;
      }
      let text = "";
      let messageId: string | null = null;
      let role: "user" | "assistant" | "tool" = "assistant";
      switch (row.type) {
        case "user_message":
          text = String(payload.text ?? "");
          messageId = payload.messageId ?? null;
          role = "user";
          break;
        case "text_delta":
        case "reasoning_delta":
          text = String(payload.text ?? "");
          messageId = payload.messageId ?? null;
          break;
        case "tool_call":
          text = `${payload.name ?? ""} ${payload.args ?? ""}`;
          messageId = payload.messageId ?? null;
          break;
        case "tool_result": {
          text = String(payload.output ?? "");
          role = "tool";
          let map = toolMaps.get(row.session_id);
          if (!map) {
            map = new Map();
            const events = await eventsFor(row.session_id);
            for (const event of events) {
              if (event.type !== "tool_call") continue;
              try {
                const call = JSON.parse(event.data);
                if (call.toolCallId && call.messageId) map.set(call.toolCallId, call.messageId);
              } catch {}
            }
            toolMaps.set(row.session_id, map);
          }
          messageId = map.get(payload.toolCallId) ?? null;
          break;
        }
        default:
          continue;
      }
      if (!text) continue;
      if (role !== "user" && messageId && !(await visibleFor(row.session_id)).has(messageId)) continue;
      const index = text.toLowerCase().indexOf(lower);
      if (index < 0) continue;
      const start = Math.max(0, index - 70);
      const end = Math.min(text.length, index + q.length + 110);
      const snippet = `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ").trim()}${end < text.length ? "…" : ""}`;
      const key =
        row.type === "tool_call" || row.type === "tool_result"
          ? `${row.session_id}:tool:${payload.toolCallId ?? row.seq}`
          : `${row.session_id}:${messageId ?? row.seq}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({
        sessionId: row.session_id,
        title: row.title,
        messageId,
        role,
        snippet,
        ts: row.ts,
        seq: row.seq,
      });
      if (results.length >= limit) break;
    }
    return results;
  }

  async broadcastList() {
    publish({ type: "sessions", sessions: await this.list() });
  }

  /** Start (or enqueue onto) a run for this session. Returns immediately — work is background. */
  async start(id: string, text: string, attachments: Attachment[] = [], context?: unknown) {
    const session = await this.getOrLoad(id);
    if (!session) throw new Error(`Session not found: ${id}`);
    if (session.teamId) {
      throw new Error("This is a multi-agent chat. Send the message to a team agent instead.");
    }
    const resolved = await resolvePromptContext(context);
    const attached = resolved.items.length ? { items: resolved.items, text: resolved.text } : undefined;
    if (session.running) {
      session.queueMessage(text, attachments, false, true, attached);
      this.armMemoryTimer(id);
      return { queued: true, queue: session.queueSnapshot() };
    }
    session.running = true;
    try {
      const opts = await this.resolveOptions(session);
      session.queueMessage(text, attachments, false, false, attached);
      this.armMemoryTimer(id);
      const agent = new Agent(session, opts);
      agent
        .run()
        .catch((err) => log.error(`agent crashed: ${(err as Error).message}`))
        .finally(() => {
          this.snapshotCache.delete(session.id);
          void this.flushSession(session).catch(() => {});
          void this.broadcastList().catch(() => {});
        });
      return { queued: false };
    } catch (err) {
      session.running = false;
      session.emit({ type: "error", message: (err as Error).message });
      session.setStatus("error");
      await this.flushSession(session).catch(() => {});
      throw err;
    }
  }

  /**
   * A user message (new or queued) starts the chat's memory-agent idle timer. The import is
   * dynamic so the memory agent stays out of the session hot path until a message arrives.
   */
  private armMemoryTimer(id: string) {
    void import("../memory/agent/manager.ts")
      .then(({ memoryAgentManager }) => memoryAgentManager.noteUserInput(id))
      .catch(() => {});
  }

  /** Provider/model/effort resolution shared by the main agent, retry and the memory agent. */
  async resolveOptions(session: AgentSession) {
    const providerId = session.providerId ?? (await repo.getSetting("default_provider"));
    const modelId = session.modelId ?? (await repo.getSetting("default_model"));
    if (!providerId || !modelId) {
      throw new Error("No model configured. Open Settings → Models, choose a provider and model, then try again.");
    }
    const provider = await resolveProvider(providerId);
    let models: ModelInfo[] = await getModels(providerId);
    let model = models.find((m) => m.id === modelId);
    if (!model) {
      model = { id: modelId, name: modelId, contextWindow: session.contextWindow, vision: null };
    }
    const missing = [
      model.contextWindow == null ? "context limit" : null,
      model.maxOutput == null ? "output limit" : null,
      model.vision == null ? "vision support" : null,
    ].filter(Boolean);
    if (missing.length) {
      throw new Error(
        `Model “${modelId}” is missing required metadata (${missing.join(", ")}). Open Settings → Models and fill it in before using this model.`,
      );
    }
    if (session.comboId && !(await findCombo(session.comboId))) {
      // The combo was deleted while this chat was open: fall back to the global chain.
      session.comboId = null;
      await repo.updateSession(session.id, { combo_id: null }).catch(() => {});
    }
    const failover = await buildFailoverState(provider, model, session.comboId);
    const active = failover.chain[failover.index];
    const activeProvider = active.provider;
    const activeModel = active.model;
    if (activeModel.contextWindow && activeModel.contextWindow !== session.contextWindow) {
      session.contextWindow = activeModel.contextWindow;
      await repo.updateSession(session.id, { context_window: activeModel.contextWindow }).catch(() => {});
    }
    const reasoningSetting = (await repo.getSetting("reasoning_effort")) ?? "default";
    const reasoningAllowed = activeProvider.isCustom ? Boolean(activeProvider.reasoningEnabled) : true;
    const providerEffort = activeProvider.reasoningEffort?.trim();
    const reasoningEffort = reasoningAllowed
      ? providerEffort && providerEffort !== "default"
        ? providerEffort
        : reasoningSetting
      : null;
    const tempRaw = await repo.getSetting("temperature");
    const temperature = tempRaw !== null && tempRaw !== "" ? Number(tempRaw) : null;
    // The per-model output limit is the single source of truth for max output tokens.
    const maxTokens = activeModel.maxOutput ?? null;
    let mode: ModeView | null = null;
    if (session.modeId) {
      mode = await getMode(session.modeId).catch(() => null);
      if (!mode) {
        // The mode was deleted while this chat was open: keep the conversation, drop the mode.
        session.modeId = null;
        session.modeContextId = null;
        await repo.updateSession(session.id, { mode_id: null }).catch(() => {});
      }
    }
    let agentName = session.customAgent;
    if (mode?.agentAvailable) agentName = mode.agent;
    else if (mode && session.customAgent === mode.agent) agentName = null;
    if (agentName !== session.customAgent) {
      session.customAgent = agentName;
      await repo.updateSession(session.id, { custom_agent: agentName }).catch(() => {});
    }
    let systemPrompt: string | null = null;
    let allowedTools: string[] | null = null;
    if (agentName) {
      try {
        const custom = await getCustomAgent(agentName);
        systemPrompt = await readCustomAgentPrompt(custom.name);
        allowedTools = custom.tools;
      } catch (err) {
        throw new Error(
          `Custom agent “${agentName}” is unavailable: ${(err as Error).message} Recreate it or start a new chat.`,
        );
      }
    }
    return {
      provider: activeProvider,
      model: activeModel,
      failover,
      taskMode: session.taskMode,
      mode,
      customAgent: agentName,
      systemPrompt,
      allowedTools,
      reasoningEffort,
      temperature: Number.isFinite(temperature as number) ? temperature : null,
      maxTokens: Number.isFinite(maxTokens as number) ? maxTokens : null,
      channel: Boolean(session.channelId),
    };
  }

  async snapshot(id: string) {
    const session = await this.getOrLoad(id);
    if (!session) return null;
    session.attachedFiles = await listAttachedFiles(id);
    const cached = this.snapshotCache.get(id);
    let messages: MessageView[];
    if (cached && cached.seq === session.seq) {
      messages = cached.messages;
    } else {
      const persisted = await repo.getEvents(id, 0, SNAPSHOT_EVENT_LIMIT);
      messages = materialize(withPendingTail(persisted, session.pending));
      this.snapshotCache.set(id, { seq: session.seq, messages });
    }
    return { session: session.snapshot(), messages, lastSeq: session.seq, persistedSeq: session.persistedSeq };
  }

  async abort(id: string) {
    const session = await this.getOrLoad(id);
    if (!session) return false;
    cancelSessionUserInputs(id);
    session.abort();
    killSessionShells(id);
    session.setStatus("aborted");
    session.flushDeltas();
    await this.flushSession(session).catch(() => {});
    return true;
  }

  async removeQueued(id: string, queueId: string) {
    const session = await this.getOrLoad(id);
    if (!session) throw new Error("Session not found.");
    return session.removeQueued(queueId);
  }

  /**
   * Resume a stopped run from its existing conversation. No user message is appended: the model
   * continues from the last user/tool state, exactly where the stop interrupted it.
   */
  async continue(id: string) {
    const session = await this.getOrLoad(id);
    if (!session) throw new Error("Session not found.");
    if (!(await loadContinueEnabled())) {
      throw new Error("Continue after stop is turned off in Settings → Preferences.");
    }
    if (session.running) throw new Error("Wait for the current response to finish before continuing.");
    if (!isContinuableStatus(session.status)) {
      throw new Error("This chat is not stopped; there is nothing to continue.");
    }
    if (!session.conversation.some((message) => message.role === "user")) {
      throw new Error("There is no conversation to continue.");
    }

    const opts = await this.resolveOptions(session);
    repairConversationForContinue(session.conversation);
    session.emit({ type: "continued" });
    session.running = true;
    session.setStatus("running");
    session.queueMessage("", [], true, false);

    const agent = new Agent(session, opts);
    agent
      .run()
      .catch((err) => log.error(`agent crashed: ${(err as Error).message}`))
      .finally(() => {
        this.snapshotCache.delete(session.id);
        void this.flushSession(session).catch(() => {});
        void this.broadcastList().catch(() => {});
      });
    return { ok: true };
  }

  /** Re-run the latest user turn without appending a duplicate user message. */
  async retry(id: string) {
    const session = await this.getOrLoad(id);
    if (!session) throw new Error("Session not found.");
    if (session.running) throw new Error("Wait for the current response to finish before retrying.");

    await this.flushSession(session, true);
    const events = await repo.getEvents(id, 0, SNAPSHOT_EVENT_LIMIT);
    let lastUser: (typeof events)[number] | undefined;
    for (let i = events.length - 1; i >= 0; i--) {
      if (events[i].type === "user_message") {
        lastUser = events[i];
        break;
      }
    }
    if (!lastUser) throw new Error("There is no user message to retry.");

    let payload: { messageId?: string; text?: string; attachments?: Attachment[] } = {};
    try {
      payload = JSON.parse(lastUser.data);
    } catch {}
    if (!payload.messageId) throw new Error("Could not read the last user message.");

    const opts = await this.resolveOptions(session);
    session.conversation = eventsToConversation(events.filter((event) => event.seq < lastUser.seq));
    const modeBlock = modeContextFor(events, payload.messageId);
    session.appendUserContent(
      payload.text ?? "",
      payload.attachments ?? [],
      memoryContextFor(events, payload.messageId),
      modeBlock?.text ?? "",
      contextAttachmentFor(events, payload.messageId),
    );
    session.emit({ type: "retry", userMessageId: payload.messageId });
    session.setStatus("running");
    session.running = true;
    session.queueMessage(payload.text ?? "", payload.attachments ?? [], true, false);

    const agent = new Agent(session, opts);
    agent
      .run()
      .catch((err) => log.error(`agent crashed: ${(err as Error).message}`))
      .finally(() => {
        this.snapshotCache.delete(session.id);
        void this.flushSession(session).catch(() => {});
        void this.broadcastList().catch(() => {});
      });
    return { queued: false };
  }

  /** Clone a session's persisted event log into a new, independent session. */
  async fork(id: string) {
    const source = await this.getOrLoad(id);
    if (!source) throw new Error("Session not found.");
    await this.flushSession(source, true);

    const events = await repo.getEvents(id, 0, SNAPSHOT_EVENT_LIMIT);
    const sourceAttachments = await listAttachedFiles(id);
    const newId = newSessionId();
    const title = `Fork of ${source.title}`;
    await repo.createSession({
      id: newId,
      title,
      workspace: source.workspace,
      providerId: source.providerId,
      modelId: source.modelId,
      comboId: source.comboId,
      taskMode: source.taskMode,
      modeId: source.modeId,
      customAgent: source.customAgent,
      contextWindow: source.contextWindow,
    });

    const lastSeq = events.length ? events[events.length - 1].seq : 0;
    if (events.length) {
      await db.flush(
        newId,
        events.map((event) => ({ seq: event.seq, type: event.type, data: event.data, ts: event.ts })),
        lastSeq,
        { status: "idle", title, tokens: source.usage },
      );
    }

    await copyAttachedFiles(
      newId,
      sourceAttachments.map((file) => ({ id: file.id, path: file.path, createdAt: file.createdAt })),
    );

    const row = (await repo.getSession(newId))!;
    const session = this.attach(new AgentSession(row));
    session.conversation = eventsToConversation(events);
    session.attachedFiles = await listAttachedFiles(newId);
    session.modeContextId = modeContextIdFromEvents(events);
    session.seq = lastSeq;
    session.persistedSeq = lastSeq;
    publish({ type: "session_created", sessionId: newId });
    await this.broadcastList();
    return session.snapshot();
  }

  /** Remove all events, or selected user turns (user message + following assistant work). */
  async clear(id: string, opts: { all?: boolean; turnIds?: string[] }) {
    const session = await this.getOrLoad(id);
    if (!session) throw new Error("Session not found.");
    if (session.running) throw new Error("Stop the agent before clearing the conversation.");
    session.clearQueue();
    await this.flushSession(session, true);

    const oldLast = session.seq;
    const events = await repo.getEvents(id, 0, SNAPSHOT_EVENT_LIMIT);
    const ranges: { start: number; end: number }[] = [];

    if (opts.all) {
      if (oldLast > 0) ranges.push({ start: 0, end: oldLast + 1 });
    } else {
      const turnIds = new Set(opts.turnIds ?? []);
      if (!turnIds.size) throw new Error("Select at least one turn to clear.");
      const starts: number[] = [];
      for (let index = 0; index < events.length; index++) {
        const event = events[index];
        if (event.type !== "user_message" && event.type !== "message_start") continue;
        let messageId: unknown;
        try {
          messageId = JSON.parse(event.data).messageId;
        } catch {
          continue;
        }
        if (!turnIds.has(String(messageId))) continue;
        // Injected blocks recorded before a user message belong to that turn.
        let start = event.seq;
        if (event.type === "user_message") {
          for (let previousIndex = index - 1; previousIndex >= 0; previousIndex--) {
            const previous = events[previousIndex];
            if (previous.type !== "memory_context" && previous.type !== "mode_context") break;
            try {
              if (JSON.parse(previous.data).messageId !== messageId) break;
              start = previous.seq;
            } catch {
              break;
            }
          }
        }
        starts.push(start);
      }
      if (!starts.length) throw new Error("No matching turns found.");
      for (const start of starts) {
        const next = events.find((event) => event.type === "user_message" && event.seq > start);
        ranges.push({ start, end: next ? next.seq : oldLast + 1 });
      }
    }

    if (ranges.length) await repo.deleteEvents(id, ranges);

    session.resetAfterClear();
    session.status = "idle";
    session.seq = oldLast;
    session.emit({ type: "cleared", all: Boolean(opts.all), turnIds: opts.turnIds ?? [] });

    const remaining = await repo.getEvents(id, 0, SNAPSHOT_EVENT_LIMIT);
    session.conversation = eventsToConversation(remaining);
    await this.flushSession(session, true);
    this.snapshotCache.delete(id);
    await this.broadcastList();
    return this.snapshot(id);
  }

  async exportSession(id: string) {
    const session = await this.getOrLoad(id);
    if (!session) throw new Error("Session not found.");
    await this.flushSession(session, true);
    const events = await repo.getEvents(id, 0, SNAPSHOT_EVENT_LIMIT);
    return {
      version: 1,
      exportedAt: Date.now(),
      session: {
        title: session.title,
        workspace: session.workspace,
        providerId: session.providerId,
        modelId: session.modelId,
        comboId: session.comboId,
        taskMode: session.taskMode,
        modeId: session.modeId,
        customAgent: session.customAgent,
        contextWindow: session.contextWindow,
        archived: session.archived,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
        usage: session.usage,
      },
      events: events.map((event) => {
        let data: unknown = {};
        try {
          data = JSON.parse(event.data);
        } catch {}
        return { seq: event.seq, type: event.type, data, ts: event.ts };
      }),
    };
  }

  async importSession(input: any) {
    const source = input?.session;
    const rawEvents = input?.events;
    if (!source || !Array.isArray(rawEvents)) throw new Error("Invalid chat file.");
    const workspace =
      typeof source.workspace === "string" && source.workspace.trim()
        ? source.workspace.trim()
        : (await repo.getSetting("default_workspace")) ?? process.cwd();
    const baseTitle = typeof source.title === "string" && source.title.trim() ? source.title.trim() : "Imported chat";
    const title = `${baseTitle} (imported)`;
    const id = newSessionId();
    const customAgent =
      typeof source.customAgent === "string" && source.customAgent.trim()
        ? await getCustomAgent(source.customAgent.trim()).then(
            (agent) => agent.name,
            () => null,
          )
        : null;

    await repo.createSession({
      id,
      title,
      workspace,
      providerId: typeof source.providerId === "string" ? source.providerId : null,
      modelId: typeof source.modelId === "string" ? source.modelId : null,
      comboId: typeof source.comboId === "string" ? source.comboId : null,
      taskMode: normalizeTaskMode(source.taskMode),
      modeId: typeof source.modeId === "string" ? source.modeId : null,
      customAgent,
      contextWindow: typeof source.contextWindow === "number" ? source.contextWindow : null,
    });

    const rows = rawEvents
      .filter((event: any) => event && typeof event.type === "string" && event.data !== undefined)
      .slice(0, 500_000)
      .map((event: any, index: number) => ({
        seq: index + 1,
        type: event.type,
        data: typeof event.data === "string" ? event.data : JSON.stringify(event.data),
        ts: typeof event.ts === "number" ? event.ts : Date.now(),
      }));

    if (rows.length) {
      const usage = source.usage && typeof source.usage === "object" ? source.usage : {};
      await db.flush(id, rows, rows.length, {
        status: "idle",
        title,
        tokens: {
          prompt: Number(usage.prompt) || 0,
          completion: Number(usage.completion) || 0,
          total: Number(usage.total) || 0,
        },
      });
    }

    await copyAttachedFiles(id, attachedSeedsFromEvents(rows));

    const row = (await repo.getSession(id))!;
    const session = this.attach(new AgentSession(row));
    session.conversation = eventsToConversation(rows);
    session.attachedFiles = await listAttachedFiles(id);
    session.modeContextId = modeContextIdFromEvents(rows);
    session.seq = rows.length;
    session.persistedSeq = rows.length;
    publish({ type: "session_created", sessionId: id });
    await this.broadcastList();
    return session.snapshot();
  }

  async update(
    id: string,
    patch: {
      title?: string;
      workspace?: string;
      providerId?: string | null;
      modelId?: string | null;
      comboId?: string | null;
      taskMode?: TaskMode | null;
      modeId?: string | null;
      customAgent?: string | null;
    },
  ) {
    const session = await this.getOrLoad(id);
    if (!session) return null;
    const dbPatch: Parameters<typeof repo.updateSession>[1] = {};
    if (patch.title) {
      session.setTitle(patch.title);
      dbPatch.title = patch.title;
    }
    if (patch.workspace) {
      session.workspace = patch.workspace;
      dbPatch.workspace = patch.workspace;
    }
    if (patch.providerId !== undefined) {
      session.providerId = patch.providerId;
      dbPatch.provider_id = patch.providerId;
    }
    if (patch.modelId !== undefined) {
      session.modelId = patch.modelId;
      dbPatch.model_id = patch.modelId;
    }
    if (patch.comboId !== undefined) {
      const comboId = patch.comboId && (await findCombo(patch.comboId)) ? patch.comboId : null;
      session.comboId = comboId;
      dbPatch.combo_id = comboId;
    } else if (patch.providerId !== undefined || patch.modelId !== undefined) {
      // Choosing a model explicitly overrides the combo chain for this chat.
      session.comboId = null;
      dbPatch.combo_id = null;
    }
    if (patch.customAgent !== undefined) {
      const next = patch.customAgent ? (await getCustomAgent(patch.customAgent)).name : null;
      session.customAgent = next;
      dbPatch.custom_agent = next;
    }
    if (patch.taskMode !== undefined) {
      session.taskMode = normalizeTaskMode(patch.taskMode);
      dbPatch.task_mode = session.taskMode;
    }
    if (patch.modeId !== undefined) {
      const previousMode = session.modeId ? await getMode(session.modeId).catch(() => null) : null;
      const nextMode = patch.modeId ? await getMode(patch.modeId).catch(() => null) : null;
      session.modeId = nextMode?.id ?? null;
      session.modeContextId = null;
      dbPatch.mode_id = session.modeId;
      if (nextMode?.agentAvailable) {
        session.customAgent = nextMode.agent;
        dbPatch.custom_agent = nextMode.agent;
      } else if (previousMode?.agent && session.customAgent === previousMode.agent) {
        session.customAgent = null;
        dbPatch.custom_agent = null;
      }
    }
    if (patch.providerId !== undefined || patch.modelId !== undefined) {
      if (session.providerId && session.modelId) {
        const models = await getModels(session.providerId).catch(() => []);
        const model = models.find((m) => m.id === session.modelId);
        if (model) {
          session.contextWindow = model.contextWindow ?? null;
          dbPatch.context_window = model.contextWindow ?? null;
        }
      }
    }
    if (Object.keys(dbPatch).length) await repo.updateSession(id, dbPatch);
    session.attachedFiles = await listAttachedFiles(id);
    await this.flushSession(session).catch(() => {});
    await this.broadcastList();
    return session.snapshot();
  }

  async delete(id: string) {
    const session = this.sessions.get(id);
    session?.abort();
    killSessionShells(id);
    this.sessions.delete(id);
    this.snapshotCache.delete(id);
    cancelSessionUserInputs(id);
    await repo.deleteSession(id);
    await deleteSessionAttachedFiles(id);
    await deleteSessionTodos(id);
    void import("../memory/agent/manager.ts")
      .then(({ memoryAgentManager }) => memoryAgentManager.forget(id))
      .catch(() => {});
    publish({ type: "session_deleted", sessionId: id });
    await this.broadcastList();
    return true;
  }

  async flushSession(session: AgentSession, force = false) {
    session.flushDeltas();
    const statusChanged = this.lastPersistedStatus.get(session.id) !== session.status;
    if (!session.pending.length && !statusChanged && !force) return;
    // Keep the rows in RAM until the write commits: a snapshot taken during the write must
    // still see them, otherwise its lastSeq would point past events the client never got.
    const pendingRows = session.pending.slice();
    const rows = mergeRows(pendingRows);
    const flushed = new Set(pendingRows);
    const lastSeq = pendingRows.length ? pendingRows[pendingRows.length - 1].seq : session.persistedSeq;
    try {
      await db.flush(session.id, rows, lastSeq, {
        status: session.status,
        title: session.title,
        tokens: { ...session.usage, context: session.contextTokens },
      });
      session.pending = session.pending.filter((row) => !flushed.has(row));
      session.persistedSeq = Math.max(session.persistedSeq, lastSeq);
      this.lastPersistedStatus.set(session.id, session.status);
    } catch (err) {
      log.error(`flush failed for ${session.id}: ${(err as Error).message}`);
      throw err;
    }
  }

  async flushAll() {
    await Promise.all([...this.sessions.values()].map((s) => this.flushSession(s).catch(() => {})));
  }

  async shutdown() {
    if (this.flushTimer) clearInterval(this.flushTimer);
    await this.flushAll();
    for (const session of this.sessions.values()) killSessionShells(session.id);
  }

  live(id: string) {
    return this.sessions.get(id) ?? null;
  }
}

export const manager = new SessionManager();
export type { SessionRow };
