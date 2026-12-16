import { describe, expect, test } from "bun:test";
import { MobileWorkIpcError } from "../../app/lib/ipc-error";
import type { BootRecoveryActionId } from "./boot-state-model";
import {
  assertRuntimeBootstrapResult,
  bootRecoveryActions,
  resolveBootEngineErrorPresentation,
  resolveBootServerRestartErrorPresentation,
} from "./desktop-runtime-boot";

describe("resolveBootEngineErrorPresentation (引擎启动错误码)", () => {
  test("实际 bootstrap 失败转换保留错误身份并给出可执行的恢复动作", () => {
    const cases: Array<[string, string, BootRecoveryActionId]> = [
      ["runtimeRestartRequired", "MW109013912", "restart-engine"],
      ["runtimeRecovering", "MW109030911", "retry"],
      ["engineOutOfMemory", "MW109050908", "retry"],
    ];
    for (const [errorId, errorCode, expectedAction] of cases) {
      let failure: unknown;
      try { assertRuntimeBootstrapResult({ ok: false, error: "原始诊断", errorId, errorCode }); }
      catch (error) { failure = error; }
      expect(failure).toBeInstanceOf(MobileWorkIpcError);
      expect(resolveBootServerRestartErrorPresentation(failure).message).toContain(errorCode);
      expect(bootRecoveryActions(failure)[0]).toBe(expectedAction);
    }
    expect(() => assertRuntimeBootstrapResult({ ok: true })).not.toThrow();
  });

  test("errorId 命中 registry:细分错误码 + 原始诊断保留", () => {
    const result = resolveBootEngineErrorPresentation({
      error: "Engine start failed for selected workspace (E:\\work\\ws): ENOENT",
      errorId: "engineWorkspaceUnreachable",
    });
    expect(result.title).toBeTruthy();
    expect(result.message).toContain("MW109030901");
    expect(result.message).toContain("E:\\work\\ws");
  });

  test("内存分配失败:显示针对性引导并保留原始诊断", () => {
    const result = resolveBootEngineErrorPresentation({
      error: "OpenCode server exited with code 134, signal null\nJavaScript heap out of memory",
      errorId: "engineOutOfMemory",
    });
    expect(result.title).toContain("内存不足");
    expect(result.message).toContain("MW109050908");
    expect(result.message).toContain("关闭部分占用内存的应用");
    expect(result.message).toContain("JavaScript heap out of memory");
  });

  test("权限、超时、137 与其他非零退出都有独立提示", () => {
    for (const [errorId, code, title] of [
      ["enginePermissionDenied", "MW109050906", "权限不足"],
      ["engineStartTimeout", "MW109050905", "启动超时"],
      ["engineStartTerminated", "MW109050904", "强制终止"],
      ["engineProcessExited", "MW109050903", "异常退出"],
    ]) {
      const result = resolveBootEngineErrorPresentation({ error: "exit detail", errorId });
      expect(result.title).toContain(title);
      expect(result.message).toContain(code);
      expect(result.message).toContain("exit detail");
    }
  });

  test("无工作区重启路径保留 IPC 错误身份与原始诊断", () => {
    const error = new MobileWorkIpcError({
      type: "mobilework-ipc-error-v1",
      id: "engineOutOfMemory",
      code: "MW109050908",
      causeCode: "ENOMEM",
      diagnosticMessage: "spawn mobile-coder-host ENOMEM",
      retryable: "conditional",
      action: "CHECK_ENVIRONMENT",
      traceId: "trace-oom",
    });
    const result = resolveBootServerRestartErrorPresentation(error);
    expect(result.title).toContain("内存不足");
    expect(result.message).toContain("MW109050908");
    expect(result.message).toContain("spawn mobile-coder-host ENOMEM");
  });

  test("无 errorId:走引擎启动兜底码", () => {
    const result = resolveBootEngineErrorPresentation({ error: "boom" });
    expect(result.message).toContain("MW109050910");
    expect(result.message).toContain("boom");
  });

  test("未知 errorId:同样走兜底码", () => {
    const result = resolveBootEngineErrorPresentation({ error: "boom", errorId: "not-a-real-id" });
    expect(result.message).toContain("MW109050910");
  });
});
