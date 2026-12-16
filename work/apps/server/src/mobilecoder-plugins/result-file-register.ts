/**
 * `result_file` 登记的纯实现：路径解析 + outbox 复制（设计取舍见插件入口
 * mobilework-result-file.ts 头注）。
 *
 * 独立于插件入口存在的原因：opencode v1.16.2 的 legacy 插件加载器把入口模块命名
 * 空间里的**每个 export 都当插件入口**调用，入口文件只能导出插件函数本身；
 * `registerResultFiles` 若留在入口里会被拿 `PluginInput` 误调（worktree="/" 时
 * 退化为 `mkdir '/.mobilework'` 的裸副作用）。守护测试：plugin-entry-exports.test.ts。
 */

import { copyFile, mkdir, stat } from "node:fs/promises";
import { basename, isAbsolute, join, resolve, sep } from "node:path";

import { resolveOutboxDir } from "../workspace-runtime-dir.js";
import type { ResultFileDeliveryMode } from "../result-file-delivery-mode.js";

export type ResultFileRegistration = {
  ok: boolean;
  deliveryMode: ResultFileDeliveryMode;
  delivered: string[];
  outputPaths: string[];
  skipped: Array<{ path: string; reason: string }>;
  label?: string;
  title?: string;
};

/** Resolve a user-supplied source path for registration/copying.
 *  Absolute paths may point ANYWHERE（用户显式指定的输出目录常在桌面等工作区外，
 *  本地 source 模式会登记原路径，outbox 模式只读源并复制）；相对路径仍限定在
 *  工作区内，防 `../` 穿越。 */
function resolveSourcePath(worktree: string, input: string): string {
  if (isAbsolute(input)) return resolve(input);
  const rootResolved = resolve(worktree);
  const candidate = resolve(rootResolved, input);
  if (candidate === rootResolved) {
    throw new Error(`路径必须指向文件：${input}`);
  }
  if (!candidate.startsWith(rootResolved + sep)) {
    throw new Error(`不允许越界的相对路径：${input}`);
  }
  return candidate;
}

export async function registerResultFiles(input: {
  worktree: string;
  /**
   * outbox 模式的复制根（默认 = worktree）。默认空间的会话目录含任务产物时间
   * 目录时传 `<worktree>/<ts>`，交付物复制进时间目录；source 模式忽略此参数
   * （相对路径解析基准恒为 worktree，见 resolveSourcePath）。
   */
  outboxRoot?: string;
  // opencode v1.16.2 下部分 hook 触发时不带 sessionId —— 运行期可能缺失,
  // 缺失时落到 outbox 根目录(与 tool execute 的 `?? ""` 行为一致),不得抛 TypeError。
  sessionId?: string;
  outputPaths: string[];
  deliveryMode?: ResultFileDeliveryMode;
  label?: string;
  title?: string;
}): Promise<ResultFileRegistration> {
  const deliveryMode = input.deliveryMode ?? "outbox";
  const session = (input.sessionId ?? "").replace(/[^a-zA-Z0-9_.-]+/g, "-").slice(0, 64);
  const outboxDir = session
    ? join(resolveOutboxDir(input.outboxRoot ?? input.worktree), session)
    : resolveOutboxDir(input.outboxRoot ?? input.worktree);
  if (deliveryMode === "outbox") await mkdir(outboxDir, { recursive: true });

  const outputPaths = Array.from(new Set(input.outputPaths.map((path) => path.trim()).filter(Boolean)));
  const delivered: string[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];
  for (const path of outputPaths) {
    try {
      const src = resolveSourcePath(input.worktree, path);
      const info = await stat(src);
      if (!info.isFile()) {
        skipped.push({ path, reason: "不是文件" });
        continue;
      }
      if (deliveryMode === "source") {
        delivered.push(path);
        continue;
      }
      const name = basename(src);
      const dest = join(outboxDir, name);
      await copyFile(src, dest);
      delivered.push(session ? `${session}/${name}` : name);
    } catch (error) {
      skipped.push({ path, reason: error instanceof Error ? error.message : String(error) });
    }
  }

  return {
    ok: delivered.length > 0,
    deliveryMode,
    delivered,
    outputPaths,
    skipped,
    ...(input.label ? { label: input.label } : {}),
    ...(input.title ? { title: input.title } : {}),
  };
}
