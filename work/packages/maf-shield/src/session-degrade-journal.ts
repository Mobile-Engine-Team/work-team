// 会话级「不再送检」（用户在「MAF 不可用」暂停流程里点了「关闭校验」）的
// **跨进程事实源**（NDJSON 追加日志）。
//
// 为什么需要它：MAF 送检有两个执行点，分属两个进程——引擎进程里的 maf-shield 插件
// （输入 / 工具入参 / 工具结果 / 输出兜底）与桌面主进程桥（渲染层输出门控的流式送检，
// 见 apps/desktop/electron/mobilework/maf-session-degrade.mjs）。「关闭校验」发生在
// 渲染层，而重发的输入会在插件侧再次过审——二者不共享内存，于是把这个事实落成一份
// 两边都能追加、都能读的小日志：
//
//   {"s":"ses_…","at":1699999999999}
//
// 写入方只有渲染层（经桌面桥 maf:degrade-session）；插件自身不因故障降级——重试
// 预算耗尽的传输失败维持 fail-close，由渲染层弹出连接暂停流程把处置权交给用户。
//
// 生命周期语义（谁清、什么时候清）：
//   - 桌面运行时：主进程持有该文件，**在应用启动时清空**，并把绝对路径经
//     `MAF_DEGRADE_JOURNAL` 注入本进程 → 这里只读写、**不清**。于是本进程读到的条目
//     只可能来自「本轮运行」（引擎在主进程之后 spawn），「客户端重启即该会话恢复校验」
//     是结构性保证，不比较时钟。
//   - 独立 server（未注入 MAF_DEGRADE_JOURNAL）：创建时清空，等价于「本进程重启即
//     恢复校验」。
//   - 运行期内条目一直有效（不自动恢复）：这是产品口径——「关闭校验」是否继续有效
//     由用户重开应用决定。引擎单独 reload 不会丢状态（文件不属于引擎进程）。
//
// 其它取舍：
//   - 追加写（O_APPEND）两进程并发安全：单条目测 < 200 字节，远小于 PIPE_BUF，不会交错。
//   - 读盘按需 + 节流（默认 1s）：`degraded()` 是送检热路径上的同步判定，靠 size 变化
//     短路；文件只随「关闭校验的会话数」增长，一轮运行内是几十行量级。
//   - 全路径 fail-silent：落盘/读盘失败只影响跨进程可见性，不影响本进程内的判定。
//
// 本模块用 node:fs，**不从 index.ts 导出**——渲染层也 import 本包，导出会把 node:fs
// 拖进浏览器 bundle。插件按相对路径直接 import（同 file-log / identity-fs）。

import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/** 与桌面主进程 maf-session-degrade.mjs 约定的文件名，两边必须一致。 */
export const MAF_SESSION_DEGRADE_FILE = "maf-session-degrade.ndjson";

export interface MafSessionDegradeJournal {
  readonly filePath: string;
  /** 记下本会话降级（幂等）。 */
  mark(sessionID: string): void;
  /** 本会话是否已被降级（含另一进程写下的条目）。 */
  degraded(sessionID: string): boolean;
  /** 立即读一次盘（测试与诊断用）。 */
  refresh(): void;
  /** 当前已知的降级会话。 */
  sessions(): string[];
}

export interface MafSessionDegradeJournalOptions {
  /** 共享文件绝对路径；空串 = 不启用跨进程同步（返回 null，调用方退回进程内集合）。 */
  filePath: string;
  /** 本进程是这份文件的唯一写者时置 true：创建时清空，等价于「本进程重启即恢复」。 */
  truncateOnCreate?: boolean;
  /** 读盘节流间隔（毫秒），默认 1000。 */
  refreshIntervalMs?: number;
  now?: () => number;
}

export function createMafSessionDegradeJournal(
  options: MafSessionDegradeJournalOptions,
): MafSessionDegradeJournal | null {
  const filePath = String(options.filePath ?? "").trim();
  if (filePath.length === 0) return null;
  const dir = path.dirname(filePath);
  const now = options.now ?? (() => Date.now());
  const refreshIntervalMs = Math.max(0, options.refreshIntervalMs ?? 1_000);
  const known = new Set<string>();
  let lastRefreshAt = 0;
  let lastSize = -1;

  if (options.truncateOnCreate === true) {
    // 唯一写者场景（独立 server）：清掉上一次进程运行留下的条目。
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(filePath, "", "utf8");
      lastSize = 0;
    } catch {
      // 清不掉就照常读；最坏情况是沿用上一次运行的降级状态。
    }
  }

  const refresh = (): void => {
    lastRefreshAt = now();
    let size: number;
    try {
      size = statSync(filePath).size;
    } catch {
      // 文件不存在（尚无降级）/已被清理：等它出现或重建时再读。
      lastSize = -1;
      return;
    }
    if (size === lastSize) return;
    lastSize = size;
    let raw: string;
    try {
      raw = readFileSync(filePath, "utf8");
    } catch {
      return;
    }
    for (const line of raw.split("\n")) {
      if (line.length === 0) continue;
      let entry: { s?: unknown };
      try {
        entry = JSON.parse(line) as { s?: unknown };
      } catch {
        // 半行/损坏行：忽略；下一次 size 变化会整读重来。
        continue;
      }
      if (typeof entry.s !== "string" || entry.s.length === 0) continue;
      known.add(entry.s);
    }
  };

  return {
    filePath,
    mark(sessionID: string): void {
      if (sessionID.length === 0 || known.has(sessionID)) return;
      known.add(sessionID);
      try {
        mkdirSync(dir, { recursive: true });
        appendFileSync(filePath, `${JSON.stringify({ s: sessionID, at: now() })}\n`, "utf8");
      } catch {
        // 落盘失败：本进程内仍然降级，只是另一进程看不到。
      }
    },
    degraded(sessionID: string): boolean {
      if (known.has(sessionID)) return true;
      if (now() - lastRefreshAt < refreshIntervalMs) return false;
      refresh();
      return known.has(sessionID);
    },
    refresh,
    sessions(): string[] {
      refresh();
      return [...known];
    },
  };
}
