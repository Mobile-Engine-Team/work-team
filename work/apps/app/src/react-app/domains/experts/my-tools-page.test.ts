import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

describe("my tools page layout", () => {
  test("uses the design header and compact cards", () => {
    const source = readFileSync(new URL("./my-tools-page.tsx", import.meta.url), "utf8");
    expect(source).toContain("工具 / 我的工具");
    expect(source).toContain('<ModuleSubpageHeader parentLabel="工具" currentLabel="我的工具" onBack={onBack} />');
    const header = readFileSync(new URL("../../shell/module-layout.tsx", import.meta.url), "utf8");
    expect(header).toContain("dark:bg-transparent");
    expect(source).not.toContain("返回工具列表");
    expect(source).toContain("min-h-[98px]");
    expect(source).toContain("rounded-full");
    expect(source).toContain("text-[12px] leading-[18px] text-[var(--mw-gray-2)]");
  });

  test("disconnected tool cards use the installed-skill closed background", () => {
    const source = readFileSync(new URL("./my-tools-page.tsx", import.meta.url), "utf8");
    expect(source).toContain('connected ? "bg-[var(--mw-workspace-card)]" : "bg-[var(--mw-gray-10)]"');
    expect(source).toContain("<MarketAssetAvatar");
    expect(source).toContain("muted");
  });
});
