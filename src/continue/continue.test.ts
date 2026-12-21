import assert from "node:assert/strict";
import test from "node:test";
import type { ChatMessage } from "../providers/types.ts";
import { isContinuableStatus, repairConversationForContinue } from "./index.ts";

function call(id: string): NonNullable<ChatMessage["tool_calls"]>[number] {
  return { id, type: "function", function: { name: "shall_tool", arguments: "{}" } };
}

test("only stopped statuses offer Continue", () => {
  assert.equal(isContinuableStatus("aborted"), true);
  assert.equal(isContinuableStatus("interrupted"), true);
  assert.equal(isContinuableStatus("error"), true);
  assert.equal(isContinuableStatus("running"), false);
  assert.equal(isContinuableStatus("idle"), false);
  assert.equal(isContinuableStatus(null), false);
});

test("repair adds a result for every unanswered tool call", () => {
  const messages: ChatMessage[] = [
    { role: "user", content: "Run it" },
    { role: "assistant", content: "", tool_calls: [call("a"), call("b")] },
  ];
  assert.equal(repairConversationForContinue(messages), 2);
  assert.deepEqual(
    messages.slice(2).map((message) => [message.role, message.tool_call_id, message.content]),
    [
      ["tool", "a", "Aborted before execution."],
      ["tool", "b", "Aborted before execution."],
    ],
  );
});

test("repair only fills the missing results of a partial tool block", () => {
  const messages: ChatMessage[] = [
    { role: "user", content: "Run it" },
    { role: "assistant", content: "", tool_calls: [call("a"), call("b")] },
    { role: "tool", tool_call_id: "a", content: "done" },
  ];
  assert.equal(repairConversationForContinue(messages), 1);
  assert.equal(messages.length, 4);
  assert.equal(messages[3].tool_call_id, "b");
});

test("repair leaves complete or text-only conversations untouched", () => {
  const complete: ChatMessage[] = [
    { role: "user", content: "Run it" },
    { role: "assistant", content: "", tool_calls: [call("a")] },
    { role: "tool", tool_call_id: "a", content: "done" },
  ];
  const before = structuredClone(complete);
  assert.equal(repairConversationForContinue(complete), 0);
  assert.deepEqual(complete, before);

  const textOnly: ChatMessage[] = [
    { role: "user", content: "Hello" },
    { role: "assistant", content: "Hi" },
  ];
  assert.equal(repairConversationForContinue(textOnly), 0);
  assert.equal(textOnly.length, 2);
});
