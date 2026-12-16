// 从磁盘读「当前登录用户名」(opencode 插件侧),用于 user_custom_info 的 Username。
//
// 为什么读文件而不是走 env:MAF 的硬网关 hook 跑在 opencode 进程里,而这个进程在 App
// 启动、用户登录**之前**就已经 spawn。username 若走 env,只在 spawn 那一刻快照一次——
// 彼时用户还没登录,current-account.json 尚不存在,快照就是空串;登录后 opencode 并不
// 重启,进程里的 MAF_USERNAME 便永远为空。于是 user_custom_info 只带得上 IP(IP 取自
// 网卡、与登录无关,启动时就有),独独缺 Username。改成每次审核时读盘,username 便能
// 随登录 / 切号 / 注销即时生效。参考同目录 model-policy-fs.ts 的相同取舍。
//
// 读的目录由主进程经 MAF_IDENTITY_DIR 注入**绝对路径**(真实 home 下的 ~/.mobilework):
// dev 模式下 opencode 子进程的 HOME 被重定向,直接 os.homedir() 会读到错的目录,故必须
// 由主进程按真实 home 解析后显式下发。
//
// 本模块用 node:fs,**不从 index.ts 导出**——渲染层也 import 本包,导出会把 node:fs
// 拖进浏览器 bundle。插件按相对路径直接 import。

import { readFileSync } from "node:fs";
import path from "node:path";

// 与 store.mjs 落点一致:current-account.json 是「当前正在使用的账号」快照(不依赖
// 记住我,登录 / 切号 / 注销时即时维护),优先;session.json 是记住我的持久快照兜底。
const IDENTITY_FILES = ["current-account.json", "session.json"] as const;

/** 从单个账号快照文件里取 account.username;文件缺失 / 损坏 / 无该字段一律返回空串。 */
function readUsername(file: string): string {
  try {
    const raw = readFileSync(file, "utf8");
    const username = (JSON.parse(raw) as { account?: { username?: unknown } })?.account?.username;
    return typeof username === "string" ? username.trim() : "";
  } catch {
    return "";
  }
}

/**
 * 返回一个「读当前登录用户名」的函数:每次调用按需读盘(current-account.json 优先,
 * session.json 兜底),取不到返回空串。`dir` 为空(未注入 MAF_IDENTITY_DIR)时恒返回
 * 空串。审核不是逐 token 的热路径(每条消息 / 每次工具 / 每段输出各一次),小文件按需
 * 读的开销可忽略,故不加缓存,换取「登录后立刻生效」的正确性。
 */
export function createMafUsernameReader(dir: string): () => string {
  const root = String(dir ?? "").trim();
  return () => {
    if (root.length === 0) return "";
    for (const name of IDENTITY_FILES) {
      const username = readUsername(path.join(root, name));
      if (username.length > 0) return username;
    }
    return "";
  };
}
