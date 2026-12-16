// 「关闭校验」会话的跨进程事实源（桌面主进程侧）。
//
// 与 packages/maf-shield/src/session-degrade-journal.ts（引擎插件侧）读写**同一份**
// NDJSON（<日志目录>/maf-session-degrade.ndjson，条目 `{"s":"ses_…","at":…}`）：
//   - 本模块写：用户在「MAF 不可用」连接暂停流程里点「关闭校验」（确认担责），
//     渲染层经 IPC（maf:degrade-session）上报；这是唯一的写入来源——MAF 重试耗尽
//     后两个送检点都维持 fail-close，不因故障自动降级会话；
//   - 本模块读：轮询到变化就把当前「关闭校验」会话集合推给渲染层（onSessions），
//     让渲染层输出门控与引擎插件在**下一次送检之前**就跳过。
//
// 生命周期语义（这是本模块与插件侧分工的关键）：
//   - **本模块在应用启动时清空共享文件**，并由 runtime.mjs 把绝对路径经
//     `MAF_DEGRADE_JOURNAL` 注入引擎。于是插件读到的永远只可能是「本轮运行」写入的
//     条目——重启即该会话恢复校验是**结构性保证**，不比较时钟、不看进程启动时间。
//   - 运行期内条目一直有效（不自动恢复校验）：是否重新校验由用户重开应用决定，这是
//     产品口径；引擎单独 reload 也不会丢状态（文件不属于引擎进程）。
//   - 独立 server 场景没有桌面主进程，插件自己解析路径并在创建时清空；两侧都不会
//     去清对方持有的文件（本模块只在 init 时清一次，插件侧看到 MAF_DEGRADE_JOURNAL
//     就不再清）。
//
// 其它取舍：
//   - 追加写并发安全（单条目 < PIPE_BUF）；轮询而非 fs.watch：这里只需秒级可见性，
//     watch 在各平台/网络盘上的漏报与重建代价更高（定时器 unref，不挡退出）。
//   - 全路径 fail-silent：文件缺失/损坏/被 janitor 清理都只是「状态回到未关闭校验」，
//     该会话恢复送检。

import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/** 与插件侧 session-degrade-journal.ts 约定的文件名，两边必须一致。 */
export const MAF_SESSION_DEGRADE_FILE = "maf-session-degrade.ndjson";

let state = null;

/**
 * 启用跨进程降级共享（应用启动时调用一次）。`dir` 为空（无日志目录）时返回 null，
 * 渲染层退回各自判定。`onSessions` 在降级集合**增长**时被调用一次，入参是全量数组。
 *
 * @param {object} [options]
 * @param {string} [options.dir]
 * @param {(sessions: string[]) => void} [options.onSessions]
 * @param {number} [options.intervalMs]
 */
export function initMafSessionDegrade({ dir, onSessions, intervalMs = 1_000 } = {}) {
  stopMafSessionDegrade();
  const root = String(dir ?? "").trim();
  if (root.length === 0) return null;

  const filePath = path.join(root, MAF_SESSION_DEGRADE_FILE);
  // 本轮运行从零开始：清掉上一次运行留下的降级条目（重开应用 = 该会话恢复校验）。
  // 此刻引擎还没 spawn（main.mjs 在 runtimeBootstrap 之前初始化），不存在并发写。
  try {
    mkdirSync(root, { recursive: true });
    writeFileSync(filePath, "", "utf8");
  } catch {
    // 落盘失败：本轮只是拿不到跨进程共享，各自判定照常工作。
  }

  const sessions = new Set();
  let lastSize = -1;

  const sync = () => {
    let size;
    try {
      size = statSync(filePath).size;
    } catch {
      // 尚未产生降级 / 文件被清理：等它出现或重建。
      lastSize = -1;
      return;
    }
    if (size === lastSize) return;
    lastSize = size;
    let raw;
    try {
      raw = readFileSync(filePath, "utf8");
    } catch {
      return;
    }
    let grew = false;
    for (const line of raw.split("\n")) {
      if (line.length === 0) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue; // 半行/损坏行：忽略，下一次 size 变化会整读重来。
      }
      if (typeof entry?.s !== "string" || entry.s.length === 0) continue;
      if (sessions.has(entry.s)) continue;
      sessions.add(entry.s);
      grew = true;
    }
    if (grew && typeof onSessions === "function") {
      try {
        onSessions([...sessions]);
      } catch {
        // 推送失败不影响已记下的状态。
      }
    }
  };

  const timer = setInterval(sync, Math.max(50, intervalMs));
  timer.unref?.();
  state = {
    filePath,
    sessions,
    sync,
    stop() {
      clearInterval(timer);
    },
  };
  sync();
  return state;
}

/** 共享文件的绝对路径（runtime.mjs 经 MAF_DEGRADE_JOURNAL 注入引擎，两侧必须同一份）。 */
export function getMafSessionDegradeFilePath() {
  return state?.filePath ?? null;
}

/** 记下某会话降级（渲染层上报的入口），并追加到共享日志。返回是否新记下。 */
export function markMafSessionDegraded(sessionId) {
  const id = String(sessionId ?? "").trim();
  if (id.length === 0 || !state || state.sessions.has(id)) return false;
  state.sessions.add(id);
  try {
    mkdirSync(path.dirname(state.filePath), { recursive: true });
    appendFileSync(state.filePath, `${JSON.stringify({ s: id, at: Date.now() })}\n`, "utf8");
  } catch {
    // 落盘失败：主进程内仍视为已降级。
  }
  return true;
}

/** 当前已降级的会话（渲染层订阅时的一次性对齐用）。 */
export function listMafSessionDegradedSessions() {
  return state ? [...state.sessions] : [];
}

export function stopMafSessionDegrade() {
  state?.stop();
  state = null;
}
