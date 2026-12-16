import { afterEach, describe, expect, test } from "bun:test";

import type { SandboxStatus } from "@/app/lib/engine-sandbox";
import { installLocalStorageMock, type LocalStorageMockHandle } from "@/test/helpers/mock-window";
import {
  isSandboxEffective,
  isSandboxPlatformSupported,
  latestSandboxFault,
  sandboxErrorText,
  sandboxFaultKey,
  sandboxFaultText,
} from "./sandbox-status";

let windowHandle: LocalStorageMockHandle | null = null;
afterEach(() => {
  windowHandle?.restore();
  windowHandle = null;
});
function installPlatform(platform?: "darwin" | "linux" | "windows") {
  windowHandle?.restore();
  windowHandle = installLocalStorageMock(platform ? { __MOBILEWORK_ELECTRON__: { meta: { platform } } } : {});
}

function status(overrides: Partial<SandboxStatus>): SandboxStatus {
  return {
    instanceId: "one",
    supported: true,
    enabled: true,
    effective: true,
    connection: { state: "ready", epoch: 0 },
    exceptions: [],
    ...overrides,
  };
}

describe("沙箱生效判据", () => {
  test("生效判据要求平台受支持且后端已启用", () => {
    expect(isSandboxEffective(null)).toBe(false);
    expect(isSandboxEffective(status({}))).toBe(true);
    expect(isSandboxEffective(status({ supported: false }))).toBe(false);
    expect(isSandboxEffective(status({ enabled: true, effective: false }))).toBe(false);
    expect(isSandboxEffective(status({ enabled: false, effective: false }))).toBe(false);
  });
});

describe("沙箱错误展示口径", () => {
  test("英文技术文案与空文案回落到本地化兜底", () => {
    expect(sandboxErrorText(new TypeError("Failed to fetch"), "保存失败")).toBe("保存失败");
    expect(sandboxErrorText(new Error("   "), "保存失败")).toBe("保存失败");
    expect(sandboxErrorText("not an error", "保存失败")).toBe("保存失败");
  });

  test("中文业务错误原样展示", () => {
    expect(sandboxErrorText(new Error("沙箱请求失败（503）"), "保存失败")).toBe("沙箱请求失败（503）");
  });
});

describe("沙箱异常卡片口径", () => {
  test("异常取时间戳最新的一条；无异常或未拿到状态返回 null", () => {
    const fault = (type: string, timestamp: number) => ({ type, message: type, timestamp });
    expect(latestSandboxFault(null)).toBeNull();
    expect(latestSandboxFault(status({ exceptions: [] }))).toBeNull();
    expect(latestSandboxFault(status({ exceptions: [fault("old", 1), fault("new", 9), fault("mid", 5)] })))
      .toEqual(fault("new", 9));
  });

  test("身份键按类型与时间戳区分：同一条只提示一次，新异常重新提示", () => {
    expect(sandboxFaultKey({ type: "grpc_down", message: "", timestamp: 7 })).toBe("grpc_down:7");
    expect(sandboxFaultKey({ type: "grpc_down", message: "", timestamp: 8 })).toBe("grpc_down:8");
  });

  test("正文：中文诊断原样展示，英文技术文案与空值回落产品文案", () => {
    expect(sandboxFaultText(" 沙箱服务无响应 ", "兜底")).toBe("沙箱服务无响应");
    expect(sandboxFaultText("grpc disconnected", "兜底")).toBe("兜底");
    expect(sandboxFaultText("   ", "兜底")).toBe("兜底");
  });
});

describe("沙箱平台口径", () => {
  test("macOS 按不具备沙箱处理；Windows / Linux 与无桌面桥按具备处理", () => {
    for (const platform of ["windows", "linux"] as const) {
      installPlatform(platform);
      expect(isSandboxPlatformSupported()).toBe(true);
    }
    installPlatform("darwin");
    expect(isSandboxPlatformSupported()).toBe(false);
    // web / dev:ui 读不到桌面桥：交回引擎的 supported 判断，不在此处下结论。
    installPlatform();
    expect(isSandboxPlatformSupported()).toBe(true);
  });
});
