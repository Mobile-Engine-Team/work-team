import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import {
  collectExpertBusinessTypePills,
  entryBusinessTypeName,
} from "./tabs-experts";

describe("entryBusinessTypeName", () => {
  test("trims businessTypeName and does not invent a fallback", () => {
    expect(entryBusinessTypeName({ businessTypeName: " 通用领域 " })).toBe("通用领域");
    expect(entryBusinessTypeName({ businessTypeName: "  " })).toBe("");
    expect(entryBusinessTypeName({})).toBe("");
  });
});

describe("collectExpertBusinessTypePills", () => {
  test("starts with 全部 and lists unique businessTypeName values", () => {
    expect(collectExpertBusinessTypePills([
      { businessTypeName: "通用领域" },
      { businessTypeName: " 财务 " },
      { businessTypeName: "通用领域" },
      { businessTypeName: "" },
      {},
    ])).toEqual([
      { key: "all", label: "全部" },
      { key: "财务", label: "财务" },
      { key: "通用领域", label: "通用领域" },
    ]);
  });
});

describe("expert catalog filter copy", () => {
  test("builds expert and team filter pills from businessTypeName", () => {
    const source = readFileSync(new URL("./tabs-experts.tsx", import.meta.url), "utf8");
    expect(source).toContain("collectExpertBusinessTypePills");
    expect(source).toContain("entryBusinessTypeName(entry)");
    expect(source).toContain("CatalogSortToggle");
    expect(source).not.toContain("entryCategoryLabel");
  });

  test("paints the expert catalog like skills: white pane, featured icon, filters below tabs", () => {
    const source = readFileSync(new URL("./tabs-experts.tsx", import.meta.url), "utf8");
    const catalog = source.slice(
      source.indexOf("与技能/工具一致：右侧铺白"),
      source.indexOf("function buildSceneOptions"),
    );
    expect(catalog).not.toContain("bg-[var(--mw-workspace-bg)]");
    expect(catalog).toContain("featured.svg");
    expect(catalog).toContain("CardSectionDivider");
    expect(catalog).not.toContain("underline={false}");
    expect(catalog.indexOf("<FilterPills")).toBeGreaterThan(catalog.indexOf("<SubTabs"));
    expect(catalog).toContain("WORKSPACE_SUBHEAD_OFFSET_CLASS");
  });
});

describe("installed expert card chrome", () => {
  test("hover 召唤 text; download uses progress ring; install-only then summon navigates with spin", () => {
    const source = readFileSync(new URL("./tabs-experts.tsx", import.meta.url), "utf8");
    expect(source).toContain('t("experts.installed_badge")');
    expect(source).toContain("titleAddon=");
    // 已安装展示从绿徽章改为对勾 + hover「已安装」气泡（对齐技能市场卡）：
    // 气泡 portal 到 body，避免轮播/滚动容器裁剪。
    expect(source).not.toContain("StatusBadge");
    expect(source).toContain("createPortal");
    expect(source).toContain("installedTipAnchorRef");
    // 气泡必须 pointer-events-none：否则气泡 hitbox 覆盖卡片顶部/对勾上方，
    // 移入对勾时抢走命中测试 → mouseleave/unmount → mouseenter/remount 高频循环
    // （悬浮「已安装」时窗口抖动，用户反馈）。
    expect(source).toContain("pointer-events-none fixed z-50");
    expect(source).toContain('t("experts.summon_action")');
    expect(source).toContain('t("experts.download_complete")');
    expect(source).toContain("trailing=");
    expect(source).toContain("h-6 w-[50px]");
    expect(source).toContain("rounded-[4px] bg-[var(--mw-brand)]");
    expect(source).toContain("WorkspaceDownloadProgressRing");
    expect(source).toContain("showInstallRing");
    expect(source).toContain("showSummonSpin");
    expect(source).toContain("alreadyInstalled");
    expect(source).toContain("setInstallingId");
    expect(source).toContain("group-hover:visible");
    expect(source).toContain("size-3 animate-spin rounded-full border-2 border-white/60 border-t-white");
    expect(source).not.toContain("WorkspaceLoadingSpinnerCompact");
    expect(source).not.toContain("AssetDownloadProgress");
    expect(source).not.toContain("useAssetDownloadStore");
    expect(source).not.toContain('t("experts.uninstall_action")');
    expect(source).not.toContain("onUninstall");
    expect(source).not.toContain("hover:bg-red-3/50");
    expect(source).not.toContain("ExpertUninstallConfirmModal");
    expect(source).not.toContain('t("experts.use_now")');
    expect(source).not.toContain("DropdownMenu");
    expect(source).not.toContain("showCounts={!installedEntry}");
  });
});

describe("expert catalog featured chip", () => {
  test("expert and team cards omit the 精选 chip; isFeatured still feeds the carousel", () => {
    const source = readFileSync(new URL("./tabs-experts.tsx", import.meta.url), "utf8");
    expect(source).toContain("entry.isFeatured");
    expect(source).not.toContain("isFeatured: entry.isFeatured");
  });
});

describe("专家详情弹窗深色底", () => {
  test("弹窗用对话框表面，深色为 #2F3034", () => {
    const source = readFileSync(new URL("./tabs-experts.tsx", import.meta.url), "utf8");
    expect(source).toContain(
      "max-h-[88vh] w-[520px] max-w-[92vw] flex-col overflow-hidden rounded-[8px] bg-[var(--mw-dialog-surface)]",
    );
  });

  test("标签、示例框和联系人卡片深色底为下拉面板色", () => {
    const source = readFileSync(new URL("./tabs-experts.tsx", import.meta.url), "utf8");
    const detail = source.slice(source.indexOf("export function ExpertDetailModal"), source.length);
    expect(detail).toContain('variant="soft" className="dark:bg-[var(--mw-dropdown-surface)]"');
    expect(detail).toContain("dark:bg-[var(--mw-dropdown-surface)] dark:hover:bg-[var(--mw-dropdown-row-hover)]");
    expect(detail.match(/p-3 dark:bg-\[var\(--mw-dropdown-surface\)\]/g)?.length).toBe(4);
  });
});

describe("市场召唤若从自动化弹窗来选专家则回自动化", () => {
  test("收尾走 finishSummonOrReturnToAutomation，不直接进新建任务", () => {
    const source = readFileSync(new URL("./tabs-experts.tsx", import.meta.url), "utf8");
    expect(source).toContain("completeAutomationExpertPick");
    expect(source).toContain("finishSummonOrReturnToAutomation");
    expect(source).toContain('navigate("/automation")');
  });
});
