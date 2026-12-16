import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { shouldSkipRepeatLike } from "./message-feedback-policy";

const feedbackSource = readFileSync(new URL("./message-feedback.tsx", import.meta.url), "utf8");

describe("shouldSkipRepeatLike", () => {
  test("already liked: keep state and skip re-report", () => {
    expect(shouldSkipRepeatLike("up")).toBe(true);
  });

  test("neutral or disliked: allow like report", () => {
    expect(shouldSkipRepeatLike(null)).toBe(false);
    expect(shouldSkipRepeatLike("down")).toBe(false);
  });
});

describe("点踩弹窗深色底", () => {
  test("深色只用对话框底色，不叠浅色渐变和右上暖光", () => {
    expect(feedbackSource).toContain("dark:bg-[var(--mw-dialog-surface)] dark:[background-image:none]");
    expect(feedbackSource).toContain("blur-[50px] dark:hidden");
    expect(feedbackSource).not.toContain("dark:bg-[var(--mw-home-pane)]");
  });
});
