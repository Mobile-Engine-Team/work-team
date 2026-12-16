import { describe, expect, test } from "bun:test";

import { classifySessionOperation } from "./session-operation-admission.js";

/**
 * 会话操作分类真值表（H2-03…H2-06 单用户等价·第一半）。
 *
 * 纯函数单测：只钉住「哪一种请求算哪一类」，准入护栏本身（早于 touched、400 语义）
 * 由 cold-hot-session-acceptance.e2e.test.ts 的端到端用例验证。
 */

const WITHOUT_INTENT = { hasMaintenanceIntent: false };
const WITH_INTENT = { hasMaintenanceIntent: true };

describe("classifySessionOperation", () => {
  test("creation：只有 POST /session（含尾斜杠与查询串）", () => {
    expect(classifySessionOperation({ method: "POST", path: "/session", ...WITHOUT_INTENT })).toBe("creation");
    expect(classifySessionOperation({ method: "POST", path: "/session/", ...WITHOUT_INTENT })).toBe("creation");
    expect(classifySessionOperation({ method: "POST", path: "/session?directory=%2Ftmp", ...WITHOUT_INTENT })).toBe("creation");
    expect(classifySessionOperation({ method: "post", path: "/session", ...WITHOUT_INTENT })).toBe("creation");
    // 同一路径的其它动词是列表读/其它，不是创建。
    expect(classifySessionOperation({ method: "GET", path: "/session", ...WITHOUT_INTENT })).toBe("none");
    expect(classifySessionOperation({ method: "PATCH", path: "/session", ...WITHOUT_INTENT })).toBe("none");
    expect(classifySessionOperation({ method: "DELETE", path: "/session", ...WITHOUT_INTENT })).toBe("none");
  });

  test("execution：POST /session/:id 的 6 类动作", () => {
    for (const action of ["message", "prompt_async", "command", "shell", "init", "summarize"]) {
      expect(classifySessionOperation({ method: "POST", path: `/session/ses_1/${action}`, ...WITHOUT_INTENT })).toBe("execution");
      expect(classifySessionOperation({ method: "POST", path: `/session/ses_1/${action}?directory=%2Ftmp`, ...WITHOUT_INTENT })).toBe("execution");
      // 换动词就不是执行。
      expect(classifySessionOperation({ method: "GET", path: `/session/ses_1/${action}`, ...WITHOUT_INTENT })).toBe("none");
    }
  });

  test("execution 之外的同层动作保持 none（abort 不得被当成执行）", () => {
    expect(classifySessionOperation({ method: "POST", path: "/session/ses_1/abort", ...WITHOUT_INTENT })).toBe("none");
    expect(classifySessionOperation({ method: "POST", path: "/session/ses_1/abort", ...WITH_INTENT })).toBe("none");
    expect(classifySessionOperation({ method: "GET", path: "/session/ses_1", ...WITHOUT_INTENT })).toBe("none");
    expect(classifySessionOperation({ method: "GET", path: "/session/ses_1/message", ...WITH_INTENT })).toBe("none");
    expect(classifySessionOperation({ method: "POST", path: "/session/ses_1/message/m1", ...WITH_INTENT })).toBe("none");
    expect(classifySessionOperation({ method: "POST", path: "/session/ses_1/summarize/extra", ...WITHOUT_INTENT })).toBe("none");
  });

  test("maintenance：9 类形状且必须带维护意图", () => {
    const shapes: Array<{ method: string; path: string }> = [
      { method: "PATCH", path: "/session/ses_1" },
      { method: "DELETE", path: "/session/ses_1" },
      { method: "POST", path: "/session/ses_1/fork" },
      { method: "POST", path: "/session/ses_1/revert" },
      { method: "POST", path: "/session/ses_1/unrevert" },
      { method: "POST", path: "/session/ses_1/share" },
      { method: "DELETE", path: "/session/ses_1/share" },
      { method: "DELETE", path: "/session/ses_1/message/msg_1" },
      { method: "DELETE", path: "/session/ses_1/message/msg_1/part/prt_1" },
    ];
    for (const shape of shapes) {
      expect(classifySessionOperation({ ...shape, ...WITH_INTENT })).toBe("maintenance");
      // 缺维护意图头 ⇒ 退化为 none（本分支服务端不读该头，恒传 false）。
      expect(classifySessionOperation({ ...shape, ...WITHOUT_INTENT })).toBe("none");
    }
    // 尾斜杠与查询串同样被忽略。
    expect(classifySessionOperation({ method: "PATCH", path: "/session/ses_1/?directory=%2Ftmp", ...WITH_INTENT })).toBe("maintenance");
    expect(classifySessionOperation({ method: "DELETE", path: "/session/ses_1/message/msg_1/part/prt_1?directory=%2Ftmp", ...WITH_INTENT })).toBe("maintenance");
    // 形状相近但不在 9 类里的路径。
    expect(classifySessionOperation({ method: "DELETE", path: "/session/ses_1/message/msg_1/part", ...WITH_INTENT })).toBe("none");
    expect(classifySessionOperation({ method: "DELETE", path: "/session/ses_1/message/msg_1/other/prt_1", ...WITH_INTENT })).toBe("none");
  });

  test("非会话路径一律 none", () => {
    expect(classifySessionOperation({ method: "POST", path: "/provider", ...WITH_INTENT })).toBe("none");
    expect(classifySessionOperation({ method: "GET", path: "/mcp", ...WITH_INTENT })).toBe("none");
    expect(classifySessionOperation({ method: "POST", path: "/sessions", ...WITH_INTENT })).toBe("none");
    expect(classifySessionOperation({ method: "POST", path: "/sessionx/ses_1/message", ...WITH_INTENT })).toBe("none");
    expect(classifySessionOperation({ method: "POST", path: "/", ...WITH_INTENT })).toBe("none");
  });
});
