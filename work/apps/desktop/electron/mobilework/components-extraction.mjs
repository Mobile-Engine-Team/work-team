// 首启组件解压的主进程侧编排：窗口建好之后再拉起独立 Node 进程去解压。
//
// 为什么拆进程：解压是同步 spawnSync（7zr.exe / tar.exe），跑在主进程会把事件循环占满，
// 首窗要等它结束。解压在独立 worker 进程执行，主进程只等待结果，解压期间窗口与界面可用。
//
// 谁调用它：
//   main.mjs            建窗之后 setImmediate(startComponentExtraction)；
//   runtime.mjs         buildRuntimePathEnv 里启动/复用同一次解压（只登记路径，不同步解压），
//                       引擎 spawn 前 await waitForComponentExtraction()。
//
// 状态（idle → running → ready|failed）用于启动日志与诊断；失败项来自
// readExtractFailures（.extract-state/<组件>.failed）。下一轮启动会重试失败组件。
//
// 就绪判定（ready）必须同时满足三条，任一条不成立都是 not-ready：
//   1) 没有失败项（含 worker 崩溃/非 0 退出/超时补写的记录）；
//   2) 没有被其他实例锁住的组件（locked 只表示"别人在解"，不表示"已解好"）；
//   3) 所有期望组件（随包归档里实际存在的）都有 .done 完成标记。
// 等待侧另有上限：worker 里的 7z/tar 是同步子进程，卡住时 worker 既不报错也不退出，
// 没有上限时引擎 spawn 与 soffice 解析会无限等待（见 waitForComponentExtraction）。

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { RESOURCE_ARCHIVE_SPECS, ensurePackagedResourceArchives } from "./resource-archives.mjs";
import {
  EXTRACT_STATE_DIR,
  SIDECAR_ARCHIVE_SPECS,
  extractPackagedSidecarArchives,
  pickArchive,
  clearExtractFailure,
  readExtractFailures,
  readExtractLockInfo,
  resolve7zCommand,
  writeExtractFailure,
} from "./sidecar-archives.mjs";

const WORKER_FILE = "extract-archives-worker.mjs";

/** 等待解压的默认上限：10 分钟。超过就按 not-ready 放行，不再无限等 worker。 */
export const DEFAULT_EXTRACTION_WAIT_TIMEOUT_MS = 10 * 60 * 1000;

const state = {
  root: null,
  resourcesPath: null,
  expected: [],
  status: "idle",
  ready: false,
  reason: null,
  startedAt: 0,
  finishedAt: 0,
  timeoutAt: 0,
  failures: [],
  locked: [],
  worker: false,
};

/** @type {((level: "info"|"warn"|"error", message: string) => void) | null} */
let logger = null;
/** @type {Promise<{ status: string, ready: boolean, failures: any[], worker: boolean }> | null} */
let runPromise = null;

/** 主进程把自己的日志出口（fileLog）接进来；未接时退回 console。 */
export function setComponentExtractionLogger(fn) {
  logger = typeof fn === "function" ? fn : null;
}

function log(level, message) {
  if (logger) {
    logger(level, message);
    return;
  }
  const line = `[components] ${message}`;
  if (level === "warn" || level === "error") console.error(line);
  else console.log(line);
}

export function getComponentExtractionState() {
  return { ...state, failures: [...state.failures], locked: [...state.locked] };
}

/** 解压是否已经跑完（ready/failed）；引擎侧据此决定能否直接用 python/node。 */
export function componentExtractionSettled() {
  return state.status === "ready" || state.status === "failed";
}

/**
 * @typedef {object} ExtractionWorkerMessage
 * @property {string} [type]
 * @property {string} [phase]
 * @property {unknown} [result]
 * @property {{ locked?: string[], failed?: string[] } | null} [resources]
 * @property {{ locked?: string[], failed?: string[] } | null} [sidecars]
 * @property {string} [message]
 */

/**
 * 随包归档里"应当解出来"的组件名：归档与 .meta 都存在才算。
 * 解压函数按文件实际存在来挑格式、也会跳过缺 .meta 的组件，这里用同一条口径，
 * 避免把包里本来就没有的组件算进"期望"而永远判不 ready。
 */
export function listExpectedComponents({ resourcesPath = null, exists = existsSync } = {}) {
  if (!resourcesPath) return [];
  const names = [];
  /** @type {Array<[string, string[]]>} */
  const roots = [
    [join(resourcesPath, "sidecar-archives"), Object.keys(SIDECAR_ARCHIVE_SPECS)],
    [join(resourcesPath, "resource-archives"), Object.keys(RESOURCE_ARCHIVE_SPECS)],
  ];
  for (const [archiveRoot, specs] of roots) {
    for (const name of specs) {
      if (!pickArchive(archiveRoot, name)) continue;
      if (!exists(join(archiveRoot, `${name}.meta`))) continue;
      names.push(name);
    }
  }
  return names;
}

function hasDoneMarker(rootDir, name) {
  return Boolean(rootDir) && existsSync(join(rootDir, EXTRACT_STATE_DIR, `${name}.done`));
}

/** 汇总里 locked 的组件名（worker 的 done 消息与 in-process 结果同形）。 */
function collectLocked(...summaries) {
  const names = new Set();
  for (const summary of summaries) {
    for (const name of summary?.locked ?? []) names.add(name);
  }
  return [...names];
}

/** "被谁锁"：pid + 拿锁时间，拿不到锁信息时如实标明。 */
function describeLockHolders(rootDir, names) {
  return names.map((name) => {
    const info = rootDir ? readExtractLockInfo(rootDir, name) : null;
    if (!info) return `${name}(锁信息不可读)`;
    const at = info.at || "时间未知";
    return Number.isInteger(info.pid) && info.pid > 0
      ? `${name}(pid=${info.pid} 持锁于 ${at})`
      : `${name}(锁文件无 pid，持锁于 ${at})`;
  }).join(", ");
}

/**
 * 把"没解成"补写成 `.extract-state/<组件>.failed`。
 * 只补缺失的：worker/解压层自己写的失败记录带原始错误，优先保留；已有 .done 的组件不补。
 */
function recordUnfinished({ rootDir, expected, lockedNames, reported = [], reason }) {
  if (!rootDir) return [];
  const existing = new Set(readExtractFailures(rootDir).map((item) => item.name));
  const reportedByName = new Map();
  for (const item of reported) {
    const name = item?.name ?? item;
    if (name) reportedByName.set(name, item?.message ?? "");
  }
  const written = [];
  for (const name of expected) {
    if (hasDoneMarker(rootDir, name)) continue;
    if (existing.has(name)) continue;
    const reportedMessage = reportedByName.get(name);
    const message = lockedNames.includes(name)
      ? `另一实例正在解压 ${name}（${describeLockHolders(rootDir, [name])}），有限重试后仍未拿到锁`
      : reportedMessage
        ? `${reportedMessage}（${reason}）`
        : `${reason}：${name} 未产出 .done`;
    writeExtractFailure(rootDir, name, new Error(message));
    written.push(name);
  }
  return written;
}

/**
 * 收尾：汇总、补写失败标记、判定 ready。
 * ready = 无失败项 && 无 locked && 期望组件都有 .done && 不是强制失败（非 0 退出/异常/超时）。
 */
function finish({ detail, worker, resources = null, sidecars = null, reason = null, forceNotReady = false }) {
  const elapsedMs = Date.now() - state.startedAt;
  const seconds = (elapsedMs / 1000).toFixed(1);
  const rootDir = state.root;
  const expected = state.expected;
  const lockedNames = collectLocked(resources, sidecars);
  state.locked = lockedNames;

  const reported = [...(resources?.failed ?? []), ...(sidecars?.failed ?? [])];
  recordUnfinished({ rootDir, expected, lockedNames, reported, reason: reason ?? "解压未完成" });
  const missingDone = expected.filter((name) => !hasDoneMarker(rootDir, name));
  let failures = rootDir ? readExtractFailures(rootDir) : [];
  // 名字不在期望组件列表里的失败记录（resource-archives / sidecar-archives / extract-worker）
  // 是上一次整体失败留下的聚合记录，只用于事后定位。本轮正常收尾时清掉，避免组件
  // 已经全部就位、却因为旧记录继续参与 ready 判定而每次启动都报「解压未就绪」。
  if (!forceNotReady && rootDir) {
    const expectedSet = new Set(expected);
    const stale = failures.filter((item) => !expectedSet.has(item.name));
    for (const item of stale) {
      clearExtractFailure(rootDir, item.name);
    }
    if (stale.length > 0) failures = readExtractFailures(rootDir);
  }
  // 异常路径即便没有缺标记也要留一条可查的记录（否则日志里只有一行 warn，事后无从定位）。
  if (forceNotReady && failures.length === 0 && rootDir) {
    writeExtractFailure(rootDir, "extract-worker", new Error(reason ?? "解压异常"));
    failures = readExtractFailures(rootDir);
  }

  const ready = !forceNotReady && failures.length === 0 && lockedNames.length === 0 && missingDone.length === 0;
  state.status = ready ? "ready" : "failed";
  state.ready = ready;
  state.reason = ready ? null : (reason ?? "failed");
  state.finishedAt = Date.now();
  state.failures = failures;
  state.worker = worker;

  log(
    ready ? "info" : "warn",
    `${state.status} 耗时 ${seconds}s，worker=${worker}，${detail}`,
  );
  if (lockedNames.length > 0) {
    log("warn", `未就绪：${lockedNames.length} 个组件被其他实例锁定 → ${describeLockHolders(rootDir, lockedNames)}`);
  }
  if (missingDone.length > 0) {
    log("warn", `未就绪：缺少完成标记 → ${missingDone.join(", ")}`);
  }
  // 失败项写进启动日志（没有 runtimeStatus 上报点，按任务口径只落日志）。
  for (const failure of failures) {
    log("warn", `失败项 ${failure.name}（${failure.at || "时间未知"}）: ${failure.message}`);
  }
  return {
    status: state.status,
    ready,
    reason: state.reason,
    failures,
    locked: lockedNames,
    missing: missingDone,
    worker,
  };
}

/**
 * 等待超时：写失败标记、打一条 console.error，然后按 not-ready 返回（不 reject）。
 * 解压本体仍在后台跑；它若最终完成，会按组件写 .done 并清掉这里补的 .failed。
 */
function handleWaitTimeout(timeoutMs) {
  const elapsedMs = Date.now() - state.startedAt;
  const reason = `等待解压超时（已等 ${(elapsedMs / 1000).toFixed(1)}s，上限 ${(timeoutMs / 1000).toFixed(1)}s）`;
  console.error(`[components] ${reason}，按未就绪继续启动`);
  if (logger) logger("error", reason);
  state.ready = false;
  state.reason = "timeout";
  state.timeoutAt = Date.now();

  const rootDir = state.root;
  // 超时时 worker 一条消息都没回，locked 只能从磁盘上的锁文件原地判断。
  const lockedNames = rootDir
    ? state.expected.filter((name) => !hasDoneMarker(rootDir, name) && readExtractLockInfo(rootDir, name))
    : [];
  state.locked = lockedNames;
  recordUnfinished({ rootDir, expected: state.expected, lockedNames, reason });
  const failures = rootDir ? readExtractFailures(rootDir) : [];
  const missing = state.expected.filter((name) => !hasDoneMarker(rootDir, name));
  if (lockedNames.length > 0) {
    log("warn", `未就绪：${lockedNames.length} 个组件被其他实例锁定 → ${describeLockHolders(rootDir, lockedNames)}`);
  }
  if (missing.length > 0) log("warn", `未就绪：缺少完成标记 → ${missing.join(", ")}`);
  return {
    status: state.status,
    ready: false,
    reason: "timeout",
    timeoutMs,
    failures,
    locked: [...state.locked],
    missing,
    worker: state.worker,
  };
}

/**
 * 等首启解压结束。没启动过（dev / 非打包）时立即返回 null。
 * @param {{ timeoutMs?: number }} [options] 默认 10 分钟；超时 resolve 成 { ready: false, reason: "timeout" }。
 */
export function waitForComponentExtraction({ timeoutMs = DEFAULT_EXTRACTION_WAIT_TIMEOUT_MS } = {}) {
  const pending = runPromise;
  if (!pending) return Promise.resolve(null);
  const limitMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_EXTRACTION_WAIT_TIMEOUT_MS;

  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(handleWaitTimeout(limitMs));
    }, limitMs);

    pending.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        // 解压 promise 自身只 resolve；这里兜的是未预期的 reject，同样按 not-ready 收口。
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        console.error(`[components] 等待解压异常: ${error instanceof Error ? error.message : String(error)}`);
        resolve({
          status: state.status,
          ready: false,
          reason: "error",
          failures: state.root ? readExtractFailures(state.root) : [],
          locked: [...state.locked],
          worker: state.worker,
        });
      },
    );
  });
}

function resolveExtractWorkerPath() {
  const here = dirname(fileURLToPath(import.meta.url));
  // 打包态本模块在 app.asar 内，worker 被 asarUnpack 到 app.asar.unpacked：
  // 纯 Node 进程打不开 asar，必须走 unpacked 路径。未打包时直接用同目录。
  const unpackedDir = here.replace(/([\\/])app\.asar([\\/]|$)/, "$1app.asar.unpacked$2");
  return [
    join(unpackedDir, WORKER_FILE),
    join(here, WORKER_FILE),
  ].find((candidate) => existsSync(candidate)) ?? null;
}

/**
 * 退化方案：worker 文件缺失或进程起不来时，仍在窗口创建之后按组解压，
 * 每解完一组 setImmediate 让出一次事件循环。吞吐比 worker 差，但不阻塞首窗。
 * 等锁重试只在 worker 里做（主进程同步 sleep 会卡 UI），所以这里直接把 locked 交给判定。
 */
function runInProcess(componentsRoot, resourcesPath, resolve) {
  log("info", "in-process fallback 开始（窗口已创建）");
  setImmediate(() => {
    let resourceResult = null;
    try {
      resourceResult = ensurePackagedResourceArchives({ resourcesPath, targetRoot: componentsRoot });
    } catch (error) {
      log("warn", `资源解压失败: ${error instanceof Error ? error.message : String(error)}`);
    }
    setImmediate(() => {
      let sidecarResult = null;
      try {
        sidecarResult = extractPackagedSidecarArchives({ resourcesPath, targetRoot: componentsRoot })?.result ?? null;
      } catch (error) {
        log("warn", `组件解压失败: ${error instanceof Error ? error.message : String(error)}`);
      }
      resolve(finish({
        resources: resourceResult,
        sidecars: sidecarResult,
        detail: `resources=${JSON.stringify(resourceResult)} sidecars=${JSON.stringify(sidecarResult)}`,
        worker: false,
      }));
    });
  });
}

/** 是否走打包态解压：不 import electron，纯 Node 测试导入本模块时不会炸。 */
function isPackagedRuntime() {
  return Boolean(process.resourcesPath) && process.env.MOBILEWORK_DEV_MODE !== "1";
}

/**
 * 启动（或复用）首启解压。打包态才生效；重复调用返回同一个 promise。
 * @param {string | null} componentsRoot
 * @param {{ packaged?: boolean, resourcesPath?: string, spawnWorker?: typeof spawn }} [options]
 * @returns {Promise<{ status: string, ready: boolean, failures: any[], worker: boolean } | null>}
 */
export function startComponentExtraction(componentsRoot, {
  packaged = isPackagedRuntime(),
  resourcesPath = process.resourcesPath ?? "",
  spawnWorker = spawn,
} = {}) {
  if (runPromise) return runPromise;
  if (!packaged || !componentsRoot) return Promise.resolve(null);

  state.root = componentsRoot;
  state.resourcesPath = resourcesPath || null;
  state.expected = listExpectedComponents({ resourcesPath: state.resourcesPath });
  state.status = "running";
  state.ready = false;
  state.startedAt = Date.now();
  log("info", `开始解压（worker），组件根 ${componentsRoot}`);
  if (state.expected.length > 0) log("info", `期望组件 ${state.expected.join(", ")}`);

  runPromise = new Promise((resolve) => {
    const workerPath = resolveExtractWorkerPath();
    if (!workerPath) {
      log("warn", "worker 文件缺失，退化为主进程内解压");
      runInProcess(componentsRoot, resourcesPath, resolve);
      return;
    }

    let child;
    try {
      child = spawnWorker(process.execPath, [workerPath, componentsRoot, resourcesPath ?? ""], {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          // worker 里没有 process.resourcesPath，随包 7z 的路径由主进程算好注入。
          MOBILEWORK_7Z: resolve7zCommand(),
        },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        windowsHide: true,
      });
    } catch (error) {
      log("warn", `worker 启动失败: ${error instanceof Error ? error.message : String(error)}，退化为主进程内解压`);
      runInProcess(componentsRoot, resourcesPath, resolve);
      return;
    }

    let settled = false;
    const stderrChunks = [];
    child.stdout?.on("data", (chunk) => {
      const text = String(chunk).trim();
      if (text) log("info", `worker: ${text}`);
    });
    child.stderr?.on("data", (chunk) => {
      const text = String(chunk).trim();
      if (!text) return;
      stderrChunks.push(text);
      log("warn", `worker: ${text}`);
    });
    child.on("message", (/** @type {ExtractionWorkerMessage} */ message) => {
      if (!message || typeof message !== "object") return;
      if (message.type === "phase") {
        log("info", `phase=${message.phase}`);
        return;
      }
      if (message.type === "phase-result") {
        log("info", `${message.phase} ${JSON.stringify(message.result)}`);
        return;
      }
      if (message.type === "done") {
        settled = true;
        resolve(finish({
          resources: message.resources ?? null,
          sidecars: message.sidecars ?? null,
          detail: `resources=${JSON.stringify(message.resources)} sidecars=${JSON.stringify(message.sidecars)}`,
          worker: true,
        }));
        return;
      }
      if (message.type === "error") {
        settled = true;
        const detail = String(message.message ?? "").slice(0, 500);
        resolve(finish({
          detail: `worker error: ${detail}`,
          reason: `worker 异常: ${detail}`,
          forceNotReady: true,
          worker: true,
        }));
      }
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      const detail = error instanceof Error ? error.message : String(error);
      resolve(finish({
        detail: `worker spawn error: ${detail}`,
        reason: `worker 启动失败: ${detail}`,
        forceNotReady: true,
        worker: true,
      }));
    });
    child.on("exit", (code, signal) => {
      if (settled) return;
      settled = true;
      const stderr = stderrChunks.join(" | ").slice(0, 500);
      resolve(finish({
        detail: `worker exit code=${code} signal=${signal ?? "-"}${stderr ? ` stderr=${stderr}` : ""}`,
        reason: code === 0
          ? "worker 未回传 done 就退出"
          : `worker 退出 code=${code} signal=${signal ?? "-"}`,
        // 非 0 退出或被杀一律判 not-ready：即使 .done 都在，也说明这轮解压没收好尾。
        forceNotReady: code !== 0 || Boolean(signal),
        worker: true,
      }));
    });
  });

  return runPromise;
}
