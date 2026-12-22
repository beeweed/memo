import { api } from "./api.ts";
import type {
  AttachedFile,
  ContextLast,
  FailoverStateView,
  MessageView,
  PromptContextItem,
  QueuedPrompt,
  RetryAttempt,
  RetryNotice,
  SessionMeta,
  SpeechClip,
  SessionStatus,
  Snapshot,
  TaskMode,
  ToolCallView,
  UserInputState,
} from "./types.ts";

interface StoredEvent {
  seq: number;
  type: string;
  data: string;
  ts: number;
}

type Listener = () => void;

export interface SessionStreamOptions {
  /** Snapshot loader; defaults to the main session endpoint. */
  load?: (id: string) => Promise<Snapshot>;
  /** Base path whose `/:id/events` endpoint streams the run. */
  eventsBase?: string;
}

/**
 * Owns one session's live view: snapshot on open, then SSE deltas applied at most once per
 * animation frame. The server is the source of truth — a refresh only re-reads the snapshot.
 * The same class powers sub-agent runs through `SessionStreamOptions`.
 */
export class SessionStream {
  id = "";
  messages: MessageView[] = [];
  lastSeq = 0;
  status: SessionStatus = "idle";
  title = "";
  workspace = "";
  providerId: string | null = null;
  modelId: string | null = null;
  customAgent: string | null = null;
  comboId: string | null = null;
  taskMode: TaskMode = "default";
  modeId: string | null = null;
  contextWindow: number | null = null;
  archived = false;
  createdAt = 0;
  updatedAt = 0;
  persistedSeq = 0;
  running = false;
  queued = 0;
  queuedMessages: QueuedPrompt[] = [];
  attachedFiles: AttachedFile[] = [];
  usage = { prompt: 0, completion: 0, total: 0 };
  contextTokens = 0;
  contextBeforeTokens = 0;
  contextBusy = false;
  contextAction: "compaction" | "sliding" | null = null;
  contextLast: ContextLast | null = null;
  retryNotice: RetryNotice | null = null;
  /** `/` context chips that arrived before their user message. */
  private pendingContext: PromptContextItem[] = [];
  /** Every retry in the current turn, oldest first. */
  retryHistory: RetryAttempt[] = [];
  /** Combo/fallback state for the current turn. */
  failover: FailoverStateView | null = null;
  loading = true;
  error: string | null = null;

  private loadSnapshot: (id: string) => Promise<Snapshot>;
  private eventsBase: string;
  private listeners = new Set<Listener>();
  private byId = new Map<string, MessageView>();
  private tools = new Map<string, ToolCallView>();
  private es: EventSource | null = null;
  private frame = 0;
  private disposed = false;
  private openToken = 0;

  constructor(options: SessionStreamOptions = {}) {
    this.loadSnapshot = options.load ?? ((id) => api.snapshot(id));
    this.eventsBase = options.eventsBase ?? "/api/sessions";
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() {
    for (const fn of this.listeners) fn();
  }

  /** Coalesce all mutations in a frame into a single React render. */
  private schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.notify();
    });
  }

  async open(id: string) {
    const token = ++this.openToken;
    this.id = id;
    this.loading = true;
    this.notify();
    try {
      const snap = await this.loadSnapshot(id);
      if (this.disposed || token !== this.openToken) return;
      this.applySnapshot(snap.session, snap.messages, snap.lastSeq);
      this.loading = false;
      this.notify();
      this.connect();
    } catch (err) {
      if (this.disposed || token !== this.openToken) return;
      this.loading = false;
      this.error = (err as Error).message;
      this.notify();
    }
  }

  private applySnapshot(meta: SessionMeta, messages: MessageView[], lastSeq: number) {
    this.pendingContext = [];
    this.messages = messages;
    this.lastSeq = lastSeq;
    this.status = meta.status;
    this.title = meta.title;
    this.workspace = meta.workspace;
    this.providerId = meta.providerId;
    this.modelId = meta.modelId;
    this.customAgent = meta.customAgent ?? null;
    this.comboId = meta.comboId ?? null;
    this.taskMode = meta.taskMode ?? "default";
    this.modeId = meta.modeId ?? null;
    this.contextWindow = meta.contextWindow;
    this.archived = meta.archived;
    this.createdAt = meta.createdAt;
    this.updatedAt = meta.updatedAt;
    this.persistedSeq = meta.persistedSeq;
    this.running = meta.running;
    this.queuedMessages = meta.queuedMessages ?? [];
    this.queued = meta.queued;
    this.attachedFiles = meta.attachedFiles ?? [];
    this.usage = meta.usage;
    this.contextTokens = meta.contextTokens ?? 0;
    this.contextBeforeTokens = meta.contextBeforeTokens ?? 0;
    this.contextBusy = meta.contextBusy ?? false;
    this.contextAction = meta.contextAction ?? null;
    this.contextLast = meta.contextLast ?? null;
    this.retryNotice = meta.retry?.active ? { ...meta.retry.active, at: Date.now() } : null;
    this.retryHistory = meta.retry?.attempts ?? [];
    const failover = meta.retry?.failover ?? null;
    const comboMatches = failover?.mode === "combo" && failover.comboId === (meta.comboId ?? null);
    const primaryMatches =
      failover?.mode !== "combo" &&
      failover?.chain[0]?.providerId === meta.providerId &&
      failover?.chain[0]?.modelId === meta.modelId;
    this.failover = failover && (comboMatches || primaryMatches) ? failover : null;
    this.byId.clear();
    this.tools.clear();
    for (const m of messages) {
      this.byId.set(m.id, m);
      for (const t of m.toolCalls ?? []) this.tools.set(t.id, t);
    }
  }

  /** Apply a server-returned session patch (workspace/model changes) without re-snapshotting. */
  applySession(meta: SessionMeta) {
    const chainChanged =
      (meta.comboId ?? null) !== this.comboId || meta.providerId !== this.providerId || meta.modelId !== this.modelId;
    this.status = meta.status;
    this.title = meta.title;
    this.workspace = meta.workspace;
    this.providerId = meta.providerId;
    this.modelId = meta.modelId;
    this.customAgent = meta.customAgent ?? null;
    this.comboId = meta.comboId ?? null;
    this.taskMode = meta.taskMode ?? "default";
    this.modeId = meta.modeId ?? null;
    this.contextWindow = meta.contextWindow;
    this.archived = meta.archived;
    this.createdAt = meta.createdAt;
    this.updatedAt = meta.updatedAt;
    this.persistedSeq = meta.persistedSeq;
    this.running = meta.running;
    this.queuedMessages = meta.queuedMessages ?? [];
    this.queued = meta.queued;
    this.attachedFiles = meta.attachedFiles ?? this.attachedFiles;
    this.usage = meta.usage;
    this.contextTokens = meta.contextTokens ?? 0;
    this.contextBeforeTokens = meta.contextBeforeTokens ?? 0;
    this.contextBusy = meta.contextBusy ?? false;
    this.contextAction = meta.contextAction ?? null;
    this.contextLast = meta.contextLast ?? null;
    this.retryNotice = meta.retry?.active ? { ...meta.retry.active, at: Date.now() } : null;
    this.retryHistory = meta.retry?.attempts ?? [];
    this.failover = meta.retry?.failover ?? null;
    // A changed combo/model invalidates the previous run's active candidate.
    if (chainChanged) this.failover = null;
    this.notify();
  }

  private connect() {
    this.closeStream();
    const es = new EventSource(`${this.eventsBase}/${this.id}/events?after=${this.lastSeq}`);
    this.es = es;
    es.onmessage = (msg) => {
      try {
        this.onEvent(JSON.parse(msg.data) as StoredEvent);
      } catch {
        /* ignore malformed frame */
      }
    };
    es.addEventListener("reset", () => {
      // Server could not serve the exact tail (merged rows); re-read the snapshot.
      es.close();
      this.es = null;
      void this.open(this.id);
    });
    es.onerror = () => {
      // EventSource reconnects on its own with the server's retry hint.
    };
  }

  private closeStream() {
    if (this.es) {
      this.es.close();
      this.es = null;
    }
  }

  /** Replace one message by id, keeping object identity fresh for memoized rows. */
  private updateTool(call: ToolCallView) {
    const owner = this.messages.find((m) => m.toolCalls?.some((t) => t.id === call.id));
    if (!owner) return;
    this.update(owner.id, (message) => ({
      toolCalls: (message.toolCalls ?? []).map((t) => (t.id === call.id ? { ...call } : t)),
    }));
  }

  private update(id: string, patch: (message: MessageView) => Partial<MessageView>) {
    const message = this.byId.get(id);
    if (!message) return;
    const index = this.messages.findIndex((m) => m.id === id);
    if (index === -1) return;
    const next: MessageView = { ...message, ...patch(message) };
    this.messages = [...this.messages.slice(0, index), next, ...this.messages.slice(index + 1)];
    this.byId.set(id, next);
  }

  private onEvent(ev: StoredEvent) {
    if (ev.seq <= this.lastSeq) return;
    this.lastSeq = ev.seq;
    let payload: any;
    try {
      payload = JSON.parse(ev.data);
    } catch {
      return;
    }

    const closeReasoning = (message: MessageView): Partial<MessageView> =>
      message.reasoningStartedAt != null && message.reasoningEndedAt == null ? { reasoningEndedAt: ev.ts } : {};

    switch (ev.type) {
      case "status": {
        const previous = this.status;
        this.status = payload.status;
        if (payload.status !== "running") {
          this.contextBusy = false;
          this.retryNotice = null;
        }
        if (previous === "running" && payload.status !== "running") {
          // Generation ended without a message_end (abort or failure): close the open turn.
          for (const message of [...this.messages]) {
            if (message.role === "assistant" && !message.done) {
              this.update(message.id, (m) => ({
                done: true,
                aborted: payload.status === "aborted" || payload.status === "idle",
                endedAt: ev.ts,
                ...closeReasoning(m),
              }));
            }
          }
        }
        break;
      }
      case "continued": {
        let start = 0;
        for (let i = this.messages.length - 1; i >= 0; i--) {
          if (this.messages[i].role === "user") {
            start = i + 1;
            break;
          }
        }
        for (const message of this.messages.slice(start)) {
          if (message.aborted) this.update(message.id, () => ({ aborted: false }));
        }
        break;
      }
      case "title":
        this.title = payload.title;
        break;
      case "context_attachment": {
        this.pendingContext = Array.isArray(payload.items) ? (payload.items as PromptContextItem[]) : [];
        break;
      }
      case "user_message": {
        this.retryNotice = null;
        this.retryHistory = [];
        this.failover = null;
        const context = this.pendingContext;
        this.pendingContext = [];
        const message: MessageView = {
          id: payload.messageId,
          role: "user",
          text: payload.text ?? "",
          done: true,
          createdAt: ev.ts,
          attachments: payload.attachments ?? [],
          ...(context.length ? { context } : {}),
        };
        this.messages = [...this.messages, message];
        this.byId.set(message.id, message);
        break;
      }
      case "team_message": {
        this.retryNotice = null;
        this.retryHistory = [];
        this.failover = null;
        const message: MessageView = {
          id: payload.messageId,
          role: "user",
          text: payload.text ?? "",
          done: true,
          createdAt: ev.ts,
          fromAgentId: payload.fromAgentId,
          fromName: payload.fromName,
        };
        this.messages = [...this.messages, message];
        this.byId.set(message.id, message);
        break;
      }
      case "message_start": {
        const message: MessageView = {
          id: payload.messageId,
          role: "assistant",
          text: "",
          reasoning: "",
          done: false,
          createdAt: ev.ts,
          toolCalls: [],
        };
        this.messages = [...this.messages, message];
        this.byId.set(message.id, message);
        break;
      }
      case "queue":
        this.queuedMessages = payload.items ?? [];
        this.queued = this.queuedMessages.length;
        break;
      case "cleared":
        this.retryNotice = null;
        this.retryHistory = [];
        this.closeStream();
        void this.open(this.id);
        break;
      case "retry": {
        this.retryNotice = null;
        this.retryHistory = [];
        this.failover = null;
        const superseded: string[] = [];
        for (let i = this.messages.length - 1; i >= 0; i--) {
          const message = this.messages[i];
          if (message.role === "user") break;
          if (message.role === "assistant") superseded.push(message.id);
        }
        for (const id of superseded) {
          this.update(id, (message) => ({
            superseded: true,
            done: true,
            endedAt: message.endedAt ?? ev.ts,
            ...closeReasoning(message),
          }));
        }
        break;
      }
      case "provider_retry": {
        const attempt: RetryAttempt = {
          retryId: String(payload.retryId ?? `legacy_${ev.seq}`),
          messageId: String(payload.messageId ?? ""),
          attempt: Number(payload.attempt ?? 0) || 0,
          delayMs: Number(payload.delayMs ?? 0) || 0,
          errorClass: String(payload.errorClass ?? "unknown"),
          message: String(payload.message ?? ""),
          discardPartial: Boolean(payload.discardPartial),
          at: Date.now(),
        };
        this.retryNotice = { ...attempt, remainingMs: attempt.delayMs };
        this.retryHistory = [...this.retryHistory, attempt].slice(-50);
        this.update(attempt.messageId, (message) => ({
          retries: [...(message.retries ?? []), attempt],
        }));
        if (payload.discardPartial) {
          this.update(payload.messageId, (message) => ({
            superseded: true,
            done: true,
            endedAt: ev.ts,
            ...closeReasoning(message),
          }));
        }
        break;
      }
      case "provider_active":
        this.failover = {
          activeProviderId: payload.providerId ?? null,
          activeProviderName: payload.providerName ?? null,
          activeModelId: payload.modelId ?? null,
          activeModelName: payload.modelName ?? null,
          mode: payload.mode ?? "normal",
          comboId: payload.comboId ?? null,
          comboName: payload.comboName ?? null,
          comboLogo: payload.comboLogo ?? null,
          chain: payload.chain ?? [],
          activeIndex: Number(payload.index ?? 0) || 0,
          hops: this.failover?.hops ?? [],
        };
        break;
      case "provider_failover": {
        const hop = {
          fromProviderId: payload.fromProviderId ?? "",
          fromProviderName: payload.fromProviderName ?? "",
          fromModelId: payload.fromModelId ?? "",
          fromModelName: payload.fromModelName ?? "",
          providerId: payload.providerId ?? "",
          providerName: payload.providerName ?? "",
          modelId: payload.modelId ?? "",
          modelName: payload.modelName ?? "",
          errorClass: payload.errorClass ?? "unknown",
          message: payload.message ?? "",
          discardPartial: Boolean(payload.discardPartial),
          at: ev.ts,
        };
        this.failover = {
          activeProviderId: payload.providerId ?? null,
          activeProviderName: payload.providerName ?? null,
          activeModelId: payload.modelId ?? null,
          activeModelName: payload.modelName ?? null,
          mode: payload.mode ?? "fallback",
          comboId: payload.comboId ?? null,
          comboName: payload.comboName ?? null,
          comboLogo: payload.comboLogo ?? null,
          chain: payload.chain ?? [],
          activeIndex: Number(payload.index ?? 0) || 0,
          hops: [...(this.failover?.hops ?? []), hop].slice(-20),
        };
        break;
      }
      case "text_delta":
        this.retryNotice = null;
        this.update(payload.messageId, (message) => ({
          text: message.text + (payload.text ?? ""),
          ...closeReasoning(message),
        }));
        break;
      case "reasoning_delta":
        this.retryNotice = null;
        this.update(payload.messageId, (message) => ({
          reasoning: (message.reasoning ?? "") + (payload.text ?? ""),
          reasoningStartedAt: message.reasoningStartedAt ?? ev.ts,
        }));
        break;
      case "tool_call": {
        this.retryNotice = null;
        const call: ToolCallView = { id: payload.toolCallId, name: payload.name, args: payload.args ?? "", status: "running" };
        this.tools.set(call.id, call);
        this.update(payload.messageId, (message) => ({
          toolCalls: [...(message.toolCalls ?? []), call],
          ...closeReasoning(message),
        }));
        break;
      }
      case "tool_result": {
        const call = this.tools.get(payload.toolCallId);
        if (!call) break;
        call.status = payload.isError ? "error" : "done";
        call.output = payload.output ?? "";
        call.durationMs = payload.durationMs ?? 0;
        const owner = this.messages.find((m) => m.toolCalls?.some((t) => t.id === call.id));
        if (owner) {
          this.update(owner.id, (message) => ({
            toolCalls: (message.toolCalls ?? []).map((t) => (t.id === call.id ? { ...call } : t)),
          }));
        }
        break;
      }
      case "subagent_run": {
        const call = this.tools.get(payload.toolCallId);
        if (!call) break;
        call.subAgentRunId = payload.runId;
        call.subAgentName = payload.agent;
        this.updateTool(call);
        break;
      }
      case "acp_run": {
        const call = this.tools.get(payload.toolCallId);
        if (!call) break;
        call.acpRunId = payload.runId;
        call.acpAgentName = payload.agent;
        call.acpAgentLogo = payload.logoUrl ?? null;
        this.updateTool(call);
        break;
      }
      case "speech": {
        const clip: SpeechClip = {
          id: payload.id,
          mode: payload.mode === "reply" ? "reply" : "tool",
          url: payload.url,
          path: payload.path ?? null,
          text: payload.text ?? "",
          voice: payload.voice ?? "",
          durationMs: Number(payload.durationMs ?? 0) || 0,
          sizeBytes: Number(payload.sizeBytes ?? 0) || 0,
          autoPlay: Boolean(payload.autoPlay),
          toolCallId: payload.toolCallId,
        };
        const owner = [...this.messages].reverse().find((message) => message.role === "assistant");
        if (!owner) break;
        if (owner.speech?.some((existing) => existing.id === clip.id)) break;
        this.update(owner.id, (message) => ({ speech: [...(message.speech ?? []), clip] }));
        break;
      }
      case "attached_files": {
        const files = (payload.files ?? []) as AttachedFile[];
        const merged = new Map(this.attachedFiles.map((file) => [file.id, file]));
        for (const file of files) merged.set(file.id, file);
        this.attachedFiles = [...merged.values()];
        const call = this.tools.get(payload.toolCallId);
        if (call) {
          call.attachedFiles = files;
          this.updateTool(call);
        }
        break;
      }
      case "user_input_request": {
        const call = this.tools.get(payload.toolCallId);
        if (!call) break;
        const input: UserInputState = {
          requestId: payload.requestId,
          toolCallId: payload.toolCallId,
          kind: payload.kind,
          status: "pending",
          createdAt: payload.createdAt ?? ev.ts,
          items: payload.items,
          questions: payload.questions,
          plan: payload.plan,
        };
        call.userInput = input;
        this.updateTool(call);
        break;
      }
      case "user_input_response": {
        const call = this.tools.get(payload.toolCallId);
        if (!call?.userInput) break;
        call.userInput = {
          ...call.userInput,
          status: payload.status,
          values: payload.values,
          answers: payload.answers,
        };
        this.updateTool(call);
        break;
      }
      case "mcp_connect": {
        const call = this.tools.get(payload.toolCallId);
        if (!call) break;
        call.mcp = {
          id: payload.server?.id ?? "",
          name: payload.server?.name ?? "",
          kind: payload.server?.kind === "local" ? "local" : "remote",
          logo: payload.server?.logo ?? null,
          url: payload.url ?? call.mcp?.url ?? null,
          status: payload.status,
          message: payload.message,
        };
        this.updateTool(call);
        break;
      }
      case "connector_connect": {
        const call = this.tools.get(payload.toolCallId);
        if (!call) break;
        call.connector = {
          slug: payload.connector?.slug ?? "",
          name: payload.connector?.name ?? "",
          logo: payload.connector?.logo ?? null,
          appUrl: payload.connector?.appUrl ?? null,
          url: payload.url ?? call.connector?.url ?? null,
          status: payload.status,
          connectedAccountId: payload.connectedAccountId ?? null,
          message: payload.message,
        };
        this.updateTool(call);
        break;
      }
      case "message_end":
        // A "retry" end only closes the discarded attempt; keep the retry notice until it succeeds.
        if (payload.finishReason !== "retry") this.retryNotice = null;
        this.update(payload.messageId, (message) => ({
          done: true,
          endedAt: ev.ts,
          ...(payload.finishReason === "retry" ? { superseded: true } : {}),
          ...closeReasoning(message),
        }));
        break;
      case "context_usage":
        this.contextTokens = Number(payload.tokens ?? 0);
        if (payload.beforeTokens != null) this.contextBeforeTokens = Number(payload.beforeTokens);
        if (payload.contextWindow) this.contextWindow = payload.contextWindow;
        if (payload.busy != null) this.contextBusy = Boolean(payload.busy);
        if (payload.action === "compaction" || payload.action === "sliding") this.contextAction = payload.action;
        else if (payload.action === "none") this.contextBusy = false;
        if (payload.last) this.contextLast = payload.last as ContextLast;
        break;
      case "context":
        if (payload.beforeTokens != null) {
          this.contextBeforeTokens = Number(payload.beforeTokens);
          this.contextTokens = Number(payload.beforeTokens);
        }
        this.contextBusy = payload.action === "compacting" || payload.action === "sliding";
        if (payload.method === "compaction" || payload.method === "sliding") this.contextAction = payload.method;
        break;
      case "context_compacted":
        this.contextTokens = Number(payload.afterTokens ?? this.contextTokens);
        this.contextBeforeTokens = Number(payload.beforeTokens ?? this.contextBeforeTokens);
        this.contextBusy = false;
        this.contextAction = "compaction";
        this.contextLast = {
          action: "compaction",
          beforeTokens: Number(payload.beforeTokens ?? this.contextBeforeTokens),
          afterTokens: Number(payload.afterTokens ?? this.contextTokens),
          at: ev.ts,
          runId: typeof payload.runId === "string" ? payload.runId : undefined,
        };
        break;
      case "context_sliding":
        this.contextTokens = Number(payload.afterTokens ?? this.contextTokens);
        this.contextBeforeTokens = Number(payload.beforeTokens ?? this.contextBeforeTokens);
        this.contextBusy = false;
        this.contextAction = "sliding";
        this.contextLast = {
          action: "sliding",
          beforeTokens: Number(payload.beforeTokens ?? this.contextBeforeTokens),
          afterTokens: Number(payload.afterTokens ?? this.contextTokens),
          at: ev.ts,
        };
        break;
      case "usage":
        this.usage = {
          prompt: payload.promptTokens > 0 ? payload.promptTokens : this.usage.prompt,
          completion: this.usage.completion + (payload.completionTokens ?? 0),
          total:
            this.usage.total +
            (payload.totalTokens ?? (payload.promptTokens ?? 0) + (payload.completionTokens ?? 0)),
        };
        if (payload.contextWindow) this.contextWindow = payload.contextWindow;
        if (payload.contextTokens != null) this.contextTokens = Number(payload.contextTokens);
        break;
      case "error": {
        this.retryNotice = null;
        const last = this.messages[this.messages.length - 1];
        if (last?.role === "assistant")
          this.update(last.id, (message) => ({ error: payload.message, done: true, endedAt: ev.ts, ...closeReasoning(message) }));
        else
          this.messages = [
            ...this.messages,
            { id: `err_${ev.seq}`, role: "assistant", text: "", done: true, createdAt: ev.ts, endedAt: ev.ts, error: payload.message },
          ];
        break;
      }
      default:
        break;
    }
    this.schedule();
  }

  dispose() {
    this.disposed = true;
    this.openToken++;
    this.closeStream();
    if (this.frame) cancelAnimationFrame(this.frame);
    this.listeners.clear();
  }
}
