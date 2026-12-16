import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { t } from "../src/i18n";
import {
  SIDEBAR_ACTION_ASSETS,
  SIDEBAR_ACTION_MENU_STYLES,
  SIDEBAR_DESTRUCTIVE_ITEM_CLASS,
  getSidebarActionAssets,
  getSessionRowPresentation,
  getSessionSidebarActionIds,
  getWorkspaceActionMenuHeight,
  getWorkspaceSidebarActionIds,
} from "../src/react-app/domains/session/sidebar/sidebar-action-contract";

const publicDirectory = resolve(import.meta.dir, "../public");
const appStyles = readFileSync(resolve(import.meta.dir, "../src/app/index.css"), "utf8");

describe("sidebar action contract", () => {
  test("local workspace actions match the MasterGo order", () => {
    expect(getWorkspaceSidebarActionIds({ workspaceType: "local", canRecover: false })).toEqual([
      "add-task",
      "rename",
      "reveal",
      "delete",
    ]);
  });

  test("remote workspace preserves connection recovery without a fake reveal action", () => {
    expect(getWorkspaceSidebarActionIds({ workspaceType: "remote", canRecover: true })).toEqual([
      "add-task",
      "rename",
      "recover",
      "test-connection",
      "edit-connection",
      "delete",
    ]);
  });

  test("workspace menu height grows with the number of contract actions", () => {
    expect(getWorkspaceActionMenuHeight(4)).toBe(164);
    expect(getWorkspaceActionMenuHeight(5)).toBe(202);
    expect(getWorkspaceActionMenuHeight(6)).toBe(240);
  });

  test("session actions contain only the approved operations", () => {
    expect(getSessionSidebarActionIds({ canRename: true, canDelete: true, canReveal: true })).toEqual([
      "toggle-pin",
      "rename",
      "reveal",
      "delete",
    ]);
  });

  test("session pin menu icon uses the same mask treatment as rename", () => {
    const sidebarSource = readFileSync(
      resolve(import.meta.dir, "../src/react-app/domains/session/sidebar/app-sidebar.tsx"),
      "utf8",
    );
    expect(sidebarSource).toContain("SIDEBAR_ACTION_ASSETS.sessionPin");
    expect(sidebarSource).not.toContain("<Pin ");
  });

  test("Chinese session pin actions use the approved single-line copy", () => {
    expect(t("sidebar_actions.pin_session", "zh")).toBe("置顶");
    expect(t("sidebar_actions.unpin_session", "zh")).toBe("取消置顶");
  });

  test("English session pin actions fit the fixed MasterGo menu", () => {
    expect(t("sidebar_actions.pin_session", "en")).toBe("Pin");
    expect(t("sidebar_actions.unpin_session", "en")).toBe("Unpin");
  });

  test("Chinese sidebar menus use the MasterGo copy", () => {
    expect(t("sidebar_actions.add_task", "zh")).toBe("添加工作任务");
    expect(t("sidebar_actions.rename_workspace", "zh")).toBe("重命名");
    expect(t("sidebar_actions.delete_workspace", "zh")).toBe("删除工作空间");
    expect(t("sidebar_actions.rename_session", "zh")).toBe("重命名");
    expect(t("sidebar_actions.reveal_session_folder", "zh")).toBe("打开文件夹");
    expect(t("sidebar_actions.reveal_session_folder_finder", "zh")).toBe("在Finder中显示");
    expect(t("sidebar_actions.delete_session", "zh")).toBe("删除");
  });

  test("session actions omit callbacks that are not wired", () => {
    expect(getSessionSidebarActionIds({ canRename: false, canDelete: false, canReveal: false })).toEqual([
      "toggle-pin",
    ]);
  });

  test("unpinned session rows keep their existing presentation", () => {
    expect(getSessionRowPresentation(false)).toEqual({ className: "", iconSrc: null });
  });

  test("pinned session rows use the supplied icon and repeating 36px background", () => {
    const presentation = getSessionRowPresentation(true);

    expect(presentation.iconSrc).toBe(SIDEBAR_ACTION_ASSETS.pinnedSessionIcon);
    expect(presentation.className).toContain("h-9");
    expect(presentation.className).toContain(SIDEBAR_ACTION_ASSETS.pinnedSessionBackground);
    expect(presentation.className).toContain("100%_36px");
    expect(presentation.className).toContain("bg-repeat-x");
  });

  test("workspace menu content uses the approved fixed dimensions", () => {
    expect(SIDEBAR_ACTION_MENU_STYLES.workspaceContent).toContain("--mw-sidebar-action-workspace-width");
    expect(SIDEBAR_ACTION_MENU_STYLES.workspaceContent).toContain("--mw-sidebar-action-workspace-height");
  });

  test("session menu content keeps the approved minimum width while fitting the label", () => {
    expect(SIDEBAR_ACTION_MENU_STYLES.sessionContent).toContain("--mw-sidebar-action-session-width");
    expect(SIDEBAR_ACTION_MENU_STYLES.sessionContent).toContain("--mw-sidebar-action-session-height");
    expect(SIDEBAR_ACTION_MENU_STYLES.sessionContent).toContain("w-fit");
    // 会话菜单文案随语言变化，不得再写死宽度，否则「在Finder中显示」会被裁掉。
    expect(SIDEBAR_ACTION_MENU_STYLES.sessionContent).not.toMatch(
      /\sw-\[var\(--mw-sidebar-action-session-width\)\]/,
    );
  });

  test("menu items use the approved size, typography, radius, and interaction colors", () => {
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("--mw-sidebar-action-item-height");
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("--mw-sidebar-action-font-size");
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("--mw-sidebar-action-line-height");
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("--mw-sidebar-action-item-radius");
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("--mw-sidebar-action-font-family");
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("--mw-sidebar-action-active-bg");
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("--mw-sidebar-action-active-text");
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("--mw-sidebar-action-text");
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("whitespace-nowrap");
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("*:text-[inherit]!");
  });

  test("menu item interaction colors override inherited menu content states", () => {
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("focus:bg-[var(--mw-sidebar-action-active-bg)]!");
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("focus:text-[var(--mw-sidebar-action-active-text)]!");
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("data-highlighted:bg-[var(--mw-sidebar-action-active-bg)]!");
    expect(SIDEBAR_ACTION_MENU_STYLES.item).toContain("data-highlighted:text-[var(--mw-sidebar-action-active-text)]!");
  });

  test("destructive menu item text stays red across interaction states", () => {
    expect(SIDEBAR_DESTRUCTIVE_ITEM_CLASS).toContain("text-[var(--mw-sidebar-action-danger)]!");
    expect(SIDEBAR_DESTRUCTIVE_ITEM_CLASS).toContain("focus:text-[var(--mw-sidebar-action-danger)]!");
    expect(SIDEBAR_DESTRUCTIVE_ITEM_CLASS).toContain("data-highlighted:text-[var(--mw-sidebar-action-danger)]!");
  });

  test("menu surfaces use rounded theme tokens without hard-coded colors", () => {
    for (const contentStyle of [
      SIDEBAR_ACTION_MENU_STYLES.workspaceContent,
      SIDEBAR_ACTION_MENU_STYLES.sessionContent,
    ]) {
      expect(contentStyle).toContain("rounded-[var(--mw-sidebar-action-menu-radius)]");
      expect(contentStyle).toContain("border-[var(--mw-sidebar-action-border)]");
      expect(contentStyle).toContain("bg-[var(--mw-sidebar-action-surface)]");
      expect(contentStyle).toContain("shadow-[var(--mw-sidebar-action-shadow)]");
      expect(contentStyle).not.toMatch(/#[\da-f]{3,8}/i);
    }
    expect(SIDEBAR_ACTION_MENU_STYLES.item).not.toMatch(/#[\da-f]{3,8}/i);
    expect(SIDEBAR_DESTRUCTIVE_ITEM_CLASS).not.toMatch(/#[\da-f]{3,8}/i);
  });

  test("menu tokens preserve the MasterGo geometry and adapt to dark mode", () => {
    expect(appStyles).toContain("--mw-sidebar-action-session-width: 124px");
    expect(appStyles).toContain("--mw-sidebar-action-session-height: 164px");
    expect(appStyles).toContain("--mw-sidebar-action-item-radius: 3px");
    expect(appStyles).toContain("--mw-sidebar-action-menu-radius: 8px");
    expect(appStyles).toContain("--mw-sidebar-action-surface: var(--mw-surface)");
    expect(appStyles).toContain("--mw-sidebar-action-border: var(--mw-card-line)");
    expect(appStyles).toContain("--mw-sidebar-action-surface: var(--mw-dropdown-surface)");
    expect(appStyles).toContain("--mw-sidebar-action-border: var(--mw-divider)");
    expect(appStyles).toContain("--mw-sidebar-action-active-bg: var(--mw-brand-bg)");
    expect(appStyles).toContain("--mw-sidebar-action-danger: var(--red-9)");
    expect(appStyles).toContain("--mw-sidebar-action-shadow: var(--dls-shell-shadow)");
  });

  test("sidebar action assets point to SVG files in public", () => {
    for (const assetUrl of Object.values(SIDEBAR_ACTION_ASSETS)) {
      const assetPath = resolve(publicDirectory, assetUrl.slice(1));
      expect(existsSync(assetPath)).toBe(true);
      expect(readFileSync(assetPath, "utf8")).toStartWith("<svg");
    }
  });

  test("sidebar action image URLs honor the Vite base in packaged Electron", () => {
    expect(getSidebarActionAssets("./").workspaceAdd).toBe(
      "./mobilework/sidebar-actions/workspace-add.svg",
    );
    expect(getSidebarActionAssets("/").pinnedSessionIcon).toBe(
      "/mobilework/sidebar-actions/pinned-session-icon.svg",
    );
  });

  test("pinned session assets preserve their supplied dimensions and colors", () => {
    const pinnedIcon = readFileSync(
      resolve(publicDirectory, SIDEBAR_ACTION_ASSETS.pinnedSessionIcon.slice(1)),
      "utf8",
    );
    const pinnedBackground = readFileSync(
      resolve(publicDirectory, SIDEBAR_ACTION_ASSETS.pinnedSessionBackground.slice(1)),
      "utf8",
    );

    expect(pinnedIcon).toContain('width="12"');
    expect(pinnedIcon).toContain('height="12"');
    expect(pinnedIcon).toContain("#F8B02D");
    expect(pinnedBackground).toContain('height="36"');
    expect(pinnedBackground).toContain("#FFFBE6");
  });
});
