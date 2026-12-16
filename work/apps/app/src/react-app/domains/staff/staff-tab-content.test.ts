import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

describe("staff workspace pane", () => {
  test("uses the expert-workspace white pane without a nested gray card", () => {
    const staff = readFileSync(new URL("./staff-tab-content.tsx", import.meta.url), "utf8");
    const workspace = readFileSync(
      new URL("../experts/expert-workspace-page.tsx", import.meta.url),
      "utf8",
    );
    expect(staff).toContain('bg-[var(--mw-home-pane)]');
    expect(staff).toContain("WORKSPACE_SUBHEAD_OFFSET_CLASS");
    expect(staff).not.toContain("bg-[var(--mw-workspace-bg)]");
    expect(staff).not.toContain("rounded-[10px] bg-[var(--staff-surface-bg)]");
    expect(workspace).toContain('bg-[var(--mw-home-pane)]');
    expect(workspace).not.toContain("bg-[var(--mw-workspace-bg)]");
  });
});
