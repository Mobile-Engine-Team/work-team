import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const illustrationSource = readFileSync(
  resolve(import.meta.dir, "./files-empty-illustration.tsx"),
  "utf8",
);
const workbenchSource = readFileSync(
  resolve(import.meta.dir, "./workbench-panel.tsx"),
  "utf8",
);
const sidePanelSource = readFileSync(
  resolve(import.meta.dir, "./side-panel.tsx"),
  "utf8",
);

describe("dark empty illustration", () => {
  test("uses the design gray icon only in dark mode", () => {
    expect(illustrationSource).toContain('from "@/assets/workbench/files-empty-dark.svg"');
    expect(illustrationSource).toContain('from "@/assets/workbench/files-empty.png"');
    expect(illustrationSource).toContain("dark:hidden");
    expect(illustrationSource).toContain("dark:block");
    expect(workbenchSource).toContain("<FilesEmptyIllustration />");
    expect(sidePanelSource).toContain("<FilesEmptyIllustration />");
    expect(workbenchSource).not.toContain("files-empty.png");
  });
});
