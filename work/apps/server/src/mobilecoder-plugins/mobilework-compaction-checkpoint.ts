/**
 * MobileWork 压缩阶段 2：摘要检查点契约。
 *
 * 移植自 DeepSeek Harness 的检查点约定（见 `上下文压缩策略.md` §阶段 2）。引擎自带的
 * 8 段 `SUMMARY_TEMPLATE`（Goal / Constraints / Progress{Done,In Progress,Blocked} /
 * Key Decisions / Next Steps / Critical Context / Relevant Files）结构本身够用，缺的是
 * **约束**：合并指令只说 "Preserve still-true details, remove stale details, and merge in
 * the new facts"，没有禁止把旧的已完成项概括掉。
 *
 * 后果是代际蒸发：每一代摘要都是拿上一代摘要重写的（`SessionCompaction.process` 收到的是
 * 已窗口化的消息，旧摘要被 `zc()` 过滤后以 `<previous-summary>` 回填），原始历史不再参与。
 * 实测一个压缩 5 次的会话，第 4 次摘要里的「已读取 planning.md / layout-data-contract.md /
 * visual-quality.md / tech.md」到第 5 次整条消失，紧接着模型就去重读了 planning.md。
 *
 * 本插件挂一个 hook：`experimental.session.compacting`，往压缩 prompt 末尾追加
 * （拼在模板之后）两段既有内容——
 *
 * 1. **内容契约**：Done 段只增不删，并逐字保留清单/技能名/产物路径/已失败方案。
 * 2. **权威任务清单**：从引擎 `session.todo` 现取，原样放进压缩上下文。
 *
 * P3 在独立开关打开且新会话已入组时另补少量已发布 read 定位，作为低信任资料，
 * 不复制外部正文或改摘要模板；边界与验收见 docs/designs/context-summary-materials-p3.md。
 *
 * 为什么清单要在这里给、而不是每轮注入 system：`todoread` 工具在引擎里不存在（v1.16.2
 * 二进制 0 次命中），清单对模型只写不可读；压缩一旦把 todowrite 的调用记录丢掉，模型对
 * 自己的任务清单就失忆了。放进摘要意味着**只花一次**（每次压缩一条 loopback GET）就让
 * 清单进入长期存活的摘要正文，而不是在压缩后的每一轮都占额度。
 *
 * 与 `mobilework-compaction-language` 的关系：两个插件都往同一个 `output.context` 数组
 * push，互不覆盖（语言要求 vs 内容契约，关注点不同，故不合并、可各自回滚）。
 *
 * 注意：本文件是 opencode 插件入口，只能导出插件函数本身（default 与其命名别名
 * 同引用，加载器按引用去重）；清单渲染放 compaction-checkpoint-core.ts。契约由
 * plugin-entry-exports.test.ts 守护。
 */

import { compactionMaterialsEnabled, renderTodoContext, type Todo } from "./compaction-checkpoint-core.js";
import { createRuntimeToolResults, type ToolResultPluginInput } from "./tool-result-runtime-core.js";

/** 压缩摘要的内容契约。措辞是覆盖性指示，因此显式声明优先级高于模板与历史倾向。 */
const CHECKPOINT_CONTRACT = [
  "内容契约（本条优先级高于上方模板的默认合并策略）：",
  "- `## Progress` 的 `### Done` 段只增不删：<previous-summary> 里已列出的已完成项必须逐条保留，",
  "  不得合并成概括句、不得因为新增条目而删除旧条目。已完成项是防止重复劳动的唯一依据。",
  "- 以下四类事实必须逐字保留，不允许概括：",
  "  1. 任务清单及每项状态（若下方给出了当前清单，按其内容与状态写入 `## Progress`）；",
  "  2. 已加载技能的名称（写入 `## Critical Context`，注明其工作流约束仍然生效）；",
  "  3. 已产出文件与已读关键文档的**绝对路径**（写入 `## Relevant Files`）；",
  "  4. 已经尝试过并且失败的方案及失败原因（写入 `## Key Decisions`），避免后续重试同一条死路。",
].join("\n");

// 参数形状对齐引擎注入的 SDK v2 client：会话标识是顶层 `sessionID`，signal 走第二个
// options 参数；旧式嵌套 `{ path: { id }, signal }` 会被 SDK 忽略并打 400（2026-11-04 修复）。
type SessionTodoClient = {
  session: {
    todo: (
      params: { sessionID: string; directory?: string },
      options?: { signal?: AbortSignal },
    ) => Promise<{ data?: Todo[] }>;
  } & Partial<NonNullable<ToolResultPluginInput["client"]>["session"]>;
  config?: NonNullable<ToolResultPluginInput["client"]>["config"];
};

export const OpenWorkCompactionCheckpoint = async (ctx: { client?: SessionTodoClient; directory?: string; worktree?: string } = {}) => ({
  "experimental.session.compacting": async (
    input: { sessionID: string },
    output: { context: string[]; prompt?: string },
  ) => {
    output.context.push(CHECKPOINT_CONTRACT);

    // 清单取不到不影响契约生效：fail-open，绝不阻断压缩（压缩失败的代价是整个 run 终止）。
    if (!ctx.client) return;
    try {
      const result = await ctx.client.session.todo({ sessionID: input.sessionID }, { signal: AbortSignal.timeout(10000) });
      const rendered = renderTodoContext(result.data ?? []);
      if (rendered) output.context.push(rendered);
    } catch {
      // 忽略：摘要仍会按契约生成，只是少了清单这一份权威输入。
    }
    // P3 独立实验开关，默认零新增读取；关闭后只停止未来材料，P2 同版回读仍由原入口保留。
    if (!compactionMaterialsEnabled(process.env) || !ctx.client.session.get || !ctx.client.session.messages || !ctx.client.config) return;
    try {
      const results = await createRuntimeToolResults({ directory: ctx.directory, worktree: ctx.worktree,
        client: { session: { get: ctx.client.session.get.bind(ctx.client.session), messages: ctx.client.session.messages.bind(ctx.client.session) }, config: ctx.client.config } });
      const material = await results?.summaryContext(input.sessionID);
      if (material && compactionMaterialsEnabled(process.env)) output.context.push(material);
    } catch {
      console.warn("[compaction-checkpoint] summary_materials_unavailable");
    }
  },
});

export default OpenWorkCompactionCheckpoint;
