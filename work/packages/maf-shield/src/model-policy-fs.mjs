// 从磁盘读 models.json 得出 MAF 开关策略。
//
// 为什么读文件而不是走 env：MAF 的硬网关 hook 跑在 opencode 进程里、宿主闸门跑在
// Electron 主进程里，而开关由设置页随时改。env 只在进程启动时快照一次，用户关掉
// 开关后必须重启才生效——那等于开关是坏的。models.json 是本机文件、路径确定，按
// mtime 缓存后读它可以让开关即时生效，且无需把渲染层的状态往进程里塞。
//
// 实现刻意是原生 ESM：引擎插件（TS）与桌面主进程（Electron `.mjs`）都要用它。
// 本模块用 node:fs，**不从 index.ts 导出**——渲染层也 import 本包，导出会把 node:fs
// 拖进浏览器 bundle。类型声明见 model-policy-fs.d.mts。

import { readFileSync, statSync } from "node:fs";

import { defaultMafModelPolicy, parseMafModelPolicy } from "./model-policy.mjs";

/** 按 mtime+size 缓存的读取器：hook 是每轮对话的热路径，不能每次都读盘解析，
 *  但也必须在用户改开关后立刻看到新值。
 *  @param {string} file
 *  @returns {() => import("./model-policy.d.mts").MafModelPolicy} */
export function createMafPolicyReader(file) {
  /** @type {{ mtimeMs: number, size: number, policy: import("./model-policy.d.mts").MafModelPolicy } | null} */
  let cache = null;
  return () => {
    let stat;
    try {
      stat = statSync(file);
    } catch {
      // 文件不存在（全新安装，还没存过任何自定义模型）→ 默认关闭。
      cache = null;
      return defaultMafModelPolicy();
    }
    if (cache && cache.mtimeMs === stat.mtimeMs && cache.size === stat.size) return cache.policy;
    /** @type {import("./model-policy.d.mts").MafModelPolicy} */
    let policy;
    try {
      policy = parseMafModelPolicy(JSON.parse(readFileSync(file, "utf8")));
    } catch {
      // 文件损坏时与其它入口保持同一默认策略。
      policy = defaultMafModelPolicy();
    }
    cache = { mtimeMs: stat.mtimeMs, size: stat.size, policy };
    return policy;
  };
}
