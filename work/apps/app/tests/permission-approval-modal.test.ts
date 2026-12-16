import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PendingPermission } from "../src/app/types";

import {
  PermissionApprovalPanel,
  permissionDetailRows,
} from "../src/react-app/domains/session/chat/permission-approval-modal";

function pendingPermission(overrides: Partial<PendingPermission> = {}): PendingPermission {
  return {
    id: "permission-1",
    sessionID: "session-1",
    permission: "bash",
    patterns: ["rm -rf dist"],
    metadata: {},
    // SDK 的 PermissionRequest.always 是 string[]（已授予 always 的 pattern 列表），
    // 不再是 { session, project } 布尔对象。空数组 = 原先两个 false 的语义。
    always: [],
    receivedAt: 1,
    ...overrides,
  };
}

describe("permission approval modal helpers", () => {
  test("surfaces risk-bearing metadata as review rows", () => {
    expect(
      permissionDetailRows({
        command: "rm -rf dist",
        description: "Remove build output",
        cwd: "/workspace/project",
        filepath: "/workspace/project/src/app.ts",
        diff: "-old\n+new",
        output: "not shown before approval",
      }).map((row) => [row.label, row.value]),
    ).toEqual([
      ["命令", "rm -rf dist"],
      ["说明", "Remove build output"],
      ["工作目录", "/workspace/project"],
      ["文件", "/workspace/project/src/app.ts"],
      ["差异", "-old\n+new"],
    ]);
  });

  test("deduplicates alternate file metadata keys", () => {
    expect(
      permissionDetailRows({
        filepath: "/workspace/project/a.ts",
        filePath: "/workspace/project/b.ts",
      }).map((row) => [row.label, row.value]),
    ).toEqual([["文件", "/workspace/project/a.ts"]]);
  });

  test("summarizes apply-patch file metadata", () => {
    expect(
      permissionDetailRows({
        files: [
          { type: "add", relativePath: "src/new.ts" },
          { type: "delete", filePath: "/workspace/project/src/old.ts" },
          { type: "", path: "src/update.ts" },
        ],
      }).map((row) => [row.label, row.value]),
    ).toEqual([
      ["文件", "add: src/new.ts\ndelete: /workspace/project/src/old.ts\nchange: src/update.ts"],
    ]);
  });

  test("keeps keyboard order on the safer one-shot approval before session approval", () => {
    const html = renderToStaticMarkup(
      React.createElement(PermissionApprovalPanel, {
        // L2 才有「在会话期间允许」；L3（无命令可判时 fail-closed）会隐藏该按钮。
        permission: pendingPermission({ metadata: { command: "node scripts/gen.js" } }),
        respondPermission: () => {},
        onEnableFullAccess: () => {},
      }),
    );

    // 只看有文字的操作按钮：面板顶部的折叠/展开是纯图标按钮(aria-label,无文本),
    // 不参与「保守 → 宽松」这条决策序列,不该把它算进顺序断言。
    const buttonLabels = Array.from(html.matchAll(/<button\b[\s\S]*?<\/button>/g))
      .map((match) => match[0].replace(/<[^>]*>/g, "").trim())
      .filter((label) => label.length > 0);

    // 顺序:拒绝 -> 允许一次 -> 在会话期间允许 -> 开启完全访问权限
    // (从最保守到最宽松,键盘 Tab 顺序的安全递进)。
    expect(buttonLabels).toEqual(["拒绝", "允许一次", "在会话期间允许", "开启完全访问权限"]);
  });

  test("L3 红线卡保留会话允许与完全访问入口，并显示高风险与可恢复性", () => {
    const html = renderToStaticMarkup(
      React.createElement(PermissionApprovalPanel, {
        permission: pendingPermission({ metadata: { command: "rm -rf /var/data" } }),
        respondPermission: () => {},
        onEnableFullAccess: () => {},
      }),
    );
    const buttonLabels = Array.from(html.matchAll(/<button\b[\s\S]*?<\/button>/g))
      .map((match) => match[0].replace(/<[^>]*>/g, "").trim())
      .filter((label) => label.length > 0);
    // 产品 20261027 确认：L2/L3 都保留「在会话期间允许」与「开启完全访问权限」。
    expect(buttonLabels).toEqual([
      "拒绝",
      "允许一次",
      "在会话期间允许",
      "开启完全访问权限",
    ]);
    expect(html).toContain("高风险");
    expect(html).toContain("可恢复性");
  });

  test("文件类改动显示差异摘要（文件数 / 增删行 / 关键片段）", () => {
    const html = renderToStaticMarkup(
      React.createElement(PermissionApprovalPanel, {
        permission: pendingPermission({
          permission: "edit",
          patterns: ["src/a.ts"],
          metadata: {
            filepath: "/workspace/project/src/a.ts",
            diff: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n",
          },
        }),
        respondPermission: () => {},
      }),
    );
    expect(html).toContain("变更摘要");
    expect(html).toContain("1 个文件");
    expect(html).toContain("+1 / -1");
    expect(html).toContain("+new");
  });

  test("disables enable full access button when no callback is provided", () => {
    const html = renderToStaticMarkup(
      React.createElement(PermissionApprovalPanel, {
        permission: pendingPermission({ metadata: { command: "node scripts/gen.js" } }),
        respondPermission: () => {},
      }),
    );

    const fullAccessButton = Array.from(html.matchAll(/<button\b[\s\S]*?<\/button>/g))
      .map((match) => match[0])
      .find((btn) => btn.includes("开启完全访问权限"));
    expect(fullAccessButton).toBeDefined();
    expect(fullAccessButton).toMatch(/disabled/);
  });

  test("keeps command details on one line and puts actions on the last row", () => {
    const html = renderToStaticMarkup(
      React.createElement(PermissionApprovalPanel, {
        permission: pendingPermission({
          metadata: { command: "echo a very long command that should stay on one line" },
        }),
        respondPermission: () => {},
      }),
    );

    expect(html).toContain("详情");
    expect(html).toContain("truncate");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("justify-end");
    expect(html).toContain("rounded-2xl shadow-[0px_12px_20px_0px_rgba(159,179,216,0.4)]");
    expect(html).toContain("rounded-lg border border-[var(--mw-gray-8)] bg-[var(--mw-gray-10)]");
    expect(html.indexOf("详情")).toBeLessThan(html.indexOf("拒绝"));
    expect(html).not.toContain("absolute bottom-0");
    expect(html).not.toContain("<details");

    const surface = readFileSync(
      new URL("../src/react-app/domains/session/surface/session-surface.tsx", import.meta.url),
      "utf8",
    );
    const composer = readFileSync(
      new URL("../src/react-app/domains/session/surface/composer/composer.tsx", import.meta.url),
      "utf8",
    );
    expect(surface).toContain("hideInput={Boolean(props.activePermission || props.activeQuestion)}");
    expect(composer).toContain("hideInput?: boolean");
    expect(composer).toContain("props.hideInput ? null");
  });

  test("uses readable labels for generic permission titles", () => {
    const html = renderToStaticMarkup(
      React.createElement(PermissionApprovalPanel, {
        permission: pendingPermission({ permission: "todowrite" }),
        respondPermission: () => {},
      }),
    );

    expect(html).toContain("批准 Todo写入？");
    expect(html).not.toContain("批准 todowrite？");
  });

  test("影响行按目标路径说归属：工作空间里的改权限命令不能说成「不在当前空间里」", () => {
    const html = renderToStaticMarkup(
      React.createElement(PermissionApprovalPanel, {
        permission: pendingPermission({ metadata: { command: "chmod 777 newfile.txt" } }),
        workspaceRoot: "/home/me/workspace",
        respondPermission: () => {},
      }),
    );

    expect(html).toContain("会改动当前空间文件夹里名为 newfile.txt 的文件的权限，文件内容不变。");
    expect(html).toContain("改动都在当前空间文件夹内！");
    // 反例方向：改权限不是文件增删改，也不该落到「系统」定式。
    expect(html).not.toContain("改动不在当前空间里！");
    expect(html).not.toContain("会改动系统里的设置、服务或文件");
    expect(html).toContain("高风险");
  });

  test("影响行说的是删掉的文件夹，不是丢弃输出的空设备", () => {
    const html = renderToStaticMarkup(
      React.createElement(PermissionApprovalPanel, {
        permission: pendingPermission({
          metadata: { command: 'rm -rf "/home/me/Downloads/mobilework-uat-linux-x64 (2)" 2>/dev/null' },
        }),
        workspaceRoot: "/home/me/workspace",
        respondPermission: () => {},
      }),
    );

    expect(html).toContain("会删掉你电脑上的「下载」文件夹里的名为 mobilework-uat-linux-x64 (2) 的文件夹。");
    // 反例方向：改前这里说的是重定向目标（/dev/null → 「名为 null 的文件夹」+「覆盖」）。
    expect(html).not.toContain("名为 null 的文件夹");
    expect(html).not.toContain("会覆盖项目外的某个文件夹");
    // 位置点名真实文件夹：只删「下载」里的东西，不能把「桌面」也捎上。
    expect(html).not.toContain("「桌面」和「下载」");
  });
});
