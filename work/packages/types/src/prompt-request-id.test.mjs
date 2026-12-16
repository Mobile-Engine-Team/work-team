import assert from "node:assert/strict";
import test from "node:test";

import {
  createPromptMessageId,
  createPromptPartId,
  withStablePromptIds,
} from "./prompt-request-id.mjs";

test("prompt request IDs keep their prefixes and remain unique within one millisecond", () => {
  const now = 1_700_000_000_000;
  const firstMessageId = createPromptMessageId(now);
  const secondMessageId = createPromptMessageId(now);
  const partId = createPromptPartId(now);

  assert.match(firstMessageId, /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  assert.match(secondMessageId, /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  assert.match(partId, /^prt_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  assert.notEqual(firstMessageId, secondMessageId);
});

test("withStablePromptIds preserves a supplied message ID and assigns part IDs", () => {
  const result = withStablePromptIds(
    [
      { type: "text", text: "first" },
      { type: "text", text: "second" },
    ],
    " msg_supplied ",
  );

  assert.equal(result.messageID, "msg_supplied");
  assert.deepEqual(
    result.parts.map((part) => ({ type: part.type, text: part.text })),
    [
      { type: "text", text: "first" },
      { type: "text", text: "second" },
    ],
  );
  assert.match(result.parts[0].id, /^prt_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  assert.match(result.parts[1].id, /^prt_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  assert.notEqual(result.parts[0].id, result.parts[1].id);
});
