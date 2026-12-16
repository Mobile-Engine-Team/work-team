import type { UIMessage } from "ai";
import {
  deriveReportQaStatus,
  type ReportInvokeStatus,
} from "@openwork/types/reporting";

import { opencodeMessageFacts, type OpencodeUIMessageFacts } from "../sync/opencode-message-metadata";
import { readOpencodeGenerationTime } from "../sync/opencode-part-metadata";

/**
 * 单轮口径：每秒速率、本轮耗时与终态。
 *
 * **范围是「一轮」而不是「整个会话」**：一轮 = 一条用户消息之后的全部 assistant 消息
 * （`groupMessages` 产出的 MessageGroup），与上报插件按 `turnId = 用户消息 id` 聚合的
 * 一「轮」同界。实时行与最终行都只算本轮，新一轮从零开始（用户口径：每一轮对话的速率
 * 按本轮重置）。
 *
 * 终态判决直接调 `@openwork/types/reporting` 的 {@link deriveReportQaStatus}，与上报
 * 插件的 `qaStatus` 是同一个判决——不要在这里另写一套状态规则。
 *
 * 速率（t/s）另有自己的分母：**生成时段**，不是整轮耗时。生成时段逐条 assistant 消息取
 * 「首 token → 末 token」（引擎 part 级时刻，见 sync/opencode-part-metadata），剔除首
 * token 等待（prefill 提示词处理）与工具执行、步骤间隔；分子仍是 `tokens.output`，
 * 与上报 `outputToken` 同名同口径——分子分母都只讲「生成本身」，这个比值才对得上。
 * 耗时项（{@link readRunElapsedMs}）保持「发起 → 完成」，那是用户实际等待的时长。
 *
 * 不落 message 行的**内部调用**（标题生成、上下文压缩）不属于本轮消息，因此也不进
 * 速率的分子/分母——它们不是用户看到的这一次生成。
 */

/**
 * 速率文案：输出 token ÷ 生成时段（两端都只含已落定消息，见 {@link readRunGeneration}）。
 *
 * 分子取引擎 `tokens.output`（**不含 reasoning**，见 reporting.d.ts 对
 * `outputToken` 的字段注释）：需求「每秒 token 输出」与上报字段同名同口径，界面
 * 速率因此可对账；若要改成含思维链的「生成速度」，分子换成 output + reasoning 即可
 * （分母的生成时段本就含思维链那段）。
 * 分母无意义（≤0）或无输出时返回 null，调用方据此不渲染该单项。
 */
export function formatTokensPerSecond(outputTokens: number, elapsedMs: number): string | null {
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return null;
  if (!Number.isFinite(outputTokens) || outputTokens <= 0) return null;
  return `${(outputTokens / (elapsedMs / 1000)).toFixed(2)}t/s`;
}

/**
 * 本轮耗时：首条消息发起 → 末条消息完成。
 *
 * 这是「耗时」项的口径——用户实际等待的时长，含首 token 等待与工具执行；**不是速率的
 * 分母**（速率用 {@link readRunGeneration} 的生成时段）。
 *
 * 与既有的 `computeRunDurationMs`（首条 created → 末条 created）**刻意不同**：那个
 * 口径对单步任务恒为 0（首末是同一条消息），耗时与速率会一起消失——一问一答正是
 * 最常见的单步场景。这里运行中以 now 作结束点，落定后用末条 completed（缺失时回落
 * 到 created），所以实时数字到最终不会跳变。
 *
 * 返回 null 表示时间戳不足（不渲染耗时项）。
 */
export function readRunElapsedMs(
  messages: UIMessage[],
  options: { running: boolean; now: number },
): number | null {
  let startedAt: number | null = null;
  let endedAt: number | null = null;
  for (const message of messages) {
    const facts = opencodeMessageFacts(message);
    if (!facts) continue;
    const created = typeof facts.created === "number" && facts.created > 0 ? facts.created : null;
    if (created !== null && (startedAt === null || created < startedAt)) startedAt = created;
    const completed = typeof facts.completed === "number" && facts.completed > 0 ? facts.completed : null;
    const end = completed ?? created;
    if (end !== null && (endedAt === null || end > endedAt)) endedAt = end;
  }
  if (startedAt === null) return null;
  const end = options.running ? options.now : endedAt;
  if (end === null || end <= startedAt) return null;
  return end - startedAt;
}

function isUsableInstant(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * 单条 assistant 消息的生成时段（ms）：首 token → 末 token。
 *
 * 起点取该消息全部输出 part（思维链 / 正文 / 工具调用）里最早的生成开始时刻，终点取最晚的
 * 生成结束时刻（工具调用是参数生成完、开始执行的时刻）。缺 part 时刻的消息按其
 * created → completed 兜底；两端仍凑不出正时段的返回 null（调用方整条跳过）。
 */
function readMessageGenerationMs(
  message: UIMessage,
  facts: OpencodeUIMessageFacts,
): number | null {
  let partStartedAt: number | null = null;
  let partEndedAt: number | null = null;
  for (const part of message.parts) {
    const time = readOpencodeGenerationTime(part);
    if (time.start !== null && (partStartedAt === null || time.start < partStartedAt)) {
      partStartedAt = time.start;
    }
    if (time.end !== null && (partEndedAt === null || time.end > partEndedAt)) {
      partEndedAt = time.end;
    }
  }
  const startedAt = partStartedAt ?? (isUsableInstant(facts.created) ? facts.created : null);
  const endedAt = partEndedAt ?? (isUsableInstant(facts.completed) ? facts.completed : null);
  if (startedAt === null || endedAt === null || endedAt <= startedAt) return null;
  return endedAt - startedAt;
}

/**
 * 速率的两端：本轮已落定消息的 `tokens.output` 与生成时段之和。
 *
 * 生成时段逐条 assistant 消息算「首 token → 末 token」（见
 * {@link readMessageGenerationMs}），早于首 token 的等待（prefill）与工具执行时段都不在
 * 分母里，多步任务里每一步的 prefill 各自被剔除。引擎实测一条 assistant 消息只含一个
 * step；若将来一条消息内出现多步，该消息的时段会把步间隔算进去，届时按 step-start part
 * 分段即可。
 *
 * 只收**已落定**（`time.completed` 有值且有五桶）的消息：在飞的 step 分子分母都不计，
 * 速率在一个 step 内不动、step 结束跳一次——这是它与「分母每秒涨、数字往下漂」的关键
 * 差别。两端任一侧测不出的消息整体跳过，保证分子分母始终成对。
 *
 * `generationMs` 为 null 表示本轮还没有可测的生成时段（调用方不渲染速率项）。
 */
export function readRunGeneration(messages: UIMessage[]): {
  outputTokens: number;
  generationMs: number | null;
} {
  let outputTokens = 0;
  let generationMs = 0;
  let measured = false;
  for (const message of messages) {
    const facts = opencodeMessageFacts(message);
    if (!facts?.tokens || !isUsableInstant(facts.completed)) continue;
    const span = readMessageGenerationMs(message, facts);
    if (span === null) continue;
    outputTokens += facts.tokens.output;
    generationMs += span;
    measured = true;
  }
  return { outputTokens, generationMs: measured ? generationMs : null };
}

/**
 * 本轮终态（5 档里的 4 档，`intercept` 由调用方按 MAF 拦截事实覆盖）。
 *
 * 判决表在共享模块里，这里只做两件适配：
 *  1. 逐条消息判定后取**时间序最后一个非 success**——与上报插件对一轮消息的归约
 *     完全一致（插件 side: `byTime.map(qaStatusFor).filter(≠success).at(-1)`）。
 *  2. 只判定**带了引擎事实**的消息：没有任何事实可依据时返回 null，调用方不渲染
 *     状态项——不拿"没数据"冒充"超时"。
 */
export function resolveRunQaStatus(
  messages: UIMessage[],
  options: { userStopped: boolean },
): ReportInvokeStatus | null {
  const judged = messages.flatMap((message) => {
    const facts = opencodeMessageFacts(message);
    if (!facts) return [];
    return [{
      at: facts.completed ?? facts.created ?? 0,
      status: deriveReportQaStatus({
        errorName: facts.errorName,
        finish: facts.finish,
        tokens: facts.tokens,
        userStopped: options.userStopped,
      }),
    }];
  });
  if (judged.length === 0) return null;
  judged.sort((a, b) => a.at - b.at);
  return judged.map((entry) => entry.status).filter((status) => status !== "success").at(-1)
    ?? "success";
}
