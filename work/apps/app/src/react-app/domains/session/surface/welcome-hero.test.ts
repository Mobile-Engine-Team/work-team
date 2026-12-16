import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const heroSource = readFileSync(resolve(import.meta.dir, "./welcome-hero.tsx"), "utf8");
const draftSource = readFileSync(resolve(import.meta.dir, "../chat/new-task-draft.tsx"), "utf8");
const composerSource = readFileSync(resolve(import.meta.dir, "./composer/composer.tsx"), "utf8");
const cssSource = readFileSync(resolve(import.meta.dir, "../../../../app/index.css"), "utf8");
const brandSource = readFileSync(resolve(import.meta.dir, "../../../shell/brand.ts"), "utf8");

describe("welcome hero matches MasterGo 534:26537 chrome", () => {
  test("keeps the existing brand title copy", () => {
    expect(brandSource).toContain('WELCOME_HERO_TITLE = "Mobile熠动，Work智简"');
    expect(heroSource).toContain("{WELCOME_HERO_TITLE}");
    expect(heroSource).toContain("text-[32px] font-medium leading-[40px]");
    expect(heroSource).not.toContain("text-[36px]");
  });

  test("paints dark new-task chrome with homepage-2 surfaces", () => {
    expect(cssSource).toContain("--mw-home-page: #2f3034;");
    expect(cssSource).toContain("--mw-home-pane: #191b1f;");
    expect(cssSource).toContain("--mw-welcome-scene-rail: #3a3b3f;");
    expect(cssSource).toContain("--mw-welcome-chip-hover-bg: #2f3034;");
    expect(cssSource).toContain("--mw-welcome-chip-hover-border: #2f3034;");
    expect(heroSource).toContain("dark:bg-[color:var(--mw-welcome-chip-hover-bg)]");
    expect(composerSource).toContain("dark:bg-[var(--mw-composer-shell)]");
    expect(composerSource).toContain("dark:bg-[var(--mw-composer-inner)]");
    expect(cssSource).toContain("--mw-composer-shell: #2f3034;");
    expect(cssSource).toContain("--mw-composer-inner: #3a3b3f;");
    expect(cssSource).toContain("--mw-composer-footer-hover: #f9fafc;");
    expect(cssSource).toContain("--mw-composer-send-bg: #f9fafc;");
    expect(cssSource).toContain("--mw-composer-send-disabled-bg: #7c8085;");
    expect(heroSource).toContain("bg-[var(--mw-welcome-chip-bg)]");
    expect(composerSource).toContain("bg-[var(--mw-composer-shell)]");
    expect(composerSource).toContain("bg-[var(--mw-composer-inner)]");
  });

  test("dark composer footer hover stays gray and send uses Gray10 / Gray3", () => {
    const iconsSource = readFileSync(
      resolve(import.meta.dir, "../../../design-system/composer-icons.tsx"),
      "utf8",
    );
    const pickerSource = readFileSync(
      resolve(import.meta.dir, "./composer/permission-picker.tsx"),
      "utf8",
    );
    expect(iconsSource).toContain("hover:text-[color:var(--mw-composer-footer-hover)]");
    expect(iconsSource).toContain("bg-[color:var(--mw-composer-send-bg)]");
    expect(iconsSource).toContain("disabled:bg-[color:var(--mw-composer-send-disabled-bg)]");
    expect(draftSource).toContain("COMPOSER_FOOTER_TRIGGER");
    expect(pickerSource).toContain("COMPOSER_FOOTER_TRIGGER");
    expect(draftSource).not.toContain("hover:text-[color:var(--mw-brand)]");
    expect(pickerSource).not.toContain(
      'hover:text-[color:var(--mw-brand)] disabled:opacity-60"',
    );
    expect(composerSource).not.toContain("disabled:bg-[color:var(--mw-divider)]");
  });

  test("uses responsive home insets with a fixed 990 cap and vertically centers it", () => {
    expect(draftSource).toContain("overflow-y-auto px-[var(--mw-home-inline-padding)] py-6");
    expect(cssSource).toContain("--mw-home-inline-padding: clamp(24px, calc(21.25vw - 146px), 160px);");
    expect(draftSource).toContain('className="my-auto flex w-full flex-col"');
    expect(draftSource).toContain("mx-auto flex w-full max-w-[990px] flex-col items-stretch");
    expect(draftSource).not.toContain("pt-[91px]");
    expect(draftSource).not.toContain("m-auto flex w-full max-w-[1038px]");
    expect(draftSource).not.toContain("overflow-y-auto px-6 py-6");
    expect(draftSource).not.toContain("zoom:");
    expect(draftSource).not.toContain("homeViewportScale");
  });

  test("home composer is not sticky so Tab focus cannot break the centered layout", () => {
    // 会话态 sticky bottom-0；首页 homeChrome 必须 relative，避免 Tab/scrollIntoView 顶布局。
    expect(composerSource).toContain('props.homeChrome ? "relative" : "sticky bottom-0"');
    expect(draftSource).toContain("homeScrollRef");
    expect(draftSource).toContain('scroller.addEventListener("focusin", onFocusIn)');
  });

  test("welcome scene tabs and chips stay mouse-only in tab order", () => {
    // 避免输入框 Tab 绕到欢迎区「从头切换」并触发 scrollIntoView 顶布局。
    expect(heroSource).toContain("tabIndex={-1}");
  });

  test("chip preset installs treat the bundled package as authoritative", () => {
    // 漂移副本（旧版本升级残留）必须被内置包原子替换；不带 overwrite 会
    // skill_already_exists（2026-10-10 远控/首页技能安装冲突回归）。
    expect(heroSource).toContain("engineInstallSkillPackage(root, id, { overwrite: true })");
  });
});
