/** @jsxImportSource react */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const toastSource = readFileSync(join(import.meta.dir, "asset-load-retry-toast.tsx"), "utf8");
const sonnerSource = readFileSync(
  join(import.meta.dir, "../../../components/ui/sonner.tsx"),
  "utf8",
);
const indexCss = readFileSync(join(import.meta.dir, "../../../app/index.css"), "utf8");

describe("Message 全局提示深色底", () => {
  test("token：浅色白底、深色 #3a3b3f", () => {
    expect(indexCss).toMatch(/--mw-message-surface:\s*#ffffff/);
    expect(indexCss).toMatch(/--mw-message-surface:\s*#3a3b3f/);
  });

  test("技能/资产失败 toast 与 sonner Message 共用 --mw-message-surface", () => {
    expect(toastSource).toContain("bg-[var(--mw-message-surface)]");
    expect(toastSource).not.toMatch(/bg-white[^"]*mw-message-shadow/);
    expect(sonnerSource).toContain("bg-[var(--mw-message-surface)]");
    expect(sonnerSource).not.toContain("dark:bg-dls-surface");
  });
});
