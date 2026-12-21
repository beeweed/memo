/** Shared types for Mythopus's OpenAI-compatible provider layer. */

export type ProviderKind = "openai" | "ollama" | "custom";

export interface ModelInfo {
  id: string;
  name?: string;
  contextWindow?: number | null;
  maxOutput?: number | null;
  /** USD per 1M input tokens */
  inputPrice?: number | null;
  /** USD per 1M output tokens */
  outputPrice?: number | null;
  vision?: boolean | null;
  reasoning?: boolean | null;
  tools?: boolean | null;
  source?: "auto" | "manual" | "fallback" | "catalog" | "override";
}

export interface ProviderDef {
  id: string;
  name: string;
  baseUrl: string;
  kind?: ProviderKind;
  requiresKey: boolean;
  local?: boolean;
  docsUrl?: string;
  description?: string;
  /** Static headers a provider requires on every request. */
  headers?: Record<string, string>;
  /** Model discovery URL (defaults to `${base}/models`). */
  modelsUrl?: (baseUrl: string) => string;
  /** Extra body fields merged into every chat completion request. */
  extraBody?: Record<string, unknown>;
  fallbackModels?: ModelInfo[];
  /** Key used to look up metadata in the models.dev catalog. */
  metaKey?: string | null;
  /** Strip a trailing `/v1` from the base URL when building the models URL. */
  authHeader?: (apiKey: string) => Record<string, string>;
}

export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiKey?: string | null;
  kind?: ProviderKind;
  modelsUrl?: string | null;
  headers?: Record<string, string> | null;
  isCustom?: boolean;
  enabled?: boolean;
  /** Whether the provider accepts a reasoning effort value. Built-ins are always allowed. */
  reasoningEnabled?: boolean;
  /** Provider-specific effort; falls back to the global setting when empty. */
  reasoningEffort?: string | null;
}

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "auto" | "low" | "high" } };

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedTokens?: number;
  reasoningTokens?: number;
}

/** Why a provider request failed. Used to decide whether a retry can help. */
export type ProviderErrorClass =
  | "network"
  | "timeout"
  | "rate_limit"
  | "server"
  | "auth"
  | "invalid_request"
  | "context_length"
  | "quota"
  | "aborted"
  | "unknown";

export interface ProviderChainItem {
  providerId: string;
  providerName: string;
  modelId: string;
  modelName: string;
}

export type StreamChunk =
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "tool_call"; index: number; id?: string; name?: string; arguments?: string }
  | { type: "usage"; usage: Usage }
  | { type: "finish"; reason: string | null }
  /**
   * Emitted by the retry layer between two attempts. The consumer must stop rendering the
   * current assistant message when `discardPartial` is true, then continue on a fresh one.
   */
  | {
      type: "retry_notice";
      /** Groups every attempt of one model request. */
      retryId: string;
      attempt: number;
      delayMs: number;
      errorClass: ProviderErrorClass;
      message: string;
      discardPartial: boolean;
    }
  /**
   * The candidate that will serve the request. Emitted once per model call when a combo or
   * fallback chain is active, so the UI can show the real provider even after a refresh.
   */
  | {
      type: "provider_active";
      provider: ProviderConfig;
      model: ModelInfo;
      index: number;
      total: number;
      mode: "normal" | "fallback" | "combo";
      comboId?: string | null;
      comboName?: string | null;
      comboLogo?: string | null;
      chain: ProviderChainItem[];
    }
  /** A provider failed and the next candidate in the combo/fallback chain took over. */
  | {
      type: "provider_failover";
      provider: ProviderConfig;
      model: ModelInfo;
      fromProviderId: string;
      fromProviderName: string;
      fromModelId: string;
      fromModelName: string;
      index: number;
      total: number;
      mode: "normal" | "fallback" | "combo";
      comboId?: string | null;
      comboName?: string | null;
      comboLogo?: string | null;
      chain: ProviderChainItem[];
      errorClass: ProviderErrorClass;
      message: string;
      discardPartial: boolean;
    };

export interface ChatRequest {
  provider: ProviderConfig;
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: string | null;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  extraBody?: Record<string, unknown>;
}

export class ProviderError extends Error {
  status: number;
  body: string;
  constructor(message: string, status = 0, body = "") {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.body = body;
  }
}
