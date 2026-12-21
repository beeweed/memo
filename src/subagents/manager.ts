import { db } from "../db/index.ts";
import { repo } from "../db/repo.ts";
import { publish } from "../session/bus.ts";
import { eventsToConversation, materialize, readContextState, withPendingTail, type MessageView } from "../session/events.ts";
import { readRetryState } from "../session/retryState.ts";
import { killSessionShells } from "../tools/index.ts";
import { mergeRows } from "../session/session.ts";
import { newId } from "../util/ids.ts";
import { createLogger } from "../util/logger.ts";
import { SubAgentRun, type SubAgentRunRow } from "./run.ts";
import { runSubAgent, type SubAgentRunnerInput } from "./runner.ts";
import { getSubAgent, readSubAgentPrompt, subAgentOutputPath, writeSubAgentOutput } from "./store.ts";
import { allowedToolNames } from "./tools.ts";
import { resolveProvider, getModels } from "../providers/service.ts";
import { subAgentToolkitSlugs } from "../composio/catalog.ts";
import { mcpSubAgentServerIds } from "../mcp/manager.ts";
import { loadMemorySettings } from "../memory/index.ts";
import { isContinuableStatus, loadContinueEnabled, repairConversationForContinue } from "../continue/index.ts";

const log = createLogger("subagents");
const FLUSH_INTERVAL_MS = 2000;
const EVENT_LIMIT = 200_000;

export interface SubAgentRunSummary {
  id: string;
  subAgent: string;
  sessionId: string | null;
  task: string;
  status: string;
  background: boolean;
  outputPath: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SubAgentRunResult {
  output: string;
  isError: boolean;
  outputPath: string | null;
}

class SubAgentManager {
  private runs = new Map<string, SubAgentRun>();
  /** Original launch input, kept so a stopped run can resume without losing its tools or context. */
  private inputs = new Map<string, SubAgentRunnerInput>();
  /** One in-flight load per run id: concurrent callers must share one SubAgentRun. */
  private loads = new Map<string, Promise<SubAgentRun | null>>();
  private flushTimer: NodeJS.Timeout | null = null;
  private lastPersistedStatus = new Map<string, string>();

  async init() {
    const rows = await db.all<{ id: string }>("SELECT id FROM sub_agent_runs WHERE status = 'running'");
    if (rows.length) {
      await db.exec("UPDATE sub_agent_runs SET status = 'interrupted', updated_at = ? WHERE status = 'running'", [Date.now()]);
      log.info(`marked ${rows.length} sub-agent run(s) as interrupted after restart`);
    }
    this.flushTimer = setInterval(() => void this.flushAll(), FLUSH_INTERVAL_MS);
    this.flushTimer.unref?.();
  }

  private attach(run: SubAgentRun) {
    run.setFlushHook(() => void this.flushRun(run).catch(() => {}));
    this.runs.set(run.id, run);
    return run;
  }

  async createRun(input: {
    subAgent: string;
    sessionId: string | null;
    task: string;
    workspace: string;
    providerId: string | null;
    modelId: string | null;
    contextWindow: number | null;
    background: boolean;
  }): Promise<SubAgentRun> {
    const id = newId("run");
    const now = Date.now();
    await db.exec(
      `INSERT INTO sub_agent_runs(id,sub_agent,session_id,task,status,workspace,provider_id,model_id,context_window,output_path,background,created_at,updated_at,last_seq,persisted_seq)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0,0)`,
      [
        id,
        input.subAgent,
        input.sessionId,
        input.task,
        "running",
        input.workspace,
        input.providerId,
        input.modelId,
        input.contextWindow,
        null,
        input.background ? 1 : 0,
        now,
        now,
      ],
    );
    const row = (await db.get<SubAgentRunRow>("SELECT * FROM sub_agent_runs WHERE id = ?", [id]))!;
    const run = this.attach(new SubAgentRun(row));
    this.publishRun(run);
    return run;
  }

  async getOrLoad(id: string): Promise<SubAgentRun | null> {
    const existing = this.runs.get(id);
    if (existing) return existing;
    const inFlight = this.loads.get(id);
    if (inFlight) return inFlight;
    const load = this.loadRun(id).finally(() => this.loads.delete(id));
    this.loads.set(id, load);
    return load;
  }

  private async loadRun(id: string): Promise<SubAgentRun | null> {
    const row = await db.get<SubAgentRunRow>("SELECT * FROM sub_agent_runs WHERE id = ?", [id]);
    if (!row) return null;
    const events = await db.all<{ seq: number; type: string; data: string; ts: number }>(
      "SELECT seq, type, data, ts FROM sub_agent_events WHERE run_id = ? ORDER BY seq ASC LIMIT ?",
      [id, EVENT_LIMIT],
    );
    const concurrent = this.runs.get(id);
    if (concurrent) return concurrent;
    const run = new SubAgentRun(row);
    run.conversation = eventsToConversation(events);
    run.applyContextState(readContextState(events));
    return this.attach(run);
  }

  async startRun(run: SubAgentRun, input: SubAgentRunnerInput): Promise<SubAgentRunResult> {
    this.inputs.set(run.id, input);
    run.error = null;
    run.running = true;
    run.resetAbortController();
    run.setStatus("running");
    this.publishRun(run);

    let output = "";
    let isError = false;
    let outputPath: string | null = null;

    try {
      output = await runSubAgent(run, input);
      run.setStatus("idle");
      if (run.background) {
        outputPath = await writeSubAgentOutput({ name: run.subAgent, runId: run.id, task: run.task, output });
      }
    } catch (err) {
      const message = (err as Error)?.message ?? String(err);
      const aborted = (err as Error)?.name === "AbortError" || run.controller.signal.aborted;
      isError = true;
      output = aborted ? "Sub-agent run was aborted." : `Sub-agent failed: ${message}`;
      run.error = aborted ? null : message;
      if (!aborted) run.emit({ type: "error", message });
      run.setStatus(aborted ? "aborted" : "error");
      if (run.background) {
        outputPath = await writeSubAgentOutput({
          name: run.subAgent,
          runId: run.id,
          task: run.task,
          output: "",
          error: aborted ? "aborted" : message,
        }).catch(() => null);
      }
    } finally {
      run.running = false;
      if (outputPath) run.outputPath = outputPath;
      run.flushDeltas();
      killSessionShells(run.id);
      await this.flushRun(run, true).catch((err) => log.error(`flush failed for ${run.id}: ${(err as Error).message}`));
      this.publishRun(run);
    }

    return { output, isError, outputPath: outputPath ?? (run.background ? subAgentOutputPath(run.subAgent, run.id) : null) };
  }

  /** Resume a stopped sub-agent run from its stored launch input (or rebuild it from disk). */
  async continue(id: string): Promise<{ ok: boolean }> {
    if (!(await loadContinueEnabled())) {
      throw new Error("Continue after stop is turned off in Settings → Preferences.");
    }
    const run = await this.getOrLoad(id);
    if (!run) throw new Error("Sub-agent run not found.");
    if (run.running) throw new Error("This sub-agent is still running.");
    if (!isContinuableStatus(run.status)) {
      throw new Error("This sub-agent run is not stopped; there is nothing to continue.");
    }
    const input = await this.inputFor(run);
    const events = await db.all<{ seq: number; type: string; data: string; ts: number }>(
      "SELECT seq, type, data, ts FROM sub_agent_events WHERE run_id = ? ORDER BY seq ASC LIMIT ?",
      [run.id, EVENT_LIMIT],
    );
    run.conversation = eventsToConversation(events);
    repairConversationForContinue(run.conversation);
    run.error = null;
    run.emit({ type: "continued" });
    void this.startRun(run, input).catch((err) =>
      log.error(`sub-agent ${run.id} continue crashed: ${(err as Error).message}`),
    );
    return { ok: true };
  }

  private async inputFor(run: SubAgentRun): Promise<SubAgentRunnerInput> {
    const cached = this.inputs.get(run.id);
    if (cached) return cached;
    const agent = await getSubAgent(run.subAgent);
    const systemPrompt = await readSubAgentPrompt(agent.name);
    const providerId = run.providerId ?? (await repo.getSetting("default_provider"));
    const modelId = run.modelId ?? (await repo.getSetting("default_model"));
    if (!providerId || !modelId) {
      throw new Error("No model configured for this sub-agent. Open Settings → Models and choose one.");
    }
    const provider = await resolveProvider(providerId);
    const models = await getModels(providerId);
    const model = models.find((entry) => entry.id === modelId);
    if (!model) throw new Error(`Model “${modelId}” was not found for this provider.`);
    const missing = [
      model.contextWindow == null ? "context limit" : null,
      model.maxOutput == null ? "output limit" : null,
      model.vision == null ? "vision support" : null,
    ].filter(Boolean);
    if (missing.length) {
      throw new Error(
        `Model “${modelId}” is missing required metadata (${missing.join(", ")}). Open Settings → Models and fill it in.`,
      );
    }
    const reasoningSetting = (await repo.getSetting("reasoning_effort")) ?? "default";
    const reasoningAllowed = provider.isCustom ? Boolean(provider.reasoningEnabled) : true;
    const providerEffort = provider.reasoningEffort?.trim();
    const reasoningEffort = reasoningAllowed
      ? providerEffort && providerEffort !== "default"
        ? providerEffort
        : reasoningSetting
      : null;
    const tempRaw = await repo.getSetting("temperature");
    const temperature = tempRaw !== null && tempRaw !== "" ? Number(tempRaw) : null;
    const memorySettings = await loadMemorySettings().catch(() => ({ enabled: true, subagents: false }));
    return {
      provider,
      model,
      reasoningEffort,
      temperature: Number.isFinite(temperature as number) ? temperature : null,
      maxTokens: model.maxOutput ?? null,
      systemPrompt,
      task: run.task,
      context: "",
      allowedTools: allowedToolNames(agent.tools, model.vision),
      connectorToolkits: await subAgentToolkitSlugs().catch(() => []),
      mcpServers: [...(await mcpSubAgentServerIds().catch(() => new Set<string>()))],
      memory: memorySettings.enabled && memorySettings.subagents,
    };
  }

  /** Launch without awaiting — used by background sub-agents. */
  launch(run: SubAgentRun, input: SubAgentRunnerInput): Promise<SubAgentRunResult> {
    return this.startRun(run, input).catch((err) => {
      log.error(`sub-agent ${run.id} crashed: ${(err as Error).message}`);
      return { output: `Sub-agent failed: ${(err as Error).message}`, isError: true, outputPath: null };
    });
  }

  async snapshot(id: string) {
    const run = await this.getOrLoad(id);
    if (!run) return null;
    const persisted = await db.all<{ seq: number; type: string; data: string; ts: number }>(
      "SELECT seq, type, data, ts FROM sub_agent_events WHERE run_id = ? ORDER BY seq ASC LIMIT ?",
      [id, EVENT_LIMIT],
    );
    const rows = withPendingTail(persisted, run.pending);
    const messages: MessageView[] = materialize(rows);
    run.applyRetryState(readRetryState(rows));
    return { session: run.snapshot(), messages, lastSeq: run.seq, persistedSeq: run.persistedSeq };
  }

  async listBySession(sessionId: string): Promise<SubAgentRunSummary[]> {
    const rows = await db.all<SubAgentRunRow>(
      `SELECT id, sub_agent, session_id, task, status, background, output_path, error, created_at, updated_at
       FROM sub_agent_runs WHERE session_id = ? ORDER BY created_at DESC LIMIT 200`,
      [sessionId],
    );
    return rows.map((row) => {
      const live = this.runs.get(row.id);
      return {
        id: row.id,
        subAgent: live?.subAgent ?? row.sub_agent,
        sessionId: row.session_id,
        task: live?.task ?? row.task,
        status: live?.status ?? row.status,
        background: (live?.background ?? row.background === 1) as boolean,
        outputPath: live?.outputPath ?? row.output_path,
        error: live?.error ?? row.error,
        createdAt: row.created_at,
        updatedAt: live?.updatedAt ?? row.updated_at,
      };
    });
  }

  async abort(id: string): Promise<boolean> {
    const run = await this.getOrLoad(id);
    if (!run) return false;
    run.abort();
    run.setStatus("aborted");
    killSessionShells(id);
    await this.flushRun(run, true).catch(() => {});
    this.publishRun(run);
    return true;
  }

  async flushRun(run: SubAgentRun, force = false) {
    run.flushDeltas();
    const statusChanged = this.lastPersistedStatus.get(run.id) !== run.status;
    if (!run.pending.length && !statusChanged && !force) return;
    // Keep the rows in RAM until the write commits so a concurrent snapshot still sees them.
    const pendingRows = run.pending.slice();
    const rows = mergeRows(pendingRows);
    const flushed = new Set(pendingRows);
    const lastSeq = pendingRows.length ? pendingRows[pendingRows.length - 1].seq : run.persistedSeq;
    try {
      await db.flushSubAgent(run.id, rows, lastSeq, {
        status: run.status,
        tokens: run.usage,
        outputPath: run.outputPath,
        error: run.error,
      });
      run.pending = run.pending.filter((row) => !flushed.has(row));
      run.persistedSeq = Math.max(run.persistedSeq, lastSeq);
      this.lastPersistedStatus.set(run.id, run.status);
    } catch (err) {
      log.error(`flush failed for ${run.id}: ${(err as Error).message}`);
      throw err;
    }
  }

  async flushAll() {
    await Promise.all([...this.runs.values()].map((run) => this.flushRun(run).catch(() => {})));
  }

  async shutdown() {
    if (this.flushTimer) clearInterval(this.flushTimer);
    await this.flushAll();
    for (const run of this.runs.values()) killSessionShells(run.id);
  }

  private publishRun(run: SubAgentRun) {
    publish({
      type: "subagent_run",
      sessionId: run.sessionId ?? undefined,
      runId: run.id,
      subAgent: run.subAgent,
      status: run.status,
    });
  }
}

export const subAgentManager = new SubAgentManager();
