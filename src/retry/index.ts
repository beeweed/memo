import { repo } from "../db/repo.ts";
import { streamWithDegradation, type DegradingStreamOptions } from "../agents/stream.ts";
import type { ProviderChainItem, ProviderErrorClass, StreamChunk } from "../providers/types.ts";
import type { FailoverState } from "../failover/types.ts";
import { markProviderFailure, markProviderSuccess } from "../failover/store.ts";
import { createLogger } from "../util/logger.ts";
import { newId } from "../util/ids.ts";

const log = createLogger("retry");

/**
 * Provider retry policy shared by every agent (main, custom, sub-agent, memory, context
 * compaction, and every member of a multi-agent team). A failed model request is retried
 * automatically, so an autonomous run is not lost to a transient provider or network error.
 *
 * The first retry waits 5s, then 10s, 15s, 25s, 30s, 60s and 120s. Once the list is exhausted the
 * last delay repeats, which is what makes `maxAttempts = 0` an infinite retry policy.
 */
export const DEFAULT_RETRY_DELAYS_SECONDS = [5, 10, 15, 25, 30, 60, 120];

export const RETRY_DELAYS_MAX = 20;
export const RETRY_DELAY_MAX_SECONDS = 86_400;
export const RETRY_MAX_ATTEMPTS_LIMIT = 100;

export interface RetrySettings {
  enabled: boolean;
  /** Retry only errors classified as transient. When false, every non-abort error is retried. */
  classifyErrors: boolean;
  /** Delay before retry attempt N, in seconds. The last entry repeats. */
  delaysSeconds: number[];
  /** Retry attempts before giving up; 0 means retry until it succeeds or the run is aborted. */
  maxAttempts: number;
}

export function defaultRetrySettings(): RetrySettings {
  return {
    enabled: true,
    classifyErrors: true,
    delaysSeconds: [...DEFAULT_RETRY_DELAYS_SECONDS],
    maxAttempts: 0,
  };
}

function parseBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true" || text === "1") return true;
    if (text === "false" || text === "0") return false;
  }
  return fallback;
}

function parseNumber(value: unknown): number | null {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim()) return Number(value);
  return null;
}

/** Accepts a JSON array, a comma/space separated string, or an array of numbers. */
export function normalizeRetryDelays(value: unknown): number[] {
  let list: unknown = value;
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) throw new Error("Add at least one retry delay.");
    if (text.startsWith("[")) {
      try {
        list = JSON.parse(text);
      } catch {
        throw new Error("Retry delays must be a JSON array of seconds, for example [5,10,15].");
      }
    } else {
      list = text.split(/[\s,]+/).filter(Boolean);
    }
  }
  if (!Array.isArray(list) || !list.length) throw new Error("Add at least one retry delay.");
  if (list.length > RETRY_DELAYS_MAX) {
    throw new Error(`At most ${RETRY_DELAYS_MAX} retry delays are allowed.`);
  }
  return list.map((entry, index) => {
    const parsed = parseNumber(entry);
    if (parsed === null || !Number.isInteger(parsed) || parsed < 1 || parsed > RETRY_DELAY_MAX_SECONDS) {
      throw new Error(
        `Retry delay #${index + 1} must be a whole number of seconds between 1 and ${RETRY_DELAY_MAX_SECONDS}.`,
      );
    }
    return parsed;
  });
}

export function normalizeRetryMaxAttempts(value: unknown): number {
  const parsed = parseNumber(value);
  if (parsed === null || !Number.isInteger(parsed) || parsed < 0 || parsed > RETRY_MAX_ATTEMPTS_LIMIT) {
    throw new Error(
      `Retry attempts must be a whole number between 0 and ${RETRY_MAX_ATTEMPTS_LIMIT} (0 = retry forever).`,
    );
  }
  return parsed;
}

/** Normalize a settings payload or the stored rows into the shared policy. */
export function normalizeRetrySettings(raw: Record<string, unknown>): RetrySettings {
  const fallback = defaultRetrySettings();
  const read = (...keys: string[]): unknown => {
    for (const key of keys) if (raw[key] !== undefined) return raw[key];
    return undefined;
  };
  let delays = fallback.delaysSeconds;
  try {
    delays = normalizeRetryDelays(read("delaysSeconds", "retry_delays_seconds"));
  } catch {
    delays = fallback.delaysSeconds;
  }
  let maxAttempts = fallback.maxAttempts;
  try {
    const value = read("maxAttempts", "retry_max_attempts");
    maxAttempts =
      value === undefined || value === null || value === "" ? fallback.maxAttempts : normalizeRetryMaxAttempts(value);
  } catch {
    maxAttempts = fallback.maxAttempts;
  }
  return {
    enabled: parseBoolean(read("enabled", "retry_enabled"), fallback.enabled),
    classifyErrors: parseBoolean(read("classifyErrors", "retry_classify_errors"), fallback.classifyErrors),
    delaysSeconds: delays,
    maxAttempts,
  };
}

/** Read the retry policy from the settings table. Invalid stored values fall back to defaults. */
export async function loadRetrySettings(): Promise<RetrySettings> {
  const [enabled, classifyErrors, delays, maxAttempts] = await Promise.all([
    repo.getSetting("retry_enabled"),
    repo.getSetting("retry_classify_errors"),
    repo.getSetting("retry_delays_seconds"),
    repo.getSetting("retry_max_attempts"),
  ]);
  return normalizeRetrySettings({
    retry_enabled: enabled ?? undefined,
    retry_classify_errors: classifyErrors ?? undefined,
    retry_delays_seconds: delays ?? undefined,
    retry_max_attempts: maxAttempts ?? undefined,
  });
}

export interface ProviderErrorInfo {
  class: ProviderErrorClass;
  retryable: boolean;
  status: number;
  message: string;
}

const NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENETDOWN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
]);

const CONTEXT_LENGTH_PATTERN =
  /context length|context_length|context window|maximum context|too many tokens|prompt is too long|reduce the length|max_tokens.*too|token limit/;
const QUOTA_PATTERN = /insufficient_quota|quota exceeded|billing|out of credits|payment required/;

function errorText(err: unknown): string {
  if (!err || typeof err !== "object") return String(err ?? "");
  const value = err as { message?: unknown; body?: unknown };
  const body = typeof value.body === "string" ? value.body : "";
  return `${typeof value.message === "string" ? value.message : ""} ${body}`.trim();
}

/**
 * Classify a provider failure. `aborted` is never retried, and permanent request problems
 * (bad key, bad model, malformed request, context too long) are not retried by default. Everything
 * else — network, timeout, rate limit, quota, 5xx, unknown — is transient and retried.
 *
 * When the user turns error classification off, the retry layer retries every error except an
 * explicit abort, so a run can survive a provider that keeps answering with the same error.
 */
export function classifyProviderError(err: unknown, signal?: AbortSignal): ProviderErrorInfo {
  const message = errorText(err).slice(0, 600);
  if (signal?.aborted || (err as { name?: unknown })?.name === "AbortError") {
    return { class: "aborted", retryable: false, status: 0, message: message || "Request aborted." };
  }

  const rawStatus =
    (err as { status?: unknown; statusCode?: unknown })?.status ?? (err as { statusCode?: unknown })?.statusCode;
  const status = Number(rawStatus) || 0;
  const code = String((err as { code?: unknown })?.code ?? "").toUpperCase();
  const haystack = `${message} ${code}`.toLowerCase();

  if (status === 401 || status === 403) {
    return {
      class: "auth",
      retryable: false,
      status,
      message: message || `Provider rejected the API key (${status}).`,
    };
  }
  if (status === 404) {
    return {
      class: "invalid_request",
      retryable: false,
      status,
      message: message || "Model or endpoint not found (404).",
    };
  }
  if (status === 400 || status === 422) {
    if (CONTEXT_LENGTH_PATTERN.test(haystack)) {
      return { class: "context_length", retryable: false, status, message };
    }
    return { class: "invalid_request", retryable: false, status, message };
  }
  if (status === 413) {
    return {
      class: CONTEXT_LENGTH_PATTERN.test(haystack) ? "context_length" : "invalid_request",
      retryable: false,
      status,
      message,
    };
  }
  // A provider can report a context overflow mid-stream with no HTTP status.
  if (status === 0 && CONTEXT_LENGTH_PATTERN.test(haystack)) {
    return { class: "context_length", retryable: false, status, message };
  }
  if (status === 402) {
    return { class: "quota", retryable: true, status, message };
  }
  if (status === 408 || status === 504) {
    return { class: "timeout", retryable: true, status, message };
  }
  if (status === 429) {
    return {
      class: QUOTA_PATTERN.test(haystack) ? "quota" : "rate_limit",
      retryable: true,
      status,
      message,
    };
  }
  if (status === 409 || status === 425) {
    return { class: "rate_limit", retryable: true, status, message };
  }
  if (status >= 500) {
    return { class: "server", retryable: true, status, message };
  }
  if ((err as { name?: unknown })?.name === "TimeoutError" || /timed out|timeout/.test(haystack)) {
    return { class: "timeout", retryable: true, status, message };
  }
  if (
    NETWORK_CODES.has(code) ||
    /fetch failed|network error|network connection|socket hang up|connection reset|other side closed|terminated|premature close|econnreset|econnrefused|enotfound|eai_again|und_err_/.test(
      haystack,
    )
  ) {
    return { class: "network", retryable: true, status, message };
  }
  return { class: "unknown", retryable: true, status, message: message || "The provider request failed." };
}

/** Delay before retry attempt `attempt` (1-based). The final delay repeats forever. */
export function retryDelayMs(attempt: number, delaysSeconds: number[]): number {
  if (!delaysSeconds.length) return 0;
  const index = Math.min(Math.max(0, attempt - 1), delaysSeconds.length - 1);
  return delaysSeconds[index] * 1000;
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface RetryStreamOptions extends DegradingStreamOptions {
  settings?: RetrySettings;
  /**
   * Mutable combo/fallback cursor. When present the request starts at `chain[index]` and moves
   * to the next candidate on failure. Retries only begin after the last candidate fails.
   */
  failover?: FailoverState;
  /** Persist global provider health. Tests disable it when no database is open. */
  resilience?: boolean;
  /** Test seam: replaces the abortable sleep. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Test seam: the per-attempt stream factory (defaults to the compatibility stream). */
  streamFactory?: (options: DegradingStreamOptions) => AsyncGenerator<StreamChunk>;
}

function chainView(state: FailoverState): ProviderChainItem[] {
  return state.chain.map((candidate) => ({
    providerId: candidate.provider.id,
    providerName: candidate.provider.name,
    modelId: candidate.model.id,
    modelName: candidate.model.name ?? candidate.model.id,
  }));
}

function withoutImages(messages: DegradingStreamOptions["messages"]): DegradingStreamOptions["messages"] {
  return messages.map((message) => {
    if (typeof message.content === "string" || message.content === null) return message;
    const parts = message.content.filter((part) => part.type !== "image_url");
    if (parts.length === message.content.length) return message;
    return { ...message, content: parts.length ? parts : "[Image omitted: this model does not accept images.]" };
  });
}

function candidateOptions(options: RetryStreamOptions, state: FailoverState): DegradingStreamOptions {
  const candidate = state.chain[Math.min(Math.max(0, state.index), state.chain.length - 1)];
  const provider = candidate.provider;
  const vision = candidate.model.vision !== false;
  const providerEffort = provider.reasoningEffort?.trim();
  const reasoningEffort =
    provider.isCustom && !provider.reasoningEnabled
      ? null
      : providerEffort && providerEffort !== "default"
        ? providerEffort
        : options.reasoningEffort;
  return {
    ...options,
    provider,
    model: candidate.model.id,
    messages: vision ? options.messages : withoutImages(options.messages),
    tools: vision ? options.tools : options.tools?.filter((tool) => tool.function.name !== "read_image"),
    reasoningEffort,
    maxTokens: candidate.model.maxOutput ?? options.maxTokens ?? null,
  };
}

/**
 * Stream a model response, retrying the whole request after a classified failure. When an attempt
 * already produced visible output the wrapper yields a `retry_notice` with `discardPartial: true`,
 * so the consumer can hide that partial assistant message before the fresh attempt streams.
 */
export async function* streamWithRetry(options: RetryStreamOptions): AsyncGenerator<StreamChunk> {
  const settings = options.settings ?? (await loadRetrySettings());
  const retryId = newId("retry");
  const factory = options.streamFactory ?? streamWithDegradation;
  const sleep = options.sleep ?? sleepAbortable;
  const failover = options.failover?.chain.length ? options.failover : undefined;
  const trackResilience = options.resilience !== false;
  const showActive = Boolean(
    failover && (failover.mode !== "normal" || failover.chain.length > 1 || failover.comboId),
  );

  if (showActive && failover) {
    const candidate = failover.chain[failover.index];
    yield {
      type: "provider_active",
      provider: candidate.provider,
      model: candidate.model,
      index: failover.index,
      total: failover.chain.length,
      mode: failover.mode,
      comboId: failover.comboId,
      comboName: failover.comboName,
      comboLogo: failover.comboLogo,
      chain: chainView(failover),
    };
  }

  let attempt = 0;
  let produced = false;

  while (true) {
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const active = failover ? failover.chain[failover.index] : null;
    const requestOptions = failover ? candidateOptions(options, failover) : options;
    try {
      for await (const chunk of factory(requestOptions)) {
        if (chunk.type === "text" || chunk.type === "reasoning" || chunk.type === "tool_call") produced = true;
        yield chunk;
      }
      if (active && trackResilience) {
        await markProviderSuccess(active.provider.id, active.model.id).catch((err) => {
          log.debug(`could not record provider success: ${(err as Error).message}`);
        });
      }
      return;
    } catch (err) {
      if (options.signal?.aborted || (err as Error)?.name === "AbortError") throw err;
      const info = classifyProviderError(err, options.signal);
      if (active && trackResilience) {
        await markProviderFailure(active.provider, active.model, info.class, info.message).catch((err) => {
          log.debug(`could not record provider failure: ${(err as Error).message}`);
        });
      }

      const nextIndex = failover ? failover.index + 1 : 0;
      if (failover && nextIndex < failover.chain.length) {
        const next = failover.chain[nextIndex];
        const from = active ?? failover.chain[failover.index];
        failover.index = nextIndex;
        attempt = 0;
        log.warn(
          `${options.label ?? options.model} ${from.provider.id}/${from.model.id} failed (${info.class}): ${info.message}; failing over to ${next.provider.id}/${next.model.id}`,
        );
        yield {
          type: "provider_failover",
          provider: next.provider,
          model: next.model,
          fromProviderId: from.provider.id,
          fromProviderName: from.provider.name,
          fromModelId: from.model.id,
          fromModelName: from.model.name ?? from.model.id,
          index: nextIndex,
          total: failover.chain.length,
          mode: failover.mode,
          comboId: failover.comboId,
          comboName: failover.comboName,
          comboLogo: failover.comboLogo,
          chain: chainView(failover),
          errorClass: info.class,
          message: info.message,
          discardPartial: produced,
        };
        produced = false;
        continue;
      }

      if (!settings.enabled) throw err;
      const retryable = settings.classifyErrors ? info.retryable : true;
      if (!retryable) throw err;
      attempt += 1;
      if (settings.maxAttempts > 0 && attempt > settings.maxAttempts) throw err;
      const delayMs = retryDelayMs(attempt, settings.delaysSeconds);
      log.warn(
        `${options.label ?? options.model} attempt ${attempt} failed (${info.class}): ${info.message}; retrying in ${Math.round(delayMs / 1000)}s`,
      );
      yield {
        type: "retry_notice",
        retryId,
        attempt,
        delayMs,
        errorClass: info.class,
        message: info.message,
        discardPartial: produced,
      };
      produced = false;
      await sleep(delayMs, options.signal);
    }
  }
}
