/**
 * 回合结束判定（SSOT）：一次 run 到底算跑完还是算中断的唯一公式。
 *
 * 背景：模型流可能无声中断（最后一条 assistant 无 finish、无 time.completed、
 * 无 error，工具 part 停在 pending），引擎随后照样推 session.idle。idle 事件
 * 本身区分不了「正常收尾」与「流断了引擎放弃」，必须回 transcript 看目标 user
 * 消息下最后一条 assistant 是否真正完成。
 *
 * 桌面渲染层（apps/app 的 turn-completion.ts 原地 re-export）与远控桥
 * （apps/desktop remote-control）同源消费这一份；不得再写第二份近似实现。
 */

/**
 * assistant 消息是否真正完成：role 是 assistant、无 error、有 time.completed、
 * 有 finish 且 finish 不是 "tool-calls" / "length"。tool-calls 只是「回合中段、
 * 等工具结果继续」；length 表示输出被硬截断，必须进入错误终局，不能当成成功收尾。
 * 事故形态的三无消息（无 finish / 无 completed / 无 error）在这里判 false。
 * @param {{ role?: string, error?: unknown, time?: { completed?: number }, finish?: string } | null | undefined} info
 * @returns {boolean}
 */
export function isCompletedAssistantMessage(info) {
  return info !== null && typeof info === "object"
    && info.role === "assistant"
    && info.error === undefined
    && info.time !== undefined && info.time.completed !== undefined
    && info.finish !== undefined
    && info.finish !== "tool-calls"
    && info.finish !== "length";
}

/**
 * 工具结果是否仍需交回模型继续当前回合。provider 已执行的工具与中断清理后的
 * 孤儿工具不参与引擎 runLoop 的退出条件；普通工具即使 completed 仍是中间步。
 * @param {unknown} part
 * @returns {boolean}
 */
export function isAssistantContinuationToolPart(part) {
  if (part === null || typeof part !== "object" || Array.isArray(part) || part.type !== "tool") return false;
  const metadata = part.metadata;
  if (metadata !== null && typeof metadata === "object" && metadata.providerExecuted === true) return false;
  const state = part.state;
  if (state !== null && typeof state === "object" && state.status === "error") {
    const stateMetadata = state.metadata;
    if (stateMetadata !== null && typeof stateMetadata === "object" && stateMetadata.interrupted === true) return false;
  }
  return true;
}

/**
 * 回合真正收尾：单条消息完成之外，还要求不是压缩摘要、没有待续跑工具。
 * 低层消息完成判定仍供摘要自身落库状态使用；实时 done 与 transcript 共用此出口。
 * @param {unknown} info
 * @param {boolean} [hasToolParts]
 * @returns {boolean}
 */
export function isCompletedAssistantTurn(info, hasToolParts = false) {
  return isCompletedAssistantMessage(info) && info.summary !== true && info.compacted !== true && !hasToolParts;
}

/**
 * 压缩摘要是否真正完成：summary === true 且 assistant 消息已完成。
 * 引擎在压缩开始时就发布 summary 壳（只有 time.created），完成才补 finish/completed；
 * 渲染层与远控桥共用这一条判据。
 * @param {unknown} info
 * @returns {boolean}
 */
export function isCompletedCompactionSummary(info) {
  return info !== null && typeof info === "object" && info.summary === true && isCompletedAssistantMessage(info);
}

/**
 * 压缩摘要自身的结果：明确失败（error / finish:error）优先，其次看是否完成，
 * 其余归 running。普通消息与整轮的完成公式仍走 {@link isCompletedAssistantMessage}。
 * @param {unknown} info
 * @returns {"running" | "completed" | "failed"}
 */
export function classifyCompactionSummaryOutcome(info) {
  if (info !== null && typeof info === "object" && (info.error !== undefined || info.finish === "error")) return "failed";
  return isCompletedAssistantMessage(info) ? "completed" : "running";
}

/** @param {unknown} value */
function createdOf(value) {
  const time = value !== null && typeof value === "object" ? value.time : undefined;
  const created = time !== null && typeof time === "object" ? time.created : undefined;
  return typeof created === "number" ? created : 0;
}

/**
 * 取目标 user 消息（parentID === userMessageId）下最新的一条 assistant：
 * 按 (time.created, id) 字典序取最大——created 相同（同毫秒批量落库）时以 id 决胜。
 * @param {ReadonlyArray<{ info?: Record<string, unknown>, parts?: unknown[] }>} messages
 * @param {string} userMessageId
 */
export function selectLastAssistantForRun(messages, userMessageId) {
  /** @type {{ info?: Record<string, unknown>, parts?: unknown[] } | undefined} */
  let latest;
  for (const message of Array.isArray(messages) ? messages : []) {
    const info = message !== null && typeof message === "object" ? message.info : undefined;
    if (info === null || typeof info !== "object") continue;
    if (info.role !== "assistant" || info.parentID !== userMessageId) continue;
    if (latest === undefined) {
      latest = message;
      continue;
    }
    const created = createdOf(info);
    const latestCreated = createdOf(latest.info);
    if (created !== latestCreated) {
      if (created > latestCreated) latest = message;
      continue;
    }
    if (String(info.id) > String(latest.info?.id)) latest = message;
  }
  return latest;
}

/**
 * 从权威 transcript 派生一次 generation 的结局。
 *
 * - `completed`：最后一条 assistant 正常收尾。
 * - `unfinished`：有 assistant 但没收尾（事故形态的三无消息、error、tool-calls）。
 * - `no-output`：这一轮下**一条 assistant 都没有**——零产出，可整轮重放。
 *
 * @param {ReadonlyArray<{ info?: Record<string, unknown>, parts?: unknown[] }>} messages
 * @param {string} generation
 * @returns {"completed" | "unfinished" | "no-output"}
 */
export function classifyRunOutcomeFromTranscript(messages, generation) {
  const lastAssistant = selectLastAssistantForRun(messages, generation);
  if (!lastAssistant) return "no-output";
  const hasToolParts = Array.isArray(lastAssistant.parts)
    && lastAssistant.parts.some(isAssistantContinuationToolPart);
  return isCompletedAssistantTurn(lastAssistant.info, hasToolParts) ? "completed" : "unfinished";
}
