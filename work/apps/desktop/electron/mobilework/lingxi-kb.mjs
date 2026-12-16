// 知识中心已下线：保留主进程 IPC 需要的接口，全部为空实现。
// 不读凭据、不换票、不连 MCP、不写 token/consent 文件。
//
// 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。

const DISABLED_FAILURE = Object.freeze({
  ok: false,
  error: { code: "not_configured", message: "知识中心已下线", isRetryable: false },
});

/** 灵犀未配置。 */
export function getLingxiConfig() {
  return { ok: true, isConfigured: false };
}

/** 无授权状态。 */
export function getLingxiAuthStatus() {
  return { ...DISABLED_FAILURE };
}

/** 不发起授权流程。 */
export async function authorizeLingxi() {
  return { ...DISABLED_FAILURE };
}

/** 不查询知识库列表。 */
export async function listKnowledge(_payload) {
  return { ...DISABLED_FAILURE };
}

/** 不执行检索。 */
export async function retrieve(_payload) {
  return { ...DISABLED_FAILURE };
}

/** 不读取会话引用。 */
export async function getChatReference(_payload) {
  return { ...DISABLED_FAILURE };
}

/** 身份变化时无需清理（没有本地授权状态）。 */
export async function resetLingxiForIdentityChange(_reason) {}

/** 退出时无需关闭连接。 */
export async function shutdownLingxi() {}
