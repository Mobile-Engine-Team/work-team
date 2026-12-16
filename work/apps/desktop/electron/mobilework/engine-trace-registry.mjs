/**
 * 引擎 run trace 上下文 registry（桌面主进程持有文件生命周期，引擎侧写入）。
 *
 * 背景：引擎进程内的 MAF 送检（输入面）已由 maf-shield 插件按 Extensions
 * session_id / run_id 读出 traceparent，注入宿主桥请求，主进程据此把 MAF span 挂进
 * 引擎 session trace。但**渲染层经 IPC `maf:moderate` 的送检（输入/工具/终稿等）没有
 * trace 上下文**：请求 Extensions 里只有 session_id / run_id，主进程
 * 拿不到引擎当前 run 的 W3C 上下文，导致这些 MAF span 是独立 root trace，无法与
 * `mobile_work.session` / `mobile_work.llm` 串成一条（ops 要求并入会话 trace）。
 *
 * 机制（与 model-trace-registry.mjs 同构）：
 * - 二开 OTEL 插件（@devtheops/opencode-plugin-otel 的 pnpm patch）以「任务记录」为
 *   trace 归属的单一事实源（runID = 用户消息 id）：每个任务的首个 run 建 root span 后，
 *   把 `{s:sessionID,r:runID,tp:traceparent,at}` 追加到 env `MW_ENGINE_TRACE_REGISTRY`
 *   指向的 NDJSON；子会话不建 run span，另写一条 r 为空的别名指向父任务 traceparent；
 * - 同引擎进程的 maf-shield 插件（apps/server/src/mobilecoder-plugins/maf-shield.ts）
 *   按送检请求的 Extensions.session_id / run_id 读取，得到 W3C traceparent 注入
 *   宿主桥请求头；主进程 `/maf/moderate` 提取后作为 MAF span 的父级。
 * - **本模块在应用启动时清空共享文件**（initEngineTraceRegistry），并把绝对路径经
 *   runtime.mjs 注入引擎；渲染层经 IPC 送检时由 readEngineTraceparent 按同一规则
 *   读取，把 parentTraceparent 交给 maf.moderate —— 两个送检点续接同一条会话 trace。
 * - 路径未配置（standalone server 等）时插件与读方都 fail-open，行为与改造前一致。
 *
 * 读取侧取舍：
 * - 匹配/校验逻辑与引擎侧、测试共用 `@openwork/mobilework-paths/engine-trace-registry`
 *   （单一事实来源），本模块只负责「文件 -> 原文」的读取与缓存。
 * - 渲染层与引擎的送检都会按 Extensions 读本文件，每次全量读盘不划算：按文件
 *   mtime+size 缓存原文，stat 不变时直接复用；文件超过 ENGINE_TRACE_REGISTRY_MAX_BYTES 时只读
 *   尾部（最新 run 在文件末尾，匹配目标也是当前会话）。
 * - 任何异常（未 init / 文件不存在 / 读失败 / 坏行 / 坏 traceparent）一律 fail-open
 *   返回 null，调用方保持原行为（MAF span 退回独立 root trace）。
 */
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import {
  ENGINE_TRACE_REGISTRY_ENV,
  findRunTraceparent,
} from "@openwork/mobilework-paths/engine-trace-registry";

/** 与引擎侧（插件写、maf-shield 读）约定的 env 键名（共享模块是唯一事实来源）。 */
export { ENGINE_TRACE_REGISTRY_ENV };

/** 单次读取上限：正常情况下 registry 每 run 一行、远小于此；超过只读尾部。 */
export const ENGINE_TRACE_REGISTRY_MAX_BYTES = 2 * 1024 * 1024;

let registryFilePath = null;

/** @type {{ filePath: string, mtimeMs: number, size: number, raw: string } | null} */
let readCache = null;

/**
 * 启用 registry（应用启动时调用一次）：清空上一次运行留下的条目并锁定路径。
 * `filePath` 为空时返回 false（本轮不读 registry，调用方 fail-open）。
 *
 * @param {string} [filePath]
 */
export function initEngineTraceRegistry(filePath) {
  const target = String(filePath ?? "").trim();
  // 路径/文件内容变了，上一份缓存一律作废（重启即重置的语义也依赖这里）。
  readCache = null;
  if (!target) {
    registryFilePath = null;
    return false;
  }
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, "", "utf8");
  } catch {
    // 落盘失败：本轮只是拿不到跨进程 trace 关联，遥测其余部分照常。
  }
  registryFilePath = target;
  return true;
}

/** registry 绝对路径（runtime.mjs 经 MW_ENGINE_TRACE_REGISTRY 注入引擎）。 */
export function getEngineTraceRegistryPath() {
  return registryFilePath;
}

/**
 * 按送检请求的 Extensions 读取当前 run 的 W3C traceparent。
 *
 * 与引擎侧 maf-shield 同规则：优先 (session, run) 精确匹配，run_id 匹配不到
 * （tool 类送检的 run_id 可能是 callID）时退化为「同 session 最新一条」。
 * 未 init / 文件不存在 / 坏行 / 坏 traceparent / Extensions 形状不对一律返回 null。
 *
 * @param {unknown} extensions 送检请求的 Extensions（形状校验在本函数内 fail-open）
 * @returns {string | null}
 */
export function readEngineTraceparent(extensions) {
  const filePath = registryFilePath;
  if (!filePath) return null;
  try {
    return findRunTraceparent(readRegistryRaw(filePath), normalizeExtensions(extensions));
  } catch {
    // fail-open：读盘/解析失败只是本轮 MAF span 拿不到父级（退回独立 root trace）。
    return null;
  }
}

/**
 * 请求 Extensions 形状校验：只挑 session_id / run_id，非对象/数组视为无上下文。
 * 字段类型校验由共享 findRunTraceparent 负责（只认非空字符串）。
 *
 * @param {unknown} value
 * @returns {{ session_id?: unknown, run_id?: unknown }}
 */
function normalizeExtensions(value) {
  /** @type {{ session_id?: unknown, run_id?: unknown }} */
  const extensions = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return extensions;
  extensions.session_id = Reflect.get(value, "session_id");
  extensions.run_id = Reflect.get(value, "run_id");
  return extensions;
}

/**
 * 读 registry 原文：按 mtime+size 缓存，避免高频送检每次全量读盘。
 *
 * @param {string} filePath
 * @returns {string}
 */
function readRegistryRaw(filePath) {
  const stats = statSync(filePath);
  const cached = readCache;
  if (cached && cached.filePath === filePath
    && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    return cached.raw;
  }
  const raw = readRegistryTail(filePath, stats.size);
  readCache = { filePath, mtimeMs: stats.mtimeMs, size: stats.size, raw };
  return raw;
}

/**
 * 读文件原文；超过上限时只读尾部（最新 run 在末尾）。
 *
 * @param {string} filePath
 * @param {number} size
 * @returns {string}
 */
function readRegistryTail(filePath, size) {
  if (size <= ENGINE_TRACE_REGISTRY_MAX_BYTES) return readFileSync(filePath, "utf8");
  const fd = openSync(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(ENGINE_TRACE_REGISTRY_MAX_BYTES);
    const start = size - ENGINE_TRACE_REGISTRY_MAX_BYTES;
    const bytesRead = readSync(fd, buffer, 0, ENGINE_TRACE_REGISTRY_MAX_BYTES, start);
    // 尾部起点可能落在半行上：共享解析器跳过无法 JSON.parse 的行，不影响后续条目。
    return buffer.toString("utf8", 0, bytesRead);
  } finally {
    closeSync(fd);
  }
}
