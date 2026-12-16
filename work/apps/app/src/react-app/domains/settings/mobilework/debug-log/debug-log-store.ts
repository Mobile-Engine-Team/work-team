// 调试日志中心 —— 渲染层进程内的分类日志环形缓冲，供「设置 → 系统设置 → 调试日志」查看。
//
// 设计取舍:
//   - 是否启用完全由**环境变量**决定(VITE_MW_DEBUG_LOG=1)。未启用时 logDebug 直接 no-op,
//     采集端(MAF/console/桥)也全部短路,零开销、也不在设置里露出入口。
//   - 只在内存里保留最近 MAX 条,超出即丢最旧的,避免长时间运行内存膨胀。
//   - 通过 useSyncExternalStore 消费:getSnapshot 每次变更返回新数组引用,未变更返回同一引用。
//   - category 是自由字符串,UI 依据「实际出现过的分类」动态生成筛选标签;已知分类给出友好名。
//
// 采集来源(均为真实调用,非 mock):
//   - "maf"    —— 内容合规(MAF)每次 moderate 请求 / 结果 / 异常(见 maf-runtime.ts)
//   - "console"—— 运行时 console.warn / console.error
//   - 其它     —— 任意模块可调用 logDebug(category, ...) 自行接入
//
// 注意:桌面 IPC 桥(window.__MOBILEWORK__)是 Electron contextBridge 暴露的**冻结只读**对象,
// 不能就地包裹它的方法(会抛 TypeError 并在模块加载期使整个应用白屏)。因此不做通用「桥」采集;
// 走桥的 MAF 调用已在 maf-runtime.ts 里以 "maf" 分类记录。

export type DebugLogLevel = "debug" | "info" | "warn" | "error";

export interface DebugLogEntry {
  /** 单调自增序号,兼作 React key。 */
  id: number;
  /** 采集时刻(epoch ms)。 */
  ts: number;
  /** 分类标识(自由字符串);已知分类见 KNOWN_CATEGORY_LABEL_KEYS。 */
  category: string;
  level: DebugLogLevel;
  /** 单行摘要。 */
  message: string;
  /** 可选详情(请求/响应体、堆栈等),UI 里可展开。 */
  detail?: string;
}

/** 已知分类 → i18n 文案键;未列出的分类在 UI 里直接显示原始字符串。 */
export const KNOWN_CATEGORY_LABEL_KEYS: Record<string, string> = {
  maf: "mw_settings.debug_log.category_maf",
  console: "mw_settings.debug_log.category_console",
  otel: "mw_settings.debug_log.category_otel",
};

const MAX_ENTRIES = 500;

/**
 * 是否启用调试日志。以构建期环境变量为准(与 VITE_MOBILEWORK_BILLING_ENABLED 等同款约定):
 * VITE_MW_DEBUG_LOG=1 时开启。只读一次并缓存,后续调用零成本。
 */
let enabledCache: boolean | null = null;
export function debugLogEnabled(): boolean {
  if (enabledCache !== null) return enabledCache;
  // 与 VITE_MOBILEWORK_MOCK_ENABLED / isMockUiEnabled 同款惯用法(见 kernel/mock-flags.ts)。
  enabledCache = String(import.meta.env.VITE_MW_DEBUG_LOG ?? "0").trim() === "1";
  return enabledCache;
}

let seq = 0;
let entries: DebugLogEntry[] = [];
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** 记录一条调试日志。未启用时直接返回(采集端因此可无脑调用)。 */
export function logDebug(
  category: string,
  level: DebugLogLevel,
  message: string,
  detail?: string,
): void {
  if (!debugLogEnabled()) return;
  const entry: DebugLogEntry = { id: ++seq, ts: Date.now(), category, level, message, detail };
  // 只保留最近 MAX_ENTRIES 条;每次都换新数组引用,让 useSyncExternalStore 感知变更。
  entries =
    entries.length >= MAX_ENTRIES
      ? [...entries.slice(entries.length - MAX_ENTRIES + 1), entry]
      : [...entries, entry];
  emit();
}

export function clearDebugLog(): void {
  entries = [];
  emit();
}

export function subscribeDebugLog(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** useSyncExternalStore 用:仅在有变更时返回新引用。 */
export function getDebugLogSnapshot(): DebugLogEntry[] {
  return entries;
}

// ————————————————————————————————————————————————————————————————
// 采集器:console 与桥接。二者都是幂等安装,且只在启用时安装。
// ————————————————————————————————————————————————————————————————

/** 安全地把任意值压成一行详情文本(截断,避免超大对象刷屏 / 卡 UI)。 */
export function stringifyDetail(value: unknown, maxLen = 2000): string | undefined {
  if (value === undefined) return undefined;
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  } catch {
    text = String(value);
  }
  if (text === undefined) return undefined;
  return text.length > maxLen ? `${text.slice(0, maxLen)}…(已截断)` : text;
}

function argsToMessage(args: unknown[]): { message: string; detail?: string } {
  const parts = args.map((a) => (typeof a === "string" ? a : stringifyDetail(a, 200) ?? String(a)));
  const message = parts.join(" ");
  return { message: message.length > 300 ? `${message.slice(0, 300)}…` : message };
}

let consoleTapInstalled = false;
/** 把 console.warn / console.error 分流到 "console" 分类(保留原始输出)。 */
function installConsoleTap(): void {
  if (consoleTapInstalled) return;
  if (typeof console === "undefined") return;
  consoleTapInstalled = true;

  const wrap = (level: Extract<DebugLogLevel, "warn" | "error">, original: (...a: unknown[]) => void) => {
    return (...args: unknown[]) => {
      try {
        const { message } = argsToMessage(args);
        logDebug("console", level, message);
      } catch {
        /* 采集失败绝不能影响正常 console 行为 */
      }
      original.apply(console, args);
    };
  };

  const origWarn = console.warn.bind(console);
  const origError = console.error.bind(console);
  console.warn = wrap("warn", origWarn);
  console.error = wrap("error", origError);
}

/**
 * 安装所有采集器。幂等,可多处调用(store 首次被 import 时自动跑一次)。未启用时整体 no-op。
 * 全程吞异常:采集器无论如何都不能让「模块加载 / 打开弹窗」抛错(否则会白屏)。
 */
export function ensureDebugLogTaps(): void {
  if (!debugLogEnabled()) return;
  try {
    installConsoleTap();
  } catch {
    /* 采集器安装失败绝不能影响应用启动 */
  }
}

ensureDebugLogTaps();
