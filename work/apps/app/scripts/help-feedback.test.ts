import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { HelpPage } from "../src/react-app/domains/settings/mobilework/pages/help";
import { openHelpFeedback } from "../src/react-app/domains/settings/mobilework/lib/portal-links";
import { installBridgeMock, type MockHandle } from "../src/test/helpers/mock-window";

const helpPageSource = readFileSync(
  join(
    import.meta.dir,
    "../src/react-app/domains/settings/mobilework/pages/help.tsx",
  ),
  "utf8",
);

let bridgeMock: MockHandle | undefined;

afterEach(() => {
  bridgeMock?.restore();
  bridgeMock = undefined;
});

describe("help feedback", () => {
  test("routes submit through the desktop bridge so the main process can attach the kf token", async () => {
    const calls: Array<{ action: string; payload?: unknown }> = [];
    bridgeMock = installBridgeMock((action, payload) => {
      calls.push({ action, payload });
      return Promise.resolve({ ok: true });
    });

    const failures: string[] = [];
    await openHelpFeedback(() => failures.push("failed"));

    expect(calls).toEqual([{ action: "feedback:open", payload: undefined }]);
    expect(failures).toEqual([]);
  });

  test("reports a rejected open without rethrowing", async () => {
    bridgeMock = installBridgeMock(() => Promise.resolve({ ok: false, error: "获取反馈凭证失败" }));

    const failures: string[] = [];
    await expect(openHelpFeedback(() => failures.push("localized failure"))).resolves.toBeUndefined();
    expect(failures).toEqual(["localized failure"]);
  });
});

describe("意见反馈入口显隐", () => {
  // 工单相关能力后续整体下线：先收起用户可见入口，入口代码保留待一并删除。
  // 这里同时锁「开关恒关」与「入口代码仍在」，避免误开入口或提前删半截。
  test("帮助与反馈页的意见反馈入口隐藏，入口代码保留", () => {
    expect(helpPageSource).toContain("const SHOW_FEEDBACK_ENTRY = false");
    expect(helpPageSource).toContain("{SHOW_FEEDBACK_ENTRY ? (");
    expect(helpPageSource).toContain('t("mw_settings.help.feedback")');
    expect(helpPageSource).toContain("onClick={openFeedback}");
  });

  test("渲染出的帮助与反馈页只有帮助文档/一键上报/关于三行", () => {
    const html = renderToStaticMarkup(createElement(HelpPage));
    expect(html).not.toContain("意见反馈");
    expect(html).toContain("帮助文档");
    expect(html).toContain("一键上报");
    expect(html).toContain("前往官网");
  });
});
