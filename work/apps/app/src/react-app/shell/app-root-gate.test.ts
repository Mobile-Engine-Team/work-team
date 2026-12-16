import { describe, expect, test } from "bun:test";

import { resolveAuthGateView } from "./app-root-gate";

describe("resolveAuthGateView", () => {
  test("checking 一律回 checking(与 onPublicAuth 无关,安全决策:不做乐观放行)", () => {
    expect(resolveAuthGateView("checking", false)).toBe("checking");
    expect(resolveAuthGateView("checking", true)).toBe("checking");
  });

  test("signed-out 且不在公开认证路由 → redirect-login", () => {
    expect(resolveAuthGateView("signed-out", false)).toBe("redirect-login");
  });

  test("signed-out 且在公开认证路由 → children(登录页本身要渲染)", () => {
    expect(resolveAuthGateView("signed-out", true)).toBe("children");
  });

  test("signed-in 且不在公开认证路由 → children", () => {
    expect(resolveAuthGateView("signed-in", false)).toBe("children");
  });

  test("signed-in 但落在公开认证路由 → redirect-session", () => {
    expect(resolveAuthGateView("signed-in", true)).toBe("redirect-session");
  });

  test("未知状态按 children 处理(与改造前的 fallthrough 一致)", () => {
    expect(resolveAuthGateView("unknown", false)).toBe("children");
  });
});
