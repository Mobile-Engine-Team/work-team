import { describe, expect, it } from "bun:test";

import { formatDateTime } from "./automation-format";

describe("formatDateTime", () => {
  it("默认到秒（失败详情），运行记录列只到分", () => {
    const ts = new Date(2026, 9, 19, 18, 42, 7).getTime();
    expect(formatDateTime(ts)).toBe("2026-10-19 18:42:07");
    expect(formatDateTime(ts, { seconds: false })).toBe("2026-10-19 18:42");
  });

  it("分隔符可切换（任务卡片用 /）", () => {
    const ts = new Date(2026, 0, 5, 9, 3, 0).getTime();
    expect(formatDateTime(ts, { separator: "/", seconds: false })).toBe("2026/01/05 09:03");
  });
});
