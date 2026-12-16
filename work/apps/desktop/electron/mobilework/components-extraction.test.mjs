// components-extraction.mjs 的就绪判定用例。
//
// 隔离方式：每个用例用带查询串的 import 拿一份新的模块实例（runPromise 是模块级单例，
// 同实例只能跑一次解压），组件根/resources 用 mkdtemp 建真实目录，worker 用假的
// spawnWorker 注入（真实 worker 要真 7z 与几百 MB 归档，不适合单测）。

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const MODULE_URL = new URL("./components-extraction.mjs", import.meta.url);
let caseIndex = 0;

/** 拿一份全新的模块实例（模块级 runPromise 只能用一次）。 */
async function loadModule() {
  caseIndex += 1;
  return import(`${MODULE_URL.href}?case=${caseIndex}`);
}

/** 假 worker：只有 IPC/stdio 事件接口，不会自己跑解压。 */
function createFakeWorker() {
  return Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    pid: 4242,
  });
}

/** 归档目录布局：pickArchive 只认归档文件存在，再要求同名 .meta。 */
function writeArchive(resourcesPath, kind, name) {
  const archiveRoot = path.join(resourcesPath, kind);
  mkdirSync(archiveRoot, { recursive: true });
  writeFileSync(path.join(archiveRoot, `${name}.7z`), "");
  writeFileSync(path.join(archiveRoot, `${name}.meta`), "stamp\n", "utf8");
}

function statePath(root, name, extension) {
  return path.join(root, ".extract-state", `${name}.${extension}`);
}

function writeDone(root, name) {
  mkdirSync(path.join(root, ".extract-state"), { recursive: true });
  writeFileSync(statePath(root, name, "done"), `${JSON.stringify({ at: new Date().toISOString() })}\n`, "utf8");
}

function writeLock(root, name, pid = process.pid) {
  mkdirSync(path.join(root, ".extract-state"), { recursive: true });
  writeFileSync(statePath(root, name, "lock"), `${pid}\n${new Date().toISOString()}\n`, "utf8");
}

/** 捕获 console 输出；worker 的日志走 console（未接 fileLog）。 */
function captureConsole() {
  const lines = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args) => lines.push(args.join(" "));
  console.error = (...args) => lines.push(args.join(" "));
  return {
    lines,
    restore() {
      console.log = originalLog;
      console.error = originalError;
    },
  };
}

function makeTempDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), `mw-components-${prefix}-`));
}

test("超时：worker 永不回 done 时按 timeoutMs 返回 ready=false / reason=timeout", async () => {
  const componentsRoot = makeTempDir("timeout-root");
  const resourcesPath = makeTempDir("timeout-res");
  writeArchive(resourcesPath, "sidecar-archives", "python");
  const fakeWorker = createFakeWorker();
  let spawned = 0;
  const capture = captureConsole();
  try {
    const mod = await loadModule();
    const run = mod.startComponentExtraction(componentsRoot, {
      packaged: true,
      resourcesPath,
      spawnWorker: () => {
        spawned += 1;
        return fakeWorker;
      },
    });
    assert.equal(spawned, 1, "应当拉起 worker");

    const startedAt = Date.now();
    const result = await mod.waitForComponentExtraction({ timeoutMs: 120 });
    const elapsedMs = Date.now() - startedAt;

    assert.ok(elapsedMs >= 100, `超时不应提前返回（实际 ${elapsedMs}ms）`);
    assert.equal(result.ready, false);
    assert.equal(result.reason, "timeout");
    assert.equal("timeoutMs" in result, true);
    // 引擎侧据此降级而不是 reject：promise 必须已 resolve（走到这里即成立），且未就绪写进状态。
    assert.equal(mod.getComponentExtractionState().ready, false);
    assert.equal(mod.getComponentExtractionState().reason, "timeout");
    // 超时同样落盘失败标记，供下次启动与排查。
    assert.equal(existsSync(statePath(componentsRoot, "python", "failed")), true);
    assert.match(readFileSync(statePath(componentsRoot, "python", "failed"), "utf8"), /等待解压超时/);
    // 要求原样打 console.error（[components] 前缀）。
    assert.ok(
      capture.lines.some((line) => line.startsWith("[components] 等待解压超时")),
      `缺少超时 console.error，实际输出：${capture.lines.join(" | ")}`,
    );
    // 解压 promise 本身仍未收尾，状态是 running（超时只降级，不伪造 settled）。
    assert.equal(mod.componentExtractionSettled(), false);
    let runSettled = false;
    run.then(() => {
      runSettled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(runSettled, false, "超时不应把未完成的解压 promise 当成已完成");
  } finally {
    capture.restore();
    rmSync(componentsRoot, { recursive: true, force: true });
    rmSync(resourcesPath, { recursive: true, force: true });
  }
});

test("locked：被别的实例锁住的组件不算 ready，日志写明组件名与持锁 pid", async () => {
  const componentsRoot = makeTempDir("locked-root");
  const resourcesPath = makeTempDir("locked-res");
  writeArchive(resourcesPath, "sidecar-archives", "python");
  writeLock(componentsRoot, "python", 987654);
  const fakeWorker = createFakeWorker();
  const capture = captureConsole();
  try {
    const mod = await loadModule();
    const run = mod.startComponentExtraction(componentsRoot, {
      packaged: true,
      resourcesPath,
      spawnWorker: () => fakeWorker,
    });
    setImmediate(() => {
      fakeWorker.emit("message", {
        type: "done",
        resources: { extracted: [], skipped: [], locked: [], failed: [] },
        sidecars: { extracted: [], skipped: [], locked: ["python"], failed: [] },
        failures: [],
      });
    });

    const result = await run;
    assert.equal(result.ready, false);
    assert.equal(result.status, "failed");
    assert.deepEqual(result.locked, ["python"]);
    const logText = capture.lines.join("\n");
    assert.match(logText, /python/);
    assert.match(logText, /pid=987654/);
    assert.match(logText, /另一实例正在解压/);
    // locked 组件要留失败记录，不能只在内存里"跳过"。
    assert.equal(existsSync(statePath(componentsRoot, "python", "failed")), true);
    assert.match(readFileSync(statePath(componentsRoot, "python", "failed"), "utf8"), /另一实例正在解压 python/);
  } finally {
    capture.restore();
    rmSync(componentsRoot, { recursive: true, force: true });
    rmSync(resourcesPath, { recursive: true, force: true });
  }
});

test("上一轮整体失败留下的聚合记录：本轮组件全部就位后不再判失败", async () => {
  const componentsRoot = makeTempDir("stale-aggregate-root");
  const resourcesPath = makeTempDir("stale-aggregate-res");
  writeArchive(resourcesPath, "sidecar-archives", "python");
  writeDone(componentsRoot, "python");
  mkdirSync(path.join(componentsRoot, ".extract-state"), { recursive: true });
  writeFileSync(
    statePath(componentsRoot, "resource-archives", "failed"),
    `${new Date().toISOString()}\nRecorder resources appeared during extraction\n`,
    "utf8",
  );
  const fakeWorker = createFakeWorker();
  const capture = captureConsole();
  try {
    const mod = await loadModule();
    const run = mod.startComponentExtraction(componentsRoot, {
      packaged: true,
      resourcesPath,
      spawnWorker: () => fakeWorker,
    });
    setImmediate(() => {
      fakeWorker.emit("message", {
        type: "done",
        resources: { extracted: [], skipped: [], locked: [], failed: [] },
        sidecars: { extracted: [], skipped: [], locked: [], failed: [] },
        failures: [],
      });
    });

    const result = await run;

    assert.equal(result.ready, true);
    assert.equal(result.status, "ready");
    assert.deepEqual(result.failures, []);
    assert.equal(existsSync(statePath(componentsRoot, "resource-archives", "failed")), false);
    assert.equal(mod.getComponentExtractionState().ready, true);
  } finally {
    capture.restore();
    rmSync(componentsRoot, { recursive: true, force: true });
    rmSync(resourcesPath, { recursive: true, force: true });
  }
});

test("失败落盘：worker 回传失败但没写标记时，主进程补写 .failed 且 ready=false", async () => {
  const componentsRoot = makeTempDir("failed-root");
  const resourcesPath = makeTempDir("failed-res");
  writeArchive(resourcesPath, "sidecar-archives", "python");
  const fakeWorker = createFakeWorker();
  const capture = captureConsole();
  try {
    const mod = await loadModule();
    const run = mod.startComponentExtraction(componentsRoot, {
      packaged: true,
      resourcesPath,
      spawnWorker: () => fakeWorker,
    });
    setImmediate(() => {
      fakeWorker.emit("message", {
        type: "done",
        resources: { extracted: [], skipped: [], locked: [], failed: [] },
        sidecars: {
          extracted: [],
          skipped: [],
          locked: [],
          failed: [{ name: "python", message: "解压失败（磁盘满）：ENOSPC" }],
        },
        failures: [{ name: "python", at: "2026-10-19T02:00:00.000Z", message: "解压失败（磁盘满）：ENOSPC" }],
      });
    });

    const result = await run;
    assert.equal(result.ready, false);
    assert.equal(result.status, "failed");
    assert.deepEqual(result.failures.map((item) => item.name), ["python"]);
    const failureFile = statePath(componentsRoot, "python", "failed");
    assert.equal(existsSync(failureFile), true);
    const content = readFileSync(failureFile, "utf8");
    assert.match(content, /磁盘满/);
    assert.match(content, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/m, "首行应当是落盘时间");
  } finally {
    capture.restore();
    rmSync(componentsRoot, { recursive: true, force: true });
    rmSync(resourcesPath, { recursive: true, force: true });
  }
});

test("worker 非 0 退出：没有 done 也要写 .failed 并判 not-ready", async () => {
  const componentsRoot = makeTempDir("exit-root");
  const resourcesPath = makeTempDir("exit-res");
  writeArchive(resourcesPath, "sidecar-archives", "python");
  const fakeWorker = createFakeWorker();
  const capture = captureConsole();
  try {
    const mod = await loadModule();
    const run = mod.startComponentExtraction(componentsRoot, {
      packaged: true,
      resourcesPath,
      spawnWorker: () => fakeWorker,
    });
    setImmediate(() => {
      fakeWorker.stderr.emit("data", "Error: worker 崩溃\n");
      fakeWorker.emit("exit", 1, null);
    });

    const result = await mod.waitForComponentExtraction({ timeoutMs: 5000 });
    assert.equal(result.ready, false);
    assert.equal(result.status, "failed");
    const content = readFileSync(statePath(componentsRoot, "python", "failed"), "utf8");
    assert.match(content, /worker 退出 code=1/);
  } finally {
    capture.restore();
    rmSync(componentsRoot, { recursive: true, force: true });
    rmSync(resourcesPath, { recursive: true, force: true });
  }
});

test("正常路径：期望组件都有 .done 时 ready=true，日志格式不变", async () => {
  const componentsRoot = makeTempDir("ready-root");
  const resourcesPath = makeTempDir("ready-res");
  writeArchive(resourcesPath, "sidecar-archives", "python");
  writeArchive(resourcesPath, "resource-archives", "presets");
  writeDone(componentsRoot, "python");
  writeDone(componentsRoot, "presets");
  const fakeWorker = createFakeWorker();
  const capture = captureConsole();
  try {
    const mod = await loadModule();
    mod.startComponentExtraction(componentsRoot, {
      packaged: true,
      resourcesPath,
      spawnWorker: () => fakeWorker,
    });
    setImmediate(() => {
      fakeWorker.emit("message", {
        type: "done",
        resources: { extracted: ["presets"], skipped: [], locked: [], failed: [] },
        sidecars: { extracted: ["python"], skipped: [], locked: [], failed: [] },
        failures: [],
      });
    });

    // 默认超时 10 分钟，但解压一收尾就应当立刻拿到结果。
    const result = await mod.waitForComponentExtraction();
    assert.equal(result.ready, true);
    assert.equal(result.status, "ready");
    assert.deepEqual(result.failures, []);
    assert.deepEqual(result.locked, []);
    const state = mod.getComponentExtractionState();
    assert.equal(state.status, "ready");
    assert.equal(state.ready, true);
    assert.equal(state.timeoutAt, 0);
    // 正常路径不产出任何 .failed。
    const stateDir = path.join(componentsRoot, ".extract-state");
    assert.deepEqual(readdirSync(stateDir).filter((entry) => entry.endsWith(".failed")), []);
    // 状态行保持原格式：ready 耗时 Xs，worker=true，resources=... sidecars=...
    assert.ok(
      capture.lines.some((line) => /^\[components\] ready 耗时 \d+\.\ds，worker=true，resources=/.test(line)),
      `状态行格式变了：${capture.lines.join(" | ")}`,
    );
  } finally {
    capture.restore();
    rmSync(componentsRoot, { recursive: true, force: true });
    rmSync(resourcesPath, { recursive: true, force: true });
  }
});
