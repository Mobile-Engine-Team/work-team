import { join } from "node:path";

/**
 * 工作区运行时目录：收件箱（上传给模型的文件）与出件箱（`result_file` 登记的
 * 交付物）在每个工作区根下的落盘位置。**单一事实来源**——写入方（server 的上传
 * 路由、`mobilework-result-file` 插件）与读取方（server 的 `list*` 路由、下载路由）
 * 以及下发给模型的路径提示，全部从这里取，避免路径东一处西一处地漂移。
 *
 * 白标要求：该目录名对用户与模型可见（会出现在文件路径、能力提示、prompt 里），
 * 故使用品牌名 `.mobilework`，不得暴露上游引擎名（openwork / opencode）。
 * 与 `packages/mobilework-paths/constants.mjs` 的 `MOBILEWORK_DIR_NAME` 保持一致。
 */
export const WORKSPACE_RUNTIME_DIR = ".mobilework";

/** 收件箱子目录名（上传/注入给模型的文件）。 */
export const INBOX_SUBDIR = "inbox";
/** 出件箱子目录名（交付物）。 */
export const OUTBOX_SUBDIR = "outbox";

/**
 * 模型可见的相对前缀（模型 CWD = 工作区根或其会话子目录）。用于拼接下发给模型
 * 的路径与能力提示。
 */
export const INBOX_REL_PREFIX = `${WORKSPACE_RUNTIME_DIR}/${INBOX_SUBDIR}`;
export const OUTBOX_REL_PREFIX = `${WORKSPACE_RUNTIME_DIR}/${OUTBOX_SUBDIR}`;

/** 能力响应里回给客户端的路径提示（带尾斜杠）。 */
export const INBOX_PATH_HINT = `${INBOX_REL_PREFIX}/`;
export const OUTBOX_PATH_HINT = `${OUTBOX_REL_PREFIX}/`;

/** 给定工作区根（或会话子目录），解析出收件箱的绝对目录。 */
export function resolveInboxDir(root: string): string {
  return join(root, WORKSPACE_RUNTIME_DIR, INBOX_SUBDIR);
}

/** 给定工作区根（或会话子目录），解析出出件箱的绝对目录。 */
export function resolveOutboxDir(root: string): string {
  return join(root, WORKSPACE_RUNTIME_DIR, OUTBOX_SUBDIR);
}

/** 工作区本地审计日志文件名（无 workspaceId 时的落盘/兜底读取位置）。 */
export const AUDIT_LOG_FILE = "audit.jsonl";

/** 给定工作区根，解析出工作区本地审计日志的绝对路径。 */
export function resolveWorkspaceAuditLogPath(root: string): string {
  return join(root, WORKSPACE_RUNTIME_DIR, AUDIT_LOG_FILE);
}
