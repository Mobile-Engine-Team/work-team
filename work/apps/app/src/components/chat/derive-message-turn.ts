/**
 * 会话轮次派生：某条消息所在的「第 x 轮次对话」。
 * 轮次边界沿用既有口径（一条用户消息及其后续 assistant 消息为一轮，见
 * domains/session/usage/token-usage.ts 与上报插件的 `turnId = 用户消息 id`）；
 * 本函数只负责把边界换算成序号，用于任务级意见上报的预填开篇语
 * （「您上报的是当前会话任务中的第 x 轮次对话：」）。
 */

type TurnMessage = { id: string; role: string };

/**
 * 返回 messageId 所在轮次（1 起）；目标消息之前没有任何用户消息、
 * 或消息不在数组里时返回 0（调用方据此省略轮次开篇语）。
 */
export function deriveMessageTurn(messages: readonly TurnMessage[], messageId: string): number {
  let turn = 0;
  for (const message of messages) {
    if (message.role === "user") turn += 1;
    if (message.id === messageId) return turn;
  }
  return 0;
}
