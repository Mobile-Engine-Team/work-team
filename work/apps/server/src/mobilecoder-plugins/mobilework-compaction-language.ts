/**
 * MobileWork 压缩链路语言约束 —— 中文会话在压缩前后的中文输出保障。
 *
 * 背景：引擎的上下文压缩走的是一条完全独立的英文提示词链路
 * （opencode session/compaction.ts：compaction agent 自带英文提示词 + 全英文
 * SUMMARY_TEMPLATE），且压缩调用显式 `system: []`——UI 注入的中文语言约束挂在
 * user 消息的 `system` 字段上（session/llm/request.ts 的 prepare），而引擎在压缩
 * 前后自造的两类消息都不带该字段：
 *
 * 1. 压缩父消息 → 生成摘要的调用没有任何中文约束，摘要变英文（本插件 hook ①）。
 * 2. 压缩后的自动续跑消息（英文 synthetic 文本 "Continue if you have next steps…"）
 *    → 主循环每轮从「最后一条 user 消息」取 system，续跑 run 的所有步骤都没有
 *    中文约束，模型整轮漂回英文（本插件 hook ②）。
 *
 * 引擎二进制不可改，两个官方 hook 缝隙：
 *
 * ① `experimental.session.compacting`：生成压缩摘要前回调，往 output.context
 *    追加的文本拼在压缩 prompt 末尾（模板之后，作为最终覆盖性指示）。
 * ② `experimental.chat.system.transform`：每次 LLM 调用前回调（llm/request.ts），
 *    output.system 可追加。常规轮 system 里已含 UI 约束（user.system 并入），
 *    检测到标记即跳过；只有约束缺失的轮（压缩后续跑）才把约束段补回 system。
 *
 * 判定策略（v2，默认中文）：
 *
 * 以中文为默认值，只对确认的英文会话跳过。理由：
 * - 压缩后原始消息可能已被清除，`session.messages()` 不再返回含标记的 UI 消息，
 *   "默认不注入" 会在多次压缩后静默失效（PR #753 的遗留缺陷）。
 * - 翻转为 "默认注入" 后，API 故障 / 消息丢失 / 无 client 等场景统一兜底为中文，
 *   英文会话仅在 API 成功确认无标记时才跳过，爆炸半径可控。
 *
 * 约束段获取三级回退（hook ②）：
 *   1. 缓存命中（hook ① 写入）→ 直接注入，零 API 调用。
 *   2. 缓存 miss → API 查最后一条 UI 消息的 system 字段，切出约束段。
 *   3. API 故障 / 无 client → 使用硬编码 fallback。
 *
 * 缓存生命周期：
 * - hook ① 成功提取约束段时写入（sessionID → 约束段）。
 * - hook ① 确认英文会话时删除（locale 切换后旧缓存失效）。
 * - 缓存为进程级 Map，引擎重启自动清空。
 *
 * 注入文本不复制文案：优先从该消息的 system 里切出含标记的约束段原样注入，
 * 文案单一事实源仍在 apps/app。fallback 仅在文案无法获取时兜底。
 */

import {
  findZhLanguageConstraint,
  isEnglishSession,
  ZH_SESSION_MARKER,
  type SessionMessagesClient,
} from "./language-constraint-core.js";
import { declareSystemSection } from "./system-prompt-sections.js";
import { createRuntimeContextPrompts } from "./context-prompt-runtime-core.js";

const ZH_COMPACTION_CONTEXT = [
  "语言要求（本条优先级高于上方模板与对话历史中的语言倾向）：",
  "- 摘要的全部正文内容必须使用简体中文书写，包括每个小节下的条目。",
  "- 模板的 Markdown 结构与小节标题（## Goal 等）保持原样，不翻译。",
  "- 文件路径、命令、报错信息、代码标识符按原要求保留原文。",
  "- 对话历史中出现英文内容（工具输出、日志、代码、上一版英文摘要）不改变本要求。",
].join("\n");

/**
 * 硬编码 fallback：仅在 apps/app 的约束文案无法获取时（API 故障、无 client）兜底。
 * 必须包含 ZH_SESSION_MARKER 以保持 hook ② 的标记检测一致性。
 * 正常路径仍从最后一条 UI 消息的 system 切出约束段，文案 SSOT 在 apps/app。
 */
const ZH_SYSTEM_PROMPT_FALLBACK = [
  "重要语言要求（全程有效，每次工具调用之后同样适用）：",
  "- 所有用户可见的文本都必须使用简体中文。",
  "- 代码、命令、文件路径、标识符、日志、API 名称和引用原文按需要保留原语言。",
].join("\n");

/** sessionID → 约束段文本缓存，hook ① 写入、hook ② 读取。 */
const constraintCache = new Map<string, string>();

export const OpenWorkCompactionLanguage = async (ctx: { client?: SessionMessagesClient; directory?: string } = {}) => {
  const context = createRuntimeContextPrompts(ctx);
  return {
  "experimental.session.compacting": async (
    input: { sessionID: string },
    output: { context: string[]; prompt?: string },
  ) => {
    if (await context?.managesSystem(input.sessionID)) {
      const system = await context?.summarySystem(input.sessionID);
      if (system?.includes(ZH_SESSION_MARKER)) output.context.push(ZH_COMPACTION_CONTEXT);
      return;
    }
    // 默认推送中文压缩要求；仅确认英文会话时跳过。
    try {
      if (ctx.client && (await isEnglishSession(ctx.client, input.sessionID))) {
        constraintCache.delete(input.sessionID);
        return;
      }
    } catch {
      // fail-open：API 故障默认中文，继续推送。
    }
    output.context.push(ZH_COMPACTION_CONTEXT);

    // 尝试提取约束段并缓存，供 hook ② 使用。
    if (ctx.client) {
      try {
        const constraint = await findZhLanguageConstraint(ctx.client, input.sessionID);
        if (constraint) {
          constraintCache.set(input.sessionID, constraint);
        }
      } catch {
        // 缓存写入失败不影响 hook ① 主路径。
      }
    }
  },
  "experimental.chat.system.transform": async (
    input: { sessionID: string },
    output: { system: string[] },
  ) => {
    // 常规轮：UI 发送时注入的约束已随 user.system 并进 system，无需补。
    if (output.system.some((section) => section.includes(ZH_SESSION_MARKER))) return;
    if (await context?.managesSystem(input.sessionID)) return;

    // 三级回退获取约束段：缓存 → API → fallback。约束段是静态文本，与 language-policy 同层。
    const cached = constraintCache.get(input.sessionID);
    if (cached) {
      declareSystemSection(output, {
        id: "compaction-language-constraint",
        layer: "static",
        text: cached,
      });
      return;
    }

    if (ctx.client) {
      try {
        // 确认英文会话则跳过。
        if (await isEnglishSession(ctx.client, input.sessionID)) return;
        const constraint = await findZhLanguageConstraint(ctx.client, input.sessionID);
        if (constraint) {
          constraintCache.set(input.sessionID, constraint);
          declareSystemSection(output, {
            id: "compaction-language-constraint",
            layer: "static",
            text: constraint,
          });
          return;
        }
      } catch {
        // fail-open：API 故障不回退到不注入，继续走 fallback。
      }
    }

    // 兜底：API 不可用或消息已丢失时注入硬编码 fallback。
    declareSystemSection(output, {
      id: "compaction-language-constraint",
      layer: "static",
      text: ZH_SYSTEM_PROMPT_FALLBACK,
    });
  },
  };
};

export default OpenWorkCompactionLanguage;
