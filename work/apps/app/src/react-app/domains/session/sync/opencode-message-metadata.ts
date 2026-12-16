import type { UIMessage } from "ai";
import type { ReportTokenBuckets } from "@openwork/types/reporting";

import { isCompletedCompactionSummary, type CompactionSummaryInfo } from "./turn-completion";
import { isOutputLengthAssistantMessage } from "./output-length";

/**
 * 转录缓存里挂在 `UIMessage.metadata.opencode` 上的引擎消息事实。
 *
 * 这是正文与 part 之外**唯一**的消息级引擎事实载体：耗时（created/completed）、
 * 压缩标记、输出长度标记，以及消耗与终态行需要的 finish / errorName / tokens。
 *
 * 写入边界只有两处——event-router 的实时帧与 usechat-adapter 的快照/回填——两处
 * 共用 {@link opencodeMessageMetadata} 构造，不允许各拼一份对象：这个形状曾经被
 * 声明两份、字段集还不一致（compacted 只在一份里），再叠上本次新增的四个字段会
 * 直接漂移。
 */
export type OpencodeUIMessageMetadata = { opencode?: OpencodeUIMessageFacts };

export type OpencodeUIMessageFacts = {
  agent?: string;
  parentID?: string;
  /** 引擎 `time.created`（毫秒）；渲染层一切时间口径的锚点。 */
  created?: number;
  /** 引擎 `time.completed`；流式期间缺失，落定后才有。 */
  completed?: number;
  providerID?: string;
  modelID?: string;
  responseModel?: string;
  summary?: boolean;
  /** 摘要对应的压缩请求身份，用于恢复自动与手动两种展示。 */
  compactionParentID?: string;
  /**
   * 「这次压缩完成了」。summary 消息是引擎压缩上下文落的内部总结，正文整条不渲染；
   * 壳在压缩开始时就发布，「存在」不等于「完成」，故只有收尾才升级为 compacted
   * （判据=isCompletedCompactionSummary，见 turn-completion.ts）。
   */
  compacted?: boolean;
  outputLength?: boolean;
  /** 引擎 `finish` 原值（正常收尾为 "stop"）；中止/静默失败为 undefined。 */
  finish?: string;
  /** 引擎 `error.name`；无错误不传。qaStatus 判决表的第一个输入。 */
  errorName?: string;
  /** 本期累计 token 五桶（已扁平，见 {@link engineTokenBuckets}）。 */
  tokens?: ReportTokenBuckets;
};

/**
 * 构造器输入：在既有的 `AssistantCompletionInfo` / `CompactionSummaryInfo` 之上，
 * 补 tokens（引擎 `tokens` 为嵌套 cache 形态）。
 */
export type EngineMessageFacts = CompactionSummaryInfo & {
  agent?: string;
  parentID?: string;
  tokens?: EngineTokenPayload;
  providerID?: string;
  modelID?: string;
  responseModel?: unknown;
};

function stringProperty(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = Reflect.get(value, key);
  return typeof candidate === "string" && candidate.length > 0 ? candidate : undefined;
}

/**
 * 引擎五桶载荷（消息 `info.tokens` 与会话级用量事件 `tokens` 同形，cache 为嵌套对象）。
 */
export type EngineTokenPayload = {
  input?: number;
  output?: number;
  reasoning?: number;
  cache?: { read?: number; write?: number };
};

/**
 * 引擎 tokens → 扁平五桶（上报侧 `ReportTokenBuckets` 同形）。
 *
 * 引擎的 cache 是嵌套对象、每个桶都可能缺省，这里做**唯一一次**展平：消耗统计、速率、
 * qaStatus 静默失败判据，以及会话级用量事件（标题生成/压缩的内部调用）都走这一个函数，
 * 不再各自下钻。引擎没给 tokens 时返回 undefined——「没有数据」与「五桶全 0」必须分开，
 * 前者要隐藏统计行，后者是静默失败的判据。
 */
export function flattenEngineTokenBuckets(
  tokens: EngineTokenPayload | undefined,
): ReportTokenBuckets | undefined {
  if (!tokens) return undefined;
  return {
    input: tokens.input ?? 0,
    output: tokens.output ?? 0,
    reasoning: tokens.reasoning ?? 0,
    cacheRead: tokens.cache?.read ?? 0,
    cacheWrite: tokens.cache?.write ?? 0,
  };
}

/** 消息级取法：从引擎消息 info 上读 tokens 再展平。 */
export function engineTokenBuckets(info: EngineMessageFacts): ReportTokenBuckets | undefined {
  return flattenEngineTokenBuckets(info.tokens);
}

/**
 * 读取侧：取一条 UIMessage 上的引擎消息事实。形状只有一份、读取也只有这一个
 * 入口，chat 侧的判据（压缩 summary / 压缩完成）与消耗统计都走它。
 */
export function opencodeMessageFacts(message: UIMessage): OpencodeUIMessageFacts | undefined {
  return (message.metadata as OpencodeUIMessageMetadata | undefined)?.opencode;
}

/**
 * 引擎消息 info → `UIMessage.metadata`。无任何可带事实时返回 null（调用方据此
 * 不写 metadata，保持与快照/实时两条路径同一输出）。
 */
export function opencodeMessageMetadata(info: EngineMessageFacts): OpencodeUIMessageMetadata | null {
  const created = info.time?.created;
  const completed = info.time?.completed;
  const summary = info.role === "assistant" && info.summary === true;
  const compacted = isCompletedCompactionSummary(info);
  const outputLength = isOutputLengthAssistantMessage(info);
  const finish = typeof info.finish === "string" ? info.finish : undefined;
  const errorName = stringProperty(info.error, "name");
  const tokens = engineTokenBuckets(info);
  const opencode: OpencodeUIMessageFacts = {
    ...(info.agent ? { agent: info.agent } : {}),
    ...(info.parentID ? { parentID: info.parentID } : {}),
    ...(typeof created === "number" ? { created } : {}),
    ...(typeof completed === "number" ? { completed } : {}),
    ...(typeof info.providerID === "string" ? { providerID: info.providerID } : {}),
    ...(typeof info.modelID === "string" ? { modelID: info.modelID } : {}),
    ...(typeof info.responseModel === "string" ? { responseModel: info.responseModel } : {}),
    ...(summary ? { summary: true } : {}),
    ...(summary && info.parentID ? { compactionParentID: info.parentID } : {}),
    ...(compacted ? { compacted: true } : {}),
    ...(outputLength ? { outputLength: true } : {}),
    ...(finish !== undefined ? { finish } : {}),
    ...(errorName !== undefined ? { errorName } : {}),
    ...(tokens !== undefined ? { tokens } : {}),
  };
  return Object.keys(opencode).length > 0 ? { opencode } : null;
}
