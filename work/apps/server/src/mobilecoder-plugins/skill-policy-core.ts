import { readSkillPolicy, type SkillSnapshot } from "@openwork/mobilework-paths/skill-policy";
import { mobileworkRetiredSkillExclusions } from "@openwork/mobilework-paths";

import { declareSystemSection } from "./system-prompt-sections.js";
import { contextDigest } from "./context-prompt-store.js";
import type { createContextPromptController, ContextMessage } from "./context-prompt-core.js";

type SkillConfig = {
  permission?: string | Record<string, unknown>;
  agent?: Record<string, { permission?: string | Record<string, unknown> }>;
};
type HistoryMessage = ContextMessage;

const SKILL_POLICY_REMINDER_PREFIX = '<system-reminder source="mobilework-skill-policy">\n';
const RETIRED_SKILL_IDS = mobileworkRetiredSkillExclusions();
const RETIRED_SKILL_SET = new Set(RETIRED_SKILL_IDS);

/** 已退役技能不再进入提示词，但仍保留权限与工具调用的硬拒绝。 */
function withRetiredSkillExclusions(snapshot: SkillSnapshot): SkillSnapshot {
  const enabled = Object.fromEntries(
    Object.entries(snapshot.enabled).filter(([id]) => !RETIRED_SKILL_SET.has(id)),
  );
  return { ...snapshot, enabled };
}

function skillPolicyInstruction(snapshot: SkillSnapshot): string {
  const disabled = Object.entries(snapshot.enabled).filter(([, value]) => !value).map(([id]) => id);
  const enabled = Object.entries(snapshot.enabled).filter(([, value]) => value).map(([id]) => id);
  return `当前技能状态版本：${snapshot.revision}。已启用的托管技能：${enabled.join("、") || "无"}；已禁用的托管技能：${disabled.join("、") || "无"}。本轮技能状态覆盖历史加载记录、旧回答和压缩摘要中的技能指令或可用性判断。请根据本轮可用技能重新匹配当前用户请求；历史中“未启用/无法使用”的结论不适用于本轮已启用的技能，匹配时应通过 skill 工具重新加载。不得加载或继续按禁用的技能执行，不得重复历史中的“技能已加载/已执行”作为本轮执行结果。用户提及禁用技能时说明当前未启用；仍可正常讨论历史事实。`;
}

function appendSkillPolicyReminder(messages: HistoryMessage[], snapshot: SkillSnapshot): void {
  const index = messages.reduce((last, message, index) => message.info?.role === "user" ? index : last, -1);
  if (index === -1) return;
  const message = messages[index];
  // Old refusals can dominate a repeated request even when the system catalog
  // is fresh. Put the same run policy beside the latest request, without
  // changing the user's text, stored history, or other plugins' reminders.
  const parts = (message.parts ?? []).filter(part => !(
    part.type === "text" && part.synthetic === true && part.text?.startsWith(SKILL_POLICY_REMINDER_PREFIX)
  ));
  messages[index] = { ...message, parts: [...parts, {
    type: "text",
    synthetic: true,
    text: `${SKILL_POLICY_REMINDER_PREFIX}${skillPolicyInstruction(snapshot)}\n</system-reminder>`,
  }] };
}

export function expireDisabledSkillHistory(messages: HistoryMessage[], snapshot: SkillSnapshot): void {
  for (const [index, message] of messages.entries()) {
    // Copy the request view; never mutate a stored/reused part or its state.
    if (!message.parts) continue;
    messages[index] = { ...message, parts: message.parts.map(part => {
      const name = part.state?.input?.name;
      if (part.type !== "tool" || part.tool !== "skill" || typeof name !== "string" || (snapshot.enabled[name] !== false && !RETIRED_SKILL_SET.has(name))) return part;
      return { ...part, state: { ...part.state, output: `技能 ${name} 已禁用。此前加载的正文已在本轮失效，不得沿用其步骤或声称本轮已加载。` } };
    }) };
  }
}

/** 提示、历史投影与调用权限读取已发布策略；不再把技能状态绑定到实例初始化。 */
export function createSkillPolicyPlugin(read = readSkillPolicy, context?: ReturnType<typeof createContextPromptController>) {
  const snapshot = async () => {
    const published = (await read())?.published ?? null;
    return published ? withRetiredSkillExclusions(published) : null;
  };
  const policy = (current: SkillSnapshot | null) => {
    if (!current) return undefined;
    const text = `${SKILL_POLICY_REMINDER_PREFIX}${skillPolicyInstruction(current)}\n</system-reminder>`;
    return { fingerprint: contextDigest([1, current.revision,
      Object.entries(current.enabled).sort(([a], [b]) => a.localeCompare(b)), text]), text };
  };
  return {
    config: async (_config: SkillConfig) => { await context?.configure(policy(await snapshot())); },
    "experimental.chat.messages.transform": async (_input: unknown, output: { messages: HistoryMessage[] }) => {
      const current = await snapshot();
      if (current) expireDisabledSkillHistory(output.messages, current);
      const fixed = await context?.project(output.messages, policy(current));
      if (current && !fixed) appendSkillPolicyReminder(output.messages, current);
    },
    "chat.message": async (input: { sessionID?: string; agent?: string }, output: { message: NonNullable<ContextMessage["info"]>; parts: NonNullable<ContextMessage["parts"]> }) => {
      await context?.submitted(input, { info: output.message, parts: output.parts }, policy(await snapshot()));
    },
    "experimental.compaction.autocontinue": async (input: { sessionID: string; agent: string; message: NonNullable<ContextMessage["info"]>; overflow: boolean }) => {
      await context?.autocontinue(input);
    },
    "experimental.session.compacting": async (input: { sessionID: string }) => { await context?.compacting(input.sessionID); },
    event: async ({ event }: { event: { type: string; properties?: { sessionID?: string; info?: { id?: string; revert?: unknown } } } }) => {
      const sessionID = event.properties?.sessionID ?? event.properties?.info?.id;
      if (!sessionID) return;
      if (event.type === "session.compacted") await context?.compacted(sessionID, policy(await snapshot()));
      if (event.type === "session.deleted") await context?.removed(sessionID);
      if (event.type === "session.updated" && event.properties?.info?.revert) await context?.suspended(sessionID);
    },
    "experimental.chat.system.transform": async (_input: unknown, output: { system: string[] }) => {
      const current = await snapshot();
      if (current) declareSystemSection(output, { id: "skill-policy", layer: "semi", text: skillPolicyInstruction(current) });
    },
    "tool.execute.before": async (input: { tool: string }, output: { args: Record<string, unknown> }) => {
      const current = await snapshot();
      const name = output.args.name;
      if (input.tool === "skill" && typeof name === "string" && (current?.enabled[name] === false || RETIRED_SKILL_SET.has(name))) {
        throw new Error(`SKILL_DISABLED: 技能 ${name} 当前未启用。`);
      }
    },
  };
}
