/**
 * 计划模式切换确认文案的产品化（渲染层展示用）。
 *
 * 引擎（随包 @mobile-coder/engine 0.1.2，OpenCode 1.16.2 fork）的 plan_exit / plan_enter
 * 确认 question 直接把内部 agent id 拼进用户可见文案，例如：
 *   - plan_exit zh：`…要切换到 "build" 智能体并开始实现吗？`，header `切换到 build`
 *   - plan_enter zh：`要切换到 plan 智能体以修改方案 …`
 *   - en 同形：`Switch to the "build" agent …` / `Switch to build`
 * 面板是 MobileWork 的用户界面，不应出现 build / mobilework / plan 这类内部 agent id，
 * 因此渲染前统一替换成产品模式名（执行模式 / 计划模式 / 问一问）。
 *
 * 约束：
 * - **只改展示文本**：question / header / 选项 description；选项 label 是提交给引擎校验的
 *   答案值（validateReply 按原 label 匹配），绝不能改写。
 * - 未知 agent id（专家、其他子智能体）保持原样，不猜测展示名。
 * - 模式名唯一来源是 `WORK_MODES`，这里不重复写「执行模式」等字面量。
 */
import type { QuestionInfo } from "@opencode-ai/sdk/v2/client";

import { WORK_MODES, type WorkMode } from "../surface/composer/work-mode";

const AGENT_ID = "[A-Za-z0-9_-]+";

/** 产品模式 label（唯一来源：composer 的工作模式定义）。 */
export function workModeLabel(mode: WorkMode): string {
  return WORK_MODES.find((item) => item.key === mode)?.label ?? mode;
}

/** 引擎 agent id → 产品模式；未知（专家等）返回 undefined，展示层保持原样。 */
export function agentProductLabel(agentId: string): string | undefined {
  switch (agentId) {
    case "build":
    case "mobilework":
      return workModeLabel("craft");
    case "plan":
      return workModeLabel("plan");
    case "ask":
      return workModeLabel("ask");
    default:
      return undefined;
  }
}

function replaceAgent(match: string, agentId: string): string {
  return agentProductLabel(agentId) ?? match;
}

/**
 * 把文案里的 agent 引用替换成产品模式名。只处理「agent 引用」形态：
 * `"<id>" 智能体`、`<id> 智能体`、`the "<id>" agent`、header 的 `切换到 <id>` / `Switch to <id>`。
 * 普通句子里的 build/plan 单词不动，避免误改模型正文。
 */
export function localizeAgentReferences(text: string): string {
  if (!text) return text;
  let next = text;
  // zh：`"build" 智能体`（连同前导空格一起吃掉，结果如「切换到执行模式」）
  next = next.replace(new RegExp(` ?"(${AGENT_ID})" 智能体`, "g"), replaceAgent);
  // zh：`plan 智能体`（plan_enter 的不带引号形态）
  next = next.replace(new RegExp(` (${AGENT_ID}) 智能体`, "g"), replaceAgent);
  // en：`the "build" agent`
  next = next.replace(new RegExp(`the "(${AGENT_ID})" agent`, "g"), replaceAgent);
  // header：`切换到 build` / `Switch to build`
  next = next.replace(new RegExp(`^切换到 (${AGENT_ID})$`), (match, agentId: string) => {
    const label = agentProductLabel(agentId);
    return label ? `切换到${label}` : match;
  });
  next = next.replace(new RegExp(`^Switch to (${AGENT_ID})$`), (match, agentId: string) => {
    const label = agentProductLabel(agentId);
    return label ? `Switch to ${label}` : match;
  });
  return next;
}

/**
 * 渲染前的 question 展示副本：question / header / 选项 description 做 agent 产品化，
 * 选项 label（答案值）与其余字段原样保留。
 */
export function formatQuestionForDisplay(question: QuestionInfo): QuestionInfo {
  return {
    ...question,
    question: localizeAgentReferences(question.question),
    header: localizeAgentReferences(question.header),
    options: question.options.map((option) => ({
      ...option,
      description: localizeAgentReferences(option.description),
    })),
  };
}
