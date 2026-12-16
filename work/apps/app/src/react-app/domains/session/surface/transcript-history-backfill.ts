import type { OpenworkSessionMessage } from "@/app/lib/openwork-server";

/**
 * 会话历史补全的纯逻辑（无 React、无请求）：
 *
 * 背景：首屏快照只取最新 140 条原始消息，而展示层会过滤掉「有记录但没有可展示
 * 内容」的空壳消息。当最新一窗恰好全被过滤掉时，旧实现会把「本页过滤后为空」
 * 当成「任务为空」，误显示新建任务欢迎页。服务端曾提供的真分页端点已随
 * legacy opencode DB 移除（71da8d15e），交付引擎 v1 消息接口只支持 limit，
 * 因此本 release 用「有界窗口扩展」做降级补全：
 *
 * - 首屏窗口不变（140），只有「原始消息非空 + 可展示为空」时才拉一次大窗口；
 * - 只合并严格更早于已加载最旧消息的部分，避免重复合并；
 * - 穷尽判定是协议事实「返回条数 < 请求 limit」，不猜终态；
 * - 大窗口仍不够（满页且无可展示内容）进入 capped：可能还有更早历史，
 *   用户可手动提升窗口继续查找；到上限后不再继续，也绝不伪装成空任务。
 */

/** 自动补全窗口：覆盖数千条原始消息，C1-1 类会话（约 3500 条）一次即可补全。 */
export const HISTORY_AUTO_WINDOW = 4096;
/** 用户手动「继续查找」可达到的窗口上限；超过上限的历史本 release 不再加载。 */
export const HISTORY_HARD_WINDOW = 16384;

export type TranscriptHistoryExhaustion = "unknown" | "has-more" | "exhausted" | "unsupported";

export type TranscriptHistoryFailure = "none" | "retryable" | "unsupported";

export type TranscriptHistoryState = {
  /** 是否还有更早历史：unknown=尚未探测，has-more=可能还有，exhausted=已确认没有。 */
  exhaustion: TranscriptHistoryExhaustion;
  /** 当前是否有补全请求在飞。 */
  loading: boolean;
  /** 失败语义：none / retryable（可重试）/ unsupported（当前环境不具备该能力）。 */
  failure: TranscriptHistoryFailure;
  /** 是否因达到窗口上限而停止：未穷尽、可手动继续，不是终态。 */
  capped: boolean;
  /** 最近一次成功读取的窗口大小，手动滚动按窗口阶梯推进。 */
  loadedWindow: number;
  /**
   * 本次挂载内是否见过非空原始消息（单调事实）。快照刷新可能瞬时返回空窗口，
   * 但 transcript 是单调合并保留的：曾经有 raw 就不能再判成「真空任务」。
   */
  hasSeenRawMessages: boolean;
};

/** 原始消息的复合游标：创建时间 + 消息 ID（与快照/分页同口径）。 */
export type RawMessageCursor = { created: number; id: string };

export type TranscriptHistoryLoadOutcome =
  | { kind: "content" }
  | { kind: "exhausted" }
  | { kind: "capped" }
  | { kind: "cancelled" }
  | { kind: "error"; failure: Exclude<TranscriptHistoryFailure, "none"> };

export function initialTranscriptHistoryState(initialWindowSize: number): TranscriptHistoryState {
  return {
    exhaustion: "unknown",
    loading: false,
    failure: "none",
    capped: false,
    loadedWindow: initialWindowSize,
    hasSeenRawMessages: false,
  };
}

export function rawMessageCursor(message: OpenworkSessionMessage): RawMessageCursor | null {
  const created = message.info?.time?.created;
  const id = message.info?.id;
  if (typeof created !== "number" || typeof id !== "string" || !id) return null;
  return { created, id };
}

/** 取一组（升序）原始消息里最旧的一条游标。 */
export function oldestRawMessageCursor(messages: OpenworkSessionMessage[]): RawMessageCursor | null {
  for (const message of messages) {
    const cursor = rawMessageCursor(message);
    if (cursor) return cursor;
  }
  return null;
}

/** a 是否严格早于 b（同毫秒按消息 ID 兜底排序）。 */
export function isRawMessageCursorOlder(a: RawMessageCursor, b: RawMessageCursor): boolean {
  if (a.created !== b.created) return a.created < b.created;
  return a.id < b.id;
}

/**
 * 从一页（升序）原始消息里取出严格早于 cursor 的部分。
 *
 * 优先按 cursor 消息在本页中的位置切分（窗口扩展返回的是最新 N 条，游标通常
 * 就在其中）；游标消息因引擎隐藏/被清理而不在页内时退回复合游标比较。
 */
export function selectOlderRawMessages(
  items: OpenworkSessionMessage[],
  cursor: RawMessageCursor,
): OpenworkSessionMessage[] {
  const cursorIndex = items.findIndex((item) => item.info?.id === cursor.id);
  if (cursorIndex >= 0) return items.slice(0, cursorIndex);
  const older: OpenworkSessionMessage[] = [];
  for (const item of items) {
    const itemCursor = rawMessageCursor(item);
    if (itemCursor && isRawMessageCursorOlder(itemCursor, cursor)) older.push(item);
  }
  return older;
}

/** 服务端/引擎「最新 N 条」语义下的穷尽判定：返回条数不足请求窗口即没有更早消息。 */
export function isShortHistoryPage(itemCount: number, requestedWindow: number): boolean {
  return itemCount < requestedWindow;
}

/**
 * 手动滚顶时的窗口阶梯：140（首屏）→ 4096（自动补全窗口）→ 16384（上限）。
 * 返回 null 表示已达上限，本 release 无法再向前加载。
 */
export function nextHistoryWindowSize(currentWindow: number): number | null {
  if (currentWindow < HISTORY_AUTO_WINDOW) return HISTORY_AUTO_WINDOW;
  if (currentWindow < HISTORY_HARD_WINDOW) return HISTORY_HARD_WINDOW;
  return null;
}

/**
 * 补全请求失败分类：
 * - 404 且没有可识别的路由/能力缺失标记（`causeCode` 为空或 `not_found` /
 *   `request_failed`）→ unsupported，一次性收口（旧版服务端 / 路由缺失）；
 * - 404 但服务端给出了其它业务 causeCode（如 `session_not_found`）→ 服务端有能力、
 *   是业务失败，按可重试处理（会话已不存在等由会话错误通道另行呈现）；
 * - 其它（超时/网络/5xx/其它 4xx）：可重试，由用户显式重试，不自动无限重试。
 */
const ROUTE_MISSING_CAUSE_CODES = new Set(["", "not_found", "request_failed"]);

export function classifyTranscriptHistoryFailure(error: unknown): "unsupported" | "retryable" {
  if (typeof error !== "object" || error === null) return "retryable";
  const status = Reflect.get(error, "status");
  if (status !== 404) return "retryable";
  const causeCode = Reflect.get(error, "causeCode");
  if (typeof causeCode !== "string" || ROUTE_MISSING_CAUSE_CODES.has(causeCode.trim())) return "unsupported";
  return "retryable";
}
