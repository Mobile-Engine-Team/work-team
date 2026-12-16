/** 产品模式选择的是执行角色，与大模型选择独立。 */

export type WorkMode = "ask" | "craft" | "plan";

/**
 * 执行模式统一使用引擎内置 `build`（产品执行角色）。
 * `mobilework` 是旧执行角色，历史会话消息/旧客户端仍会带它，发送前统一归一成 build；
 * 引擎侧只为历史引用保留了一个 hidden 兼容别名（见 runtime config 的删除条件）。
 */
export const EXECUTION_AGENT = "build";
const LEGACY_EXECUTION_AGENTS: ReadonlySet<string> = new Set(["build", "mobilework"]);

/** 空值、旧 `mobilework` 与 `build` 都落到产品执行角色；计划/问一问/专家身份保留。 */
export function resolveComposerAgent(agent: string | null | undefined): string {
  return !agent || LEGACY_EXECUTION_AGENTS.has(agent) ? EXECUTION_AGENT : agent;
}

export const WORK_MODES: { key: WorkMode; label: string; hint: string }[] = [
  { key: "ask", label: "问一问", hint: "只读咨询，不修改文件、不运行命令" },
  { key: "craft", label: "执行模式", hint: "直接执行，敏感操作逐条确认" },
  { key: "plan", label: "计划模式", hint: "先出计划，确认后再执行" },
];

/**
 * 能力列表未加载或缺失时仍保留目标角色，由发送链路报告不可用。
 * 不能返回空值：引擎会把空值解释为使用默认执行角色。
 */
export function modeToAgent(mode: WorkMode, availableAgents: readonly string[]): string {
  switch (mode) {
    case "ask":
      return availableAgents.includes("ask") ? "ask" : "plan";
    case "plan":
      return "plan";
    case "craft":
    default:
      return EXECUTION_AGENT;
  }
}

/** 引擎角色到产品模式的展示映射，专家仍属于执行模式。 */
export function agentToMode(agent: string | null): WorkMode {
  if (agent === "plan") return "plan";
  if (agent === "ask") return "ask";
  return "craft";
}
