import { beforeEach, describe, expect, it } from "bun:test";

import {
  forgetSessionParent,
  isDescendantSession,
  registerSessionParent,
  resetSessionParentRegistry,
  resolveRootSessionId,
  resolveSessionParent,
} from "../src/app/lib/session-parent-registry";

const WS = "ws-1";

beforeEach(() => {
  resetSessionParentRegistry();
});

describe("registerSessionParent", () => {
  it("记录父子关系", () => {
    registerSessionParent(WS, "child", "root");
    expect(resolveSessionParent(WS, "child")).toBe("root");
  });

  it("忽略空值与自指(自指会让上溯原地打转)", () => {
    registerSessionParent(WS, "child", "");
    registerSessionParent(WS, "", "root");
    registerSessionParent(WS, "self", "self");
    expect(resolveSessionParent(WS, "child")).toBeNull();
    expect(resolveSessionParent(WS, "self")).toBeNull();
  });

  it("按工作区隔离", () => {
    registerSessionParent(WS, "child", "root");
    expect(resolveSessionParent("ws-2", "child")).toBeNull();
  });

  it("trim 两端空白", () => {
    registerSessionParent(WS, "  c  ", "  p  ");
    expect(resolveSessionParent(WS, "c")).toBe("p");
  });
});

describe("resolveRootSessionId", () => {
  it("无父级时返回自身", () => {
    expect(resolveRootSessionId(WS, "solo")).toBe("solo");
  });

  it("空 id 返回空串", () => {
    expect(resolveRootSessionId(WS, "")).toBe("");
  });

  it("单层上溯", () => {
    registerSessionParent(WS, "child", "root");
    expect(resolveRootSessionId(WS, "child")).toBe("root");
  });

  it("多层链一直上溯到根", () => {
    registerSessionParent(WS, "c", "b");
    registerSessionParent(WS, "b", "a");
    expect(resolveRootSessionId(WS, "c")).toBe("a");
  });

  it("成环时收敛而不是死循环", () => {
    // 这条路径跑在 SSE 事件处理里，转不出来等于整个同步层卡死。
    registerSessionParent(WS, "a", "b");
    registerSessionParent(WS, "b", "a");
    expect(resolveRootSessionId(WS, "a")).toBe("b");
  });

  it("超长链在深度上限处停下且不抛错", () => {
    for (let i = 0; i < 100; i += 1) registerSessionParent(WS, `s${i}`, `s${i + 1}`);
    expect(() => resolveRootSessionId(WS, "s0")).not.toThrow();
    expect(resolveRootSessionId(WS, "s0")).toMatch(/^s\d+$/);
  });
});

describe("isDescendantSession", () => {
  it("直接子会话为真", () => {
    registerSessionParent(WS, "child", "root");
    expect(isDescendantSession(WS, "root", "child")).toBe(true);
  });

  it("多层后代为真", () => {
    registerSessionParent(WS, "c", "b");
    registerSessionParent(WS, "b", "a");
    expect(isDescendantSession(WS, "a", "c")).toBe(true);
  });

  it("自身不算自己的后代", () => {
    expect(isDescendantSession(WS, "root", "root")).toBe(false);
  });

  it("同工作区的无关会话为假(快照按目录拉取时靠这条排除旁系)", () => {
    registerSessionParent(WS, "child", "root");
    expect(isDescendantSession(WS, "other-root", "child")).toBe(false);
    expect(isDescendantSession(WS, "root", "unrelated")).toBe(false);
  });

  it("方向不可反转", () => {
    registerSessionParent(WS, "child", "root");
    expect(isDescendantSession(WS, "child", "root")).toBe(false);
  });

  it("成环时返回 false 而不是死循环", () => {
    registerSessionParent(WS, "a", "b");
    registerSessionParent(WS, "b", "a");
    expect(isDescendantSession(WS, "zzz", "a")).toBe(false);
  });

  it("空参数为假", () => {
    expect(isDescendantSession(WS, "", "child")).toBe(false);
    expect(isDescendantSession(WS, "root", "")).toBe(false);
  });
});

describe("forgetSessionParent", () => {
  it("删除后上溯退化为自身", () => {
    registerSessionParent(WS, "child", "root");
    forgetSessionParent(WS, "child");
    expect(resolveRootSessionId(WS, "child")).toBe("child");
    expect(isDescendantSession(WS, "root", "child")).toBe(false);
  });
});
