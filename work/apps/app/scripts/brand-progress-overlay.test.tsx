/** @jsxImportSource react */
import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { BrandProgressOverlay } from "../src/react-app/shell/brand-progress-overlay";

describe("brand progress overlay", () => {
  it("renders an alert and only caller-provided recovery actions on error", () => {
    const html = renderToStaticMarkup(
      <BrandProgressOverlay
        state={{
          status: "error",
          title: "正在准备任务",
          steps: [
            { id: "prepare", label: "准备工作区", description: "准备中" },
            { id: "create", label: "创建任务", description: "创建中" },
          ],
          activeStepId: "create",
          errorTitle: "无法创建任务",
          errorMessage: "连接已断开",
          actions: [
            { id: "retry", label: "重试", variant: "primary", onSelect: () => undefined },
            { id: "back", label: "返回编辑", variant: "secondary", onSelect: () => undefined },
          ],
        }}
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("无法创建任务");
    expect(html).toContain("重试");
    expect(html).toContain("返回编辑");
    expect(html).not.toMatch(/>[^<]*%</);
  });

  it("uses the shared horizontal MobileWork brand mark instead of the legacy generic mark", () => {
    const html = renderToStaticMarkup(
      <BrandProgressOverlay
        state={{
          status: "running",
          title: "正在准备任务",
          steps: [{ id: "prepare", label: "准备工作区", description: "准备中" }],
          activeStepId: "prepare",
          errorTitle: null,
          errorMessage: null,
          actions: [],
        }}
      />,
    );
    // 启动登录检查与首条消息发送共用这个浮层，标识必须与侧栏同源，不能回落到旧通用标识。
    expect(html).toContain("sidebar-brand-logo.png");
    expect(html).not.toContain("jiutian-logo.svg");
  });
});
