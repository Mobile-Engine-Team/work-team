import { getModelPolicyCapability } from "@openwork/types/model-policy-contract";

// 会话 → 云端模型策略能力 的主进程内存注册表。
//
// **谁写**：渲染层。发送前按该会话的主专家 lead 识别能力（team slug 命中
// `MODEL_POLICY_CAPABILITIES`），经 `modelPolicy:prepareSession` 登记主会话。
// 「会话是不是深度洞察」是渲染层可派生的交互状态，这里不重复业务判断，只如实登记。
//
// **谁读**：模型代理（`model-proxy.mjs` 的 auto-router 解析器）。请求头
// `x-session-id` / `x-session-affinity` 是当前引擎会话，`x-parent-session-id` 是父会话：
// 子代理是**独立引擎会话**，模型调用不会带主会话 id，只有父会话 id 能关联回主会话。
// 因此本会话未登记而父会话已登记时，把子会话按同一能力继承登记，供本次及后续调用
// 直接命中；孙会话沿同一规则逐层继承。
//
// **生命周期**：纯内存，随主进程退出消失；换号/登出由 `main.mjs` 调
// `clearModelPolicySessions()` 清空。不做持久化——渲染层每次发送前都会重新登记，主进程
// 重启后该会话的第一条消息即自愈，也就不存在「陈旧绑定被当成事实」的落盘残留。

/**
 * 注册表容量上限。取值远大于真实并发会话数（子代理会话也会逐层登记），只为防御
 * 「渲染层/引擎异常刷登记」把主进程内存拖垮；超限按最久未更新淘汰，被淘汰的会话
 * 下一次发送或父会话继承调用会重新登记。
 */
export const MODEL_POLICY_SESSION_LIMIT = 2_000;

/** @typedef {{ capabilityId: string }} ModelPolicySessionEntry */

/** @type {Map<string, ModelPolicySessionEntry>} */
const sessions = new Map();

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 淘汰最久未更新的登记。Map 的插入顺序即更新时间顺序（更新时先 delete 再 set），
 * 因此取第一个键即可，无需另行扫描或记录时间戳。
 */
function evictOldestIfNeeded() {
  while (sessions.size > MODEL_POLICY_SESSION_LIMIT) {
    const oldest = sessions.keys().next();
    if (oldest.done) return;
    sessions.delete(oldest.value);
  }
}

/**
 * 写入登记；会话 id 已存在时覆盖能力并刷新其更新时间（移到 Map 末尾）。
 * @param {string} sessionId @param {string} capabilityId
 */
function bind(sessionId, capabilityId) {
  sessions.delete(sessionId);
  sessions.set(sessionId, { capabilityId });
  evictOldestIfNeeded();
}

/**
 * 登记一个会话使用的模型策略能力。capability 必须是共享契约里登记过的能力
 * （`getModelPolicyCapability`），否则拒绝——未登记能力不会凭空产生策略。
 *
 * @param {unknown} input
 * @returns {{ ok: true, capabilityId: string } | { ok: false, errorCode: string, error: string }}
 */
export function setModelPolicySession(input) {
  const payload = input && typeof input === "object" ? input : {};
  const sessionId = trimmed(Reflect.get(payload, "sessionId"));
  const capabilityId = trimmed(Reflect.get(payload, "capabilityId"));
  if (!sessionId) {
    return { ok: false, errorCode: "invalid-session-id", error: "模型策略会话 id 不能为空。" };
  }
  if (!getModelPolicyCapability(capabilityId)) {
    return { ok: false, errorCode: "unknown-capability", error: "未登记的模型策略能力。" };
  }
  bind(sessionId, capabilityId);
  return { ok: true, capabilityId };
}

/**
 * 按会话解析模型策略能力；查不到返回 null（= 该会话沿用内置行为，不是错误）。
 *
 * 先查本会话；未命中时沿父会话继承：父会话已登记则把子会话按同一能力登记后返回。
 * 纯读取（本会话直接命中）不刷新更新时间——只有写入才改变淘汰顺序。
 *
 * @param {unknown} input
 * @returns {string | null}
 */
export function resolveModelPolicyCapability(input) {
  const payload = input && typeof input === "object" ? input : {};
  const sessionId = trimmed(Reflect.get(payload, "sessionId"));
  // 空会话 id 无法作为登记键，也不能拿父会话能力“凭空”返回。
  if (!sessionId) return null;
  const own = sessions.get(sessionId);
  if (own) return own.capabilityId;
  const parentSessionId = trimmed(Reflect.get(payload, "parentSessionId"));
  if (!parentSessionId) return null;
  const parent = sessions.get(parentSessionId);
  if (!parent) return null;
  // 继承登记让后续子代理调用直接命中；容量淘汰与普通登记共用同一规则。
  bind(sessionId, parent.capabilityId);
  return parent.capabilityId;
}

/**
 * 删除单个会话的登记（会话切换专家、清空 lead 等场景的兜底入口）。
 * @param {unknown} sessionId
 * @returns {boolean} 是否确实删除了登记
 */
export function forgetModelPolicySession(sessionId) {
  const key = trimmed(sessionId);
  if (!key) return false;
  return sessions.delete(key);
}

/** 换号/登出：清空全部登记。 */
export function clearModelPolicySessions() {
  sessions.clear();
}

/** 仅供测试与诊断：当前登记数量。 */
export function modelPolicySessionCount() {
  return sessions.size;
}
