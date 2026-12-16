/**
 * 插件依赖预置（install hardening）的唯一实现。
 *
 * 工作区原生 `.mobile-coder` 与账号 MOBILE_CODER_CONFIG_DIR 使用同一份预置。
 * mobile-coder 自行写入原生插件接口；宿主仅预置当前引擎使用的完整 zod，
 * 不携带旧引擎插件、SDK 或 npm 锁文件。
 * HOME 下不额外预置依赖，也不迁移旧工作区目录。
 *
 * 本模块此前在 apps/server 与 apps/desktop 各有一份近乎相同的实现，两份都带着
 * 下面两个缺陷，修一处会漏另一处，故收敛到这里：
 *
 * 1. `cp` 缺 `dereference`。npm 生成的 `node_modules/.bin/*` 是**相对**符号链接
 *    （`../uuid/dist-node/bin/uuid`），而 Node 的 `fs.cp` 默认会做路径解析、把它
 *    重建成**绝对**路径——于是工作区里的链接指回 App 安装目录，App 一移动/卸载
 *    就全部悬空。同样的坑 `apps/desktop/scripts/prepare-sidecar.mjs` 已经用
 *    `verbatimSymlinks` 防过。这里更进一步用 `dereference`：把这几个 CLI 入口
 *    复制成实体文件（全部加起来几 KB），顺带让 FAT32/exFAT 这种**不支持符号
 *    链接**的文件系统也能完成预置。
 *
 * 2. 失败留下半成品。旧实现直接 `cp` 到 `node_modules`，中途失败（FAT32 建链接
 *    EPERM、磁盘满、权限、进程被杀）会留下一个残缺目录；而调用方的复播种守卫是
 *    `if (exists(node_modules)) return;`，于是一次瞬时失败被固化成**永久跳过**，
 *    此后每次启动 opencode 都联网重装。这里改成「拷到同目录 tmp → rename」：
 *    抛错清 tmp、硬杀也只留一个不匹配守卫的 `.node_modules.*.tmp`（下轮开头
 *    清扫），`node_modules` 要么完整要么不存在。
 *
 * `.npmrc` 镜像写入不在本模块重复实现——委派给 `./opencode-registry.mjs`
 * （SSOT，wx 独占写，已存在的用户配置不动）。
 */

import { existsSync } from "node:fs";
import { cp, mkdir, readdir, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";

import { OPENCODE_PLUGIN_SEED_DIR_ENV } from "./constants.mjs";
import { ensureOpencodeRegistryConfig } from "./opencode-registry.mjs";

const NODE_MODULES = "node_modules";
const TMP_PREFIX = `.${NODE_MODULES}.`;
const TMP_SUFFIX = ".tmp";

/** 桌面端注入的预置依赖目录；未注入返回 null（调用方退化为引擎自己联网安装）。 */
export function resolveOpencodePluginSeedDir(env = process.env) {
  const dir = String(env[OPENCODE_PLUGIN_SEED_DIR_ENV] ?? "").trim();
  return dir ? path.resolve(dir) : null;
}

/** 清扫上一轮硬杀留下的 `.node_modules.*.tmp`（best-effort，失败不影响本轮）。 */
async function sweepStaleTmpDirs(dir) {
  let entries;
  try {
    entries = await readdir(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.startsWith(TMP_PREFIX) || !entry.endsWith(TMP_SUFFIX)) continue;
    await rm(path.join(dir, entry), { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * 预置原生工具使用的 zod 到 `dir`，避免 mobile-coder 首次执行联网安装。
 *
 * 幂等：`<dir>/node_modules` 已存在即认为装过，直接返回。
 * 全有或全无：`node_modules` 先拷进同目录 tmp 再 rename，中途失败清 tmp。
 * `.npmrc` 经 `ensureOpencodeRegistryConfig` 幂等写入（已存在不动）。
 *
 * @param {{ dir: string, seedDir?: string | null, env?: NodeJS.ProcessEnv }} options
 * @returns {Promise<{
 *   ok: boolean,
 *   npmrcCreated: boolean,
 *   seeded: boolean,
 *   reason?: "already-seeded" | "no-seed-dir" | "incomplete-seed",
 *   diagnostic?: string,
 * }>}
 */
export async function ensureOpencodePluginSeed({ dir, seedDir, env = process.env }) {
  const target = String(dir ?? "").trim();
  if (!target) {
    return { ok: false, npmrcCreated: false, seeded: false, diagnostic: "dir is required" };
  }
  const resolvedSeed = seedDir === undefined ? resolveOpencodePluginSeedDir(env) : seedDir;
  try {
    const registry = await ensureOpencodeRegistryConfig(target);
    if (!registry.ok) {
      return { ok: false, npmrcCreated: false, seeded: false, diagnostic: registry.diagnostic };
    }
    const npmrcCreated = registry.created;

    const targetModules = path.join(target, NODE_MODULES);
    if (existsSync(targetModules)) {
      return { ok: true, npmrcCreated, seeded: false, reason: "already-seeded" };
    }
    if (!resolvedSeed) {
      return { ok: true, npmrcCreated, seeded: false, reason: "no-seed-dir" };
    }
    const seedModules = path.join(resolvedSeed, NODE_MODULES);
    const seedPkg = path.join(resolvedSeed, "package.json");
    if (!existsSync(seedModules) || !existsSync(seedPkg)) {
      return { ok: true, npmrcCreated, seeded: false, reason: "incomplete-seed" };
    }

    await sweepStaleTmpDirs(target);
    const tmpModules = path.join(target, `${TMP_PREFIX}${process.pid}.${randomUUID()}${TMP_SUFFIX}`);
    try {
      // dereference: 见文件头注释 1 —— 不留符号链接，FAT32/exFAT 也能拷。
      await cp(seedModules, tmpModules, { recursive: true, dereference: true });
      await rename(tmpModules, targetModules);
    } catch (error) {
      await rm(tmpModules, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    // 先完成依赖复制，再发布与其对应的清单。
    await cp(seedPkg, path.join(target, "package.json"));
    return { ok: true, npmrcCreated, seeded: true };
  } catch (error) {
    return {
      ok: false,
      npmrcCreated: false,
      seeded: false,
      diagnostic: `opencode plugin seed failed for ${target}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
