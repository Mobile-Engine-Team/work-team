/**
 * 知识中心已下线：本文件只保留 shell 仍 import 的授权状态查询接口，为空实现。
 * 不发起任何 IPC 调用。
 *
 * 下线前的完整实现见 Git 历史；恢复知识中心时按需还原。
 */

import type { LingxiAuthStatus, LingxiResult } from "./lingxi-types";

/** 知识中心已下线：始终返回「未配置」，调用方按未授权处理。 */
export async function fetchLingxiAuthStatus(): Promise<
  LingxiResult<{
    status: LingxiAuthStatus;
    expireAtMs: number | null;
    authorizedAtMs: number | null;
    consented: boolean;
  }>
> {
  return {
    ok: false,
    error: { code: "not_configured", message: "知识中心已下线", isRetryable: false },
  };
}
