import { mkdir, open, rename, rm } from "node:fs/promises";
import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";

import { PRIVATE_FILE_MODE } from "./private-fs.mjs";

/**
 * 落盘安全的原子写：写同目录 tmp → fsync → rename。
 *
 * 只 fsync 文件、不 fsync 父目录：崩溃时 rename 本身可能尚未持久化，最坏回到
 * 旧内容或文件缺失（都是可恢复的非损坏态）；而数据未落盘时元数据先持久化，
 * ext4 延迟分配下会留下「i_size 停在半截的干净前缀」——2026-08 用户现场
 * providers.jsonc 尾部截断（CloseBraceExpected@3193 ×2，引擎连续 14 天无法
 * 启动）的直接成因，且写后读回校验读的是页缓存，对此完全无感。
 *
 * rename/remove 可注入：Windows 瞬态锁错误需要带退避重试的变体
 * （skill-filesystem 的 renameWithRetry / removeWithRetry）。
 *
 * mode 只在新建临时文件时生效（与 fs.open 的 mode 同义）；敏感文件传 0o600。
 * @param {{ open?: typeof open, rename?: (from: string, to: string) => Promise<unknown>, remove?: (target: string) => Promise<unknown>, mode?: number }} [deps]
 */
/**
 * @param {string} file
 * @param {string} content
 * @param {{ open?: typeof open, rename?: (from: string, to: string) => Promise<unknown>, remove?: (target: string) => Promise<unknown>, mode?: number }} [deps]
 */
export async function writeFileDurable(file, content, deps = {}) {
  const doOpen = deps.open ?? open;
  const doRename = deps.rename ?? rename;
  const doRemove = deps.remove ?? ((target) => rm(target, { force: true }));
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const handle = deps.mode === undefined
    ? await doOpen(tmp, "w")
    : await doOpen(tmp, "w", deps.mode);
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await doRename(tmp, file);
  } catch (error) {
    await doRemove(tmp).catch(() => undefined);
    throw error;
  }
}

/** 同步凭据入口使用同目录独占临时文件，失败时保留原文件；不增加同步重试。 */
export function writeFileDurableSync(file, content, deps = {}) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const fd = openSync(tmp, "wx", PRIVATE_FILE_MODE);
  try {
    try {
      writeFileSync(fd, content, "utf8");
      (deps.sync ?? fsyncSync)(fd);
    } finally {
      closeSync(fd);
    }
    (deps.rename ?? renameSync)(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}
