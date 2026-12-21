import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChatMessage, ModelInfo, ProviderConfig, StreamChunk } from "../providers/types.ts";
import { ProviderError } from "../providers/types.ts";
import type { FailoverState } from "../failover/types.ts";
import {
  classifyProviderError,
  defaultRetrySettings,
  normalizeRetryDelays,
  normalizeRetryMaxAttempts,
  normalizeRetrySettings,
  retryDelayMs,
  streamWithRetry,
  type RetrySettings,
} from "./index.ts";

const provider: ProviderConfig = {
  id: "test",
  name: "Test provider",
  baseUrl: "https://example.test/v1",
  apiKey: "test-key",
  kind: "openai",
};

const messages: ChatMessage[] = [{ role: "user", content: "hello" }];

function settings(patch: Partial<RetrySettings> = {}): RetrySettings {
  return { ...defaultRetrySettings(), ...patch };
}

/** A stream factory that fails the first N calls, then yields a successful answer. */
function scripted(failures: unknown[], chunks: StreamChunk[] = [{ type: "text", text: "ok" }, { type: "finish", reason: "stop" }]) {
  let calls = 0;
  const factory = async function* () {
    const index = calls++;
    if (index < failures.length) throw failures[index];
    for (const chunk of chunks) yield chunk;
  };
  return { factory, calls: () => calls };
}

async function collect(options: Parameters<typeof streamWithRetry>[0]): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const chunk of streamWithRetry({ ...options, resilience: false })) out.push(chunk);
  return out;
}

test("normalizeRetryDelays accepts arrays and strings and rejects invalid values", () => {
  assert.deepEqual(normalizeRetryDelays([5, 10, 15]), [5, 10, 15]);
  assert.deepEqual(normalizeRetryDelays("[5,10,15]"), [5, 10, 15]);
  assert.deepEqual(normalizeRetryDelays("5, 10 15"), [5, 10, 15]);
  assert.throws(() => normalizeRetryDelays([]), /at least one/i);
  assert.throws(() => normalizeRetryDelays([0]), /between 1 and 86400/i);
  assert.throws(() => normalizeRetryDelays([1.5]), /whole number/i);
  assert.throws(() => normalizeRetryDelays(Array.from({ length: 21 }, () => 5)), /at most 20/i);
});

test("normalizeRetrySettings fills defaults and keeps explicit values", () => {
  const defaults = defaultRetrySettings();
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.classifyErrors, true);
  assert.deepEqual(defaults.delaysSeconds, [5, 10, 15, 25, 30, 60, 120]);
  assert.equal(defaults.maxAttempts, 0);

  const custom = normalizeRetrySettings({
    retry_enabled: false,
    retry_classify_errors: false,
    retry_delays_seconds: "[2,4,8]",
    retry_max_attempts: "3",
  });
  assert.deepEqual(custom, { enabled: false, classifyErrors: false, delaysSeconds: [2, 4, 8], maxAttempts: 3 });

  // A corrupt stored value falls back to the default instead of breaking every request.
  const corrupt = normalizeRetrySettings({ retry_delays_seconds: "nope", retry_max_attempts: "many" });
  assert.deepEqual(corrupt.delaysSeconds, defaults.delaysSeconds);
  assert.equal(corrupt.maxAttempts, defaults.maxAttempts);
});

test("normalizeRetryMaxAttempts accepts 0 (forever) and caps at 100", () => {
  assert.equal(normalizeRetryMaxAttempts(0), 0);
  assert.equal(normalizeRetryMaxAttempts("7"), 7);
  assert.throws(() => normalizeRetryMaxAttempts(-1), /between 0 and 100/i);
  assert.throws(() => normalizeRetryMaxAttempts(101), /between 0 and 100/i);
});

test("classifyProviderError separates transient from permanent failures", () => {
  assert.equal(classifyProviderError(new ProviderError("boom", 503)).class, "server");
  assert.equal(classifyProviderError(new ProviderError("boom", 503)).retryable, true);
  assert.equal(classifyProviderError(new ProviderError("boom", 429)).class, "rate_limit");
  assert.equal(classifyProviderError(new ProviderError("insufficient_quota", 429)).class, "quota");
  assert.equal(classifyProviderError(new ProviderError("bad key", 401)).retryable, false);
  assert.equal(classifyProviderError(new ProviderError("forbidden", 403)).retryable, false);
  assert.equal(classifyProviderError(new ProviderError("missing", 404)).retryable, false);
  assert.equal(classifyProviderError(new ProviderError("maximum context length exceeded", 400)).class, "context_length");
  assert.equal(classifyProviderError(new ProviderError("maximum context length exceeded", 400)).retryable, false);
  assert.equal(classifyProviderError(new ProviderError("context_length_exceeded", 400)).class, "context_length");
  assert.equal(classifyProviderError(new ProviderError("payload too large", 413)).retryable, false);
  assert.equal(classifyProviderError(new ProviderError("maximum context length exceeded", 0)).class, "context_length");
  assert.equal(classifyProviderError(new ProviderError("bad request", 400)).class, "invalid_request");
  assert.equal(classifyProviderError(new ProviderError("Network error contacting X: fetch failed", 0)).class, "network");
  assert.equal(classifyProviderError(new ProviderError("Network error contacting X: fetch failed", 0)).retryable, true);
  assert.equal(classifyProviderError(new TypeError("terminated")).class, "network");
  assert.equal(classifyProviderError(new DOMException("The operation timed out", "TimeoutError")).class, "timeout");
  assert.equal(classifyProviderError(new Error("something odd")).class, "unknown");
  assert.equal(classifyProviderError(new Error("something odd")).retryable, true);

  const aborted = classifyProviderError(new DOMException("Aborted", "AbortError"));
  assert.equal(aborted.class, "aborted");
  assert.equal(aborted.retryable, false);
});

test("retryDelayMs follows the schedule and repeats the last delay", () => {
  const delays = [5, 10, 15];
  assert.equal(retryDelayMs(1, delays), 5_000);
  assert.equal(retryDelayMs(2, delays), 10_000);
  assert.equal(retryDelayMs(3, delays), 15_000);
  assert.equal(retryDelayMs(4, delays), 15_000);
  assert.equal(retryDelayMs(50, delays), 15_000);
  assert.equal(retryDelayMs(1, []), 0);
});

test("streamWithRetry follows the configured schedule before succeeding", async () => {
  const { factory, calls } = scripted([
    new ProviderError("service unavailable", 503),
    new ProviderError("still unavailable", 502),
  ]);
  const chunks = await collect({
    provider,
    model: "test-model",
    messages,
    settings: settings({ delaysSeconds: [5, 10, 15] }),
    sleep: async () => {},
    streamFactory: factory,
  });
  const notices = chunks.filter((chunk) => chunk.type === "retry_notice");
  assert.equal(calls(), 3);
  const retryIds = notices.map((notice) => (notice.type === "retry_notice" ? notice.retryId : ""));
  assert.ok(retryIds[0]);
  assert.ok(retryIds.every((id) => id === retryIds[0]));
  assert.deepEqual(
    notices.map((notice) => (notice.type === "retry_notice" ? [notice.attempt, notice.delayMs] : null)),
    [
      [1, 5_000],
      [2, 10_000],
    ],
  );
  assert.deepEqual(
    chunks.filter((chunk) => chunk.type === "text").map((chunk) => (chunk.type === "text" ? chunk.text : "")),
    ["ok"],
  );
});

test("classification on stops on a permanent error", async () => {
  const { factory, calls } = scripted([new ProviderError("bad key", 401)]);
  await assert.rejects(
    collect({
      provider,
      model: "test-model",
      messages,
      settings: settings(),
      sleep: async () => {},
      streamFactory: factory,
    }),
    /bad key/,
  );
  assert.equal(calls(), 1);
});

test("classification off retries a permanent error until maxAttempts", async () => {
  const { factory, calls } = scripted([
    new ProviderError("bad key", 401),
    new ProviderError("bad key", 401),
    new ProviderError("bad key", 401),
  ]);
  const chunks: StreamChunk[] = [];
  await assert.rejects(async () => {
    for await (const chunk of streamWithRetry({
      provider,
      model: "test-model",
      messages,
      settings: settings({ classifyErrors: false, maxAttempts: 2, delaysSeconds: [1] }),
      sleep: async () => {},
      streamFactory: factory,
      resilience: false,
    })) {
      chunks.push(chunk);
    }
  }, /bad key/);
  assert.equal(calls(), 3);
  assert.equal(chunks.filter((chunk) => chunk.type === "retry_notice").length, 2);
});

test("disabled retries pass the first failure through", async () => {
  const { factory, calls } = scripted([new ProviderError("boom", 503)]);
  await assert.rejects(
    collect({
      provider,
      model: "test-model",
      messages,
      settings: settings({ enabled: false }),
      sleep: async () => {},
      streamFactory: factory,
    }),
    /boom/,
  );
  assert.equal(calls(), 1);
});

test("a failed partial answer is marked for discard before the retry streams", async () => {
  let calls = 0;
  const factory = async function* () {
    const index = calls++;
    if (index === 0) {
      yield { type: "text", text: "partial answer" } satisfies StreamChunk;
      throw new ProviderError("connection reset", 0);
    }
    yield { type: "text", text: "full answer" } satisfies StreamChunk;
    yield { type: "finish", reason: "stop" } satisfies StreamChunk;
  };

  const chunks = await collect({
    provider,
    model: "test-model",
    messages,
    settings: settings({ delaysSeconds: [5] }),
    sleep: async () => {},
    streamFactory: factory,
  });

  const notice = chunks.find((chunk) => chunk.type === "retry_notice");
  assert.ok(notice && notice.type === "retry_notice");
  assert.equal(notice.discardPartial, true);
  assert.equal(notice.errorClass, "network");
  assert.deepEqual(
    chunks.filter((chunk) => chunk.type === "text").map((chunk) => (chunk.type === "text" ? chunk.text : "")),
    ["partial answer", "full answer"],
  );
});

test("an abort during the retry wait stops the run", async () => {
  const { factory } = scripted([new ProviderError("boom", 503)]);
  await assert.rejects(
    collect({
      provider,
      model: "test-model",
      messages,
      settings: settings({ delaysSeconds: [30] }),
      sleep: async () => Promise.reject(new DOMException("Aborted", "AbortError")),
      streamFactory: factory,
    }),
    (err: Error) => err.name === "AbortError",
  );
});

test("the real retry wait is abortable", async () => {
  const controller = new AbortController();
  const { factory } = scripted([new ProviderError("boom", 503)]);
  const run = collect({
    provider,
    model: "test-model",
    messages,
    settings: settings({ delaysSeconds: [30] }),
    signal: controller.signal,
    streamFactory: factory,
  });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(run, (err: Error) => err.name === "AbortError");
});

test("maxAttempts 0 keeps retrying beyond the delay list", async () => {
  const failures = Array.from({ length: 9 }, () => new ProviderError("boom", 503));
  const { factory, calls } = scripted(failures);
  const chunks = await collect({
    provider,
    model: "test-model",
    messages,
    settings: settings({ delaysSeconds: [1, 2], maxAttempts: 0 }),
    sleep: async () => {},
    streamFactory: factory,
  });
  assert.equal(calls(), 10);
  const notices = chunks.filter((chunk) => chunk.type === "retry_notice");
  assert.equal(notices.length, 9);
  const last = notices[notices.length - 1];
  assert.ok(last && last.type === "retry_notice");
  assert.equal(last.attempt, 9);
  assert.equal(last.delayMs, 2_000);
});

test("failover moves to the next candidate before any retry", async () => {
  const secondary: ProviderConfig = {
    id: "backup",
    name: "Backup provider",
    baseUrl: "https://backup.test/v1",
    apiKey: "backup-key",
    kind: "openai",
  };
  const primaryModel: ModelInfo = {
    id: "primary-model",
    name: "Primary model",
    contextWindow: 128_000,
    maxOutput: 8_192,
    vision: false,
  };
  const backupModel: ModelInfo = { ...primaryModel, id: "backup-model", name: "Backup model" };
  const state: FailoverState = {
    chain: [
      { provider, model: primaryModel },
      { provider: secondary, model: backupModel },
    ],
    index: 0,
    mode: "fallback",
    comboId: null,
    comboName: null,
    comboLogo: null,
    skipped: [],
  };
  const seen: string[] = [];
  const factory = async function* (options: { provider: ProviderConfig }) {
    seen.push(options.provider.id);
    if (options.provider.id === "test") throw new ProviderError("overloaded", 503);
    yield { type: "text", text: "backup answer" } satisfies StreamChunk;
    yield { type: "finish", reason: "stop" } satisfies StreamChunk;
  };
  const chunks = await collect({
    provider,
    model: "primary-model",
    messages,
    settings: settings({ delaysSeconds: [1] }),
    failover: state,
    resilience: false,
    sleep: async () => {},
    streamFactory: factory,
  });

  assert.deepEqual(seen, ["test", "backup"]);
  assert.equal(state.index, 1);
  assert.equal(chunks.filter((chunk) => chunk.type === "retry_notice").length, 0);
  const events = chunks.filter((chunk) => chunk.type === "provider_active" || chunk.type === "provider_failover");
  assert.deepEqual(events.map((chunk) => chunk.type), ["provider_active", "provider_failover"]);
  const failover = events[1];
  assert.ok(failover && failover.type === "provider_failover");
  assert.equal(failover.fromProviderId, "test");
  assert.equal(failover.provider.id, "backup");
  assert.equal(failover.discardPartial, false);
  assert.deepEqual(
    chunks.filter((chunk) => chunk.type === "text").map((chunk) => (chunk.type === "text" ? chunk.text : "")),
    ["backup answer"],
  );
});

test("a text-only fallback receives no image parts, no read_image tool and no reasoning effort", async () => {
  const secondary: ProviderConfig = {
    id: "backup",
    name: "Backup provider",
    baseUrl: "https://backup.test/v1",
    apiKey: "backup-key",
    kind: "openai",
    isCustom: true,
    reasoningEnabled: false,
  };
  const primaryModel: ModelInfo = {
    id: "primary-model",
    name: "Primary model",
    contextWindow: 128_000,
    maxOutput: 8_192,
    vision: true,
  };
  const backupModel: ModelInfo = { ...primaryModel, id: "backup-model", name: "Backup model", vision: false };
  const state: FailoverState = {
    chain: [
      { provider, model: primaryModel },
      { provider: secondary, model: backupModel },
    ],
    index: 0,
    mode: "fallback",
    comboId: null,
    comboName: null,
    comboLogo: null,
    skipped: [],
  };
  const imageMessages: ChatMessage[] = [
    {
      role: "user",
      content: [
        { type: "text", text: "what is this?" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
      ],
    },
  ];
  const tools = [
    { type: "function" as const, function: { name: "read_image", description: "", parameters: {} } },
    { type: "function" as const, function: { name: "file_read", description: "", parameters: {} } },
  ];
  const seen: {
    provider: ProviderConfig;
    messages: ChatMessage[];
    tools?: typeof tools;
    reasoningEffort?: string | null;
  }[] = [];
  const factory = async function* (options: {
    provider: ProviderConfig;
    messages: ChatMessage[];
    tools?: typeof tools;
    reasoningEffort?: string | null;
  }) {
    seen.push(options);
    if (options.provider.id === "test") throw new ProviderError("overloaded", 503);
    yield { type: "text", text: "backup answer" } satisfies StreamChunk;
  };
  await collect({
    provider,
    model: "primary-model",
    messages: imageMessages,
    tools,
    reasoningEffort: "high",
    settings: settings(),
    failover: state,
    resilience: false,
    sleep: async () => {},
    streamFactory: factory,
  });

  assert.equal(seen.length, 2);
  assert.equal(seen[1].provider.id, "backup");
  assert.deepEqual(seen[1].messages[0].content, [{ type: "text", text: "what is this?" }]);
  assert.deepEqual(seen[1].tools?.map((tool) => tool.function.name), ["file_read"]);
  assert.equal(seen[1].reasoningEffort, null);
  // The original request is untouched, so a later turn can still use the images.
  assert.equal(Array.isArray(imageMessages[0].content) && imageMessages[0].content.length, 2);
});

test("failover advances the shared cursor so later model calls start on the backup", async () => {
  const secondary: ProviderConfig = { ...provider, id: "backup", name: "Backup" };
  const primaryModel: ModelInfo = { id: "primary-model", name: "Primary", contextWindow: 128_000, maxOutput: 8_192, vision: true };
  const backupModel: ModelInfo = { ...primaryModel, id: "backup-model", name: "Backup" };
  const state: FailoverState = {
    chain: [
      { provider, model: primaryModel },
      { provider: secondary, model: backupModel },
    ],
    index: 0,
    mode: "fallback",
    comboId: null,
    comboName: null,
    comboLogo: null,
    skipped: [],
  };
  const first = async function* (options: { provider: ProviderConfig }) {
    if (options.provider.id === "test") throw new ProviderError("overloaded", 503);
    yield { type: "text", text: "backup" } satisfies StreamChunk;
  };
  const chunks = await collect({
    provider,
    model: "primary-model",
    messages,
    settings: settings(),
    failover: state,
    sleep: async () => {},
    streamFactory: first,
  });
  assert.equal(state.index, 1);
  assert.equal(chunks.find((chunk) => chunk.type === "provider_active")?.index, 0);
  const hop = chunks.find((chunk) => chunk.type === "provider_failover");
  assert.equal(hop?.discardPartial, false);
  assert.equal(hop?.provider.id, "backup");

  const seen: string[] = [];
  const second = async function* (options: { provider: ProviderConfig }) {
    seen.push(options.provider.id);
    yield { type: "text", text: "backup" } satisfies StreamChunk;
  };
  await collect({
    provider,
    model: "primary-model",
    messages,
    settings: settings(),
    failover: state,
    sleep: async () => {},
    streamFactory: second,
  });
  assert.deepEqual(seen, ["backup"]);
});

test("failover discards text already streamed by the failed candidate", async () => {
  const secondary: ProviderConfig = { ...provider, id: "backup", name: "Backup" };
  const primaryModel: ModelInfo = { id: "primary-model", name: "Primary", contextWindow: 128_000, maxOutput: 8_192, vision: true };
  const backupModel: ModelInfo = { ...primaryModel, id: "backup-model", name: "Backup" };
  const state: FailoverState = {
    chain: [
      { provider, model: primaryModel },
      { provider: secondary, model: backupModel },
    ],
    index: 0,
    mode: "fallback",
    comboId: null,
    comboName: null,
    comboLogo: null,
    skipped: [],
  };
  const factory = async function* (options: { provider: ProviderConfig }) {
    if (options.provider.id === "test") {
      yield { type: "text", text: "partial" } satisfies StreamChunk;
      throw new ProviderError("socket terminated", 502);
    }
    yield { type: "text", text: "backup" } satisfies StreamChunk;
  };
  const chunks = await collect({
    provider,
    model: "primary-model",
    messages,
    settings: settings(),
    failover: state,
    sleep: async () => {},
    streamFactory: factory,
  });
  const hop = chunks.find((chunk) => chunk.type === "provider_failover");
  assert.equal(hop?.discardPartial, true);
  assert.equal(chunks.filter((chunk) => chunk.type === "retry_notice").length, 0);
  assert.equal(chunks.filter((chunk) => chunk.type === "text").map((chunk) => chunk.text).join(""), "partialbackup");
});
