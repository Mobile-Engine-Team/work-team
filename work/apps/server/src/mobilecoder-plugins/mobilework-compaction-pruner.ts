/**
 * MobileWork 压缩阶段 1：表层工具结果剪枝。
 *
 * 移植自 DeepSeek Harness 的 `dsh-compaction-tool-result-pruner`
 * （见 `上下文压缩策略.md` §阶段 1）：在触发 LLM 摘要压缩**之前**，先用不花模型的
 * 手段把历史里最占地方的东西——超长工具结果——缩小，token 回落即不必压缩。
 * 工具结果的关键信息集中在两端（头部是命令回显/文件开头，尾部是结果与报错），
 * 所以保留头尾、只省略中段。
 *
 * 为什么不直接开引擎的 `compaction.prune`（已否决，见 docs/designs 方案 §9）：
 * 引擎的 prune 是另一种语义——整条工具输出挖掉，并且把 `state.time.compacted`
 * **写回 part**，不可逆；这违反 DSH「不删日志、可重建」的前提。本插件改在
 * `experimental.chat.messages.transform` 做，只改「这次请求给模型看的那一层」，
 * 每次调用从库里的原文现算，日志与 UI 永远是全文。
 * 同 hook 的既有先例：`packages/maf-shield/src/opencode-plugin.ts` 也在此原地改写
 * part 文本，改动只进模型请求、不落库。
 *
 * 与 DSH 的三处有意偏离：
 *
 * 1. **豁免 `skill` 工具输出**。引擎自己的 prune 豁免名单就是 `["skill"]`——技能正文
 *    是操作性内容（脚本参数、调用顺序、禁止项），剪掉会让模型在压缩后重新加载技能，
 *    正是本次要消除的重复。实测一份技能正文 13984 字符，头尾保留只剩 5120。
 * 2. **用「位置」代替 DSH 的压力判据**。DSH 靠 `ctx.tokenMeter` 判断是否已达压力线后
 *    才剪；本 hook 的 input 是空对象、拿不到 token 用量，因此改为「最近若干条消息不剪，
 *    更早的才剪」。效果等价于懒剪枝：短会话里旧消息本就不多，剪不到东西。
 * 3. **剪枝边界按 `KEEP_RECENT_MESSAGES` 对齐跳变**，而不是每步跟着窗口滑动。滑动边界
 *    会让每一步都有一条消息从「未剪」变「已剪」，从那条起的 prompt 前缀全部失效、
 *    provider 端缓存每步重算。对齐后边界每 8 条消息才跳一次，缓存失效摊薄到 1/8。
 *
 * P2-B 是默认关闭的新会话试点：B-L 对首发固定成功的 read 豁免年龄剪枝，B-F 同时
 * 保留未适配原输出。策略/索引及同版只读入口见 tool-result-*.ts；无资格时沿用上述路径。
 *
 * 注意：本文件是 opencode 插件入口，只能导出插件函数本身（default 与其命名别名
 * 同引用，加载器按引用去重）；剪枝实现放 compaction-pruner-core.ts。契约由
 * plugin-entry-exports.test.ts 守护。
 */

import { pruneWindow, type WindowMessage } from "./compaction-pruner-core.js";
import { createRuntimeToolResults, type ToolResultPluginInput } from "./tool-result-runtime-core.js";
import { projectSearchResults } from "./search-model-view-core.js";

export const OpenWorkCompactionPruner = async (ctx: ToolResultPluginInput = {}) => {
  const results = await createRuntimeToolResults(ctx);
  const projectMessages = async (_input: unknown, output: { messages: WindowMessage[] }) => {
    // 搜索先读完整 JSON，再运行 read 试点和通用剪枝；不补回引擎已清理的输出。
    const searchParts = projectSearchResults(output.messages);
    if (results) await results.project(output.messages, searchParts);
    else pruneWindow(output.messages, searchParts);
  };
  return {
    ...(results ? { tool: { result_read: results.tool } } : {}),
    "chat.message": async (_input: unknown, output: { message: WindowMessage["info"]; parts: NonNullable<WindowMessage["parts"]> }) => {
      await results?.submitted({ info: output.message, parts: output.parts });
    },
    "tool.execute.before": async (input: { sessionID: string; tool: string; callID?: string }, output: { args: Record<string, unknown> }) => {
      await results?.before(input, output.args);
    },
    "tool.execute.after": async (input: { sessionID: string; tool: string; callID?: string; args: Record<string, unknown> }, output: { output?: string; title?: string; metadata?: Record<string, unknown>; attachments?: unknown[] }) => {
      await results?.after(input, output);
    },
    // 不凭 input 猜阶段；Coder 的摘要使用独立钩子，旧引擎仍使用 chat 钩子。
    "experimental.chat.messages.transform": projectMessages,
    "experimental.compaction.messages.transform": projectMessages,
  };
};

export default OpenWorkCompactionPruner;
