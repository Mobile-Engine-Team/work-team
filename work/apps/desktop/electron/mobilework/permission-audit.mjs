/**
 * 权限决策审计（渲染层经 `permission:audit:append` 投递）。
 *
 * SRS v1.1 4.1.5 / 4.1.6：L0–L3 全量写本地审计日志，规则变更（切档、会话授权）同样
 * 留痕；只有 L2/L3 会进一键上报包（由 feedback-report 在打包时过滤）。
 *
 * 存储：`<userData>/permission-audit/YYYY-MM-DD.jsonl`，按天分文件。
 * 保留：30 天；单文件超过 20MB 时改写到 `.1.jsonl` 旁路（不再追加，避免失控），
 * 新的一天自然重新开始。审计是旁路：写失败只记 console，不抛给渲染层。
 */
import { appendFile, mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";

export const PERMISSION_AUDIT_DIR = "permission-audit";
export const PERMISSION_AUDIT_KEEP_DAYS = 30;
export const PERMISSION_AUDIT_MAX_FILE_BYTES = 20 * 1024 * 1024;

export function permissionAuditDirPath(userDataDir) {
  return path.join(userDataDir, PERMISSION_AUDIT_DIR);
}

function dayKey(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const PERMISSION_LEVELS = new Set(["L0", "L1", "L2", "L3"]);

function isValidRecord(record) {
  return (
    record &&
    typeof record === "object" &&
    typeof record.sessionId === "string" &&
    record.sessionId.length > 0 &&
    typeof record.level === "string" &&
    PERMISSION_LEVELS.has(record.level)
  );
}

/**
 * 追加一条权限决策/规则变更记录。
 * @param {{ userDataDir: string, record: unknown, now?: Date }} input
 * @returns {Promise<{ filePath: string | null }>}
 */
export async function appendPermissionAuditRecord(input) {
  const userDataDir = input?.userDataDir;
  if (!userDataDir || !isValidRecord(input.record)) return { filePath: null };
  const now = input.now instanceof Date ? input.now : new Date();
  const dir = permissionAuditDirPath(userDataDir);
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, `${dayKey(now)}.jsonl`);
  const size = await stat(filePath).then((info) => info.size).catch(() => 0);
  if (size >= PERMISSION_AUDIT_MAX_FILE_BYTES) {
    // 当日超限：写到旁路文件，保留现场但不再增长主文件。
    const overflowPath = path.join(dir, `${dayKey(now)}.1.jsonl`);
    const overflowSize = await stat(overflowPath).then((info) => info.size).catch(() => 0);
    if (overflowSize >= PERMISSION_AUDIT_MAX_FILE_BYTES) return { filePath: null };
    await appendFile(overflowPath, `${JSON.stringify(input.record)}\n`, "utf8");
    return { filePath: overflowPath };
  }
  await appendFile(filePath, `${JSON.stringify(input.record)}\n`, "utf8");
  return { filePath };
}

/**
 * 清理超过保留期的审计文件（启动时调用一次即可；失败不影响启动）。
 * @param {{ userDataDir: string, now?: Date }} input
 */
export async function prunePermissionAuditFiles(input) {
  const userDataDir = input?.userDataDir;
  if (!userDataDir) return;
  const now = input.now instanceof Date ? input.now : new Date();
  const dir = permissionAuditDirPath(userDataDir);
  let entries = [];
  try {
    entries = await readdir(dir);
  } catch {
    return;
  }
  const cutoff = now.getTime() - PERMISSION_AUDIT_KEEP_DAYS * 24 * 60 * 60 * 1000;
  for (const name of entries) {
    if (!name.endsWith(".jsonl")) continue;
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(name);
    if (!match) continue;
    const fileDate = new Date(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
    ).getTime();
    if (Number.isFinite(fileDate) && fileDate < cutoff) {
      await rm(path.join(dir, name), { force: true }).catch(() => {});
    }
  }
}
