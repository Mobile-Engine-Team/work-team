import { describe, expect, it } from "bun:test";

import {
  getDisplaySessionTitle,
  isGeneratedSessionTitle,
  PENDING_SESSION_TITLE_MAX_CHARS,
  PENDING_SESSION_TITLE_MAX_WIDTH,
  previewTitleFromUserMessage,
} from "./session-title";

const ENGINE_PLACEHOLDER = "New session - 2026-08-04T00:00:00.000Z";

describe("previewTitleFromUserMessage", () => {
  it("returns empty when the user message has no visible text", () => {
    expect(previewTitleFromUserMessage("")).toBe("");
    expect(previewTitleFromUserMessage("   \n\t  ")).toBe("");
  });

  it("returns the full message when it is at most 50 characters", () => {
    expect(previewTitleFromUserMessage("git")).toBe("git");
    const exact = "字".repeat(PENDING_SESSION_TITLE_MAX_CHARS);
    expect(previewTitleFromUserMessage(exact)).toBe(exact);
  });

  it("truncates overflow with ... when the message is longer than 50 characters", () => {
    const overflow = "字".repeat(PENDING_SESSION_TITLE_MAX_CHARS + 3);
    expect(previewTitleFromUserMessage(overflow)).toBe(
      `${"字".repeat(PENDING_SESSION_TITLE_MAX_CHARS)}...`,
    );
  });

  it("sizes the header title box for 50 characters plus the ellipsis suffix", () => {
    expect(PENDING_SESSION_TITLE_MAX_WIDTH).toBe(
      `${PENDING_SESSION_TITLE_MAX_CHARS + 3}em`,
    );
  });

  it("collapses whitespace so the sidebar stays a single line", () => {
    expect(previewTitleFromUserMessage("  git\n提交  规范  ")).toBe("git 提交 规范");
  });
});

describe("getDisplaySessionTitle", () => {
  it("treats the engine timestamp title as a placeholder", () => {
    expect(isGeneratedSessionTitle(ENGINE_PLACEHOLDER)).toBe(true);
  });

  it("uses the pending user-message preview before a real title exists", () => {
    expect(getDisplaySessionTitle(ENGINE_PLACEHOLDER, "git")).toBe("git");
    expect(getDisplaySessionTitle("", "git")).toBe("git");
  });

  it("replaces the pending preview once the generated title arrives", () => {
    expect(getDisplaySessionTitle("Git 使用说明", "git")).toBe("Git 使用说明");
  });
});
