import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const source = readFileSync(resolve(import.meta.dir, "./workspace-ui.tsx"), "utf8");

describe("expert workspace top tabs match MasterGo 1127:44280", () => {
  test("selected pill uses tokenized fill and light icon", () => {
    expect(source).toContain("bg-[var(--mw-workspace-tab-active-bg)] text-[var(--mw-workspace-tab-active-fg)]");
    expect(source).toContain("border-[var(--mw-workspace-tab-active-border)]");
    expect(source).toContain("bg-[var(--mw-workspace-tab-idle-bg)]");
    expect(source).toContain('active && "brightness-0 invert"');
    expect(source).toContain("text-[var(--mw-workspace-tab-active-fg)]");
    expect(source).not.toContain('active ? "text-[var(--mw-gray-10)]"');
    expect(source).not.toContain(
      'active\n                ? "border border-[var(--mw-brand)] text-[var(--mw-gray-1)]"',
    );
  });

  test("top pills are 技能 / RPA流程助手 / 专家 / 工具", () => {
    const order = [...source.matchAll(/key: "(skills|staff|experts|connectors)"/g)].map(
      (match) => match[1],
    );
    expect(order).toEqual(["skills", "staff", "experts", "connectors"]);
    expect(source).toContain('label: "RPA流程助手"');
    expect(source).not.toContain('label: "数智员工"');
  });

  test("添加技能 uses the same outline colors as 我的专家", () => {
    const page = readFileSync(resolve(import.meta.dir, "./expert-workspace-page.tsx"), "utf8");
    expect(source).toContain("export const OUTLINE_ACTION_BUTTON_CLASS");
    expect(source).toContain("bg-[var(--mw-surface)]");
    expect(source).toContain("text-[var(--mw-brand)]");
    expect(page).toContain("OUTLINE_ACTION_BUTTON_CLASS");
    expect(page).not.toContain("min-w-[140px]");
    expect(page).not.toContain('bg-[var(--mw-brand)] px-5 text-[16px] leading-6 text-white');
  });

  test("default tab follows the first pill", () => {
    expect(source).toContain("export const WORKSPACE_DEFAULT_TAB: WorkspaceTabKey = TOP_TABS[0].key");
    const page = readFileSync(resolve(import.meta.dir, "./expert-workspace-page.tsx"), "utf8");
    expect(page).toContain("WORKSPACE_DEFAULT_TAB");
    expect(page).toContain("? (raw as WorkspaceTabKey) : WORKSPACE_DEFAULT_TAB");
    expect(page).toContain('key === WORKSPACE_DEFAULT_TAB ? "/experts"');
    expect(page).not.toContain('? (raw as WorkspaceTabKey) : "staff"');
    expect(page).not.toContain('key === "staff" ? "/experts"');
  });
});

describe("expert workspace dark canvas matches MasterGo 534:24142", () => {
  test("paints the home-page canvas behind a top-left rounded pane", () => {
    const page = readFileSync(resolve(import.meta.dir, "./expert-workspace-page.tsx"), "utf8");
    expect(page).toContain("bg-[var(--mw-home-page)]");
    expect(page).toContain("rounded-tl-[20px] bg-[var(--mw-home-pane)]");
    expect(page).toContain("[font-family:var(--mw-font-family-cn)]");
    expect(page).toContain("setHomeSurfaceActive(true)");
    expect(page).not.toContain("bg-white dark:bg-dls-surface");
    expect(page).not.toContain('const workspacePaneBg = "bg-[var(--mw-surface)]"');
  });

  test("loading overlay is frosted in light and transparent in dark", () => {
    expect(source).toContain(
      "absolute inset-0 bg-[rgba(255,255,255,0.7)] backdrop-blur-[20px] dark:bg-transparent dark:backdrop-blur-none",
    );
  });

  test("cards and installed badge use workspace tokens", () => {
    const css = readFileSync(resolve(import.meta.dir, "../../../app/index.css"), "utf8");
    expect(css).toContain("--mw-workspace-card: #2f3034;");
    expect(css).toContain("--mw-workspace-tab-active-bg: #2c4056;");
    expect(css).toContain("--mw-installed-badge-bg: #35584a;");
    expect(source).toContain('installed: { bg: "var(--mw-installed-badge-bg)", fg: "var(--mw-installed-badge-fg)", radius: "rounded-[5px]" }');
    expect(source).toContain("bg-[var(--mw-workspace-card)]");
    expect(source).toContain("rounded-full border bg-[var(--mw-workspace-card)]");
    expect(css).toContain("--mw-construction-tag-bg: #494f5b;");
  });
});
