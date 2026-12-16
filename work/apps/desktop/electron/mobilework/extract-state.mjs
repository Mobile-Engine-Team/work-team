/**
 * 解压状态：完成标记、失败标记、组件级锁与内容哈希。
 *
 * 依赖方向：只 import archive-format.mjs（叶子），不 import sidecar-archives.mjs，
 * 也不 import archive-7z.mjs —— 状态判定与具体归档格式/解压程序无关。
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import { ARCHIVE_FORMAT_7Z, resolveArchiveParams } from "./archive-format.mjs";

/**
 * 解压状态目录（`.extract-state/`）：不写进组件树，避免污染与误判。
 * 只比对归档内部的标记文件不够——标记通常排在归档前部，解压中途被打断
 * （进程被杀、关机、空间不足）时半成品里已有标记，会被误判成"已解好"而永不修复。
 *
 * 三个文件各管一件事：
 *   <组件>.lock    并发锁（pid + 时间戳），防两个实例同时解同一组件时互删目录；
 *   <组件>.done    完成标记，JSON 带归档校验信息（size/内容 sha256/format/params），复用判定靠它；
 *   <组件>.failed  最近一次失败（时间 + 错误前 500 字符），启动日志与排查用。
 */
export const EXTRACT_STATE_DIR = ".extract-state";

/** 锁的陈旧阈值：超过即视为上次进程异常退出留下的残锁（任务口径 20 分钟）。 */
export const EXTRACT_LOCK_STALE_MS = 20 * 60 * 1000;

/** 失败信息落盘上限（字符），避免一个巨型堆栈把状态文件撑爆。 */
const EXTRACT_FAILURE_MAX_CHARS = 500;

function extractStatePath(rootDir, name, extension) {
  return join(rootDir, EXTRACT_STATE_DIR, `${name}.${extension}`);
}

export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error ?? "unknown error");
}

/** 解压结果统一形状：新增的 locked/failed 让调用方与日志能区分"跳过"和"没解成"。 */
export function emptyExtractResult() {
  return { extracted: [], skipped: [], locked: [], failed: [] };
}

/**
 * 归档内容哈希（流式读，避免把上百 MB 的归档整个读进内存）。
 *
 * 归档身份必须用内容稳定的判据，不能用 mtime：同版本重装会刷新 mtime，内容没变也会被判成
 * 「换了包」。同包重装后若组件被全部重解，先比对 .done 里的 sha256/size 与包内归档实际值
 * 是否一致。
 */
export function sha256FileSync(path, { chunkSize = 4 * 1024 * 1024 } = {}) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(chunkSize);
  const fd = openSync(path, "r");
  try {
    for (;;) {
      const bytes = readSync(fd, buffer, 0, chunkSize, null);
      if (bytes <= 0) break;
      hash.update(buffer.subarray(0, bytes));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/**
 * 归档当前的身份信息（名字 + 字节数 + 内容 sha256）。mtime 只留作日志，不参与复用判定：
 * size 或内容哈希任一变化才算换了包。size 不符时调用方可以不做哈希直接判重解。
 */
export function readArchiveIdentity(archivePath) {
  try {
    const info = statSync(archivePath);
    return {
      name: basename(archivePath),
      size: info.size,
      sha256: sha256FileSync(archivePath),
      mtimeMs: Math.round(info.mtimeMs),
    };
  } catch {
    return null;
  }
}

/**
 * 该组件归档"应当"用的压缩参数（写进 .done 供复用时比对）。
 * tar.gz/xz 之外的非 7z 模式没有参数表，记空串。
 */
export function resolveExtractParams(name, { format = ARCHIVE_FORMAT_7Z, platform = process.platform, env = process.env } = {}) {
  if (format !== ARCHIVE_FORMAT_7Z) return "";
  return resolveArchiveParams(name, { platform, env }).join(" ");
}

/** 读完成标记；非 JSON（旧版空标记）或读不出来都返回 null。 */
export function readExtractCompleteMarker(rootDir, name) {
  try {
    const parsed = JSON.parse(readFileSync(extractStatePath(rootDir, name, "done"), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 复用判定：.done 是合法 JSON，归档 name/size/内容 sha256、format、params 与当前一致，
 * 且组件目录存在。任一条不成立就重解（旧版只记 mtime 的标记同样判 false，升级后首启重解一次，
 * 之后一律按内容哈希判定）。
 *
 * 先比 size 再算哈希：内容变了的归档绝大多数 size 也不同，能省掉一次整包哈希。
 */
/**
 * @param {string} rootDir
 * @param {string} name
 * @param {{ archivePath?: string, format?: string, params?: string, targetDir?: string, hashFile?: (file: string, options?: { chunkSize?: number }) => string }} [options]
 */
export function extractStateMatches(rootDir, name, { archivePath, format = ARCHIVE_FORMAT_7Z, params = "", targetDir, hashFile = sha256FileSync } = {}) {
  const state = readExtractCompleteMarker(rootDir, name);
  if (!state) return false;
  if (!targetDir || !existsSync(targetDir)) return false;
  const recorded = state.archive;
  if (!recorded) return false;
  let info;
  try {
    info = statSync(archivePath);
  } catch {
    return false;
  }
  if (recorded.name !== basename(archivePath) || recorded.size !== info.size) return false;
  if (state.format !== format) return false;
  if ((state.params ?? "") !== params) return false;
  if (typeof recorded.sha256 !== "string" || recorded.sha256 === "") return false;
  return recorded.sha256 === hashFile(archivePath);
}

/**
 * 统计解出来的文件数写进 .done（排查"解压成功但内容不全"时很有用）。
 * 有预算上限：超过 maxMs 就返回 null，宁可不记也不能把首启拖慢。
 */
export function countExtractedFiles(targetDir, { maxMs = 1500, maxEntries = 500_000 } = {}) {
  const deadline = Date.now() + maxMs;
  let count = 0;
  let overBudget = false;
  const walk = (dir) => {
    if (overBudget) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (count >= maxEntries || Date.now() > deadline) {
        overBudget = true;
        return;
      }
      if (entry.isDirectory()) {
        walk(join(dir, entry.name));
        continue;
      }
      count += 1;
    }
  };
  walk(targetDir);
  return overBudget ? null : count;
}

/** 写完成标记（JSON：时间 + 归档校验信息 + 格式 + 参数 + 文件数），并清掉同名失败标记。 */
/**
 * @param {string} rootDir
 * @param {string} name
 * @param {{ archivePath?: string, format?: string, params?: string, targetDir?: string }} [options]
 */
export function writeExtractCompleteMarker(rootDir, name, { archivePath, format = ARCHIVE_FORMAT_7Z, params = "", targetDir } = {}) {
  const statePath = extractStatePath(rootDir, name, "done");
  mkdirSync(dirname(statePath), { recursive: true });
  const payload = {
    at: new Date().toISOString(),
    archive: readArchiveIdentity(archivePath),
    format,
    params,
  };
  const files = targetDir ? countExtractedFiles(targetDir) : null;
  if (files !== null) payload.files = files;
  writeFileSync(statePath, `${JSON.stringify(payload)}\n`, "utf8");
  clearExtractFailure(rootDir, name);
  return payload;
}

export function extractFailurePath(rootDir, name) {
  return extractStatePath(rootDir, name, "failed");
}

/** 失败落盘 + 带 [components] 前缀打错误日志；返回写入的记录，方便调用方汇总。 */
export function writeExtractFailure(rootDir, name, error) {
  const at = new Date().toISOString();
  const message = errorMessage(error).slice(0, EXTRACT_FAILURE_MAX_CHARS);
  const failurePath = extractFailurePath(rootDir, name);
  try {
    mkdirSync(dirname(failurePath), { recursive: true });
    writeFileSync(failurePath, `${at}\n${message}\n`, "utf8");
  } catch (writeError) {
    console.error(`[components] 写失败标记失败 ${failurePath}: ${errorMessage(writeError)}`);
  }
  console.error(`[components] 解压失败 ${name}: ${message}`);
  return { name, at, message, file: failurePath };
}

/** 成功时删除同名 .failed；不存在或删不掉都不影响解压结果。 */
export function clearExtractFailure(rootDir, name) {
  try {
    unlinkSync(extractFailurePath(rootDir, name));
  } catch {
    // 本来就没有失败标记，或者被别的进程删掉了。
  }
}

/** 扫一遍状态目录里的 .failed，供主进程把失败项写进启动日志。 */
export function readExtractFailures(rootDir) {
  const stateDir = join(rootDir, EXTRACT_STATE_DIR);
  let entries;
  try {
    entries = readdirSync(stateDir);
  } catch {
    return [];
  }
  const failures = [];
  for (const entry of entries) {
    if (!entry.endsWith(".failed")) continue;
    const file = join(stateDir, entry);
    let content = "";
    try {
      content = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const [firstLine = "", ...rest] = content.split(/\r?\n/);
    failures.push({
      name: entry.slice(0, -".failed".length),
      at: firstLine.trim(),
      message: rest.join("\n").trim() || firstLine.trim(),
      file,
    });
  }
  return failures;
}

export function extractLockPath(rootDir, name) {
  return extractStatePath(rootDir, name, "lock");
}

/** 进程是否还活着：EPERM 说明进程存在但不属于当前用户，按活着处理。 */
export function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

export function readLockInfo(lockPath) {
  try {
    const [pidLine = "", atLine = ""] = readFileSync(lockPath, "utf8").trim().split(/\r?\n/);
    return { pid: Number.parseInt(pidLine, 10), at: atLine.trim() };
  } catch {
    return null;
  }
}

/**
 * 读组件锁的持有者（pid + 拿锁时间）。拿不到锁时主进程用它把"被谁锁"写进日志：
 * 只记"未就绪"而不写持有者，排查时没法判断是另一实例在解、还是残锁。
 */
export function readExtractLockInfo(rootDir, name) {
  return readLockInfo(extractLockPath(rootDir, name));
}

/**
 * 拿组件级排他锁：`openSync(path, "wx")` 失败即表示另一实例已经拿到。
 * 陈旧判定（任一成立）后删锁重试一次：
 *   1) 锁里记的时间戳超过 20 分钟；
 *   2) 锁里的 pid 已经不存在（硬杀/崩溃留下的残锁）——只有 20 分钟口径时，
 *      被强杀的实例会让组件最多 20 分钟不可用，这条把恢复时间压到下一次启动。
 * 拿不到锁返回 null，调用方据此跳过该组件（不删目录、不解压）。
 */
export function acquireExtractLock(rootDir, name, {
  now = Date.now(),
  pid = process.pid,
  staleMs = EXTRACT_LOCK_STALE_MS,
  alive = isProcessAlive,
} = {}) {
  const lockPath = extractLockPath(rootDir, name);
  mkdirSync(dirname(lockPath), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let fd;
    try {
      fd = openSync(lockPath, "wx");
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const info = readLockInfo(lockPath);
      const recordedAt = Date.parse(info?.at ?? "");
      const age = Number.isFinite(recordedAt) ? now - recordedAt : Number.POSITIVE_INFINITY;
      const stale = age > staleMs || (info?.pid ? !alive(info.pid) : true);
      if (!stale) return null;
      try {
        unlinkSync(lockPath);
      } catch {
        // 别的实例已经删掉了；下一轮 openSync 会重新竞争。
      }
      continue;
    }
    try {
      writeFileSync(fd, `${pid}\n${new Date(now).toISOString()}\n`, "utf8");
    } finally {
      closeSync(fd);
    }
    return {
      name,
      lockPath,
      pid,
      release() {
        try {
          unlinkSync(lockPath);
        } catch {
          // 已被清掉（例如被当成陈旧锁接管）时不用报错。
        }
      },
    };
  }
  return null;
}
