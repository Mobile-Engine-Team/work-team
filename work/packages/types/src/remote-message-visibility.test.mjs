import assert from "node:assert/strict";
import { test } from "node:test";
import { isVisibleRemoteMessagePart } from "./remote-message-visibility.mjs";

test("远控 part 可见性：text 只隐藏严格布尔 true，其它可渲染类型保留", () => {
  for (const type of ["text", "reasoning", "file", "tool", "agent"]) {
    assert.equal(isVisibleRemoteMessagePart({ type }), true);
    for (const flag of ["synthetic", "ignored"]) {
      assert.equal(isVisibleRemoteMessagePart({ type, [flag]: true }), type !== "text");
      for (const value of [false, 1, "true", null]) assert.equal(isVisibleRemoteMessagePart({ type, [flag]: value }), true);
    }
  }
  for (const part of [null, [], {}, { type: "compaction" }, { type: "step-start" }]) {
    assert.equal(isVisibleRemoteMessagePart(part), false);
  }
});
