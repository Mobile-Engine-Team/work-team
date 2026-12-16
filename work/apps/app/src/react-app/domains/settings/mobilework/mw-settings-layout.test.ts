import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const routeSource = readFileSync(resolve(import.meta.dir, "./mw-settings-route.tsx"), "utf8");
const sectionsSource = readFileSync(resolve(import.meta.dir, "./sections.ts"), "utf8");
const systemPageSource = readFileSync(resolve(import.meta.dir, "./pages/system.tsx"), "utf8");

describe("settings modal matches MasterGo 627:27150", () => {
  test("orders the left nav 软件配置 before 安全与审计", () => {
    const software = sectionsSource.indexOf('key: "software"');
    const security = sectionsSource.indexOf('key: "security"');
    expect(software).toBeGreaterThan(-1);
    expect(security).toBeGreaterThan(-1);
    expect(software).toBeLessThan(security);
  });

  test("keeps the Palette glyph for 个性化 and MasterGo icons for the rest", () => {
    expect(sectionsSource).toContain("MwSettingsAccountIcon");
    expect(sectionsSource).toContain("MwSettingsSystemIcon");
    expect(sectionsSource).toContain("MwSettingsMemoryIcon");
    expect(sectionsSource).toContain("MwSettingsModelsIcon");
    expect(sectionsSource).toContain("MwSettingsChainIcon");
    expect(sectionsSource).toContain("MwSettingsSecurityIcon");
    expect(sectionsSource).toContain("MwSettingsHelpIcon");
    expect(sectionsSource).toContain("icon: Palette");
    expect(sectionsSource).toContain('from "lucide-react"');
  });

  test("places a Gray7 dashed divider at x=172 with 24px before the right pane at 196", () => {
    // 窗口 850；左底到 172；菜单左右各 16 → 选中底宽 140、不贴分割线；右栏 630@x=196。
    expect(routeSource).toContain(
      "left-[172px] w-0 border-l border-dashed border-[var(--mw-gray-7)] dark:hidden",
    );
    expect(routeSource).toContain("left-[196px]");
    expect(routeSource).toContain('flex w-[172px] flex-col items-stretch gap-3 px-4');
    // 菜单项内部左右 padding 同为 12（px-3），与设计稿 padding: 6px 12px 一致。
    expect(routeSource).toContain("w-full items-center gap-2 rounded-[4px] px-3 py-1.5");
    expect(routeSource).toContain("w-[172px] bg-[var(--mw-settings-nav-surface)]");
    expect(routeSource).not.toContain("border-r border-[var(--mw-gray-6)]");
    expect(routeSource).not.toContain("left-[248px]");
    expect(routeSource).not.toContain("w-[221px]");
  });

  test("paints the settings window and confirm dialogs with dialog-surface", () => {
    const cssSource = readFileSync(
      resolve(import.meta.dir, "../../../../app/index.css"),
      "utf8",
    );
    const confirmSource = readFileSync(
      resolve(import.meta.dir, "./components/mw-confirm-dialog.tsx"),
      "utf8",
    );
    const shortcutsSource = readFileSync(
      resolve(import.meta.dir, "./components/shortcuts-dialog.tsx"),
      "utf8",
    );
    const debugLogSource = readFileSync(
      resolve(import.meta.dir, "./components/debug-log-dialog.tsx"),
      "utf8",
    );
    expect(cssSource).toContain("--mw-dialog-surface: var(--mw-home-page);");
    expect(cssSource).toContain("--mw-settings-nav-surface: #3a3b3f;");
    expect(cssSource).toContain("--mw-dropdown-surface: var(--mw-settings-nav-surface);");
    expect(cssSource).toContain("--mw-dropdown-surface: #444548;");
    expect(cssSource).toContain("--mw-dropdown-row-hover: #525256;");
    expect(cssSource).toContain("--mw-dropdown-row-selected: #2c4056;");
    expect(cssSource).toContain("--mw-tooltip-surface: #525256;");
    expect(cssSource).toContain("--mw-dropdown-field-border: #525256;");
    expect(cssSource).toContain("--mw-dropdown-separator: #525256;");
    expect(cssSource).toContain("--mw-settings-nav-active: #444548;");
    expect(cssSource).toContain("--mw-settings-card-surface: var(--mw-settings-nav-surface);");
    expect(cssSource).toContain("--popover: var(--mw-dropdown-surface);");
    expect(routeSource).toContain("bg-[var(--mw-dialog-surface)]");
    expect(routeSource).toContain("bg-[var(--mw-settings-nav-active)]");
    expect(routeSource).not.toContain('hover:bg-[var(--mw-hover)]"');
    expect(routeSource).not.toContain("bg-[var(--mw-brand-bg)] font-medium text-[var(--mw-brand)]");
    expect(confirmSource).toContain("bg-[var(--mw-dialog-surface)]");
    expect(routeSource).toContain("<MwConfirmDialog");
    // 软件配置「编辑/打开」弹窗与修改模型同用 dialog-surface（深色 #2f3034，非 surface 冷蓝）。
    expect(shortcutsSource).toContain("bg-[var(--mw-dialog-surface)]");
    expect(debugLogSource).toContain("bg-[var(--mw-dialog-surface)]");
    expect(shortcutsSource).not.toContain(
      "bg-[var(--mw-surface)] shadow-[0_24px_64px_rgba(0,0,0,0.18)]",
    );
    expect(debugLogSource).not.toContain(
      "bg-[var(--mw-surface)] shadow-[0_24px_64px_rgba(0,0,0,0.18)]",
    );
    // 快捷键行与控件：card-surface / nav-active，不用冷蓝 gray-9 行底。
    expect(shortcutsSource).toContain(
      "rounded-[8px] bg-[var(--mw-settings-card-surface)] px-3 py-2.5",
    );
    expect(shortcutsSource).toContain("dark:bg-[var(--mw-settings-nav-active)]");
    expect(shortcutsSource).not.toContain("rounded-[8px] bg-[var(--mw-gray-9)]");
    expect(routeSource).toContain("h-[680px] max-h-[calc(100%-2rem)] w-[calc(100%-2rem)] max-w-[850px]");
    expect(routeSource).toContain("mw-settings-pane-scroll h-full overflow-x-hidden overflow-y-auto");
    expect(routeSource).toContain("rounded-[8px]");
    expect(systemPageSource).toContain("flex min-h-[72px] items-start justify-between gap-6 pb-4");
    expect(systemPageSource).toContain('className="w-[168px] min-w-[168px] shrink-0 gap-1"');
    expect(systemPageSource).not.toContain("flex h-[72px] items-start justify-between gap-6");
    expect(routeSource).not.toContain(
      "max-w-[990px] -translate-x-1/2 -translate-y-1/2 rtl:translate-x-1/2 overflow-hidden rounded-[14px] border border-[var(--mw-gray-6)] bg-[var(--mw-surface)]",
    );
    expect(routeSource).not.toContain("bg-[var(--mw-dialog-surface)] pl-6");
  });

  test("paints both one-click report dialogs with dialog-surface", () => {
    const issueFeedbackSource = readFileSync(
      resolve(import.meta.dir, "./components/issue-feedback-dialog.tsx"),
      "utf8",
    );
    const reportSource = readFileSync(
      resolve(import.meta.dir, "./components/feedback-report-dialog.tsx"),
      "utf8",
    );
    // 深色 #2f3034 / 浅色白底：两个「一键上报」弹窗共用同一 surface 令牌。
    // 异常卡、消息菜单与 toast 打开的全局弹窗此前写死 bg-white，深色下白底 +
    // 近白文字（--mw-gray-1）几乎不可读。
    expect(issueFeedbackSource).toContain("bg-[var(--mw-dialog-surface)]");
    expect(issueFeedbackSource).toContain("shadow-[var(--mw-account-dialog-shadow)]");
    expect(issueFeedbackSource).not.toContain("bg-white");
    expect(reportSource).toContain("bg-[var(--mw-dialog-surface)]");
  });

  test("paints settings content cards with card-surface", () => {
    const kitSource = readFileSync(resolve(import.meta.dir, "./kit.tsx"), "utf8");
    const memorySource = readFileSync(resolve(import.meta.dir, "./pages/memory.tsx"), "utf8");
    const personalizationSource = readFileSync(
      resolve(import.meta.dir, "./pages/personalization.tsx"),
      "utf8",
    );
    expect(kitSource).toContain("bg-[var(--mw-settings-card-surface)]");
    expect(memorySource).toContain("bg-[var(--mw-settings-card-surface)]");
    expect(memorySource).not.toContain("rounded-[10px] bg-[var(--mw-gray-9)]");
    // 深色自定义指令输入框与「加载欢迎语」卡同色（--mw-settings-card-surface）。
    expect(personalizationSource).toContain("dark:bg-[var(--mw-settings-card-surface)]");
  });
});
