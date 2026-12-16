/**
 * 对话记忆(真实实现,PRD §3.3 / R4 最小真实实现)。
 *
 * 落盘:复用按账号 scoped store(与 asr-config 同一套 store:read/write),存一份
 * 结构化记忆摘要文档 + 「生成对话记忆」开关。**不使用** knowledge 的 MEMORIES mock。
 *
 * 生成:真实 LLM 调用——在当前工作空间开一个临时 opencode 会话,把【已有记忆】+
 * 【新增对话转写】交给模型做清洗、去重、结构化整合,取回摘要正文写回文档,再删除
 * 临时会话。整理异步下发、等 run 到达终态后才删除会话(见 awaitMemorySummary)。
 * 不做多层存储 / 衰减 / 反思 / 向量检索(超出 R4 范围)。
 */
import { accountStorageKey, captureIdentityGuard, assertExecutionIdentityCurrent, captureExecutionIdentity, type ScopedRequestOptions, type ExecutionIdentity } from "@/app/lib/execution-identity";
import { sleep } from "@/app/lib/backoff";
import { isDesktopRuntime } from "@/app/utils";
import type { Client } from "@/app/types";
import { unwrap } from "@/app/lib/opencode";
import { abortSessionSafe } from "@/app/lib/opencode-session";
import { t } from "@/i18n";
import {
  type CompletionMessage,
  type SessionCompletionResult,
  type SessionCompletionClient,
  waitForSessionCompletion,
} from "@/react-app/domains/automation/session-completion";
import { readScoped, writeScoped } from "@/react-app/domains/auth/mobilework-client";
import { getSessionErrorMessage } from "@/react-app/domains/session/errors/session-error-classifier";
import { WORKSPACE_SESSIONS_CHANGED_EVENT } from "@/react-app/domains/session/sync/workspace-sessions-changed";
import { SESSION_DIRECTORY_SOURCE_HEADER, internalSessionMetadata, isInternalSession } from "@openwork/maf-shield";
import { MEMORY_CURATION_SYSTEM_PROMPT_PREFIX } from "@openwork/types/reporting";
import {
  buildIncrementalUserTranscript,
  type ConversationMemoryModelRef,
} from "./conversation-memory-transcript";

export { buildIncrementalUserTranscript, buildTranscript } from "./conversation-memory-transcript";

const DOC_KEY = "memory/conversation-memory";
const ENABLED_KEY = "memory/generation-enabled";
const MEMORY_SESSION_TITLE = "MobileWork 对话记忆";
const MEMORY_CHECKPOINT_METADATA_KEY = "mobilework.memory.lastSummarizedMessageId";

/**
 * 记忆整理会话**不显式指定 agent**：跟随引擎 default_agent。执行角色统一到 build 时
 * 必须保持 build 与旧 mobilework 的系统提示词等价（MOBILEWORK_AGENT_PROMPT 整体迁移），
 * 否则内部整理会话的人设/输出会随之漂移。
 */
export function buildMemorySessionCreateInput(
  workspaceRoot: string,
  model: ConversationMemoryModelRef,
) {
  return {
    directory: workspaceRoot,
    title: MEMORY_SESSION_TITLE,
    model: { id: model.modelID, providerID: model.providerID },
    metadata: internalSessionMetadata("memory"),
  };
}

/**
 * 生成记忆时创建的临时会话 id。用途有二:
 * 1. 自动生成钩子据此跳过它们的 session.idle 事件(防递归);
 * 2. 侧边栏据此隐藏它们 —— 这类会话是实现细节,不该出现在任务列表里。
 *
 * **持久化到 localStorage** 而非纯内存:生成期间若应用被关掉、或 finally 里的删除失败,
 * 会话会残留在服务端;纯内存集合重启即丢,残留会话就再也认不出来、只能一直显示。
 * 记录下来后,重启仍能隐藏它们,并可在下次生成时顺手清理。
 */
const EPHEMERAL_IDS_KEY = "memory/ephemeral-session-ids";
const ephemeralByAccount = new Map<string, Set<string>>();
function ephemeralSessions(): Set<string> {
  const key = accountStorageKey(EPHEMERAL_IDS_KEY);
  let sessions = ephemeralByAccount.get(key);
  if (!sessions) {
    sessions = new Set(readPersistedEphemeralIds());
    ephemeralByAccount.set(key, sessions);
  }
  return sessions;
}

function readPersistedEphemeralIds(): string[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(accountStorageKey(EPHEMERAL_IDS_KEY));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function persistEphemeralIds(): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(accountStorageKey(EPHEMERAL_IDS_KEY), JSON.stringify([...ephemeralSessions()]));
  } catch {
    /* 记录失败只影响残留会话的隐藏,不阻断生成 */
  }
}

function rememberEphemeralSession(id: string): void {
  ephemeralSessions().add(id);
  persistEphemeralIds();
}

function forgetEphemeralSession(id: string): void {
  ephemeralSessions().delete(id);
  persistEphemeralIds();
}

export function isEphemeralSession(id: string): boolean {
  return ephemeralSessions().has(id);
}

/**
 * 引擎自建记忆子会话的标题。来源：当前集成批次 mc-sdk-1101-v1 的
 * `@mobile-coder/engine@0.1.2` 里三个记忆子系统 fork 子会话时写死的标题：
 * - `memory/extract.ts` 的 `EXTRACTOR_TITLE`（跨会话记忆 `memory extraction`）；
 * - `session-memory/session-memory.ts` 的 `TITLE`（会话笔记 `session memory`）；
 * - `memory/dream/dream.ts` 的 `DREAM_TITLE`（记忆巩固 `memory consolidation`，默认关闭）。
 *
 * 这些会话由引擎在自己的轮次里创建，不写 `session.metadata` 内部标记，列表也拿不到
 * agent 字段；宿主只能按「带 parentID + 标题精确匹配」识别。供方在会话记录上补稳定
 * 标记（metadata 或列表字段）后，应改为标记判定并删除本名单。
 */
const ENGINE_INTERNAL_MEMORY_TITLES: ReadonlySet<string> = new Set([
  "session memory",
  "memory extraction",
  "memory consolidation",
]);

/**
 * 引擎内部记忆子会话判定。父会话 id 是硬前提：根会话的标题可能被标题模型生成成
 * 同名短语（用户就是问了「session memory 是什么」），那是用户自己的任务，不能隐藏。
 */
function isEngineInternalMemorySession(session: {
  parentID?: unknown;
  title?: unknown;
}): boolean {
  const parentID = typeof session?.parentID === "string" ? session.parentID.trim() : "";
  if (!parentID) return false;
  const title = typeof session?.title === "string" ? session.title.trim() : "";
  return ENGINE_INTERNAL_MEMORY_TITLES.has(title);
}

/**
 * 「这是要隐藏的记忆会话吗」的统一谓词，供左侧栏/会话列表过滤隐藏。三条腿取并集:
 * 1. session.metadata 的内部会话标记(权威,服务端事实源;localStorage 丢失、
 *    跨端残留也能认出——见 maf-shield internal-session.ts,MAF 豁免用同一标记);
 * 2. 渲染层 localStorage 的 ephemeral id 名单(兜住标记引入前创建的旧残留,
 *    以及自动调度等只有 sessionID 的场景——那些场景仍直接用 isEphemeralSession);
 * 3. 引擎自建的记忆子会话(会话笔记/跨会话记忆/记忆巩固;见 ENGINE_INTERNAL_MEMORY_TITLES)。
 *    它们是引擎内部实现细节，展开主会话时也不应出现在会话树里。
 */
export function isHiddenMemorySession(session: {
  id?: unknown;
  metadata?: unknown;
  parentID?: unknown;
  title?: unknown;
}): boolean {
  if (isInternalSession(session?.metadata, "memory")) return true;
  if (isEphemeralSession(String(session?.id ?? ""))) return true;
  return isEngineInternalMemorySession(session);
}

export type MemoryDoc = {
  /** 结构化记忆摘要正文(Markdown)。空串表示尚无记忆。 */
  content: string;
  /** 最近一次更新时间(epoch ms);null 表示从未生成。 */
  updatedAt: number | null;
};

const EMPTY_DOC: MemoryDoc = { content: "", updatedAt: null };

export async function readMemoryDoc(accountId: string, options?: ScopedRequestOptions): Promise<MemoryDoc> {
  const doc = await readScoped<MemoryDoc>(accountId, DOC_KEY, EMPTY_DOC, options);
  return {
    content: typeof doc?.content === "string" ? doc.content : "",
    updatedAt: typeof doc?.updatedAt === "number" ? doc.updatedAt : null,
  };
}

export async function writeMemoryDoc(accountId: string, content: string, options?: ScopedRequestOptions): Promise<MemoryDoc> {
  const next: MemoryDoc = { content, updatedAt: Date.now() };
  await writeScoped(accountId, DOC_KEY, next, options);
  return next;
}

/** 重置记忆:清空正文(保留开关状态,由调用方决定是否一并关闭)。 */
export async function clearMemoryDoc(accountId: string): Promise<void> {
  await writeScoped(accountId, DOC_KEY, EMPTY_DOC);
}

/** 「生成对话记忆」开关,默认开启。 */
export async function readGenerationEnabled(accountId: string): Promise<boolean> {
  return Boolean(await readScoped<boolean>(accountId, ENABLED_KEY, true));
}

export async function writeGenerationEnabled(accountId: string, value: boolean): Promise<void> {
  await writeScoped(accountId, ENABLED_KEY, value);
}

// ---------------------------------------------------------------------------
// 生成
// ---------------------------------------------------------------------------

const MEMORY_SYSTEM_PROMPT =
  `${MEMORY_CURATION_SYSTEM_PROMPT_PREFIX}。基于【已有记忆】与【新增对话】，` +
  "输出一份精简、规整、去重的结构化中文记忆摘要，按「工作背景 / 项目信息 / 偏好习惯 / 其他」" +
  "分节，仅保留用户明确表达且对后续多轮对话有长期价值的信息，冲突时以新增对话为准。" +
  "不得把助手回答、一次性任务、临时目的地或本轮推荐结果写入记忆。" +
  "合并重复或语义相同的信息，使用简短条目表达；不要为了控制长度删除仍然有效的长期记忆。" +
  "若新增对话没有长期记忆价值，原样返回已有记忆。" +
  "直接输出 Markdown 摘要正文，不要解释、不要寒暄、不要使用代码块围栏。";

/**
 * 整理会话的工具面裁剪:任务只输出一段文本摘要,不调用任何工具,但请求默认会带上
 * 整套工具定义(内置工具加工作区里各连接器的全部工具,可达十万 token 量级,
 * 占请求体九成),把请求顶到模型上下文窗口之外,被本地模型预检直接拒绝。
 *
 * 引擎会把请求体的 tools 映射转成会话权限规则(键名当权限名、false 当 deny、
 * pattern 固定为通配符),而权限名按通配符匹配,因此一条通配符 deny 就清空整个
 * 工具面;逐名枚举不可取 —— 工具名随连接器与内置工具变化漂移,漏一个就漏一份
 * 工具定义。
 */
const MEMORY_NO_TOOLS = { "*": false };

/** 记忆与自动化共用完成等待器；不设总时长上限，网络超时与重试沿用普通对话。 */
const MEMORY_COMPLETION_POLL_MS = 1_500;
const MEMORY_COMPLETION_IDLE_MS = 180_000;

/**
 * 记忆整理用到的会话能力(下发/读消息/读状态)。依赖窄接口而非整个 SDK Client,
 * 测试可直接注入替身,口径与 SessionCompletionClient 相同。
 */
export type MemoryGenerationClient = {
  session: {
    promptAsync(input: {
      sessionID: string;
      directory?: string;
      model?: { providerID: string; modelID: string };
      tools?: { [key: string]: boolean };
      system?: string;
      parts?: unknown[];
    }): Promise<{ error?: unknown }>;
    messages(input: { sessionID: string; directory?: string }): Promise<{ data?: CompletionMessage[] }>;
    status: SessionCompletionClient["session"]["status"];
  };
};

export type MemorySummaryResult =
  | { ok: true; summary: string }
  | { ok: false; reason: "empty" | "error"; message?: string };

function errorText(error: unknown): string {
  return getSessionErrorMessage(error) ?? "";
}

/**
 * 下发一次记忆整理并等到 run 真正结束,返回整理结果。
 *
 * 用 promptAsync 而不是同步 prompt:同步 prompt 会把一条 HTTP 请求挂在整段 run 上,
 * 服务端裸代理给它的预算是 120s,到点即中止请求;调用方拿到异常后在 finally 里删掉
 * 临时会话,而引擎那侧 run 还在跑 —— 删除会让上报落盘撞外键失败,整理结果也一并
 * 丢失。异步下发把「请求」与「run」解耦:请求立即返回,结束与否由会话消息的完成
 * 时间与引擎实时状态判定,删除只发生在 run 到达终态(或已明确中止)之后。
 */
export async function awaitMemorySummary(input: {
  client: MemoryGenerationClient;
  sessionID: string;
  directory: string;
  model: ConversationMemoryModelRef;
  userText: string;
  /** 停滞/重试耗尽路径先中止 run 再返回,由调用方提供(会话生命周期归调用方所有)。 */
  stopSession: () => Promise<void>;
  pollMs?: number;
  idleMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<MemorySummaryResult> {
  const assertCurrent = captureIdentityGuard();
  const { client, sessionID, directory } = input;
  const submitted = await client.session.promptAsync({
    sessionID,
    directory,
    model: input.model,
    tools: MEMORY_NO_TOOLS,
    system: MEMORY_SYSTEM_PROMPT,
    parts: [{ type: "text", text: input.userText }],
  });
  assertCurrent();
  // prompt_async 是 204 无响应体,只能按 error 字段判失败。
  if (submitted.error !== undefined) {
    return { ok: false, reason: "error", message: errorText(submitted.error) };
  }

  const completion = await waitForSessionCompletion({
    // 等待器只按 sessionID 取消息,临时会话建在 workspaceRoot 下,这里显式绑定
    // 目录,避免请求落到默认实例、读不到本会话的消息而误判为无进展。
    client: {
      session: {
        messages: (params) => client.session.messages({ sessionID: params.sessionID, directory }),
        status: (params) => client.session.status({ directory: params.directory }),
      },
    },
    sessionId: sessionID,
    sessionDirectory: directory,
    pollMs: input.pollMs ?? MEMORY_COMPLETION_POLL_MS,
    idleMs: input.idleMs ?? MEMORY_COMPLETION_IDLE_MS,
    // 共享等待器会吞掉网络读取错误；在本模块的等待边界终止已撤销身份，
    // 让下一身份的记忆作业及时推进，原轮询间隔与空闲预算保持不变。
    sleep: async (ms) => {
      assertCurrent();
      await (input.sleep ?? sleep)(ms);
      assertCurrent();
    },
    now: input.now,
    stopSession: input.stopSession,
  });
  assertCurrent();
  return resolveMemorySummaryResult(completion);
}

/** 等待结果到整理结果的映射。 */
export function resolveMemorySummaryResult(completion: SessionCompletionResult): MemorySummaryResult {
  switch (completion.reason) {
    case "completed": {
      const summary = completion.text.trim();
      return summary ? { ok: true, summary } : { ok: false, reason: "empty" };
    }
    case "error":
      return { ok: false, reason: "error", message: errorText(completion.error) };
    case "stalled":
      return { ok: false, reason: "error", message: t("mw_settings.memory.generation_stalled") };
  }
}

export type GenerateResult =
  | { ok: true; doc: MemoryDoc }
  | { ok: false; reason: "no-model" | "no-workspace" | "empty" | "error"; message?: string };

/**
 * 真实生成/更新对话记忆:临时会话 → 异步下发整理 → 等 run 结束 → 写回文档 → 删会话。
 * transcript 为空或模型/工作区缺失时不写入,返回对应原因。
 */
export async function generateConversationMemory(input: {
  client: Client;
  expectedIdentity?: ExecutionIdentity;
  assertCurrent?: () => void;
  accountId: string;
  workspaceRoot: string;
  transcript: string;
  /**
   * 转写来源会话。整理会话**复用它的目录**（`H4-01d(b)`）：来源会话刚跑完，那个目录本来
   * 就是热的，于是既不新建用户可见的产物目录，也不会多唤醒一个引擎实例。服务的目录复用
   * 只对内部会话开放（请求头 + metadata 标记双层闸门，见 @openwork/maf-shield/internal-session）。
   */
  sourceSessionId: string;
  /** 自动路径传源会话最后一条用户消息的实际模型；手动路径传当前工作区模型。 */
  model: ConversationMemoryModelRef | null;
}): Promise<GenerateResult> {
  const { client, accountId, workspaceRoot, transcript, sourceSessionId } = input;
  if (!workspaceRoot.trim()) return { ok: false, reason: "no-workspace" };
  if (!transcript.trim()) return { ok: false, reason: "empty" };
  const model = input.model;
  if (!model) return { ok: false, reason: "no-model" };

  const expectedIdentity = input.expectedIdentity ?? (isDesktopRuntime() ? captureExecutionIdentity() : undefined);
  const options = expectedIdentity ? { expectedIdentity } : undefined;
  const assertCurrent = () => {
    input.assertCurrent?.();
    if (expectedIdentity) assertExecutionIdentityCurrent(expectedIdentity);
  };
  assertCurrent();
  const existing = await readMemoryDoc(accountId, options);
  assertCurrent();
  let ephemeralSessionId: string | null = null;
  // 整理会话实际落地的目录。复用成功时它是来源会话的目录（服务端从创建响应里原样带回
  // 引擎的 `session.directory`），后续的等待器、中止与删除都必须按这个目录走 —— 传
  // workspaceRoot 会打到另一个实例上，既读不到消息也删不掉会话。创建失败时回落到根。
  let sessionDirectory = workspaceRoot;
  try {
    // 顺手清理上一次被中断(应用关闭 / 删除失败)留下的临时会话。best-effort:
    // 清不掉也不影响本次生成,它们仍会被 isEphemeralSession 挡在侧边栏之外。
    void cleanupLeftoverEphemeralSessions(client, workspaceRoot);

    // metadata 打上内部会话标记：MAF 插件据此豁免整个会话的送检，左侧栏据此
    // 过滤隐藏（见 packages/maf-shield/src/internal-session.ts 与本文件
    // isHiddenMemorySession）。metadata 是服务端持久事实源，引擎改 title 不会
    // 擦除；临时会话本身由 isEphemeralSession 兜底隐藏、用完即删。
    const session = unwrap(
      await client.session.create(buildMemorySessionCreateInput(workspaceRoot, model), {
        headers: { [SESSION_DIRECTORY_SOURCE_HEADER]: sourceSessionId },
      }),
    );
    ephemeralSessionId = session.id;
    assertCurrent();
    rememberEphemeralSession(session.id);
    if (session.directory?.trim()) sessionDirectory = session.directory.trim();

    const generated = await awaitMemorySummary({
      client,
      sessionID: session.id,
      directory: sessionDirectory,
      model,
      userText:
        `【已有记忆】\n${existing.content || "（暂无）"}\n\n【新增对话】\n${transcript}\n\n` +
        "请输出整合后的完整记忆摘要。",
      stopSession: () => abortSessionSafe(client, session.id),
    });
    if (!generated.ok) return generated;
    assertCurrent();
    const doc = await writeMemoryDoc(accountId, generated.summary, options);
    assertCurrent();
    return { ok: true, doc };
  } catch (error) {
    return { ok: false, reason: "error", message: errorText(error) };
  } finally {
    // 清理临时会话,避免污染会话列表(best-effort)。此时 run 已到终态(整理完成/
    // 失败)或已被中止,删除不会再落到进行中的 run 上。删成功才从记录里摘掉 ——
    // 删失败时保留记录,侧边栏才能继续隐藏它,下次生成时还能再试着清。
    if (ephemeralSessionId) {
      try {
        assertCurrent();
        await client.session.delete({ sessionID: ephemeralSessionId, directory: sessionDirectory });
        assertCurrent();
        forgetEphemeralSession(ephemeralSessionId);
        notifyWorkspaceSessionsChanged(workspaceRoot);
      } catch {
        /* 保留记录:留待下次 cleanupLeftoverEphemeralSessions 重试 */
      }
    }
  }
}

/**
 * 中止当前在跑的记忆整理（「仅有记忆会话在跑时直接终止」，见 conversation-memory-runs）。
 * best-effort:内部会话可能是上一次残留、或已被删;失败不抛,调用方按「仍忙」处理。
 */
export async function abortActiveMemoryGenerations(client: Client): Promise<void> {
  for (const sessionID of [...ephemeralSessions()]) {
    await abortSessionSafe(client, sessionID);
  }
}

/**
 * 临时会话删除成功后,通知左边栏定向重拉该工作空间的会话列表:生成窗口内若有
 * 刷新把临时会话写进了左边栏状态(发送消息后 refreshRouteState、切回前台等),
 * 它不会随删除自动消失 —— 而 isEphemeralSession 记录已摘,残留项会变得可见。
 * 只持有目录,故按 directory 定位(session-route 按规范化路径匹配)。
 */
function notifyWorkspaceSessionsChanged(workspaceRoot: string): void {
  try {
    if (typeof window === "undefined") return;
    const directory = workspaceRoot.trim();
    if (!directory) return;
    window.dispatchEvent(
      new CustomEvent(WORKSPACE_SESSIONS_CHANGED_EVENT, { detail: { directory } }),
    );
  } catch {
    /* 通知失败只影响残留项的及时清理,不影响记忆本身 */
  }
}

/**
 * 清理此前记录、但未成功删除的临时会话(应用在生成中途被关闭 / 删除请求失败)。
 * 逐个 best-effort:删成功才摘记录,删不掉就留着,至少侧边栏仍会隐藏它。
 */
async function cleanupLeftoverEphemeralSessions(client: Client, workspaceRoot: string): Promise<void> {
  const assertCurrent = captureIdentityGuard();
  for (const sessionID of [...ephemeralSessions()]) {
    try {
      // 应用关闭不一定会带走引擎,上一次的 run 可能还在跑:先中止再删,
      // 与正常路径同一条不变式 —— 删除只落在已经停下来的会话上。
      assertCurrent();
      await abortSessionSafe(client, sessionID);
      assertCurrent();
      await client.session.delete({ sessionID, directory: workspaceRoot });
      assertCurrent();
      forgetEphemeralSession(sessionID);
    } catch {
      /* 可能属于别的工作区或已被手动删除,下次再试 */
    }
  }
}

/** 拉取指定会话的转写(供「从最近对话更新」与会话结束自动生成复用)。 */
export async function fetchSessionTranscript(
  client: Client,
  sessionID: string,
  workspaceRoot: string,
): Promise<string> {
  return (await fetchSessionMemoryBatch(client, sessionID, workspaceRoot)).transcript;
}

export async function fetchSessionMemoryBatch(
  client: Client,
  sessionID: string,
  workspaceRoot: string,
  afterMessageId: string | null = null,
) {
  const messages = unwrap(
    await client.session.messages({ sessionID, directory: workspaceRoot }),
  );
  return buildIncrementalUserTranscript(messages, afterMessageId);
}

export async function readSessionMemoryCheckpoint(
  client: Client,
  sessionID: string,
  workspaceRoot: string,
): Promise<string | null> {
  const session = unwrap(await client.session.get({ sessionID, directory: workspaceRoot }));
  const metadata = session.metadata;
  if (!metadata || !(MEMORY_CHECKPOINT_METADATA_KEY in metadata)) return null;
  const checkpoint = metadata[MEMORY_CHECKPOINT_METADATA_KEY];
  return typeof checkpoint === "string" && checkpoint ? checkpoint : null;
}

export async function writeSessionMemoryCheckpoint(
  client: Client,
  sessionID: string,
  workspaceRoot: string,
  messageID: string,
  assertCurrent: () => void = () => {},
): Promise<void> {
  assertCurrent();
  const session = unwrap(await client.session.get({ sessionID, directory: workspaceRoot }));
  assertCurrent();
  unwrap(
    await client.session.update({
      sessionID,
      directory: workspaceRoot,
      metadata: { ...session.metadata, [MEMORY_CHECKPOINT_METADATA_KEY]: messageID },
    }),
  );
}
