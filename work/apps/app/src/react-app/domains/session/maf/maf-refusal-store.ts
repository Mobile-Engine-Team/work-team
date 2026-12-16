import { accountStorageKey } from "@/app/lib/execution-identity";
// 输入面拒答气泡的本地持久化。
//
// 为什么需要它：输入被拦时（插件侧闸门 throw，引擎把拒答话术落在 assistant
// 消息的 error 上），渲染层把它换成合规提示气泡；若气泡只写进 TanStack Query
// 缓存，切走再切回、或重开应用后，快照重建会以服务端为准，气泡就没了——用户
// 只看到自己的消息石沉大海，比拦截本身更让人困惑。
//
// 于是在本地补一层：只记「在哪条用户消息之后、补哪一类话术」，快照重建时还原。
// 锚点用的是真落库的用户消息 id，所以位置稳定，也不会错插到别的轮次上。
//
// 存话术的**种类**而不是文本：切换界面语言后应当跟着变，存死文本就变不了了。

import type { UIMessage } from "ai";
import { MAF_FINAL_OUTPUT_BLOCKED_TEXT } from "@openwork/maf-shield";
import { t } from "@/i18n";
import { MAF_NOTICE_MESSAGE_PREFIX } from "@/app/types";

/** 提示气泡的成因，各自对应一句不同的话术：输入被拒 / 输入降级 / 云端配置拉取失败。 */
export type MafRefusalKind = "refusal" | "degraded" | "config-unavailable";

interface RefusalEntry {
  /** 被拦那条用户消息的 id——气泡插在它后面。 */
  afterMessageId: string;
  kind: MafRefusalKind;
}

/**
 * 输出面被拦的 part。
 *
 * 只记「揭示到第几个字符」而不是记文本本身，有两个原因:
 *   1. 存储小——已揭示的正文可能很长，localStorage 塞不下几轮；
 *   2. **安全**——还原时一律 `slice(0, revealedLength)`，无论服务端那份有多长，
 *      被 MAF 判违规、gate 特意扣住没给用户看的尾巴都不可能重新冒出来。
 */
interface BlockedPartEntry {
  messageId: string;
  partId: string;
  /** 思维链 part 与正文 part 的 id 可能重名，类别要一起记才能精确定位。 */
  reasoning: boolean;
  /** 拦截发生时已揭示的字符数；0 表示一个字都没揭示，整段换成拒答。 */
  revealedLength: number;
}

/** 单个会话最多保留多少条。够覆盖「连着试几次都被拦」的真实场景，又不会让
 *  localStorage 无上限增长；超出时丢最旧的。 */
const MAX_PER_SESSION = 20;

// 两类记录各用一个 key:输入面(整轮被拒)与输出面(某个 part 被拦)结构不同,
// 分开存也让后加的输出面记录不会破坏已经落盘的输入面数据。
const REFUSAL_KEY = (workspaceId: string) => accountStorageKey(`mobilework.maf.refusals.${workspaceId}`);
const BLOCKED_PART_KEY = (workspaceId: string) => accountStorageKey(`mobilework.maf.blocked-parts.${workspaceId}`);
/** 侧栏「执行失败」持久标记：重启后仍避免被算成执行成功。 */
const FILTER_FAILURE_KEY = (workspaceId: string) => accountStorageKey(`mobilework.maf.filter-failure.${workspaceId}`);

type WorkspaceRecord<T> = Record<string, T[]>;
type FilterFailureRecord = Record<string, boolean>;

function readFilterFailures(workspaceId: string): FilterFailureRecord {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(FILTER_FAILURE_KEY(workspaceId));
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: FilterFailureRecord = {};
    for (const [sessionId, value] of Object.entries(parsed)) {
      if (sessionId.length === 0) continue;
      // true=失败；false=已清除（兼容升级前只有拒答气泡、无标记的会话）
      if (value === true || value === false) out[sessionId] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function writeFilterFailures(workspaceId: string, record: FilterFailureRecord): void {
  if (typeof window === "undefined") return;
  try {
    const entries = Object.entries(record);
    if (entries.length === 0) {
      window.localStorage.removeItem(FILTER_FAILURE_KEY(workspaceId));
      return;
    }
    window.localStorage.setItem(FILTER_FAILURE_KEY(workspaceId), JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // 配额满/隐私模式：放弃持久化。
  }
}

/**
 * 标记会话最近一次被 MAF 拦住（拒答 / 降级），供侧栏筛选在重启后仍算「执行失败」。
 * 与拒答气泡记录分开：气泡保留历史，筛选标记可在恢复成功或后续轮次成功结束后清除。
 */
export function markMafFilterFailure(workspaceId: string, sessionId: string): void {
  const id = sessionId.trim();
  if (!id) return;
  const record = readFilterFailures(workspaceId);
  if (record[id] === true) return;
  record[id] = true;
  writeFilterFailures(workspaceId, record);
}

export function clearMafFilterFailure(workspaceId: string, sessionId: string): void {
  const id = sessionId.trim();
  if (!id) return;
  const record = readFilterFailures(workspaceId);
  // 显式 false：阻止「仅有拒答气泡」的升级兼容回退再次判失败。
  if (record[id] === false) return;
  record[id] = false;
  writeFilterFailures(workspaceId, record);
}

export function hasMafFilterFailure(workspaceId: string, sessionId: string): boolean {
  const id = sessionId.trim();
  if (!id) return false;
  const record = readFilterFailures(workspaceId);
  if (record[id] === true) return true;
  if (record[id] === false) return false;
  // 升级兼容：重启前只落了拒答/降级气泡、还没有筛选键 → 仍算执行失败。
  return readMafRefusals(workspaceId, id).length > 0;
}

function isRefusalEntry(value: unknown): value is RefusalEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as { afterMessageId?: unknown; kind?: unknown };
  return typeof entry.afterMessageId === "string"
    && entry.afterMessageId.length > 0
    && (entry.kind === "refusal" || entry.kind === "degraded" || entry.kind === "config-unavailable");
}

function isBlockedPartEntry(value: unknown): value is BlockedPartEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.messageId === "string" && entry.messageId.length > 0
    && typeof entry.partId === "string" && entry.partId.length > 0
    && typeof entry.reasoning === "boolean"
    && typeof entry.revealedLength === "number"
    && Number.isFinite(entry.revealedLength)
    && entry.revealedLength >= 0;
}

/** 读整个工作区的记录。任何解析失败都当作「没有记录」——这是纯展示补充，
 *  坏数据不值得让会话打不开。 */
function readWorkspace<T>(key: string, guard: (value: unknown) => value is T): WorkspaceRecord<T> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: WorkspaceRecord<T> = {};
    for (const [sessionId, entries] of Object.entries(parsed)) {
      if (!Array.isArray(entries)) continue;
      const valid = entries.filter(guard);
      if (valid.length > 0) out[sessionId] = valid;
    }
    return out;
  } catch {
    return {};
  }
}

function writeWorkspace<T>(key: string, record: WorkspaceRecord<T>): void {
  if (typeof window === "undefined") return;
  try {
    const entries = Object.entries(record).filter(([, list]) => list.length > 0);
    if (entries.length === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // 配额满/隐私模式：放弃持久化。本轮仍然显示，只是刷新后不再还原。
  }
}

function appendCapped<T>(existing: T[], next: T, sameSlot: (entry: T) => boolean): T[] {
  return [...existing.filter((entry) => !sameSlot(entry)), next].slice(-MAX_PER_SESSION);
}

/** 记一条拒答。同一条用户消息重复记录时覆盖，不叠加。 */
export function recordMafRefusal(
  workspaceId: string,
  sessionId: string,
  afterMessageId: string,
  kind: MafRefusalKind,
): void {
  const key = REFUSAL_KEY(workspaceId);
  const record = readWorkspace(key, isRefusalEntry);
  record[sessionId] = appendCapped(
    record[sessionId] ?? [],
    { afterMessageId, kind },
    (entry) => entry.afterMessageId === afterMessageId,
  );
  writeWorkspace(key, record);
  // 拒答/降级都算执行未成功；重启后侧栏筛选仍走「执行失败」。
  markMafFilterFailure(workspaceId, sessionId);
}

export function readMafRefusals(workspaceId: string, sessionId: string): RefusalEntry[] {
  return readWorkspace(REFUSAL_KEY(workspaceId), isRefusalEntry)[sessionId] ?? [];
}

/** 记一个被输出面拦下的 part。同一个 part 重复记录时覆盖，不叠加。 */
export function recordMafBlockedPart(
  workspaceId: string,
  sessionId: string,
  entry: BlockedPartEntry,
): void {
  const key = BLOCKED_PART_KEY(workspaceId);
  const record = readWorkspace(key, isBlockedPartEntry);
  record[sessionId] = appendCapped(
    record[sessionId] ?? [],
    entry,
    (existing) => existing.messageId === entry.messageId
      && existing.partId === entry.partId
      && existing.reasoning === entry.reasoning,
  );
  writeWorkspace(key, record);
}

export function readMafBlockedParts(workspaceId: string, sessionId: string): BlockedPartEntry[] {
  return readWorkspace(BLOCKED_PART_KEY(workspaceId), isBlockedPartEntry)[sessionId] ?? [];
}

/** 会话被删除时清掉它的记录，避免 localStorage 里留下永远读不到的孤儿。 */
export function clearMafRefusals(workspaceId: string, sessionId: string): void {
  dropSession(REFUSAL_KEY(workspaceId), isRefusalEntry, sessionId);
  dropSession(BLOCKED_PART_KEY(workspaceId), isBlockedPartEntry, sessionId);
  clearMafFilterFailure(workspaceId, sessionId);
}

function dropSession<T>(key: string, guard: (value: unknown) => value is T, sessionId: string): void {
  const record = readWorkspace(key, guard);
  if (!(sessionId in record)) return;
  delete record[sessionId];
  writeWorkspace(key, record);
}

/** 某类拒答此刻应显示的话术。存 kind 不存文本的取舍见文件头注。 */
export function mafRefusalNotice(kind: MafRefusalKind): string {
  if (kind === "degraded") return t("maf.notice_degraded_input");
  if (kind === "config-unavailable") return t("maf.notice_config_unavailable");
  return t("maf.notice_refusal");
}

// 插件（packages/maf-shield/src/opencode-plugin.ts）输入拦截 throw 的三句话术原文。
// opencode ≥ 1.16 的 prompt_async 用 Cause.pretty 归一 hook 抛错（sst/opencode#25181），
// session.error 的 message 从纯话术变成 "Error: <话术>\n    at <anonymous>
// (…maf-shield.js:…) …" 一整段堆栈。识别时只看首行、剥掉 "Error: " 前缀再比对——
// 旧版 opencode 的纯话术 payload 同样命中，两个时代都收敛到合规提示气泡。
const PLUGIN_REFUSAL_TEXT = "您好，这个问题我暂时无法回答，换个话题聊聊吧";
const PLUGIN_DEGRADED_TEXT = "安全合规检测服务暂时不可用，已暂停本次内容展示，请稍后重试。";
const PLUGIN_CONFIG_UNAVAILABLE_TEXT = "安全合规检测服务配置信息拉取失败，请重试";

/**
 * 从 session.error / assistant 消息 error 的文本里识别 MAF 输入拦截。
 * 命中返回拒答种类（由调用方换成合规提示气泡），未命中返回 null。
 */
export function mafRefusalKindFromErrorText(text: string): MafRefusalKind | null {
  const firstLine = text.split("\n", 1)[0]?.trim() ?? "";
  const bare = firstLine.replace(/^Error:\s*/, "");
  if (bare === PLUGIN_REFUSAL_TEXT) return "refusal";
  if (bare === PLUGIN_DEGRADED_TEXT) return "degraded";
  if (bare === PLUGIN_CONFIG_UNAVAILABLE_TEXT) return "config-unavailable";
  return null;
}

/**
 * 把一条输入面拒答气泡并入消息列表（已存在则覆盖，不叠加）。
 *
 * 与输出面共用 appendMafNoticeMessage，因此两边的合规提示是同一种气泡形态——
 * 「被安全检测拦下」对用户是同一件事，不该因为拦在输入还是输出而长得不一样。
 */
export function appendMafRefusalBubble(
  messages: UIMessage[],
  afterMessageId: string,
  kind: MafRefusalKind,
): UIMessage[] {
  return appendMafNoticeMessage(messages, afterMessageId, kind);
}

/**
 * 快照重建时还原本地记录的拒答气泡。
 *
 * 只补「锚点用户消息确实还在」的记录：会话被 revert、消息被删之后，孤儿记录不该
 * 凭空造出一个气泡。
 */
export function withPersistedRefusals(
  workspaceId: string,
  sessionId: string,
  messages: UIMessage[],
): UIMessage[] {
  const entries = readMafRefusals(workspaceId, sessionId);
  if (entries.length === 0) return messages;
  let out = messages;
  for (const entry of entries) {
    if (!out.some((message) => message.id === entry.afterMessageId)) continue;
    out = appendMafRefusalBubble(out, entry.afterMessageId, entry.kind);
  }
  return out;
}

/** 合规提示语的种类：输入整轮被拒、输出说到一半被拦、发送前配置拉取失败。 */
export type MafNoticeKind = MafRefusalKind | "interrupted";

/** 提示气泡的消息 id：由锚点派生，实时写入与快照还原收敛到同一条。 */
export function mafNoticeMessageId(anchor: string): string {
  return `${MAF_NOTICE_MESSAGE_PREFIX}${anchor}`;
}

function mafNoticeText(kind: MafNoticeKind): string {
  if (kind === "interrupted") return t("maf.notice_interrupted");
  return mafRefusalNotice(kind);
}

/**
 * 构造合规提示气泡（独立消息）。id 由锚点消息 id 派生，所以实时写入与快照还原
 * 收敛到同一条，不会出现两个气泡。
 */
export function createMafNoticeUIMessage(afterMessageId: string, kind: MafNoticeKind): UIMessage {
  const id = mafNoticeMessageId(afterMessageId);
  return {
    id,
    role: "assistant",
    parts: [{
      type: "text",
      text: mafNoticeText(kind),
      state: "done",
      providerMetadata: { opencode: { partId: `${id}:text` } },
    }],
  };
}

/**
 * 把一条合规提示作为**独立消息**插到锚点消息之后。
 *
 * 提示不拼进被拦的正文：正文保留已揭示的部分，提示另起一个气泡说明为什么戛然
 * 而止。拼在一起既读不出边界，也会让「模型说的话」与「系统的说明」混成一段。
 *
 * id 由锚点消息 id 派生，所以实时写入与快照还原收敛到同一条，不会出现两个气泡。
 */
export function appendMafNoticeMessage(
  messages: UIMessage[],
  afterMessageId: string,
  kind: MafNoticeKind,
): UIMessage[] {
  const notice = createMafNoticeUIMessage(afterMessageId, kind);
  const existing = messages.findIndex((message) => message.id === notice.id);
  if (existing !== -1) return messages.map((message, at) => (at === existing ? notice : message));
  const anchor = messages.findIndex((message) => message.id === afterMessageId);
  if (anchor === -1) return [...messages, notice];
  return [...messages.slice(0, anchor + 1), notice, ...messages.slice(anchor + 1)];
}

function partStableId(part: UIMessage["parts"][number]): string | null {
  const metadata = (part as { providerMetadata?: { opencode?: { partId?: unknown } } }).providerMetadata;
  const partId = metadata?.opencode?.partId;
  return typeof partId === "string" ? partId : null;
}

/**
 * 把输出面被拦的 part 重新截回「已揭示部分 + 中断说明」。
 *
 * **这一步必须在 reconcileTranscriptMessages 之后跑，且不能参与长度比较。**
 * gate 只活在渲染层，拦不住 opencode 服务端落库——服务端存的是模型已生成的全部,
 * 包含 gate 暂扣未揭示的尾巴。而 mergeTextPart 的规则是「谁长留谁」，服务端那份
 * 一旦更长就会赢，结果是中断说明被冲掉、且**被判违规的内容原样显示出来**。所以
 * 这里以本地记录为准强行覆盖，长度比较对被拦的 part 不适用。
 */
export function applyMafBlockedParts(
  workspaceId: string,
  sessionId: string,
  messages: UIMessage[],
): UIMessage[] {
  const entries = readMafBlockedParts(workspaceId, sessionId);
  if (entries.length === 0) return messages;

  const noticeAfter = new Set<string>();
  const truncated = messages.map((message) => {
    const forMessage = entries.filter((entry) => entry.messageId === message.id);
    if (forMessage.length === 0) return message;

    let changed = false;
    const parts = message.parts.map((part) => {
      if (part.type !== "text" && part.type !== "reasoning") return part;
      // 引擎已持久化终稿拒答，旧流式拦截位置不再适用于这份正文。
      if (part.type === "text" && part.text === MAF_FINAL_OUTPUT_BLOCKED_TEXT) return part;
      const id = partStableId(part);
      if (id === null) return part;
      const entry = forMessage.find((candidate) => (
        candidate.partId === id && candidate.reasoning === (part.type === "reasoning")
      ));
      if (!entry) return part;

      noticeAfter.add(message.id);
      // 只截断，不把提示语拼进正文——提示是独立一条消息（见下）。正文被截到空时
      // 整条消息不含可渲染内容，会被 messageHasRenderableContent 过滤掉，屏幕上
      // 就只剩提示气泡，正是「一个字都没揭示就被拦」该有的样子。
      const revealed = part.text.slice(0, entry.revealedLength);
      if (revealed === part.text) return part;
      changed = true;
      return { ...part, text: revealed };
    });

    return changed ? { ...message, parts } : message;
  });

  if (noticeAfter.size === 0) return truncated;
  let out = truncated;
  for (const messageId of noticeAfter) {
    out = appendMafNoticeMessage(out, messageId, "interrupted");
  }
  return out;
}
