import assert from "node:assert/strict";
import test from "node:test";
import { chatDraftKey, homeDraftKey } from "./drafts.ts";

test("draft keys are scoped per profile", () => {
  assert.equal(homeDraftKey("abc123"), "mythopus.draft.abc123.home");
  assert.equal(chatDraftKey("session1", "abc123"), "mythopus.draft.abc123.chat.session1");
  assert.equal(homeDraftKey("default"), "mythopus.draft.default.home");
});

test("a draft typed before the profile is known cannot land in the default profile", () => {
  assert.equal(homeDraftKey(null), "mythopus.draft.unscoped.home");
  assert.equal(chatDraftKey("session1", undefined), "mythopus.draft.unscoped.chat.session1");
  assert.notEqual(homeDraftKey(null), homeDraftKey("default"));
});
