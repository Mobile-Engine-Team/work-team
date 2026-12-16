import type { UIMessage } from "ai";
import { MAF_FINAL_OUTPUT_BLOCKED_TEXT } from "@openwork/maf-shield";

function getPartStableId(part: UIMessage["parts"][number]): string | null {
  if (part.type === "dynamic-tool") {
    // toolCallId is the stable tool-call identifier (persists across state
    // transitions), unlike the per-event part.id in providerMetadata.
    return part.toolCallId ?? null;
  }
  const metadata = "providerMetadata" in part
    ? part.providerMetadata
    : "callProviderMetadata" in part
      ? part.callProviderMetadata
      : undefined;
  const partId = metadata?.opencode?.partId;
  return typeof partId === "string" ? partId : null;
}

/** 终稿拒答是权威改写；快照与迟到实时帧共用此规则，门控回收后也不能恢复原文。 */
export function finalOutputRefusalPart(
  part: UIMessage["parts"][number],
  cachedPart: UIMessage["parts"][number] | undefined,
): UIMessage["parts"][number] | undefined {
  if (part.type !== "text" || cachedPart?.type !== "text") return undefined;
  if (part.text === MAF_FINAL_OUTPUT_BLOCKED_TEXT) return part;
  if (cachedPart.text === MAF_FINAL_OUTPUT_BLOCKED_TEXT) return cachedPart;
  return undefined;
}

// Text/reasoning parts keep the longer cached text when the live cache is
// ahead of the snapshot.
function mergeTextPart(
  part: UIMessage["parts"][number],
  cachedPart: UIMessage["parts"][number],
): UIMessage["parts"][number] {
  const refusal = finalOutputRefusalPart(part, cachedPart);
  if (refusal) return refusal;
  if (
    (part.type === "text" || part.type === "reasoning") &&
    cachedPart.type === part.type &&
    cachedPart.text.length > part.text.length
  ) {
    return { ...part, text: cachedPart.text };
  }
  return part;
}

function mergeMessageParts(snapshotMessage: UIMessage, cachedMessage: UIMessage) {
  // Build a map of cached parts by their stable ID so we can match them
  // across index positions when the two arrays have diverged.
  const cachedIndexById = new Map<string, number>();
  for (let i = 0; i < cachedMessage.parts.length; i++) {
    const id = getPartStableId(cachedMessage.parts[i]!);
    if (id && !cachedIndexById.has(id)) cachedIndexById.set(id, i);
  }

  const usedCachedIndices = new Set<number>();
  const parts: UIMessage["parts"] = snapshotMessage.parts.map((part, index) => {
    const id = getPartStableId(part);
    if (id) {
      // Prefer matching by stable ID over positional index.
      const cachedIndex = cachedIndexById.get(id);
      if (cachedIndex !== undefined && !usedCachedIndices.has(cachedIndex)) {
        usedCachedIndices.add(cachedIndex);
        return mergeTextPart(part, cachedMessage.parts[cachedIndex]!);
      }
      // The cached part at the same index carries no stable ID (e.g. written
      // before the live adapter attached partId metadata): pair positionally
      // so it isn't re-appended as a duplicate below.
      const positional = cachedMessage.parts[index];
      if (positional && !usedCachedIndices.has(index) && getPartStableId(positional) === null) {
        usedCachedIndices.add(index);
        return mergeTextPart(part, positional);
      }
      return part;
    }
    // Parts without a stable ID fall back to the original positional merge,
    // so they pair with the cached part at their index instead of being
    // re-appended as a duplicate below.
    if (usedCachedIndices.has(index)) return part;
    const cachedPart = cachedMessage.parts[index];
    if (!cachedPart) return part;
    usedCachedIndices.add(index);
    return mergeTextPart(part, cachedPart);
  });

  // Append cached parts that were matched neither by ID nor positionally
  // (genuinely new parts the snapshot hasn't seen yet), preserving order.
  for (let i = 0; i < cachedMessage.parts.length; i++) {
    if (!usedCachedIndices.has(i)) {
      parts.push(cachedMessage.parts[i]!);
    }
  }

  return parts;
}

function mergeSnapshotMessageWithCached(snapshotMessage: UIMessage, cachedMessage: UIMessage): UIMessage {
  const metadata = snapshotMessage.metadata ?? cachedMessage.metadata;

  return {
    ...snapshotMessage,
    ...(metadata === undefined ? {} : { metadata }),
    parts: mergeMessageParts(snapshotMessage, cachedMessage),
  };
}

// 配对合并的引用稳定缓存（R12）：live 缓存里未被 delta 触碰的消息对象引用
// 是稳定的（appendDelta 只克隆目标消息），快照侧同理——同一对引用重复合并
// 必然得到相同结果，直接复用，避免每帧为每条消息新建对象击穿下游 memo。
// 双弱键只复用仍被调用方持有的消息，不因 memo 延长离开会话后的正文寿命。
const mergedMessageCache = new WeakMap<UIMessage, WeakMap<UIMessage, UIMessage>>();

function mergeSnapshotMessageWithCachedMemo(snapshotMessage: UIMessage, cachedMessage: UIMessage): UIMessage {
  if (snapshotMessage === cachedMessage) return snapshotMessage;
  let pairs = mergedMessageCache.get(snapshotMessage);
  const hit = pairs?.get(cachedMessage);
  if (hit) return hit;
  const result = mergeSnapshotMessageWithCached(snapshotMessage, cachedMessage);
  if (!pairs) mergedMessageCache.set(snapshotMessage, pairs = new WeakMap());
  pairs.set(cachedMessage, result);
  return result;
}

function messageCreated(message: UIMessage) {
  const metadata = message.metadata;
  if (!metadata || typeof metadata !== "object" || !("opencode" in metadata)) return null;

  const opencode = metadata.opencode;
  if (!opencode || typeof opencode !== "object" || !("created" in opencode)) return null;

  const created = opencode.created;
  return typeof created === "number" ? created : null;
}

function insertAt(messages: UIMessage[], index: number, message: UIMessage) {
  return [...messages.slice(0, index), message, ...messages.slice(index)];
}

function insertByChronology(messages: UIMessage[], message: UIMessage, sourceOrder: UIMessage[]) {
  const created = messageCreated(message);
  if (created !== null) {
    const timestampIndex = messages.findIndex((existing) => {
      const existingCreated = messageCreated(existing);
      return existingCreated !== null && existingCreated > created;
    });
    if (timestampIndex !== -1) return insertAt(messages, timestampIndex, message);
  }

  const sourceIndex = sourceOrder.findIndex((item) => item.id === message.id);
  if (sourceIndex !== -1) {
    for (let index = sourceIndex + 1; index < sourceOrder.length; index += 1) {
      const nextIndex = messages.findIndex((item) => item.id === sourceOrder[index]?.id);
      if (nextIndex !== -1) return insertAt(messages, nextIndex, message);
    }

    for (let index = sourceIndex - 1; index >= 0; index -= 1) {
      const previousIndex = messages.findIndex((item) => item.id === sourceOrder[index]?.id);
      if (previousIndex !== -1) return insertAt(messages, previousIndex + 1, message);
    }
  }

  return [...messages, message];
}

/**
 * 消息进列表的唯一入口：已存在的消息原位合并（不重排），新消息按
 * `metadata.opencode.created` 时间插位；无时间戳时按 sourceOrder 中的相对
 * 邻居定位，最后兜底 append。快照合并与 SSE 事件流共用此函数，保证
 * transcript 始终按时间有序——乱序到达的事件（如用户消息事件晚于助手
 * 回复事件）会被插回正确位置，而不是落到列表末尾。
 */
export function upsertMessageByChronology(
  messages: UIMessage[],
  next: UIMessage,
  sourceOrder: UIMessage[] = messages,
) {
  const index = messages.findIndex((message) => message.id === next.id);
  if (index === -1) return insertByChronology(messages, next, sourceOrder);
  return messages.map((message, messageIndex) =>
    messageIndex === index
      ? {
          ...message,
          ...next,
          parts: next.parts.length > 0 ? next.parts : message.parts,
        }
      : message,
  );
}

/** 源序位置树：已入表 ID 的全部位置都可作为后继（包括源数组中的重复 ID）。 */
function sourceOrderIndex(messages: UIMessage[]) {
  const positions = new Map<string, number[]>();
  messages.forEach((message, index) => {
    const list = positions.get(message.id);
    if (list) list.push(index);
    else positions.set(message.id, [index]);
  });
  const size = 2 ** Math.ceil(Math.log2(messages.length));
  const tree = new Float64Array(size * 2).fill(Infinity);
  return {
    add(id: string) {
      for (const index of positions.get(id) ?? []) {
        let cursor = size + index;
        tree[cursor] = index;
        while (cursor > 1) {
          cursor = Math.floor(cursor / 2);
          tree[cursor] = Math.min(tree[cursor * 2], tree[cursor * 2 + 1]);
        }
      }
    },
    next(index: number): string | undefined {
      let left = size + index + 1;
      let right = size + messages.length;
      let found = Infinity;
      while (left < right) {
        if (left % 2) found = Math.min(found, tree[left++]);
        if (right % 2) found = Math.min(found, tree[--right]);
        left = Math.floor(left / 2);
        right = Math.floor(right / 2);
      }
      return messages[found]?.id;
    },
  };
}

export function mergeSnapshotIntoCachedMessages(snapshotMessages: UIMessage[], cachedMessages: UIMessage[]) {
  if (snapshotMessages.length === 0) return cachedMessages;
  if (cachedMessages.length === 0) return snapshotMessages;

  const snapshotById = new Map(snapshotMessages.map((message) => [message.id, message]));
  const cachedById = new Map(cachedMessages.map((message) => [message.id, message]));
  type Node = { message: UIMessage; next: Node | null; previous: Node | null };
  const nodes = new Map<string, Node>();
  const source = sourceOrderIndex(cachedMessages);
  const list: { head: Node | null; tail: Node | null } = { head: null, tail: null };
  const insert = (message: UIMessage, before: Node | null): Node => {
    const previous = before ? before.previous : list.tail;
    const node: Node = { message, previous, next: before };
    if (previous) previous.next = node;
    else list.head = node;
    if (before) before.previous = node;
    else list.tail = node;
    if (!nodes.has(message.id)) nodes.set(message.id, node);
    source.add(message.id);
    return node;
  };
  for (const message of snapshotMessages) {
    const snapshotMessage = snapshotById.get(message.id);
    const cachedMessage = cachedById.get(message.id);
    insert(snapshotMessage && cachedMessage
      ? mergeSnapshotMessageWithCachedMemo(snapshotMessage, cachedMessage)
      : message, null);
  }

  // 正常有序输入只前进游标；乱序输入保留原有「第一个更晚时间」插位语义。
  const ordered = (messages: UIMessage[]) => {
    let previous = -Infinity;
    return messages.every((message) => {
      const created = messageCreated(message);
      if (created === null) return true;
      if (created < previous) return false;
      previous = created;
      return true;
    });
  };
  const monotonic = ordered(snapshotMessages) && ordered(cachedMessages)
    && cachedMessages.every(message => !snapshotById.has(message.id)
      || messageCreated(message) === messageCreated(snapshotById.get(message.id)!));
  let cursor: Node | null = list.head;
  let previous: Node | null = null;

  for (let index = 0; index < cachedMessages.length; index++) {
    const message = cachedMessages[index];
    const existing = nodes.get(message.id);
    if (existing) { previous = existing; continue; }
    const created = messageCreated(message);
    let before: Node | null = null;
    if (created !== null) {
      if (!monotonic) cursor = list.head;
      while (cursor) {
        const time = messageCreated(cursor.message);
        if (time !== null && time > created) break;
        cursor = cursor.next;
      }
      before = cursor;
    }
    if (!before) {
      const nextId = source.next(index);
      before = (nextId ? nodes.get(nextId) : null) ?? previous?.next ?? null;
    }
    previous = insert(message, before);
  }

  const merged: UIMessage[] = [];
  for (let node: Node | null = list.head; node; node = node.next) merged.push(node.message);
  return merged;
}
