import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentEvent } from "./events.ts";
import { RetryTracker, readRetryState } from "./retryState.ts";

function row(seq: number, type: string, event: AgentEvent, ts: number) {
  return { seq, type, data: JSON.stringify(event), ts };
}

const retry = (attempt: number, delayMs: number): AgentEvent => ({
  type: "provider_retry",
  retryId: "retry_1",
  messageId: "msg_1",
  attempt,
  delayMs,
  errorClass: "network",
  message: "socket hang up",
  discardPartial: attempt > 1,
});

test("readRetryState restores the active wait and the attempt history", () => {
  const state = readRetryState(
    [
      row(1, "user_message", { type: "user_message", messageId: "user_1", text: "hello" }, 1_000),
      row(2, "provider_retry", retry(1, 5_000), 2_000),
      row(3, "provider_retry", retry(2, 10_000), 7_000),
    ],
    9_000,
  );

  assert.equal(state.attempts.length, 2);
  assert.deepEqual(
    state.attempts.map((attempt) => [attempt.attempt, attempt.delayMs, attempt.errorClass]),
    [
      [1, 5_000, "network"],
      [2, 10_000, "network"],
    ],
  );
  assert.equal(state.active?.attempt, 2);
  assert.equal(state.active?.remainingMs, 8_000);
});

test("successful output clears the active wait but keeps the retry history", () => {
  const state = readRetryState(
    [
      row(1, "user_message", { type: "user_message", messageId: "user_1", text: "hello" }, 1_000),
      row(2, "provider_retry", retry(1, 5_000), 2_000),
      row(3, "text_delta", { type: "text_delta", messageId: "msg_1", text: "working" }, 8_000),
    ],
    9_000,
  );

  assert.equal(state.active, null);
  assert.equal(state.attempts.length, 1);
});

test("a retry message_end keeps the wait, a normal end clears it", () => {
  const waiting = readRetryState(
    [
      row(1, "provider_retry", retry(1, 5_000), 2_000),
      row(2, "message_end", { type: "message_end", messageId: "msg_1", finishReason: "retry" }, 2_100),
    ],
    3_000,
  );
  assert.equal(waiting.active?.attempt, 1);

  const done = readRetryState(
    [
      row(1, "provider_retry", retry(1, 5_000), 2_000),
      row(2, "message_end", { type: "message_end", messageId: "msg_1", finishReason: "stop" }, 2_100),
    ],
    3_000,
  );
  assert.equal(done.active, null);
});

test("a new user message resets the previous turn's retries", () => {
  const state = readRetryState(
    [
      row(1, "provider_retry", retry(1, 5_000), 2_000),
      row(2, "user_message", { type: "user_message", messageId: "user_2", text: "next" }, 8_000),
    ],
    9_000,
  );

  assert.equal(state.active, null);
  assert.deepEqual(state.attempts, []);
});

test("the tracker reports a live remaining time from its own event timestamps", () => {
  const tracker = new RetryTracker();
  tracker.apply(retry(1, 5_000), 10_000);
  const state = tracker.snapshot(12_500);

  assert.equal(state.active?.remainingMs, 2_500);
  tracker.apply({ type: "status", status: "idle" }, 12_500);
  assert.equal(tracker.snapshot(12_500).active, null);
  assert.equal(tracker.snapshot(12_500).attempts.length, 1);
});

test("provider events replay the active candidate and every failover hop", () => {
  const chain = [
    { providerId: "alpha", providerName: "Alpha", modelId: "a", modelName: "Model A" },
    { providerId: "beta", providerName: "Beta", modelId: "b", modelName: "Model B" },
  ];
  const state = readRetryState(
    [
      row(1, "user_message", { type: "user_message", messageId: "user_1", text: "hello" }, 1_000),
      row(
        2,
        "provider_active",
        {
          type: "provider_active",
          providerId: "alpha",
          providerName: "Alpha",
          modelId: "a",
          modelName: "Model A",
          index: 0,
          total: 2,
          mode: "combo",
          comboId: "combo_1",
          comboName: "Primary",
          chain,
        },
        1_100,
      ),
      row(
        3,
        "provider_failover",
        {
          type: "provider_failover",
          fromProviderId: "alpha",
          fromProviderName: "Alpha",
          fromModelId: "a",
          fromModelName: "Model A",
          providerId: "beta",
          providerName: "Beta",
          modelId: "b",
          modelName: "Model B",
          index: 1,
          total: 2,
          mode: "combo",
          comboId: "combo_1",
          comboName: "Primary",
          chain,
          errorClass: "server",
          message: "overloaded",
          discardPartial: true,
        },
        2_000,
      ),
    ],
    2_500,
  );

  assert.equal(state.failover.mode, "combo");
  assert.equal(state.failover.comboName, "Primary");
  assert.equal(state.failover.activeProviderId, "beta");
  assert.equal(state.failover.activeIndex, 1);
  assert.equal(state.failover.chain.length, 2);
  assert.equal(state.failover.hops.length, 1);
  assert.equal(state.failover.hops[0].fromProviderId, "alpha");
  assert.equal(state.failover.hops[0].discardPartial, true);
});
