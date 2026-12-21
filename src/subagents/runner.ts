import { executeTool, getTool, killSessionShells, toolSpecs, type ToolExecution } from "../tools/index.ts";
import { composioToolNames } from "../composio/tools.ts";
import { mcpToolNames } from "../mcp/manager.ts";
import type { ToolContext } from "../tools/types.ts";
import type { ChatMessage, ModelInfo, ProviderConfig } from "../providers/types.ts";
import type { FailoverState } from "../failover/types.ts";
import { providerEventFromChunk } from "../failover/index.ts";
import { streamWithRetry } from "../retry/index.ts";
import { newId } from "../util/ids.ts";
import { loadContextSettings, manageContext } from "../context/index.ts";
import { buildMemoryContext } from "../memory/index.ts";
import type { SubAgentRun } from "./run.ts";

export interface SubAgentRunnerInput {
  provider: ProviderConfig;
  model: ModelInfo;
  failover?: FailoverState;
  reasoningEffort?: string | null;
  temperature?: number | null;
  maxTokens?: number | null;
  systemPrompt: string;
  task: string;
  context?: string;
  allowedTools: string[];
  /** Connected Composio toolkits this sub-agent may use. */
  connectorToolkits?: string[];
  /** MCP servers this sub-agent may use. */
  mcpServers?: string[];
  /** Persistent memory is shared with this run (settings: memory + sub-agents). */
  memory?: boolean;
}

interface AccumulatedToolCall {
  id: string;
  name: string;
  args: string;
}

function buildUserMessage(task: string, context?: string): string {
  if (!context) return task;
  return `Context from the main conversation:\n${context}\n\n---\nTask:\n${task}`;
}

/**
 * Run a sub-agent's own ReAct loop. The final answer is the only thing returned to the caller;
 * reasoning and tool traffic stay inside this run's event log.
 */
export async function runSubAgent(run: SubAgentRun, input: SubAgentRunnerInput): Promise<string> {
  const allowed = new Set(input.allowedTools);
  const connectorToolkits = new Set(input.connectorToolkits ?? []);
  const mcpServers = new Set(input.mcpServers ?? []);
  const memory = input.memory === true;
  // Memory is a global capability: when the user shares it with sub-agents the tool is granted
  // even if this agent's stored allow-list predates it.
  if (memory) allowed.add("memory_search");
  const specs = toolSpecs({ vision: input.model.vision }, allowed, connectorToolkits, mcpServers, { memory });
  for (const name of composioToolNames(connectorToolkits)) allowed.add(name);
  for (const name of mcpToolNames(mcpServers)) allowed.add(name);
  const toolsTokens = Math.ceil(JSON.stringify(specs).length / 4);
  const contextSettings = await loadContextSettings().catch(() => null);
  if (!run.contextWindow && input.model.contextWindow) run.contextWindow = input.model.contextWindow;
  const contextMethod = contextSettings?.method ?? "off";
  const contextThreshold =
    contextMethod === "compaction"
      ? (contextSettings?.compactThreshold ?? null)
      : contextMethod === "sliding"
        ? (contextSettings?.slidingThreshold ?? null)
        : null;
  const memoryContext = memory ? await buildMemoryContext().catch(() => "") : "";
  const taskMessage = buildUserMessage(input.task, input.context);
  let messages: ChatMessage[] = [
    { role: "system", content: input.systemPrompt },
    { role: "user", content: memoryContext ? `${taskMessage}\n\n${memoryContext}` : taskMessage },
    ...run.conversation,
  ];

  while (true) {
    if (run.controller.signal.aborted) throw new DOMException("Aborted", "AbortError");

    const managed = await manageContext({
      sessionId: run.sessionId,
      parentKind: "subagent",
      parentId: run.id,
      messages: messages.slice(1),
      system: input.systemPrompt,
      contextWindow: run.contextWindow,
      workspace: run.workspace,
      provider: input.provider,
      model: input.model,
      failover: input.failover,
      reasoningEffort: input.reasoningEffort ?? null,
      temperature: input.temperature ?? null,
      maxTokens: input.maxTokens ?? null,
      toolsTokens,
      signal: run.controller.signal,
      emit: (event) => run.emit(event),
      settings: contextSettings ?? undefined,
    });
    if (managed.changed) messages = [messages[0], ...managed.messages];
    run.contextTokens = managed.afterTokens;
    run.contextBeforeTokens = managed.beforeTokens;
    run.contextBusy = false;
    if (managed.changed && managed.method) run.contextAction = managed.method;
    const lastContext = managed.changed && managed.method
      ? {
          action: managed.method,
          beforeTokens: managed.beforeTokens,
          afterTokens: managed.afterTokens,
          at: Date.now(),
          runId: managed.runId,
        }
      : undefined;
    run.emit({
      type: "context_usage",
      tokens: managed.afterTokens,
      contextWindow: run.contextWindow,
      method: contextMethod,
      threshold: contextThreshold,
      beforeTokens: managed.beforeTokens,
      afterTokens: managed.afterTokens,
      action: managed.changed ? managed.method : "none",
      busy: false,
      runId: managed.runId,
      ...(lastContext ? { last: lastContext } : {}),
    });

    let messageId = newId("msg");
    run.emit({ type: "message_start", messageId, role: "assistant" });

    const assistantText: string[] = [];
    const acc = new Map<number, AccumulatedToolCall>();
    let finishReason: string | null = null;

    const stream = streamWithRetry({
      provider: input.provider,
      model: input.model.id,
      failover: input.failover,
      messages,
      tools: specs,
      reasoningEffort: input.reasoningEffort ?? null,
      temperature: input.temperature ?? null,
      maxTokens: input.maxTokens ?? null,
      signal: run.controller.signal,
      label: `subagent/${run.subAgent}`,
    });

    for await (const chunk of stream) {
      switch (chunk.type) {
        case "retry_notice":
          run.emit({
            type: "provider_retry",
            retryId: chunk.retryId,
            messageId,
            attempt: chunk.attempt,
            delayMs: chunk.delayMs,
            errorClass: chunk.errorClass,
            message: chunk.message,
            discardPartial: chunk.discardPartial,
          });
          if (chunk.discardPartial) {
            run.emit({ type: "message_end", messageId, finishReason: "retry" });
            messageId = newId("msg");
            run.emit({ type: "message_start", messageId, role: "assistant" });
            assistantText.length = 0;
            acc.clear();
            finishReason = null;
          }
          break;
        case "provider_active":
        case "provider_failover":
          run.emit(providerEventFromChunk(chunk));
          input.provider = chunk.provider;
          input.model = chunk.model;
          input.maxTokens = chunk.model.maxOutput ?? input.maxTokens ?? null;
          if (chunk.model.contextWindow) run.contextWindow = chunk.model.contextWindow;
          if (chunk.type === "provider_failover" && chunk.discardPartial) {
            run.emit({ type: "message_end", messageId, finishReason: "retry" });
            messageId = newId("msg");
            run.emit({ type: "message_start", messageId, role: "assistant" });
            assistantText.length = 0;
            acc.clear();
            finishReason = null;
          }
          break;
        case "text":
          assistantText.push(chunk.text);
          run.delta("text", messageId, chunk.text);
          break;
        case "reasoning":
          run.delta("reasoning", messageId, chunk.text);
          break;
        case "tool_call": {
          const current = acc.get(chunk.index) ?? { id: "", name: "", args: "" };
          if (chunk.id && !current.id) current.id = chunk.id;
          if (chunk.name) {
            if (!current.name) current.name = chunk.name;
            else if (chunk.name !== current.name && chunk.name.startsWith(current.name)) current.name = chunk.name;
          }
          if (chunk.arguments) current.args += chunk.arguments;
          acc.set(chunk.index, current);
          break;
        }
        case "usage":
          run.addUsage(chunk.usage);
          run.emit({
            type: "usage",
            promptTokens: chunk.usage.promptTokens,
            completionTokens: chunk.usage.completionTokens,
            totalTokens: chunk.usage.totalTokens,
            cachedTokens: chunk.usage.cachedTokens,
            contextWindow: run.contextWindow,
            contextTokens: run.contextTokens,
          });
          break;
        case "finish":
          finishReason = chunk.reason;
          break;
      }
    }

    run.emit({ type: "message_end", messageId, finishReason });
    run.flushDeltas();

    const calls: AccumulatedToolCall[] = [...acc.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, call]) => ({ id: call.id || newId("call"), name: call.name, args: call.args || "{}" }))
      .filter((call) => call.name);

    const assistantMessage: ChatMessage = {
      role: "assistant",
      content: assistantText.join(""),
      ...(calls.length
        ? {
            tool_calls: calls.map((call) => ({
              id: call.id,
              type: "function" as const,
              function: { name: call.name, arguments: call.args || "{}" },
            })),
          }
        : {}),
    };
    if (assistantMessage.content || calls.length) {
      messages.push(assistantMessage);
      run.conversation.push(assistantMessage);
    }

    if (!calls.length) return assistantText.join("").trim();

    for (const call of calls) {
      run.emit({ type: "tool_call", messageId, toolCallId: call.id, name: call.name, args: call.args });
    }

    const results = await executeCalls(run, input, calls, allowed, mcpServers);
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i];
      const res = results[i].result;
      run.emit({
        type: "tool_result",
        toolCallId: call.id,
        name: call.name,
        output: res.output,
        isError: Boolean(res.isError),
        durationMs: results[i].durationMs,
      });
      const toolMessage: ChatMessage = { role: "tool", tool_call_id: call.id, content: res.output };
      messages.push(toolMessage);
      run.conversation.push(toolMessage);
      if (res.images?.length) {
        const imageMessage: ChatMessage = {
          role: "user",
          content: [
            { type: "text", text: `Image returned by ${call.name}:` },
            ...res.images.map((url: string) => ({ type: "image_url" as const, image_url: { url } })),
          ],
        };
        messages.push(imageMessage);
        run.conversation.push(imageMessage);
      }
    }
  }
}

async function executeCalls(
  run: SubAgentRun,
  input: SubAgentRunnerInput,
  calls: AccumulatedToolCall[],
  allowed: Set<string>,
  mcpServers: Set<string>,
): Promise<ToolExecution[]> {
  const ctxFor = (call: AccumulatedToolCall): ToolContext => ({
    workspace: run.workspace,
    sessionId: run.id,
    signal: run.controller.signal,
    model: {
      vision: input.model.vision,
      tools: input.model.tools,
      reasoning: input.model.reasoning,
      contextWindow: run.contextWindow,
    },
    onProgress: (chunk, stream) => run.toolProgress(call.id, stream, chunk),
    emit: (event) => run.emit(event),
    mcpServers,
  });

  const out: ToolExecution[] = [];
  const allReadOnly = calls.every((call) => allowed.has(call.name) && getTool(call.name)?.readOnly);
  if (allReadOnly && calls.length > 1) {
    const { mapLimit } = await import("../util/async.ts");
    return mapLimit(calls, 8, (call) => {
      if (!allowed.has(call.name)) return Promise.resolve(denied(call));
      return executeTool(call.name, call.id, call.args, ctxFor(call));
    });
  }

  for (const call of calls) {
    if (!allowed.has(call.name)) {
      out.push(denied(call));
      continue;
    }
    if (run.controller.signal.aborted) {
      out.push({ name: call.name, callId: call.id, args: {}, result: { output: "Aborted before execution", isError: true }, durationMs: 0 });
      continue;
    }
    out.push(await executeTool(call.name, call.id, call.args, ctxFor(call)));
  }
  return out;
}

function denied(call: AccumulatedToolCall): ToolExecution {
  return {
    name: call.name,
    callId: call.id,
    args: {},
    result: { output: `Tool “${call.name}” is not available to this sub-agent.`, isError: true },
    durationMs: 0,
  };
}

export function disposeSubAgentShells(runId: string) {
  killSessionShells(runId);
}
