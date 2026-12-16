import { subscribeIdentityRevocation } from "@/app/lib/execution-identity";
/**
 * 发送前的「云端模型策略」准备：按会话主专家团识别能力，向主进程登记并触发
 * （仅主进程未成功拉取时）补拉云端策略。
 *
 * 为什么只接在 `dispatchPrompt` 这一个 choke point：续发、首发、重试最终都经它
 * 派发（见 `shell/session-route-prompt.ts`），不必在每个调用方重复接入。
 *
 * 首发路径的特殊时序：草稿 lead 是在 `dispatchPrompt` 之后才 transfer 到会话的
 * （`session-send-controller.ts` 里 `transferDraftActiveLeadAgentToSession` 在
 * 派发成功后才执行），所以那时会话 lead 还不存在——只有首发（`firstSend`）才允许
 * 回退草稿 lead；已有会话的发送只看会话自己的 lead，避免把「草稿页刚召唤的专家」
 * 错误套到一个无关的旧会话上。
 *
 * 会话内可以换/退专家：登记是主进程内存状态，渲染层在每次发送时若发现本会话已不再
 * 命中能力，会撤销登记（只对本次渲染进程内登记过的会话发解绑，不制造无谓 IPC），
 * 保证旧能力不会继续作用于已经切走的会话。
 *
 * 任何失败都静默吞掉：云端策略只决定自动路由的候选模型清单，缺失时主进程回退
 * 内置清单，绝不能阻塞或影响发送。子代理会话不做登记：主进程按模型请求头
 * `x-parent-session-id` 沿父会话继承能力。
 */

import { modelCapabilityIdForTeamSlug } from "@openwork/types/model-policy-contract";
import {
  forgetModelPolicySession,
  prepareModelPolicySession,
} from "@/react-app/domains/auth/mobilework-client";
import {
  getDraftActiveLeadAgent,
  getSessionActiveLeadAgent,
  type ActiveLeadAgent,
} from "@/react-app/domains/experts/expert-handoff";

/**
 * 本渲染进程内已向主进程登记过能力的会话 id（解绑用）。
 *
 * 只记会话 id、不记能力内容；主进程才是「会话 → 能力」的权威。容量只为防御异常
 * 刷登记，与主进程注册表同量级；淘汰最旧的会话最多让下一次发送多走一次解绑判断。
 */
const registeredSessionIds = new Set<string>();
const REGISTERED_SESSION_LIMIT = 2_000;

function rememberRegisteredSession(sessionId: string): void {
  registeredSessionIds.delete(sessionId);
  registeredSessionIds.add(sessionId);
  while (registeredSessionIds.size > REGISTERED_SESSION_LIMIT) {
    const oldest = registeredSessionIds.values().next();
    if (oldest.done) return;
    registeredSessionIds.delete(oldest.value);
  }
}

/**
 * 主专家团 lead → 云端模型策略能力 id。只有 kind === "team" 且 slug 已登记时才
 * 命中；单专家、数智员工、未知团队（含无 slug）都返回 null，即沿用内置行为。
 */
function capabilityIdForLead(lead: ActiveLeadAgent | null): string | null {
  if (lead?.kind !== "team") return null;
  const slug = lead.slug?.trim();
  if (!slug) return null;
  return modelCapabilityIdForTeamSlug(slug);
}

/**
 * 解析「本会话」的云端模型策略能力 id。
 *
 * `allowDraftLead` 只允许首发发送使用（草稿 lead 在派发后才 transfer 到会话）；
 * 已有会话不读草稿 lead，避免跨会话误命中。
 */
export function resolveModelPolicyCapabilityForSession(
  workspaceId: string,
  sessionId: string,
  options?: { allowDraftLead?: boolean },
): string | null {
  const sessionLead = getSessionActiveLeadAgent(workspaceId, sessionId);
  const lead = sessionLead ?? (options?.allowDraftLead ? getDraftActiveLeadAgent() : null);
  return capabilityIdForLead(lead);
}

/**
 * 同步预判本次发送是否需要进入异步准备。
 *
 * 两种需要：命中能力（要登记）；或者本会话此前登记过、现在不再命中（要撤销）。
 * 其余会话（含绝大多数普通对话）全程同步直通：`dispatchPrompt` 不能为一次纯空
 * 操作在发送热路径上多付一个异步回合（等待会推迟 promptAsync）。判定失败一律当作
 * 未命中（fail-open）——策略准备绝不能打断发送。
 */
export function hasModelPolicyWorkForSession(
  workspaceId: string,
  sessionId: string,
  options?: { allowDraftLead?: boolean },
): boolean {
  try {
    return resolveModelPolicyCapabilityForSession(workspaceId, sessionId, options) !== null
      || registeredSessionIds.has(sessionId);
  } catch {
    return false;
  }
}

/**
 * 发送前准备云端模型策略：命中能力时向主进程登记会话能力并触发补拉；本会话已不再
 * 命中能力时撤销此前的登记。
 *
 * 主进程侧注册立即生效，网络补拉不阻塞返回；识别/登记/解绑/补拉的任何失败（含无
 * 桌面桥、IPC 异常、云端配置拉不到）一律静默——下次发送或下次启动会重新拉取。
 */
/** 仅测试用：清空「本渲染进程登记过」的会话集合，避免用例之间互相影响。 */
export function __resetModelPolicySessionRegistryForTest(): void {
  registeredSessionIds.clear();
}

export async function prepareModelPolicyForSend(params: {
  workspaceId: string;
  sessionId: string;
  allowDraftLead?: boolean;
}): Promise<void> {
  try {
    const capabilityId = resolveModelPolicyCapabilityForSession(
      params.workspaceId,
      params.sessionId,
      { allowDraftLead: params.allowDraftLead === true },
    );
    if (!capabilityId) {
      if (!registeredSessionIds.delete(params.sessionId)) return;
      await forgetModelPolicySession(params.sessionId);
      return;
    }
    rememberRegisteredSession(params.sessionId);
    await prepareModelPolicySession({ sessionId: params.sessionId, capabilityId });
  } catch {
    // 静默：策略准备失败不阻塞发送，主进程负责重试与下次发送/启动时补拉。
  }
}

subscribeIdentityRevocation(() => registeredSessionIds.clear());
