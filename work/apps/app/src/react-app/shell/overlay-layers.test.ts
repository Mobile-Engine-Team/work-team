import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import {
  ENGINE_RELOAD_PROMPT_Z_INDEX,
  ISSUE_FEEDBACK_Z_INDEX,
  PROGRESS_OVERLAY_Z_INDEX,
} from "./overlay-layers";

/**
 * 层级不变量：首发全屏浮层是不透明的，任何「在首发流程里等用户决策」的弹窗都必须
 * 高于它。曾经 `EngineReloadPrompt` 用 z-[60]，而 `BrandProgressOverlay` 用 z-[1000]，
 * 于是首发在第 1 步「准备工作区」等一个被浮层盖住的决策弹窗 —— 永久停住、日志里也
 * 没有任何请求可查。
 */
describe("全屏浮层层级", () => {
  test("引擎重载弹窗必须高于首发进度浮层", () => {
    expect(ENGINE_RELOAD_PROMPT_Z_INDEX).toBeGreaterThan(PROGRESS_OVERLAY_Z_INDEX);
  });

  test("一键上报弹窗必须高于首发进度浮层", () => {
    expect(ISSUE_FEEDBACK_Z_INDEX).toBeGreaterThan(PROGRESS_OVERLAY_Z_INDEX);
  });

  test("各处渲染都消费常量，不再各写 z-index 字面量", () => {
    const prompt = readFileSync(new URL("./engine-reload-prompt.tsx", import.meta.url), "utf8");
    const overlay = readFileSync(new URL("./brand-progress-overlay.tsx", import.meta.url), "utf8");
    const issueFeedback = readFileSync(
      new URL("../domains/settings/mobilework/components/issue-feedback-dialog.tsx", import.meta.url),
      "utf8",
    );
    expect(prompt).toContain("ENGINE_RELOAD_PROMPT_Z_INDEX");
    expect(prompt).not.toContain("z-[60]");
    expect(overlay).toContain("PROGRESS_OVERLAY_Z_INDEX");
    expect(overlay).not.toContain("z-[1000]");
    expect(issueFeedback).toContain("ISSUE_FEEDBACK_Z_INDEX");
    expect(issueFeedback).not.toContain("z-50");
  });
});
