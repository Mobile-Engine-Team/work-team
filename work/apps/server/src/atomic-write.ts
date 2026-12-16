/**
 * 原子文本写入：先写同目录临时文件（fsync 后才 rename）再原子替换目标。
 * 进程崩溃/断电最多留下 .tmp 残件（reload-fingerprint 等扫描器已忽略
 * .tmp 后缀），目标文件永远是要么旧版要么新版的完整内容——直接 writeFile
 * 在写盘中途崩溃会留下半个 JSON，各 store 的读取侧只能按坏文件回退空
 * 状态，已处理标记/提醒状态/AI 缓存全丢。
 *
 * 消费方：需要在崩溃后仍保持 JSON 完整的本地状态存储。
 */

import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";

/** 原子写文本文件（utf8）；目标目录不存在时自动创建。 */
export async function writeFileAtomic(target: string, content: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  const handle = await open(tmp, "w");
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close().catch(() => {});
  }
  try {
    await rename(tmp, target);
  } finally {
    // rename 失败（目标被占用等）时清理残件；rename 成功后 tmp 已不存在，force 忽略。
    await rm(tmp, { force: true }).catch(() => {});
  }
}
