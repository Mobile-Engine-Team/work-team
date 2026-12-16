import { describe, expect, test } from "bun:test";

import { sandboxSettingsVisible, type SandboxSettingsStatus } from "./use-sandbox-settings";

describe("沙箱设置区展示判据", () => {
  test("macOS（unavailable）与旧引擎（legacy）不展示；加载中与读失败仍展示以便重试", () => {
    const hidden: SandboxSettingsStatus[] = [{ kind: "unavailable" }, { kind: "legacy" }];
    const shown: SandboxSettingsStatus[] = [{ kind: "loading" }, { kind: "error" }];
    for (const status of hidden) expect(sandboxSettingsVisible(status)).toBe(false);
    for (const status of shown) expect(sandboxSettingsVisible(status)).toBe(true);
  });
});
