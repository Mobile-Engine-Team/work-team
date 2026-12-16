import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { resolveSessionRetryNetworkGatePresentation } from "@/react-app/domains/shared/errors/mobilework-error";

import { NetworkFailureCard } from "./network-failure-card";

describe("网络异常卡", () => {
  test("与统一异常卡同一套几何，不再是独立样式的白卡", () => {
    const markup = renderToStaticMarkup(
      <NetworkFailureCard
        error={resolveSessionRetryNetworkGatePresentation("https://gw.example.test:9070")}
        onRefresh={() => undefined}
      />,
    );
    expect(markup).toContain('data-failure-identity="sessionRetryNetworkGate"');
    expect(markup).toContain('data-failure-state="timeout"');
    expect(markup).toContain("rounded-[16px] bg-[var(--mw-surface)]");
    expect(markup).toContain("flex h-14 items-center gap-4 rounded-t-[15px] px-6");
    expect(markup).toContain("flex min-h-[54px] items-start gap-6 px-4 py-4");
    expect(markup).toContain("h-[26px] min-w-[76px]");
    // 旧白卡的专属类名与文案标识不再出现。
    expect(markup).not.toContain("dark:bg-dls-canvas");
    expect(markup).not.toContain("网络检测：网络检测");
  });

  test("没有会话动作通道时只渲染能执行的动作：重新发送 + 一键上报", () => {
    const markup = renderToStaticMarkup(
      <NetworkFailureCard error={resolveSessionRetryNetworkGatePresentation(null)} onRefresh={() => undefined} />,
    );
    expect(markup).toContain("重新发送");
    expect(markup).toContain("一键上报");
    expect(markup).not.toContain("提交反馈");
    // 检测网络要交给会话面板打开弹窗，这里没有通道就不放一个点了没反应的按钮。
    expect(markup).not.toContain("检测网络");
  });
});
