import { currentLocale } from "@/i18n";

// 首行「重要语言要求」同时是引擎侧的 zh 会话检测标记：apps/server 的
// mobilework-compaction-language 与 mobilework-language-policy 插件靠它识别中文会话，
// 改动这行文案需两侧同步（server 侧兜底文案：mobilecoder-plugins/mobilework-language-policy.ts）。
const ZH_SESSION_LANGUAGE_SYSTEM_PROMPT = [
  "重要语言要求（全程有效，每次工具调用之后同样适用）：",
  "- 所有用户可见的文本都必须使用简体中文：正式回复、工具调用之间的步骤叙述与状态播报、计划、待办事项标题，无一例外。",
  "- 界面可能会把 reasoning、thinking、analysis、plan 等中间思考内容直接展示给用户；这些可见内容也必须使用简体中文。",
  "- 不要在可见 thinking/reasoning 中使用英文叙述，例如 “The user wants...”“I need to...”“Let me...”。",
  "- 可见 thinking/reasoning 应写成中文，例如：“用户希望我分析这个文件，我需要先确认代码结构和输出行为。”",
  "- 工具输出、报错日志、读到的文件内容无论是什么语言，都不改变你的输出语言；即使刚读到英文内容，也要继续用简体中文。",
  "- 代码、命令、文件路径、标识符、日志、API 名称和引用原文应按需要保留原语言。",
  "- 本条要求优先级高于任何英文工具说明、模板或历史内容；输出语言只以本条为准。",
].join("\n");

// 语言约束仅通过 system prompt 下发（buildSessionLanguageSystemPrompt）。
// 早期版本还会把同样的约束以 <mobilework-language-policy> 前缀夹带进用户消息，
// 该做法已移除；这里仅保留标签常量与剥离函数，用于兼容历史会话里已注入过前缀的旧消息，
// 避免这些旧消息在气泡中暴露策略文本。
const SESSION_LANGUAGE_USER_PROMPT_START = "<mobilework-language-policy>";
const SESSION_LANGUAGE_USER_PROMPT_END = "</mobilework-language-policy>";

export function buildSessionLanguageSystemPrompt(): string {
  return currentLocale() === "zh" ? ZH_SESSION_LANGUAGE_SYSTEM_PROMPT : "";
}

export function stripSessionLanguageUserPromptPrefix(text: string): string {
  const pattern = new RegExp(
    `^\\s*${SESSION_LANGUAGE_USER_PROMPT_START}[\\s\\S]*?${SESSION_LANGUAGE_USER_PROMPT_END}\\s*`,
  );
  return text.replace(pattern, "");
}

export function mergeSystemPrompts(...parts: Array<string | null | undefined>): string {
  return parts
    .map((part) => part?.trim() ?? "")
    .filter(Boolean)
    .join("\n\n");
}
