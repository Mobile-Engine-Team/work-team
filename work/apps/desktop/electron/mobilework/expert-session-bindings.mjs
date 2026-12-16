// 会话 → 可修改专家 的主进程注册表。
//
// **谁写**：渲染层。「本会话正在用哪个专家」是交互状态，渲染层是其权威源（开发
// 规范 §2.3）；「该会话能否修改专家」的唯一判据 expertManagerInvocationError 也在
// 渲染层（domains/experts/expert-manager-session.ts）。因此本模块**不重复业务判断**：
// 收到登记即表示渲染层已判定可改（本地工作空间 + my-experts 包 + 身份核验通过），
// 收到解绑即表示不可改。主进程只负责按 sessionID 如实解析。
//
// **谁读**：引擎进程内的专家管理插件，经 ui-control 桥的 `/expert-manager/*` 路由。
// 工具因此不需要、也不允许模型传 slug —— 改哪个包由 sessionID 在这里解析，模型无从
// 指定，「被提示词诱导去改另一个包」这条攻击面直接消失。
//
// **生命周期**：纯内存，随主进程退出消失。渲染层每次发送前都会重新登记（见
// session-route.tsx 的 ensureSessionExpertRevision），所以主进程重启后该会话的第一条
// 消息即自愈，无需持久化，也就不存在「陈旧绑定被当成事实」的落盘残留。

/**
 * @typedef {{
 *   sessionId: string,
 *   workspaceId: string,
 *   kind: "expert" | "team",
 *   slug: string,
 *   primaryAgentId: string,
 *   displayName: string,
 *   revision: string,
 *   updatedAt: number,
 * }} ExpertSessionBinding
 */

/**
 * 注册表容量上限。取值远大于真实并发会话数，只为防御「渲染层异常刷登记」把主进程
 * 内存拖垮；超限按最久未更新淘汰，被淘汰的会话下一次发送会重新登记。
 */
export const EXPERT_SESSION_BINDING_LIMIT = 200;

/** @type {Map<string, ExpertSessionBinding>} */
const bindings = new Map();

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

function evictOldestIfNeeded() {
  if (bindings.size <= EXPERT_SESSION_BINDING_LIMIT) return;
  let oldestKey = null;
  let oldestAt = Number.POSITIVE_INFINITY;
  for (const [key, entry] of bindings) {
    if (entry.updatedAt < oldestAt) {
      oldestAt = entry.updatedAt;
      oldestKey = key;
    }
  }
  if (oldestKey !== null) bindings.delete(oldestKey);
}

/**
 * 登记（或覆盖）一个会话的可修改专家。
 *
 * revision 允许为空串：渲染层的会话绑定在召唤当刻可能还没拿到 revision，之后由
 * ensureSessionExpertRevision 覆盖登记补齐。其余字段缺一不可——身份不完整的登记
 * 不如没有，否则工具会拿着半个身份去读包。
 *
 * @param {unknown} input
 * @returns {{ ok: true, binding: ExpertSessionBinding } | { ok: false, errorCode: string, error: string }}
 */
export function setExpertSessionBinding(input) {
  const payload = input && typeof input === "object" ? input : {};
  const sessionId = trimmed(Reflect.get(payload, "sessionId"));
  const workspaceId = trimmed(Reflect.get(payload, "workspaceId"));
  const kind = Reflect.get(payload, "kind");
  const slug = trimmed(Reflect.get(payload, "slug"));
  const primaryAgentId = trimmed(Reflect.get(payload, "primaryAgentId"));
  const displayName = trimmed(Reflect.get(payload, "displayName"));
  const rawRevision = Reflect.get(payload, "revision");
  if (!sessionId || !workspaceId || !slug || !primaryAgentId || !displayName) {
    return {
      ok: false,
      errorCode: "invalid-binding",
      error: "专家会话绑定缺少必要字段（sessionId/workspaceId/slug/primaryAgentId/displayName）。",
    };
  }
  if (kind !== "expert" && kind !== "team") {
    return { ok: false, errorCode: "invalid-binding", error: "专家会话绑定的 kind 只能是 expert 或 team。" };
  }
  if (typeof rawRevision !== "string") {
    return { ok: false, errorCode: "invalid-binding", error: "专家会话绑定的 revision 必须是字符串。" };
  }
  /** @type {ExpertSessionBinding} */
  const binding = {
    sessionId,
    workspaceId,
    kind,
    slug,
    primaryAgentId,
    displayName,
    revision: rawRevision.trim(),
    updatedAt: Date.now(),
  };
  bindings.set(sessionId, binding);
  evictOldestIfNeeded();
  return { ok: true, binding };
}

/**
 * 解绑。会话切换专家、清空 lead、或专家被删除时由渲染层调用。
 *
 * @param {unknown} sessionId
 * @returns {{ ok: true, cleared: boolean }}
 */
export function clearExpertSessionBinding(sessionId) {
  const key = trimmed(sessionId);
  if (!key) return { ok: true, cleared: false };
  return { ok: true, cleared: bindings.delete(key) };
}

/**
 * 按 sessionID 解析。查不到返回 null —— 这不是错误，而是「该会话不能改专家」这个
 * 正常结论（插件据此不注入工具说明，工具据此返回不可用原因）。
 *
 * @param {unknown} sessionId
 * @returns {ExpertSessionBinding | null}
 */
export function resolveExpertSessionBinding(sessionId) {
  const key = trimmed(sessionId);
  if (!key) return null;
  return bindings.get(key) ?? null;
}

/** 仅供测试与诊断：当前登记数量。 */
export function expertSessionBindingCount() {
  return bindings.size;
}

/** 身份撤销后的注册表清理；测试也使用此入口。 */
export function resetExpertSessionBindings() {
  bindings.clear();
}
