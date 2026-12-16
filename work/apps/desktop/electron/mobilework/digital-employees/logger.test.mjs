import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import { createFileLog } from "../../file-log.mjs";
import { DigitalEmployeeError } from "./errors.mjs";
import {
  createDigitalEmployeeLogger,
  digitalEmployeeLogger,
  inspectLogValue,
} from "./logger.mjs";
import { runWithDigitalEmployeeTraceContext } from "./trace-context.mjs";

describe("digital employee logger", () => {
  // 场景：复杂日志值完整保留 BigInt 和循环引用，且不会执行不可信 getter 或 custom inspect。
  it("safely inspects complex diagnostic values", () => {
    let getterCalled = false;
    let customInspectCalled = false;
    const value = { count: 10n };
    value.self = value;
    Object.defineProperty(value, "danger", {
      enumerable: true,
      get() {
        getterCalled = true;
        throw new Error("getter must not run");
      },
    });
    value[Symbol.for("nodejs.util.inspect.custom")] = () => {
      customInspectCalled = true;
      throw new Error("custom inspect must not run");
    };

    const output = inspectLogValue(value);

    assert.match(output, /count: 10n/);
    assert.match(output, /self: \[Circular \*1\]/);
    assert.match(output, /danger: \[Getter\]/);
    assert.equal(getterCalled, false);
    assert.equal(customInspectCalled, false);
  });

  // 场景：内部共享 facade 在 fileLog 初始化前保持静默，初始化后写入主进程日志。
  it("uses one internal shared logger backed by the shared file log", () => {
    const originalInfo = console.info;
    const consoleCalls = [];
    console.info = (...args) => consoleCalls.push(args);
    try {
      assert.doesNotThrow(() => digitalEmployeeLogger.info("before file log initialization"));
    } finally {
      console.info = originalInfo;
    }
    assert.equal(consoleCalls.length, 0);
    assert.equal(Object.isFrozen(digitalEmployeeLogger), true);

    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "mobilework-digital-logger-"));
    try {
      const fileLogUrl = new URL("../../file-log.mjs", import.meta.url).href;
      const loggerUrl = new URL("./logger.mjs", import.meta.url).href;
      const script = [
        `import { initSharedFileLog } from ${JSON.stringify(fileLogUrl)};`,
        `import { digitalEmployeeLogger } from ${JSON.stringify(loggerUrl)};`,
        "const fileLog = initSharedFileLog({",
        "  logDir: process.env.MOBILEWORK_LOGGER_TEST_DIR,",
        "  janitorIntervalMs: 0,",
        "});",
        'digitalEmployeeLogger.info("shared logger ready");',
        "fileLog.dispose();",
      ].join("\n");
      const child = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
        encoding: "utf8",
        env: { ...process.env, MOBILEWORK_LOGGER_TEST_DIR: logDir },
      });
      assert.ifError(child.error);
      assert.equal(child.status, 0, child.stderr || child.stdout);

      const output = fs.readFileSync(path.join(logDir, "main.log"), "utf8");
      assert.match(output, /\[digital-employees\] shared logger ready/);
      const sharedLine = output.split("\n").find((line) => line.includes("shared logger ready"));
      assert.doesNotMatch(sharedLine, /\{/);
    } finally {
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  // 场景：文件日志可用时只写一条 main 日志，并原样保留事件和结构化上下文。
  it("writes one raw structured entry to the main file log", () => {
    const calls = [];
    const consoleCalls = [];
    const logger = createDigitalEmployeeLogger({
      fileLog: { log: (...args) => calls.push(args) },
      console: { info: (...args) => consoleCalls.push(args) },
    });

    logger.info("request for user@example.test", {
      token: "secret-token",
      phone: "13812345678",
      path: "/Users/noah/private/config.json",
    });

    assert.equal(calls.length, 1);
    assert.equal(consoleCalls.length, 0);
    assert.equal(calls[0][0], "main");
    assert.equal(calls[0][1], "info");
    assert.equal(calls[0][2][0], "[digital-employees] request for user@example.test");
    assert.deepEqual(calls[0][2][1], {
      token: "secret-token",
      phone: "13812345678",
      path: "/Users/noah/private/config.json",
    });
  });

  // 场景：未提供文件日志时，按日志级别调用对应 console 方法并保留结构化上下文。
  it("uses the matching console method only when file logging is unavailable", () => {
    const calls = [];
    const logger = createDigitalEmployeeLogger({
      console: { warn: (...args) => calls.push(args) },
    });

    logger.warn("platform unavailable", { attempt: 1 });

    assert.deepEqual(calls, [["[digital-employees] platform unavailable", { attempt: 1 }]]);
  });

  // 场景：trace 上下文存在时，日志前缀携带当前 traceId；结构化上下文覆盖旧值，纯文字日志不追加 JSON。
  it("adds the current trace id without wrapping text-only logs", () => {
    const calls = [];
    const logger = createDigitalEmployeeLogger({
      fileLog: { log: (...args) => calls.push(args) },
    });

    runWithDigitalEmployeeTraceContext("trace-logger", () => {
      logger.info("request", { traceId: "stale-trace", item: 1 });
      logger.debug("request without details");
    });

    assert.equal(calls[0][2][0], "[digital-employees] [trace-logger] request");
    assert.deepEqual(calls[0][2][1], { traceId: "trace-logger", item: 1 });
    assert.deepEqual(calls[1][2], [
      "[digital-employees] [trace-logger] request without details",
    ]);
  });

  // 场景：普通 Error 包装 DigitalEmployeeError 时，逐层向输出端传递原始 Error 和 cause 标签。
  it("passes wrapped domain errors to the sink as a cause chain", () => {
    const calls = [];
    const logger = createDigitalEmployeeLogger({
      fileLog: { log: (...args) => calls.push(args) },
    });

    runWithDigitalEmployeeTraceContext("trace-error", () => {
      const domainError = new DigitalEmployeeError(
        "inner failure for user@example.test at /private/tmp/secret.txt",
      );
      const error = new Error("outer ordinary failure", { cause: domainError });
      logger.error("operation failed", error);
    });

    assert.equal(
      calls[0][2][0],
      "[digital-employees] [trace-error] operation failed",
    );
    const [, outerError, causeLabel, domainError] = calls[0][2];
    assert.equal(outerError instanceof Error, true);
    assert.equal(outerError.message, "outer ordinary failure");
    assert.equal(causeLabel, "\nCaused by:");
    assert.equal(domainError instanceof DigitalEmployeeError, true);
    assert.equal(
      domainError.message,
      "inner failure for user@example.test at /private/tmp/secret.txt",
    );
    assert.equal(calls[0][2].length, 4);
  });

  // 场景：真实 file-log 将格式化后的异常链按多行 stack 写入 main.log，而不是转成单行 JSON。
  it("writes readable multiline errors to the real main log", () => {
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "mobilework-digital-error-log-"));
    const fileLog = createFileLog({ logDir, janitorIntervalMs: 0 });
    try {
      const logger = createDigitalEmployeeLogger({ fileLog });
      runWithDigitalEmployeeTraceContext("trace-file", () => {
        const domainError = new DigitalEmployeeError("inner domain failure");
        logger.error(
          "file error probe",
          new Error("outer file failure", { cause: domainError }),
        );
      });

      const output = fs.readFileSync(path.join(logDir, "main.log"), "utf8");
      assert.match(
        output,
        /\[ERROR\] \[main\] \[digital-employees\] \[trace-file\] file error probe Error: outer file failure\n/,
      );
      assert.match(output, /\n\s+at .*logger\.test\.mjs/);
      assert.match(output, /\nCaused by: DigitalEmployeeError: inner domain failure\n/);
      assert.doesNotMatch(output, /Diagnostics:/);
      assert.doesNotMatch(output, /\{"name":"Error"/);
    } finally {
      fileLog.dispose();
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  });

  // 场景：选中的文件日志输出端抛错时，诊断链路保持 fail-silent，且不回退重复写 console。
  it("never throws when the selected sink fails", () => {
    let consoleCalled = false;
    const logger = createDigitalEmployeeLogger({
      fileLog: { log: () => { throw new Error("disk failed"); } },
      console: { error: () => { consoleCalled = true; } },
    });

    assert.doesNotThrow(() => logger.error("failed"));
    assert.equal(consoleCalled, false);
  });
});
