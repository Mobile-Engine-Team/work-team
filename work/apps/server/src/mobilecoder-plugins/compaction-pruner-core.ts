/**
 * 压缩阶段 1 剪枝的纯函数核心（设计取舍见插件入口 mobilework-compaction-pruner.ts 头注）。
 *
 * 独立于插件入口存在的原因：opencode v1.16.2 的 legacy 插件加载器把入口模块命名
 * 空间里的**每个 export 都当插件入口**调用，入口文件只能导出插件函数本身；这些
 * helper 若留在入口里会被拿 `PluginInput` 误调。守护测试：plugin-entry-exports.test.ts。
 */

/** 合并文本超过该字符数的工具结果才剪（DSH `thresholdChars`）。 */
const PRUNE_THRESHOLD_CHARS = 8192;
/** 保留的头部字符数（DSH `headChars`）。 */
const PRUNE_HEAD_CHARS = 4096;
/** 保留的尾部字符数（DSH `tailChars`）。 */
const PRUNE_TAIL_CHARS = 1024;
/**
 * 末尾这么多条消息内的工具结果一律不剪，同时也是剪枝边界的对齐步长。
 *
 * 取 8：模型正在迭代的工具结果通常落在最近几步内（实测一条 assistant 消息 = 一步、
 * 含 1–2 次工具调用），更早的结果它已经在自己的回复文本里消化过。同一个常量兼作
 * 对齐步长，避免再引入第二个可漂移的旋钮。
 */
const KEEP_RECENT_MESSAGES = 8;
/** 豁免剪枝的工具（与引擎 prune 的豁免名单一致）。 */
const PRUNE_EXEMPT_TOOLS = new Set(["skill"]);

export type ToolPartState = {
  status?: string;
  output?: string;
  input?: Record<string, unknown>;
  title?: string;
  metadata?: Record<string, unknown>;
  attachments?: unknown[];
  time?: { start?: number; end?: number; compacted?: number };
};

export type MessagePart = {
  id?: string;
  sessionID?: string;
  messageID?: string;
  callID?: string;
  type: string;
  tool?: string;
  state?: ToolPartState;
};

export type WindowMessage = {
  info: { role: string; id?: string; sessionID?: string; agent?: string };
  parts?: MessagePart[];
};

/**
 * 把切点从 UTF-16 代理对中间挪开，避免把一个 emoji 劈成两个孤立码元。
 * 中文属于 BMP、不受影响；此处只为含 emoji 的工具输出兜底。
 */
function safeCut(text: string, index: number, direction: 1 | -1): number {
  if (index <= 0 || index >= text.length) return index;
  const code = text.charCodeAt(index);
  const isLowSurrogate = code >= 0xdc00 && code <= 0xdfff;
  return isLowSurrogate ? index + direction : index;
}

/**
 * 按 DSH 格式剪一段工具结果：头部 + 省略标记 + 尾部。
 * 未超阈值返回 `undefined`（调用方据此判断「无需改动」）。
 */
export function pruneToolOutput(output: string): string | undefined {
  if (output.length <= PRUNE_THRESHOLD_CHARS) return undefined;
  const headEnd = safeCut(output, PRUNE_HEAD_CHARS, -1);
  const tailStart = safeCut(output, output.length - PRUNE_TAIL_CHARS, 1);
  // 反常参数下（头尾之和 ≥ 原文）不产出比原文更长的结果。
  if (tailStart <= headEnd) return undefined;
  return (
    `${output.slice(0, headEnd)}` +
    `\n\n[... 工具结果中段已省略（原文共 ${output.length} 字符）...]\n\n` +
    `${output.slice(tailStart)}`
  );
}

/**
 * 可剪区间的右边界（不含）：末尾 `KEEP_RECENT_MESSAGES` 条不剪，剩下的按同一步长
 * 向下对齐，使边界随消息增长「跳变」而非「滑动」（见入口文件头注释第 3 条）。
 */
export function prunableBoundary(messageCount: number): number {
  const prunable = Math.max(0, messageCount - KEEP_RECENT_MESSAGES);
  return Math.floor(prunable / KEEP_RECENT_MESSAGES) * KEEP_RECENT_MESSAGES;
}

/**
 * 就地剪枝一次请求窗口，返回被剪的工具结果条数（供测试与日志）。
 *
 * 只改 `part.state.output` 字符串：不增删 part、不动顺序、不碰非文本 part，
 * 因此不会拆散 tool call / result 的配对（DSH 对切分点的要求）。
 */
export function pruneWindow(messages: WindowMessage[], exempt: ReadonlySet<MessagePart> = new Set()): number {
  const boundary = prunableBoundary(messages.length);
  let pruned = 0;
  for (let index = 0; index < boundary; index += 1) {
    const message = messages[index];
    if (!message?.parts) continue;
    for (let partIndex = 0; partIndex < message.parts.length; partIndex += 1) {
      const part = message.parts[partIndex];
      if (exempt.has(part)) continue;
      if (part.type !== "tool") continue;
      if (part.tool !== undefined && PRUNE_EXEMPT_TOOLS.has(part.tool)) continue;
      const state = part.state;
      if (!state || state.status !== "completed") continue;
      if (typeof state.output !== "string") continue;
      const next = pruneToolOutput(state.output);
      if (next === undefined) continue;
      // 请求副本与持久化/UI 对象分离；尤其不能复制 A 正在补值的 user.info。
      const current = messages[index];
      const parts = [...(current.parts ?? [])];
      parts[partIndex] = { ...part, state: { ...state, output: next } };
      messages[index] = { ...current, parts };
      pruned += 1;
    }
  }
  return pruned;
}
