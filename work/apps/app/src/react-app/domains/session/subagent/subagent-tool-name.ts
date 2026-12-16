/**
 * 子智能体调度工具名的双名兼容 SSOT。
 *
 * MobileCoder 引擎（feature/mobilecoder-sdk 分支）把子智能体调度工具命名为
 * `subagent`；OpenCode 引擎（develop 分支）叫 `task`。解析层、胶囊聚合、对话流
 * 分类、远控子会话登记等全部消费点经 `isSubagentToolName` 判定，
 * 两个名字都认，避免引擎差异导致子智能体胶囊条整条不渲染或子会话关联丢失。
 *
 * 结果文本标记（`task_id`、`<task_result>`、`<task_metadata>`）与输入字段
 * `subagent_type` 是业务字段，不在改名范围。
 */

export const SUBAGENT_TOOL_NAME = "subagent";
/** OpenCode 引擎（develop 链路）的子智能体调度工具名，兼容保留。 */
export const TASK_TOOL_NAME = "task";

const SUBAGENT_TOOL_NAMES: ReadonlySet<string> = new Set([SUBAGENT_TOOL_NAME, TASK_TOOL_NAME]);

/** 判断工具名是否为子智能体调度工具（`subagent`，或 OpenCode 的 `task`）。 */
export function isSubagentToolName(name: string): boolean {
  return SUBAGENT_TOOL_NAMES.has(name);
}
