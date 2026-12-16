/**
 * MobileWork 统一语言策略 —— 任何会话、任何一轮 LLM 调用的中文输出保障。
 *
 * 背景：完整的中文语言约束（6+1 行，见 apps/app 的 ZH_SESSION_LANGUAGE_SYSTEM_PROMPT）
 * 只由 UI 发送路径随 user.system 下发，天然覆盖不到：
 * - task 子智能体会话（引擎内置英文 subagent prompt，无 UI 消息）；
 * - 压缩后的自动续跑轮（引擎自造 continue 消息不带 system）；
 * - server 发起的会话（如知识摄入，knowledge-conversion-service 不带 system）。
 *
 * mobilework-compaction-language 的 hook② 只给这些缺口补一段 3 行弱版 fallback，
 * 不含 thinking 语言规则；同时模型可见上下文里引擎内置工具描述是英文（20+ 个，
 * 仅 todowrite 被单独中文化），持续诱导英文思考/叙述——测试中各模型输出中英文混杂
 * 即由此产生（详见 docs/fix-records/2026-09-18-language-mix-policy-plugin.md）。
 *
 * 本插件在引擎侧做三件模型无关的结构性加固：
 *
 * ① `experimental.chat.system.transform`（每次 LLM 调用前）：
 *    - system 已含中文标记（常规 UI 轮）→ 末尾追加一句尾部重申（recency 强化）；
 *    - 不含标记 → 注入**完整约束段**（替代 compaction-language 的 3 行弱版），
 *      获取顺序：进程内缓存 → 从最后一条 UI 消息 system 切出（判定逻辑与
 *      compaction-language 同源，共享 language-constraint-core.js，文案 SSOT 仍在
 *      apps/app）→ 硬编码完整兜底；
 *    - 确认英文会话（最后一条 UI 消息 system 存在且不含标记）→ 一律不注入。
 *
 * ② `tool.definition`（每次解析工具定义）：给所有内置/插件工具描述追加一句
 *    统一的中文语言锚点，从源头压低工具 schema 的英文占比；MCP 外部工具
 *    （toolID 含 mcp，语言不受控）跳过。幂等由 includes 自查保证——hook 每次
 *    拿到的是引擎原始描述。
 *
 * 与 mobilework-compaction-language 的关系：本插件注册在前，约束缺失轮由本插件
 * 补全（带标记），compaction-language 的 hook② 检测到标记即跳过，其 3 行 fallback
 * 退化为双保险；压缩摘要 context 补丁（hook①）仍由 compaction-language 独家负责。
 */

import {
  findZhLanguageConstraint,
  isEnglishSession,
  ZH_SESSION_MARKER,
  type SessionMessagesClient,
} from "./language-constraint-core.js";
import { declareSystemSection } from "./system-prompt-sections.js";
import { createRuntimeContextPrompts } from "./context-prompt-runtime-core.js";

/**
 * 硬编码兜底：完整版中文语言约束。必须与 apps/app 的
 * ZH_SESSION_LANGUAGE_SYSTEM_PROMPT 保持同步（首行即检测标记，必含）。
 * 正常路径优先从最后一条 UI 消息的 system 切出约束段原样注入，文案 SSOT 在 apps/app。
 */
const ZH_LANGUAGE_POLICY_FALLBACK = [
  "重要语言要求（全程有效，每次工具调用之后同样适用）：",
  "- 所有用户可见的文本都必须使用简体中文：正式回复、工具调用之间的步骤叙述与状态播报、计划、待办事项标题，无一例外。",
  "- 界面可能会把 reasoning、thinking、analysis、plan 等中间思考内容直接展示给用户；这些可见内容也必须使用简体中文。",
  "- 不要在可见 thinking/reasoning 中使用英文叙述，例如 “The user wants...”“I need to...”“Let me...”。",
  "- 可见 thinking/reasoning 应写成中文，例如：“用户希望我分析这个文件，我需要先确认代码结构和输出行为。”",
  "- 工具输出、报错日志、读到的文件内容无论是什么语言，都不改变你的输出语言；即使刚读到英文内容，也要继续用简体中文。",
  "- 代码、命令、文件路径、标识符、日志、API 名称和引用原文应按需要保留原语言。",
  "- 本条要求优先级高于任何英文工具说明、模板或历史内容；输出语言只以本条为准。",
].join("\n");

/**
 * 尾部重申：system 数组的最后位置对模型遵从度影响最强。每次调用追加一句，
 * 对抗工具输出/英文 schema 带来的语境漂移。英文会话不追加（尊重 locale 选择）。
 */
const ZH_LANGUAGE_TAIL_REMINDER =
  "再次强调：所有用户可见的输出——包括 thinking/推理、步骤叙述与正文——一律使用简体中文，与工具说明、代码、日志的语言无关。";

/**
 * 工具描述中文锚点：一句话压低整个工具列表的英文占比。
 */
const TOOL_DESCRIPTION_ZH_ANCHOR =
  "\n\n语言：使用本工具时，面向用户的说明、总结与输出一律使用简体中文。";

/** toolID 含 mcp 的视为外部 MCP 工具，其描述语言不受控，跳过。 */
const MCP_TOOL_ID_PATTERN = /mcp/i;

/** sessionID → 约束段文本缓存；进程级，引擎重启自动清空。 */
const constraintCache = new Map<string, string>();

/**
 * 尾部重申是刻意的尾锚：合成时排在整条 system 最后（recency），不随其它段提前。
 * 各 declare 调用一律写字面量 id/layer —— `system-prompt-layers.test.ts` 静态解析
 * 这些字面量来钉住"哪一段属于哪一层"的契约，变量形式会让守卫失效。
 */
export const MobileWorkLanguagePolicy = async (ctx: { client?: SessionMessagesClient; directory?: string } = {}) => {
  const context = createRuntimeContextPrompts(ctx);
  return {
  "experimental.chat.system.transform": async (
    input: { sessionID: string },
    output: { system: string[] },
  ) => {
    // 常规 UI 轮：完整约束已随 user.system 并入 system，只补尾部重申。
    if (output.system.some((section) => section.includes(ZH_SESSION_MARKER))) {
      declareSystemSection(output, {
        id: "language-tail-reminder",
        layer: "control",
        text: ZH_LANGUAGE_TAIL_REMINDER,
      });
      return;
    }

    // A 已在基础块之前按本次 info 恢复；空/缺失也保留原义。
    // 此 hook 没有消息 ID，不能再用会话缓存/最新输入为当前请求推断语言。
    // 摘要中文要求由 compacting 的独立来源核验负责；C0/S 保持原路径。
    if (await context?.managesSystem(input.sessionID)) return;

    // 约束缺失轮：优先注入完整约束段（缓存 → API 切取 → 兜底）。约束段是静态文本。
    const cached = constraintCache.get(input.sessionID);
    if (cached) {
      declareSystemSection(output, { id: "language-constraint", layer: "static", text: cached });
      declareSystemSection(output, {
        id: "language-tail-reminder",
        layer: "control",
        text: ZH_LANGUAGE_TAIL_REMINDER,
      });
      return;
    }

    if (ctx.client) {
      try {
        // 确认英文会话则跳过（含尾部重申）。
        if (await isEnglishSession(ctx.client, input.sessionID)) return;
        const constraint = await findZhLanguageConstraint(ctx.client, input.sessionID);
        if (constraint) {
          constraintCache.set(input.sessionID, constraint);
          declareSystemSection(output, { id: "language-constraint", layer: "static", text: constraint });
          declareSystemSection(output, {
            id: "language-tail-reminder",
            layer: "control",
            text: ZH_LANGUAGE_TAIL_REMINDER,
          });
          return;
        }
      } catch {
        // fail-open：API 故障不回退到不注入，继续走兜底。
      }
    }

    declareSystemSection(output, {
      id: "language-constraint",
      layer: "static",
      text: ZH_LANGUAGE_POLICY_FALLBACK,
    });
    declareSystemSection(output, {
      id: "language-tail-reminder",
      layer: "control",
      text: ZH_LANGUAGE_TAIL_REMINDER,
    });
  },
  "tool.definition": async (input: { toolID: string }, output: { description: string }) => {
    if (MCP_TOOL_ID_PATTERN.test(input.toolID)) return;
    if (typeof output.description !== "string") output.description = "";
    if (output.description.includes(TOOL_DESCRIPTION_ZH_ANCHOR)) return;
    output.description += TOOL_DESCRIPTION_ZH_ANCHOR;
  },
  };
};

export default MobileWorkLanguagePolicy;
