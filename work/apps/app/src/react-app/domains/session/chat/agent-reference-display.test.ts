import { describe, expect, test } from "bun:test";
import type { QuestionInfo } from "@opencode-ai/sdk/v2/client";
import {
  agentProductLabel,
  formatQuestionForDisplay,
  localizeAgentReferences,
} from "./agent-reference-display";

/**
 * 引擎 plan_exit / plan_enter 的确认文案模板取自随包 @mobile-coder/engine 0.1.2
 * 的 tool/plan.ts（zh / en 两种 locale），升级引擎时这些用例会先红，提醒同步文案映射。
 */
const planExitZh = (): QuestionInfo => ({
  question: "/tmp/plans/1700000000-quiet-knight.md 的计划已完成，要切换到 \"build\" 智能体并开始实现吗？（15 秒无响应将保持 plan 模式）",
  header: "切换到 build",
  options: [
    { label: "同意", description: "切换到 \"build\" 智能体并开始执行计划" },
    { label: "跳过", description: "什么都不做，留在 plan 模式继续完善" },
  ],
  custom: false,
});

const planEnterZh = (): QuestionInfo => ({
  question: "要切换到 plan 智能体以修改方案 /tmp/plans/1700000000-quiet-knight.md 吗？（15 秒无响应将保持当前模式；拒绝则不能改该方案）",
  header: "切回 Plan 模式",
  options: [
    { label: "同意", description: "切换到 plan 智能体并允许修改方案" },
    { label: "跳过", description: "保持当前智能体，不允许修改方案文件" },
  ],
  custom: false,
});

describe("localizeAgentReferences", () => {
  test("plan_exit 中文：question / header / 选项 description 里的 build 换成执行模式", () => {
    const formatted = formatQuestionForDisplay(planExitZh());
    expect(formatted.question).toBe(
      "/tmp/plans/1700000000-quiet-knight.md 的计划已完成，要切换到执行模式并开始实现吗？（15 秒无响应将保持 plan 模式）",
    );
    expect(formatted.header).toBe("切换到执行模式");
    expect(formatted.options[0]?.description).toBe("切换到执行模式并开始执行计划");
    expect(formatted.options[1]?.description).toBe("什么都不做，留在 plan 模式继续完善");
  });

  test("plan_enter 中文：plan 智能体换成计划模式", () => {
    const formatted = formatQuestionForDisplay(planEnterZh());
    expect(formatted.question).toBe(
      "要切换到计划模式以修改方案 /tmp/plans/1700000000-quiet-knight.md 吗？（15 秒无响应将保持当前模式；拒绝则不能改该方案）",
    );
    expect(formatted.options[0]?.description).toBe("切换到计划模式并允许修改方案");
    // 已经是产品口吻的 header 不动。
    expect(formatted.header).toBe("切回 Plan 模式");
  });

  test("历史 mobilework agent 显示为执行模式", () => {
    expect(localizeAgentReferences("要切换到 \"mobilework\" 智能体并开始实现吗？")).toBe(
      "要切换到执行模式并开始实现吗？",
    );
    expect(agentProductLabel("mobilework")).toBe("执行模式");
  });

  test("英文模板：the \"build\" agent / Switch to build 同样产品化", () => {
    expect(
      localizeAgentReferences(
        'Plan at /tmp/plans/x.md is complete. Switch to the "build" agent and start implementing?',
      ),
    ).toBe("Plan at /tmp/plans/x.md is complete. Switch to 执行模式 and start implementing?");
    expect(localizeAgentReferences("Switch to build")).toBe("Switch to 执行模式");
  });

  test("答案 label 与未知 agent 不改写；普通正文里的 build/plan 单词不误伤", () => {
    const formatted = formatQuestionForDisplay(planExitZh());
    expect(formatted.options.map((option) => option.label)).toEqual(["同意", "跳过"]);
    expect(localizeAgentReferences("要切换到 \"my-expert\" 智能体吗？")).toBe(
      "要切换到 \"my-expert\" 智能体吗？",
    );
    expect(localizeAgentReferences("请解释 build 与 plan 的区别")).toBe("请解释 build 与 plan 的区别");
    expect(localizeAgentReferences("")).toBe("");
  });
});
