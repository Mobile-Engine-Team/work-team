/**
 * 知识中心已下线：本文件只保留 shell / session 仍 import 的类型与判定函数，
 * 全部为空实现（不读写任何状态、不发请求、不影响发送链路）。
 *
 * 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。
 */

export const LINGXI_ID_PREFIX = "lx:";

/** 灵犀召回 / 回答切片（已下线，保留类型供公共代码签名使用）。 */
export type LingxiSlice = {
  kb_id?: string;
  file_name?: string;
  question?: string;
  answer?: string;
};

export const LINGXI_ERROR_CODES = [
  "not_configured",
  "invalid_request",
  "unauthorized",
  "auth_required",
  "storage_failed",
  "ticket_failed",
  "login_failed",
  "mcp_connect_failed",
  "mcp_disconnected",
  "mcp_timeout",
  "mcp_protocol",
  "tool_error",
  "bridge_unavailable",
  "invalid_response",
] as const;
export type LingxiErrorCode = (typeof LINGXI_ERROR_CODES)[number];

export type LingxiFailure = {
  ok: false;
  error: { code: LingxiErrorCode; message: string; isRetryable: boolean };
};

export const LINGXI_AUTH_STATUSES = ["authorized", "unauthorized", "expiring", "expired"] as const;
export type LingxiAuthStatus = (typeof LINGXI_AUTH_STATUSES)[number];

export type LingxiResult<T> = ({ ok: true } & T) | LingxiFailure;

/** 知识中心已下线：永远不认领灵犀 id。 */
export function isLingxiKnowledgeId(_id: string): boolean {
  return false;
}

/** 知识中心已下线：不区分来源，全部返回空集合。 */
export function splitKnowledgeIds(_ids: readonly string[]): {
  localIds: string[];
  lingxiIds: string[];
} {
  return { localIds: [], lingxiIds: [] };
}

/** 知识中心已下线：永远不提前进入对话页等待检索。 */
export function shouldEnterConversationBeforeLingxiRetrieve(_ids: readonly string[]): boolean {
  return false;
}
