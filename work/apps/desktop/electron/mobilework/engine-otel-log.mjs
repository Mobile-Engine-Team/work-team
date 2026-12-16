/** 当前 MobileCoder 结构化日志中的遥测记录，供设置页展示上报状态。 */
import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";

const OTEL_SERVICES = new Set(["openwork-otel", "opencode-plugin-otel"]);
const LEVELS = new Set(["DEBUG", "INFO", "WARN", "ERROR"]);
const TAIL_BYTES = 512 * 1024;
const MAX_ENTRIES = 100;
const MAX_FILES = 16;

/** 按供方 mobile-coder.log.v1 契约读取；截断行与非遥测记录不参与展示。 */
export function parseOtelLogText(text, maxEntries = MAX_ENTRIES) {
  const entries = [];
  for (const line of text.split("\n")) {
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (!record || record.schema !== "mobile-coder.log.v1" || !OTEL_SERVICES.has(record.service)
      || !LEVELS.has(record.level) || typeof record.message !== "string") continue;
    const ts = Date.parse(record.timestamp);
    if (!Number.isFinite(ts)) continue;
    entries.push({
      ts,
      level: record.level.toLowerCase(),
      service: record.service,
      message: record.message,
      detail: record.attributes ? JSON.stringify(record.attributes, null, 2) : undefined,
    });
  }
  return entries.slice(-maxEntries);
}

/** 共享插件日志根；已登录引擎使用账号作用域 MOBILE_CODER_LOG_ROOT。 */
export function managedEngineLogDir(logDir) {
  return path.join(logDir, "engine");
}

async function recentLogFiles(logRoot) {
  const files = [];
  const directories = [logRoot];
  while (directories.length) {
    const directory = directories.pop();
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const file = path.join(directory, entry.name);
      // 不跟随链接、不读取业务审计/崩溃快照，也不进入另一个账号的根。
      if (entry.isDirectory() && !["audit", "diagnostics", "runs"].includes(entry.name)) directories.push(file);
      if (!entry.isFile() || !entry.name.endsWith(".ndjson")) continue;
      const info = await stat(file).catch(() => null);
      if (info) files.push({ path: file, mtimeMs: info.mtimeMs });
    }
  }
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs || b.path.localeCompare(a.path)).slice(0, MAX_FILES);
}

async function tail(file) {
  const handle = await open(file, "r");
  try {
    const info = await handle.stat();
    const start = Math.max(0, info.size - TAIL_BYTES);
    const buffer = Buffer.alloc(info.size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    if (start === 0) return text;
    const newline = text.indexOf("\n");
    return newline < 0 ? "" : text.slice(newline + 1);
  } finally { await handle.close(); }
}

/** 缺失或暂不可读按暂无日志处理；只接受当前账号注入的日志根，不回读旧引擎目录。 */
export async function readEngineOtelLog({ logRoot }) {
  if (!logRoot) return { entries: [], logFile: null };
  const files = await recentLogFiles(logRoot);
  const entries = (await Promise.all(files.map(async file =>
    parseOtelLogText(await tail(file.path).catch(() => "")),
  ))).flat().sort((a, b) => a.ts - b.ts).slice(-MAX_ENTRIES);
  return { entries, logFile: files[0]?.path ?? null };
}
