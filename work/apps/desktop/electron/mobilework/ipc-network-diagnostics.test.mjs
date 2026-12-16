import assert from "node:assert/strict";
import { test } from "node:test";

import { registerMobileWorkIpc } from "./ipc.mjs";

/**
 * 渲染层的网络检测走 `mobilework:invoke`（`__MOBILEWORK__.invoke`），不是
 * `mobilework:desktop`。这里断言动作真的注册在这条通道上、载荷契约（endpoint）
 * 生效，且非法端点只返回报告、不发起任何网络探测。
 *
 * @returns {(event: unknown, action: string, payload?: Record<string, unknown>) => Promise<{ ok: boolean, report: import("@openwork/types/network-diagnostics").NetworkCheckReport }>}
 */
function captureMobileWorkInvoke() {
  const state = {};
  registerMobileWorkIpc({
    handle(_channel, handler) {
      state.invoke = handler;
    },
  });
  if (typeof state.invoke !== "function") throw new Error("IPC handler was not registered");
  return state.invoke;
}

test("networkDiagnostics:run 在 mobilework:invoke 上已接线", async () => {
  const invoke = captureMobileWorkInvoke();
  const result = await invoke(null, "networkDiagnostics:run", { endpoint: "ftp://example.test" });

  assert.ok(result && typeof result === "object");
  assert.equal(result.ok, true);
  assert.equal(result.report.overall, "fail");
  assert.equal(result.report.target.endpoint, "ftp://example.test");
  assert.deepEqual(
    result.report.items.map((entry) => [entry.id, entry.status, entry.diagnostic]),
    [["service", "fail", "invalid-endpoint"]],
  );
});
