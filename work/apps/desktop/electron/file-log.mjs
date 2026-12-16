import fs from "node:fs";
import path from "node:path";

// File-backed logging for the Electron main process and everything it can
// observe (renderer console, managed child stdout/stderr, auto-updater).
//
// Packaged builds have no other on-disk diagnostics: main-process console
// output is invisible on Windows and only reachable via Console.app on macOS.
// Every writer funnels into `app.getPath("userData")/logs` and a janitor keeps
// the total footprint (logs dir + Crashpad dumps) under a fixed budget.
//
// Writes are synchronous appendFileSync on purpose: logging must never lose
// ordering, must survive a process that exits right after the call, and must
// never throw into the code path it is observing.

export const DEFAULT_LOG_BUDGET_BYTES = 30 * 1024 * 1024;
export const DEFAULT_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const JANITOR_INTERVAL_MS = 15 * 60 * 1000;

const SCOPE_FILES = Object.freeze({
  main: "main.log",
  renderer: "renderer.log",
  services: "services.log",
  updater: "updater.log",
});

function serializeArg(arg, seen) {
  if (arg instanceof Error) return arg.stack || `${arg.name}: ${arg.message}`;
  if (typeof arg === "string") return arg;
  if (typeof arg === "object" && arg !== null) {
    if (seen.has(arg)) return "[Circular]";
    seen.add(arg);
    try {
      return JSON.stringify(arg);
    } catch {
      return String(arg);
    } finally {
      seen.delete(arg);
    }
  }
  return String(arg);
}

// 本地时区时间戳（YYYY-MM-DD HH:mm:ss），便于直接阅读，不再需要从 UTC 换算。
function formatLocalTimestamp(date) {
  const pad = (n) => String(n).padStart(2, "0");
  const y = date.getFullYear();
  const mo = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const h = pad(date.getHours());
  const mi = pad(date.getMinutes());
  const s = pad(date.getSeconds());
  return `${y}-${mo}-${d} ${h}:${mi}:${s}`;
}

function formatLine(now, level, scope, args) {
  const seen = new Set();
  const message = args.map((arg) => serializeArg(arg, seen)).join(" ");
  return `${formatLocalTimestamp(now())} [${level}] [${scope}] ${message}\n`;
}

export function createFileLog({
  logDir,
  budgetBytes = DEFAULT_LOG_BUDGET_BYTES,
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
  // Extra directories counted against the budget (e.g. userData/Crashpad).
  extraDirs = [],
  // 0 disables the periodic janitor (tests drive enforceBudget() manually).
  janitorIntervalMs = JANITOR_INTERVAL_MS,
  now = () => new Date(),
}) {
  const bytesByFile = new Map();
  // Canonical scope logs remain the active targets across app restarts. Mark
  // them before the startup janitor runs so crash dumps and other auxiliary
  // files are reclaimed first even when filesystem mtimes tie.
  const activeFiles = new Set(
    Object.values(SCOPE_FILES).map((fileName) => path.join(logDir, fileName)),
  );
  let janitorTimer = null;
  let consoleRestore = null;

  function ensureDir(dir) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      // A log directory that cannot be created disables file logging; the
      // console keeps working, so stay silent and move on.
    }
  }

  function currentBytes(filePath) {
    if (bytesByFile.has(filePath)) return bytesByFile.get(filePath);
    try {
      const size = fs.statSync(filePath).size;
      bytesByFile.set(filePath, size);
      return size;
    } catch {
      bytesByFile.set(filePath, 0);
      return 0;
    }
  }

  function rotateIfNeeded(filePath, incomingBytes) {
    if (currentBytes(filePath) + incomingBytes <= maxFileBytes) return;
    const archivePath = filePath.replace(/\.log$/, ".old.log");
    try {
      fs.renameSync(filePath, archivePath);
    } catch {
      // Missing or locked file: fall through and keep appending.
      return;
    }
    bytesByFile.set(filePath, 0);
    bytesByFile.delete(archivePath);
    enforceBudget();
  }

  function writeToFile(fileName, line) {
    const filePath = path.join(logDir, fileName);
    activeFiles.add(filePath);
    try {
      rotateIfNeeded(filePath, Buffer.byteLength(line));
      fs.appendFileSync(filePath, line);
      bytesByFile.set(filePath, currentBytes(filePath) + Buffer.byteLength(line));
    } catch {
      // Logging must never break the observed code path.
    }
  }

  // 引擎审计历史（<日志目录>/engine/<环境>/<组件>/sdk/audit）是设置页要展示的业务数据，
  // 引擎自己按 30 天保留，不属于诊断日志的回收范围。只写不改的记录时间戳最旧，预算一超就会
  // 被当成过期文件先删掉——2026-10-21 实测：本机日志总量顶到预算后审批记录被清空，
  // 审计页读到的就是空列表。
  function isEngineAuditDirectory(dir) {
    return path.basename(dir) === "audit" && path.basename(path.dirname(dir)) === "sdk";
  }

  function collectFiles(dir, acc) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return acc;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (isEngineAuditDirectory(fullPath)) continue;
        collectFiles(fullPath, acc);
      } else if (entry.isFile()) {
        try {
          const stats = fs.statSync(fullPath);
          acc.push({ path: fullPath, size: stats.size, mtimeMs: stats.mtimeMs });
        } catch {
          // File vanished between readdir and stat.
        }
      }
    }
    return acc;
  }

  function enforceBudget() {
    const files = [];
    collectFiles(logDir, files);
    for (const dir of extraDirs) collectFiles(dir, files);
    let total = files.reduce((sum, file) => sum + file.size, 0);
    if (total <= budgetBytes) return;
    // Rotated archives first, then oldest by mtime. Active log files are the
    // last resort; deleting one resets its byte counter so the next write
    // starts a fresh file.
    const archives = files.filter((file) => file.path.endsWith(".old.log") && !activeFiles.has(file.path));
    const inactive = files.filter(
      (file) => !archives.includes(file) && !activeFiles.has(file.path),
    );
    const active = files.filter((file) => activeFiles.has(file.path));
    inactive.sort((a, b) => a.mtimeMs - b.mtimeMs);
    active.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const deletionOrder = [...archives, ...inactive, ...active];
    for (const file of deletionOrder) {
      if (total <= budgetBytes) break;
      try {
        fs.rmSync(file.path, { force: true });
        total -= file.size;
        if (activeFiles.has(file.path)) bytesByFile.set(file.path, 0);
      } catch {
        // Locked or already gone: keep the accounting conservative.
      }
    }
  }

  function scopeFileName(scope) {
    return SCOPE_FILES[scope] ?? SCOPE_FILES.main;
  }

  function log(scope, level, args) {
    writeToFile(scopeFileName(scope), formatLine(now, level.toUpperCase(), scope, args));
  }

  function hookConsole() {
    if (consoleRestore) return consoleRestore;
    const levels = ["log", "info", "warn", "error", "debug"];
    const originals = new Map();
    for (const level of levels) {
      const original = console[level].bind(console);
      originals.set(level, original);
      console[level] = (...args) => {
        log("main", level === "log" ? "info" : level, args);
        original(...args);
      };
    }
    consoleRestore = () => {
      for (const [level, original] of originals) console[level] = original;
      consoleRestore = null;
    };
    return consoleRestore;
  }

  function writerFor(scope, prefix = "") {
    const tag = prefix ? `${scope}:${prefix}` : scope;
    return {
      write(chunk) {
        const text = String(chunk ?? "");
        if (!text) return;
        const line = text.endsWith("\n") ? text : `${text}\n`;
        writeToFile(scopeFileName(scope), `${formatLocalTimestamp(now())} [${tag}] ${line}`);
      },
    };
  }

  ensureDir(logDir);
  enforceBudget();
  if (janitorIntervalMs > 0) {
    // Blink throws on bare-referenced platform timers, and an interval that
    // keeps the event loop alive would block a clean quit.
    janitorTimer = setInterval(() => enforceBudget(), janitorIntervalMs);
    janitorTimer.unref?.();
  }

  return {
    logDir,
    log,
    hookConsole,
    writerFor,
    enforceBudget,
    dispose() {
      if (janitorTimer) clearInterval(janitorTimer);
      janitorTimer = null;
      consoleRestore?.();
    },
  };
}

// Shared instance for modules (runtime.mjs, updater.mjs) that are imported by
// main.mjs but do not own the logger lifecycle.
let sharedFileLog = null;

export function initSharedFileLog(options) {
  if (!sharedFileLog) sharedFileLog = createFileLog(options);
  return sharedFileLog;
}

export function getSharedFileLog() {
  return sharedFileLog;
}
