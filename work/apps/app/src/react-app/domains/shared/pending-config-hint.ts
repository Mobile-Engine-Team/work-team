
/**
 * 「未生效」的原因文案键。
 *
 * 目前只有一种需要区分的来源：应用自己发起的**对话记忆整理**（内部会话，不上列表）——它同样
 * 会让工作区 busy，从而挡住技能应用；此时若还写「等待运行中的会话结束」，用户会去找一个不存在
 * 的任务。其余情况沿用通用文案。新增来源时在这里加分支，不要在各调用点各写一套。
 */
export function pendingConfigHintKey(memoryRunning: boolean): string {
  return memoryRunning ? "skill.pending_hint_memory" : "skill.pending_hint";
}
