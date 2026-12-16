import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const sessionPageSource = readFileSync(
  resolve(import.meta.dir, "./session-page.tsx"),
  "utf8",
);
const workbenchSource = readFileSync(
  resolve(import.meta.dir, "../panel/workbench-panel.tsx"),
  "utf8",
);

describe("session canvas matches new-task surface", () => {
  test("paints the home-page canvas behind the rounded session pane", () => {
    expect(sessionPageSource).toContain("bg-[var(--mw-home-page)]");
    expect(sessionPageSource).toContain("rounded-tl-[20px] bg-[var(--mw-home-pane)]");
    expect(sessionPageSource).toContain("!workbenchExpanded && \"rounded-tl-[20px] bg-[var(--mw-home-pane)]\"");
    expect(sessionPageSource).not.toContain('workbenchExpanded && "ps-6"');
    expect(sessionPageSource).not.toContain("showNewTaskDraft && \"rounded-tl-[20px] bg-[var(--mw-home-pane)]\"");
  });

  test("does not keep the in-session body on workspace-bg", () => {
    expect(sessionPageSource).not.toMatch(
      /showNewTaskDraft\s*\?\s*"bg-transparent"\s*:\s*"bg-\[var\(--mw-workspace-bg\)\]/,
    );
  });

  test("new-task header overlays content so the welcome column can center", () => {
    expect(sessionPageSource).toContain('showNewTaskDraft && "relative"');
    expect(sessionPageSource).toContain(
      'className="absolute inset-x-0 top-0 z-10 flex h-14 items-center gap-3 bg-transparent px-4 md:px-5 mac:titlebar-drag"',
    );
    expect(sessionPageSource).not.toContain(
      'className="z-10 flex h-14 shrink-0 items-center gap-3 bg-transparent px-4 md:px-5 mac:titlebar-drag"',
    );
  });

  test("paints the docked workbench pane, and fullscreen lower area is gray-10 with 16px inset", () => {
    expect(sessionPageSource).toContain('workbenchExpanded && "bg-[var(--mw-home-pane)] dark:bg-[var(--mw-home-pane)]"');
    expect(workbenchSource).toContain("rounded-lg bg-[var(--mw-gray-10)]");
    expect(workbenchSource).toContain('expanded ? cn(horizontalInset, "pb-[16px]") : "pb-4"');
    const previewSource = readFileSync(resolve(import.meta.dir, "../artifacts/preview.tsx"), "utf8");
    expect(previewSource).toContain("px-[16px] py-4");
    expect(previewSource).toContain("mw-preview-card");
    expect(previewSource).toContain("px-8 pt-2 pb-6");
    expect(previewSource).not.toContain("max-w-[1054px]");
    expect(previewSource).not.toContain("p-[56px]");
    expect(previewSource).not.toContain("max-w-[816px]");
    expect(workbenchSource).toContain("mw-workbench-preview-expanded");
    const indexCss = readFileSync(resolve(import.meta.dir, "../../../../app/index.css"), "utf8");
    expect(indexCss).toContain(".mw-workbench-preview-expanded .mw-preview-scroll");
    expect(indexCss).toContain("padding-top: 32px;");
    expect(indexCss).toContain(".mw-workbench-preview-expanded .mw-preview-card");
    expect(indexCss).toContain("max-width: 1054px;");
    expect(indexCss).toContain("padding: 24px 56px 56px;");
    const markdownSource = readFileSync(
      resolve(import.meta.dir, "../../../../components/markdown/markdown.tsx"),
      "utf8",
    );
    expect(markdownSource).toContain(
      '1: "my-6 text-[24px] leading-[32px] font-medium text-[var(--mw-preview-heading)] dark:text-dls-text"',
    );
    expect(markdownSource).toContain(
      '2: "my-5 text-[18px] leading-[26px] font-medium text-[var(--mw-preview-heading)] dark:text-dls-text"',
    );
    expect(markdownSource).toContain(
      '3: "my-4 text-[16px] leading-[24px] font-medium text-[var(--mw-preview-heading)] dark:text-dls-text"',
    );
    expect(workbenchSource).toContain('expanded ? "dark:bg-[var(--mw-home-pane)]" : "dark:bg-[var(--mw-home-page)]"');
    expect(workbenchSource).toContain(
      'expanded ? "mw-workbench-preview-expanded dark:bg-[var(--mw-home-page)]" : "dark:bg-[var(--mw-composer-inner)]"',
    );
    expect(sessionPageSource).toContain('bg-[var(--mw-gray-7)]');
    expect(workbenchSource).toContain("border-b border-[var(--mw-gray-7)]");
  });
});
