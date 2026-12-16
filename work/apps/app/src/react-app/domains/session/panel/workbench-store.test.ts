import { describe, expect, test } from "bun:test";

import { normalizePersistedWorkbenchSessions } from "./workbench-store";

/**
 * 「宽度适应」当前**刻意不落盘**：它只在当次生效，重载后回到默认，
 * 便于按宽度定位页面元素。这些用例守住该语义，避免有人顺手把它加进持久化字段。
 */
describe("normalizePersistedWorkbenchSessions", () => {
  test("历史快照里的 browserFitWidth 一律按默认值还原", () => {
    const restored = normalizePersistedWorkbenchSessions({
      ses_1: { mode: "inner-browser", browserFitWidth: true },
      ses_2: { mode: "browser", browserFitWidth: "yes" },
    });
    expect(restored.ses_1?.browserFitWidth).toBe(false);
    expect(restored.ses_2?.browserFitWidth).toBe(false);
  });

  test("只有 browserFitWidth 偏离默认的会话仍按默认档省略，不因此落盘", () => {
    const restored = normalizePersistedWorkbenchSessions({
      ses_1: { mode: "files", browserFitWidth: true },
    });
    expect(restored).toEqual({});
  });

  test("其余字段照常还原", () => {
    const restored = normalizePersistedWorkbenchSessions({
      ses_1: { mode: "todos", toolCallId: "call_1", browserFitWidth: true },
    });
    expect(restored.ses_1).toEqual({
      mode: "todos",
      browserFitWidth: false,
      toolCallId: "call_1",
      toolSessionId: null,
      filePreview: null,
      artifactTarget: null,
      forceOpenFilesPicker: 0,
    });
  });
});
