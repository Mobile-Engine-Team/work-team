/**
 * @typedef {object} ExtractWorkerMessage
 * @property {string} [type]
 * @property {string} [phase]
 * @property {string} [name]
 * @property {Record<string, unknown>} [result]
 * @property {number | null} [elapsedMs]
 */

// 首启组件解压 worker：主进程用 `ELECTRON_RUN_AS_NODE=1` 拉起的独立 Node 进程。
//
// 为什么必须是独立进程：在主进程内同步 spawnSync（7zr.exe / tar.exe）会占满事件循环，
// 阻塞窗口与 IPC。放到 worker 里以后主进程只收 IPC 消息，界面正常渲染。
//
// 与主进程的约定：
//   入参 argv[2] = 组件根（<userData>/../components），argv[3] = resourcesPath；
//   出参 process.send：{ type: "phase" | "phase-result" | "done" }。
// 该文件进了 electron-builder.yml 的 asarUnpack —— 纯 Node 进程读不了 asar 内的文件。
//
// 7z 解压程序的查找依赖主进程注入的 MOBILEWORK_7Z：worker 里没有 process.resourcesPath，
// resolve7zCommand() 的随包目录探测在这里必然落空（会回落到 PATH 上的 7zr.exe）。
//
// 并行模式：默认按组件拆成任务，由有界任务池并发执行；每个任务仍用本文件的单任务模式
// 在独立子进程里跑现有同步解压实现，避免把 7z 的同步调用塞回 worker 事件循环。
// `MOBILEWORK_COMPONENT_EXTRACTION_PARALLEL=0` 或并发度算出来是 1 时走原来的串行流程。
//
// 锁重试：另一个实例正在解某个组件时，解压函数只把它记进 locked 就跳过。locked 不等于
// ready（组件还没解出来），所以这里在有限窗口内按组件重试（每 2s、最多 30s）；窗口结束后
// 仍锁着的组件原样交给主进程，由主进程判 not-ready 并把持有者写进日志。

import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";

import {
  ensurePackagedResourceArchives,
  extractResourceArchives,
  resourceArchiveNamesForPlatform,
} from "./resource-archives.mjs";
import {
  bundledSidecarArchiveNames,
  clearExtractFailure,
  extractPackagedSidecarArchives,
  extractSidecarArchives,
  pickArchive,
  readExtractFailures,
  writeExtractFailure,
} from "./sidecar-archives.mjs";

const componentsRoot = process.argv[2];
const resourcesPath = process.argv[3];

/** 等锁重试的节奏：每 2s 试一次，最久 30s（超过就别再拖启动）。 */
const LOCK_RETRY_INTERVAL_MS = 2000;
const LOCK_RETRY_WINDOW_MS = 30000;
const RESOURCE_PHASE = "resource-archives";
const SIDECAR_PHASE = "sidecar-archives";
const PHASES = [RESOURCE_PHASE, SIDECAR_PHASE];

function send(message) {
  try {
    process.send?.(message);
  } catch {
    // 主进程已退出（IPC 通道关闭）时忽略：worker 仍把当前组件解完再落盘。
  }
}

/** 同步 sleep：解压本身是同步的，这里不需要（也不该）让事件循环转起来。 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarize(result) {
  return {
    extracted: result?.extracted ?? [],
    skipped: result?.skipped ?? [],
    locked: result?.locked ?? [],
    // 失败项带 msg 一起回传：主进程要在没落盘时补写 .failed，只给名字会丢掉真实原因。
    failed: (result?.failed ?? []).map((item) => ({ name: item?.name ?? item, message: item?.message ?? "" })),
  };
}

/** 合并两轮结果：重试只跑被锁的组件，按字段去重后拼回同一份汇总。 */
function mergeResult(base, extra) {
  if (!extra) return base;
  const merged = {
    extracted: [...new Set([...(base?.extracted ?? []), ...(extra.extracted ?? [])])],
    skipped: [...new Set([...(base?.skipped ?? []), ...(extra.skipped ?? [])])],
    locked: [...(extra.locked ?? [])],
    failed: [...(base?.failed ?? []), ...(extra.failed ?? [])],
  };
  return merged;
}

/**
 * 等锁重试：只在刚被锁的组件上重跑，避免整包重新哈希。
 * @param {(names: string[]) => { extracted: string[], skipped: string[], locked: string[], failed: any[] } | null} reextract
 */
function retryLocked(result, reextract, phase) {
  let merged = result;
  let pending = [...(result?.locked ?? [])];
  const deadline = Date.now() + LOCK_RETRY_WINDOW_MS;
  while (pending.length > 0 && Date.now() + LOCK_RETRY_INTERVAL_MS <= deadline) {
    sleepSync(LOCK_RETRY_INTERVAL_MS);
    let again = null;
    try {
      again = reextract(pending);
    } catch (error) {
      // 重试本身炸了就落聚合记录并停止重试：状态由主进程按未就绪处理。
      writeExtractFailure(componentsRoot, phase, error);
      break;
    }
    if (!again) break;
    merged = mergeResult(merged, again);
    pending = [...(again.locked ?? [])];
    send({
      type: "phase-result",
      phase: `${phase}-lock-retry`,
      result: { extracted: again.extracted ?? [], skipped: again.skipped ?? [], locked: again.locked ?? [] },
    });
  }
  return merged;
}

function main() {
  const startedAt = Date.now();
  send({ type: "phase", phase: "start", componentsRoot, resourcesPath });

  let resourceResult;
  try {
    send({ type: "phase", phase: RESOURCE_PHASE });
    resourceResult = ensurePackagedResourceArchives({ resourcesPath, targetRoot: componentsRoot });
    resourceResult = retryLocked(
      resourceResult,
      (names) => ensurePackagedResourceArchives({ resourcesPath, targetRoot: componentsRoot, names }),
      RESOURCE_PHASE,
    );
    send({ type: "phase-result", phase: RESOURCE_PHASE, result: summarize(resourceResult) });
  } catch (error) {
    // 这一层的 catch 兜的是解压函数之外的意外；聚合失败落盘，主进程据此判 not-ready。
    writeExtractFailure(componentsRoot, RESOURCE_PHASE, error);
    send({ type: "phase-result", phase: RESOURCE_PHASE, result: { error: String(error?.message ?? error) } });
  }

  let sidecarResult;
  try {
    send({ type: "phase", phase: SIDECAR_PHASE });
    const sidecars = extractPackagedSidecarArchives({ resourcesPath, targetRoot: componentsRoot });
    sidecarResult = sidecars?.result ?? null;
    sidecarResult = retryLocked(
      sidecarResult,
      (names) => extractPackagedSidecarArchives({ resourcesPath, targetRoot: componentsRoot, names })?.result ?? null,
      SIDECAR_PHASE,
    );
    send({ type: "phase-result", phase: SIDECAR_PHASE, result: summarize(sidecarResult) });
  } catch (error) {
    writeExtractFailure(componentsRoot, SIDECAR_PHASE, error);
    send({ type: "phase-result", phase: SIDECAR_PHASE, result: { error: String(error?.message ?? error) } });
  }

  send({
    type: "done",
    componentsRoot,
    elapsedMs: Date.now() - startedAt,
    resources: summarize(resourceResult),
    sidecars: summarize(sidecarResult),
    failures: readExtractFailures(componentsRoot),
  });
}

/**
 * 并发度：默认 3；只有极低配才降到 1 或 2。环境变量可显式覆盖，便于排障和目标机验证。
 * 这里只看核数与总内存，不探测磁盘类型，避免启动阶段多一次 PowerShell 查询。
 */
export function resolveExtractionConcurrency(env = process.env, { cores = os.availableParallelism?.() ?? os.cpus().length, totalMem = os.totalmem() } = {}) {
  const override = Number.parseInt(env.MOBILEWORK_COMPONENT_EXTRACT_CONCURRENCY ?? "", 10);
  if (Number.isInteger(override) && override >= 1 && override <= 4) return override;
  if (cores <= 2 || totalMem < 4 * 1024 ** 3) return 1;
  if (totalMem < 6 * 1024 ** 3) return 2;
  return 3;
}

function taskList() {
  const tasks = [];
  const collect = (phase, archiveRoot, names) => {
    for (const name of names) {
      const picked = pickArchive(archiveRoot, name);
      if (!picked) continue;
      if (!existsSync(join(archiveRoot, `${name}.meta`))) continue;
      let size = 0;
      try { size = statSync(picked.archivePath).size; } catch { size = 0; }
      tasks.push({ phase, name, archivePath: picked.archivePath, size });
    }
  };
  collect(RESOURCE_PHASE, join(resourcesPath, "resource-archives"), resourceArchiveNamesForPlatform(process.platform));
  collect(SIDECAR_PHASE, join(resourcesPath, "sidecar-archives"), bundledSidecarArchiveNames());
  return tasks.sort((a, b) => b.size - a.size);
}

function emptyResult() {
  return { extracted: [], skipped: [], locked: [], failed: [] };
}

function recordTaskFailure(task, message) {
  const result = taskResults[task.phase];
  const text = String(message ?? "组件解压任务失败");
  result.failed.push({ name: task.name, message: text });
  try {
    writeExtractFailure(componentsRoot, task.name, new Error(text));
  } catch {
    // 失败标记写不进去时由阶段聚合和日志兜底；不能让调度器再抛错。
  }
}

function applyTaskResult(task, result) {
  const normalized = summarize(result);
  const phaseResult = taskResults[task.phase];
  phaseResult.extracted.push(...normalized.extracted);
  phaseResult.skipped.push(...normalized.skipped);
  phaseResult.locked.push(...normalized.locked);
  for (const failure of normalized.failed) {
    recordTaskFailure(task, failure?.message ?? "组件解压任务失败");
  }
}

const taskResults = {
  [RESOURCE_PHASE]: emptyResult(),
  [SIDECAR_PHASE]: emptyResult(),
};

/** 单任务子进程：复用本文件的 task 模式，跑完通过 IPC 回结果。 */
function runTask(task) {
  return new Promise((resolve) => {
    let settled = false;
    let taskResult = null;
    let stderr = "";
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let child;
    try {
      child = spawn(process.execPath, [fileURLToPath(import.meta.url), componentsRoot, resourcesPath], {
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: "1",
          MOBILEWORK_COMPONENT_EXTRACT_TASK_PHASE: task.phase,
          MOBILEWORK_COMPONENT_EXTRACT_TASK_NAME: task.name,
        },
        stdio: ["ignore", "ignore", "pipe", "ipc"],
        windowsHide: true,
      });
    } catch (error) {
      finish({ failed: [{ name: task.name, message: String(error?.message ?? error) }] });
      return;
    }
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("message", (/** @type {ExtractWorkerMessage} */ message) => {
      if (!message || typeof message !== "object") return;
      if (message.type === "task-done" && message.phase === task.phase && message.name === task.name) {
        taskResult = { ...(message.result ?? {}), elapsedMs: message.elapsedMs ?? null };
      }
    });
    child.on("error", (error) => {
      finish({ failed: [{ name: task.name, message: String(error?.message ?? error) }] });
    });
    child.on("exit", (code, signal) => {
      if (taskResult) {
        finish(taskResult);
        return;
      }
      const detail = stderr.trim().slice(-500);
      finish({
        failed: [{
          name: task.name,
          message: `task exit code=${code} signal=${signal ?? "-"}${detail ? ` stderr=${detail}` : ""}`,
        }],
      });
    });
  });
}

async function runPool(tasks, concurrency) {
  const queue = [...tasks];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length > 0) {
      const task = queue.shift();
      const result = await runTask(task);
      applyTaskResult(task, result);
      console.log(JSON.stringify({ event: "extract-task", phase: task.phase, name: task.name, elapsedMs: result?.elapsedMs ?? null, failed: result?.failed?.length ?? 0 }));
      send({
        type: "phase-result",
        phase: `${task.phase}-task`,
        result: { component: task.name, ...summarize(result) },
      });
    }
  });
  await Promise.all(workers);
}

function taskByName(phase, name) {
  return {
    phase,
    name,
    archivePath: "",
    size: 0,
  };
}

async function retryLockedTasks(concurrency) {
  const deadline = Date.now() + LOCK_RETRY_WINDOW_MS;
  while (Date.now() + LOCK_RETRY_INTERVAL_MS <= deadline) {
    const retryTasks = [];
    for (const phase of PHASES) {
      const phaseResult = taskResults[phase];
      const pending = [...new Set(phaseResult.locked)];
      if (pending.length === 0) continue;
      phaseResult.locked = [];
      for (const name of pending) retryTasks.push(taskByName(phase, name));
    }
    if (retryTasks.length === 0) return;
    await sleep(LOCK_RETRY_INTERVAL_MS);
    await runPool(retryTasks, Math.min(concurrency, retryTasks.length));
    send({ type: "phase-result", phase: "parallel-lock-retry", result: { locked: [...new Set(retryTasks.map((item) => item.name))] } });
  }
}

function finalizePhase(phase) {
  const result = taskResults[phase];
  try {
    // resource 阶段沿用 ensurePackagedResourceArchives 的行为：整体或组件失败都落阶段聚合；
    // sidecar 阶段原本只在整体异常时落聚合，组件级失败只写自己的 .failed。
    if (phase === RESOURCE_PHASE && result.failed.length > 0) {
      const names = result.failed.map((item) => item?.name ?? item).filter(Boolean).join(", ");
      writeExtractFailure(componentsRoot, phase, new Error(`组件解压失败: ${names || "未知组件"}`));
    } else if (result.failed.length === 0) {
      clearExtractFailure(componentsRoot, phase);
    }
  } catch {
    // 聚合标记写失败不阻断 done；主进程仍能从组件级 .failed 看到失败项。
  }
  send({ type: "phase-result", phase, result: summarize(result) });
}

async function runParallel() {
  const startedAt = Date.now();
  const concurrency = resolveExtractionConcurrency();
  const tasks = taskList();
  console.log(JSON.stringify({ event: "extract-plan", concurrency, tasks: tasks.map((task) => `${task.phase}:${task.name}`) }));
  send({ type: "phase", phase: "start", componentsRoot, resourcesPath });
  send({ type: "phase", phase: RESOURCE_PHASE });
  send({ type: "phase", phase: SIDECAR_PHASE });
  if (tasks.length > 0) await runPool(tasks, concurrency);
  await retryLockedTasks(concurrency);
  for (const phase of PHASES) finalizePhase(phase);
  send({
    type: "done",
    componentsRoot,
    elapsedMs: Date.now() - startedAt,
    resources: summarize(taskResults[RESOURCE_PHASE]),
    sidecars: summarize(taskResults[SIDECAR_PHASE]),
    failures: readExtractFailures(componentsRoot),
  });
}

/** 子进程任务模式：只解一个组件，结果通过 IPC 回传。 */
function runTaskMode() {
  const startedAt = Date.now();
  const phase = process.env.MOBILEWORK_COMPONENT_EXTRACT_TASK_PHASE;
  const name = process.env.MOBILEWORK_COMPONENT_EXTRACT_TASK_NAME;
  let result;
  try {
    if (phase === RESOURCE_PHASE) {
      result = extractResourceArchives({
        archiveRoot: join(resourcesPath, "resource-archives"),
        resourcesPath,
        extractRoot: componentsRoot,
        names: [name],
      });
    } else if (phase === SIDECAR_PHASE) {
      result = extractSidecarArchives({
        archiveRoot: join(resourcesPath, "sidecar-archives"),
        destSidecarRoot: componentsRoot,
        names: [name],
      });
    } else {
      throw new Error(`未知的解压阶段: ${phase}`);
    }
  } catch (error) {
    result = { extracted: [], skipped: [], locked: [], failed: [{ name, message: String(error?.message ?? error) }] };
  }
  send({ type: "task-done", phase, name, result: summarize(result), elapsedMs: Date.now() - startedAt });
}

const taskPhase = process.env.MOBILEWORK_COMPONENT_EXTRACT_TASK_PHASE;
const taskName = process.env.MOBILEWORK_COMPONENT_EXTRACT_TASK_NAME;

if (taskPhase && taskName) {
  try {
    runTaskMode();
  } catch (error) {
    send({ type: "task-done", phase: taskPhase, name: taskName, result: { extracted: [], skipped: [], locked: [], failed: [{ name: taskName, message: String(error?.message ?? error) }] } });
    process.exitCode = 1;
  }
} else if (process.env.MOBILEWORK_COMPONENT_EXTRACTION_PARALLEL === "0" || resolveExtractionConcurrency() <= 1 || !componentsRoot || !resourcesPath) {
  try {
    main();
  } catch (error) {
    send({ type: "error", message: String(error?.stack ?? error) });
    process.exitCode = 1;
  }
} else {
  runParallel().catch((error) => {
    send({ type: "error", message: String(error?.stack ?? error) });
    process.exitCode = 1;
  });
}
