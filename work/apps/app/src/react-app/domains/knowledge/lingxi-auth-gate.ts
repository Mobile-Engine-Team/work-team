/**
 * 知识中心已下线：本文件只保留 shell / session 仍 import 的接口，全部为空实现。
 * 授权闸门一律放行、检索一律返回「未配置」，不弹窗、不发起任何 IPC / 网络请求。
 *
 * 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。
 */

import type { LingxiResult, LingxiSlice } from "./lingxi-types";

/** 保留类型：公共代码只捕获它并回填输入。 */
export class LingxiSendAbortedError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LingxiSendAbortedError";
  }
}

export const LINGXI_SESSION_WAITING_ID = "__lingxi_auth_waiting__";

export type LingxiGateOutcome = { outcome: "authorized" | "declined" | "failed" };

/** 知识中心已下线：发送前闸门直接放行。 */
export async function ensureLingxiAuthorizedForSend(
  _selectedKnowledgeIds: readonly string[],
): Promise<boolean> {
  return true;
}

/** 知识中心已下线：打开会话不触发授权流程。 */
export async function ensureLingxiAuthorizedForSessionOpen(
  _selectedKnowledgeIds: readonly string[],
): Promise<LingxiGateOutcome> {
  return { outcome: "authorized" };
}

/** 知识中心已下线：不做检索，按「未配置」fail-open。 */
export async function retrieveLingxiWithReauth(
  _input: { content: string; knowledgeBaseIds: string[] },
): Promise<LingxiResult<{ slices: LingxiSlice[]; sessionId: string }>> {
  return {
    ok: false,
    error: { code: "not_configured", message: "知识中心已下线", isRetryable: false },
  };
}
