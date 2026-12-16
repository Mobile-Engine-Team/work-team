/** @jsxImportSource react */
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { AccountLogoutDialogBody } from "../src/react-app/domains/settings/mobilework/components/account-logout-dialog";

describe("account logout dialog", () => {
  test("renders the MasterGo logout copy and actions", () => {
    const html = renderToStaticMarkup(
      <AccountLogoutDialogBody
        title="确认登出"
        description="登出后，进行中的任务将被暂停，是否确认登出？"
        confirmLabel="确认登出"
        cancelLabel="取消"
        closeLabel="关闭"
        processingLabel="处理中…"
        busy={false}
        onCancel={() => undefined}
        onConfirm={() => undefined}
      />,
    );

    expect(html).toContain("确认登出");
    expect(html).toContain("登出后，进行中的任务将被暂停，是否确认登出？");
    expect(html).toContain("取消");
    expect(html).toContain("!bg-[var(--mw-account-danger)]");
    expect(html).toContain("!bg-[var(--mw-dialog-cancel-bg)]");
    expect(html).toContain("text-[var(--mw-gray-1)]");
    expect(html).toContain("text-[var(--mw-gray-2)]");
    expect(html).toContain("!border-[var(--mw-dialog-cancel-border)]");
    expect(html).toContain("hover:!bg-[var(--mw-hover)]");
    expect(html).toContain("dark:hover:!bg-[var(--mw-settings-nav-active)]");
    expect(html.match(/fill=\"currentColor\"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="关闭"');
    expect(html).toContain('aria-busy="false"');
    expect(html.match(/\[&amp;&gt;svg\]:size-full/g)).toHaveLength(2);
  });

  test("exposes a localized accessible busy state", () => {
    const html = renderToStaticMarkup(
      <AccountLogoutDialogBody
        title="确认登出"
        description="登出后，进行中的任务将被暂停，是否确认登出？"
        confirmLabel="确认登出"
        cancelLabel="取消"
        closeLabel="关闭"
        processingLabel="处理中…"
        busy
        onCancel={() => undefined}
        onConfirm={() => undefined}
      />,
    );

    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('role="status"');
    expect(html).toContain("处理中…");
    expect(html).not.toContain(">确认登出</button>");
  });
});
