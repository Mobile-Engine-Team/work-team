// OTEL 遥测日志桥 —— 把引擎侧的遥测上报状态搬进「设置 → 软件配置 → 调试日志」。
//
// 数据源链路：
//   mobilework-otel wrapper / 上游插件（引擎进程内）
//     → client.app.log 写引擎日志文件（service=openwork-otel / opencode-plugin-otel）
//     → 主进程 engineOtelLog IPC 读取最新日志文件并解析（electron/mobilework/engine-otel-log.mjs）
//     → 本模块在调试日志弹窗打开期间轮询、去重后以 "otel" 分类汇入环形缓冲。
//
// 可看到的条目（判断「是否上报成功」的依据）：
//   - wrapper：未启用提示 / 初始化成功（endpoint、serviceVersion、userName）/ 初始化失败
//   - 上游：starting up、OTLP endpoint reachable/unreachable（TCP 探测）、
//     OTel SDK initialized、导出过程中的 error
//
// 与 MAF 采集同口径：未启用调试日志（VITE_MW_DEBUG_LOG）时整体 no-op；
// 轮询 / 解析 / IPC 任何失败都静默吞掉，绝不能影响弹窗与应用。

import { isElectronRuntime } from "@/app/utils";
import { engineOtelLog } from "@/app/lib/desktop";
import { logDebug, debugLogEnabled, type DebugLogLevel } from "./debug-log-store";

const POLL_INTERVAL_MS = 5000;
// 去重集合上限：长期打开始终不清会无限增长；超限即清空重来（代价是旧条目可能
// 重复出现一次，可接受——环形缓冲本身也只留最近 500 条）。
const MAX_SEEN_KEYS = 5000;

interface EngineOtelLogEntry {
  ts: number;
  level: string;
  service: string;
  message: string;
  detail?: string;
}

interface EngineOtelLogResult {
  entries?: EngineOtelLogEntry[];
  logFile?: string | null;
}

let timer: ReturnType<typeof setInterval> | null = null;
const seenKeys = new Set<string>();

function normalizeLevel(level: string): DebugLogLevel {
  return level === "debug" || level === "info" || level === "warn" || level === "error"
    ? level
    : "info";
}

async function pollOnce(): Promise<void> {
  try {
    const result = (await engineOtelLog()) as EngineOtelLogResult | null;
    const entries = Array.isArray(result?.entries) ? result.entries : [];
    for (const entry of entries) {
      const key = `${entry.ts}|${entry.level}|${entry.service}|${entry.message}|${entry.detail ?? ""}`;
      if (seenKeys.has(key)) continue;
      if (seenKeys.size >= MAX_SEEN_KEYS) seenKeys.clear();
      seenKeys.add(key);
      logDebug("otel", normalizeLevel(entry.level), entry.message, entry.detail);
    }
  } catch {
    /* IPC / 解析失败：下一轮再说 */
  }
}

/** 弹窗打开期间启动轮询（幂等）。 */
export function startOtelEngineLogTap(): void {
  if (timer !== null) return;
  if (!debugLogEnabled() || !isElectronRuntime()) return;
  void pollOnce();
  timer = setInterval(() => void pollOnce(), POLL_INTERVAL_MS);
}

/** 弹窗关闭即停止（引擎日志在盘上，重开时按去重键增量补齐，不丢条目）。 */
export function stopOtelEngineLogTap(): void {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}
