/**
 * per-session 交付物(`result_file`)汇总——供左边栏「已完成未查看 / 已查看」判定。
 *
 * 交付物的**会话归属**存在于 transcript 的 `result_file` tool part 里(服务端形状
 * `part.type === "tool" && part.tool === "result_file"`,时间戳 `state.time.end`),
 * 而 `.mobilework/outbox/` 目录是工作区级、不带 sessionId。因此按会话扫消息统计。
 *
 * 见 `apps/app/pr/mobilework-sidebar-session-status.md` §5。
 */

export type DeliverableSummary = {
  /** 该会话出现的 result_file 交付 part 数(>0 即视为「有交付物」)。 */
  count: number;
  /** 最后一次产出 result_file 的时间戳(ms);无有效时间时为 0。 */
  lastAt: number;
  /** 该会话最近一次运行是否以「报错」收场(见 lastAssistantErrored)。 */
  errored: boolean;
};

type MessageLike = {
  info?: unknown;
  parts?: unknown[];
};

function objectField(input: unknown, key: string): unknown {
  if (!input || typeof input !== "object") return undefined;
  return Reflect.get(input, key);
}

function isResultFileToolPart(part: unknown): boolean {
  return objectField(part, "type") === "tool" && objectField(part, "tool") === "result_file";
}

/** 取 part 的产出时间戳:优先 state.time.end,回退 state.time.start;无则 0。 */
function resultFilePartTime(part: unknown): number {
  const time = objectField(objectField(part, "state"), "time");
  const end = objectField(time, "end");
  if (typeof end === "number" && Number.isFinite(end) && end > 0) return end;
  const start = objectField(time, "start");
  if (typeof start === "number" && Number.isFinite(start) && start > 0) return start;
  return 0;
}

/**
 * 该会话最近一次运行是否以报错收场:取**最后一条 assistant 消息**,其 `info.error`
 * 存在即算报错,但排除 `MessageAbortedError`(用户主动中断,不是异常)。与 SSE
 * `session.error` 的口径基本一致——用于左边栏「报错」态对非选中工作区的兜底。
 */
export function lastAssistantErrored(messages: MessageLike[]): boolean {
  let lastAssistant: MessageLike | undefined;
  for (const message of messages) {
    if (objectField(message?.info, "role") === "assistant") lastAssistant = message;
  }
  if (!lastAssistant) return false;
  const error = objectField(lastAssistant.info, "error");
  if (!error || typeof error !== "object") return false;
  // 用户中断不算「运行异常」。
  return objectField(error, "name") !== "MessageAbortedError";
}

/**
 * 扫一个会话的消息,汇总 result_file 交付 part 的数量、最后产出时间,以及最近一次
 * 运行是否报错。
 */
export function summarizeResultFileParts(messages: MessageLike[]): DeliverableSummary {
  let count = 0;
  let lastAt = 0;
  for (const message of messages) {
    const parts = Array.isArray(message?.parts) ? message.parts : [];
    for (const part of parts) {
      if (!isResultFileToolPart(part)) continue;
      count += 1;
      const at = resultFilePartTime(part);
      if (at > lastAt) lastAt = at;
    }
  }
  return { count, lastAt, errored: lastAssistantErrored(messages) };
}
