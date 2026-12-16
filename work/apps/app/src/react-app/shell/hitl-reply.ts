/**
 * HITL(permission/question)应答的唯一出口 —— 线协议契约(Slice 3 PR 3.2 起):
 *
 * 渲染层发 reply 时**带上该会话的真实目录**(`?directory=`,来自 session-directory-registry):
 * 「这条 pending 挂在哪个目录实例上」在渲染层有确切答案(会话的真实目录由引擎的
 * session.updated 登记进注册表,HITL 快照本来就靠它带目录拉取),带上它服务端一次命中。
 * openwork-server 代理识别 sessionless reply(POST /permission/:id/reply、
 * POST /question/:id/reply)后,以该目录为**首选候选**,未命中再按「各就绪/touched
 * session 子目录 → 工作区 root」扇出重试(apps/server/src/sessionless-reply-routing.ts;
 * 引擎侧没有跨实例全局查找,扇出只能由持有工作区目录清单的代理承担)。解析不到目录
 * (注册表没有该会话)时退化为纯扇出。全部候选都 404 时代理透传最后一个 NotFound,
 * 这里收口为「已处理」清卡。remote 工作区服务端不扇出(resolveOpencodeDirectory 为 null)
 * 直接裸发 —— 无子目录隔离,root 即正确实例,行为等价。
 *
 * 应答结果的收口(成功/已处理 → 清卡 + 清 store 等待镜像;真失败 → 抛出)是 permission 与 question
 * 两条 reply 路径共用的同一条业务规则,由 settleHitlReplyOutcome 单一承担。
 * 清卡(react-query 缓存)与清镜像(useSessionActivityStore 的 waiting ids,侧栏
 * 「待确认」徽章的事实源)必须成对:镜像的另一个清理源是 SSE replied 事件,但
 * stale(引擎重启清空/已被处理)时引擎根本不发该事件、SSE 断流窗口内事件也会丢
 * ——单押事件通道会让徽章在「缓存已清、模型续跑」后残留。
 */
import { createClient, unwrap, type OpencodeAuth } from "@/app/lib/opencode";
import { getIdentitySnapshot, type ExecutionIdentity } from "@/app/lib/execution-identity";
import { createExecutionRequestScope } from "@/app/lib/execution-request";
import { resolveSessionDirectory } from "@/app/lib/session-directory-registry";
import { useSessionActivityStore } from "../domains/session/status/session-activity-store";
import { isPermissionNotFoundError, isQuestionNotFoundError } from "./session-route-errors";

type HitlReplyResult = Parameters<typeof unwrap>[0];

type HitlReplyKind = "permission" | "question";

type HitlReplyBase = {
  /** 工作区的 opencode 代理 baseUrl(通常 …/w/:id/opencode)。 */
  baseUrl: string;
  auth?: OpencodeAuth;
  expectedIdentity?: ExecutionIdentity;
  assertCurrent?: () => void;
  requestID: string;
  /** 应答所属工作区 —— 收口清 store 等待镜像用(按工作区扫描记录,无需会话 id)。 */
  workspaceId: string;
  /** pending 所属会话(卡上的 sessionID):用它解析会话真实目录;缺省/解析不到则退回扇出。 */
  sessionId?: string | null;
  /** 应答成功、或确认请求已被处理(stale)时,移除 pending 卡。 */
  drop: () => void;
  /** 服务端扇出后仍 NotFound —— 已被处理/引擎重启清空,提示「已处理」。 */
  onStale: () => void;
};

/** 收口成对清理:缓存卡(drop) + store 等待镜像(clearWaitingRequest)。 */
function settleHitlCard(base: HitlReplyBase, kind: HitlReplyKind): void {
  base.drop();
  useSessionActivityStore.getState().clearWaitingRequest(base.workspaceId, kind, base.requestID);
}

/** 应答结果收口:成功 → 成对清理;NotFound → 成对清理 + onStale;其余错误抛出给调用方。 */
function settleHitlReplyOutcome(
  result: HitlReplyResult,
  notFound: (error: unknown) => boolean,
  base: HitlReplyBase,
  kind: HitlReplyKind,
): void {
  if (!result.error) {
    settleHitlCard(base, kind);
    return;
  }
  if (notFound(result.error)) {
    settleHitlCard(base, kind);
    base.onStale();
    return;
  }
  unwrap(result);
}

/** reply client:目录按会话真实目录带上,让服务端一次命中。 */
function sessionlessReplyClient(base: HitlReplyBase) {
  const identity = base.expectedIdentity ?? getIdentitySnapshot().identity ?? undefined;
  return {
    client: createClient(base.baseUrl, undefined, base.auth, { expectedIdentity: identity, assertCurrent: base.assertCurrent }),
    scope: createExecutionRequestScope(base.baseUrl, identity, "engine"),
  };
}

/**
 * 应答要带的目录 = 该会话的真实目录（`session-directory-registry` 是渲染层的唯一事实源，
 * HITL 快照本来就靠它带目录拉取）。解析不到就不带：服务端会退回按就绪/touched 的扇出。
 */
function sessionReplyDirectory(base: HitlReplyBase): string | undefined {
  const sessionId = base.sessionId?.trim();
  if (!sessionId) return undefined;
  return resolveSessionDirectory(base.workspaceId, sessionId) ?? undefined;
}

/** 权限应答:带上会话真实目录单发,服务端命中即返回、未命中仍走扇出兜底。 */
export async function replyPermissionSessionless(
  base: HitlReplyBase & { reply: "once" | "always" | "reject" },
): Promise<void> {
  const { client, scope } = sessionlessReplyClient(base);
  const directory = sessionReplyDirectory(base);
  const result = await client.permission.reply({
    requestID: base.requestID,
    reply: base.reply,
    ...(directory ? { directory } : {}),
  });
  scope?.assertCurrent();
  base.assertCurrent?.();
  settleHitlReplyOutcome(result, isPermissionNotFoundError, base, "permission");
}

/** 提问应答:与权限同出口、同收口,仅请求载荷不同。 */
export async function replyQuestionSessionless(
  base: HitlReplyBase & { answers: string[][] },
): Promise<void> {
  const { client, scope } = sessionlessReplyClient(base);
  const directory = sessionReplyDirectory(base);
  const result = await client.question.reply({
    requestID: base.requestID,
    answers: base.answers,
    ...(directory ? { directory } : {}),
  });
  scope?.assertCurrent();
  base.assertCurrent?.();
  settleHitlReplyOutcome(result, isQuestionNotFoundError, base, "question");
}
