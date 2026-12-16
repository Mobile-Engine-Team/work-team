import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MOBILEWORK_RUNTIME_ERROR_DEFINITIONS,
  tagMobileWorkRuntimeError,
} from "./runtime-errors.mjs";

function expectTagged(error, errorId, causeCode, platform = "darwin") {
  const tagged = tagMobileWorkRuntimeError(error, { platform });
  assert.equal(tagged, error);
  assert.equal(Reflect.get(tagged, "errorId"), errorId);
  assert.equal(Reflect.get(tagged, "errorCode"), MOBILEWORK_RUNTIME_ERROR_DEFINITIONS[errorId].code);
  assert.equal(Reflect.get(tagged, "causeCode"), causeCode);
}

test("识别直接、嵌套和已包装的 ENOMEM", () => {
  expectTagged(Object.assign(new Error("spawn failed"), { code: "ENOMEM" }), "engineOutOfMemory", "ENOMEM");
  expectTagged(new Error("spawn failed", { cause: Object.assign(new Error("kernel failure"), { code: "ENOMEM" }) }), "engineOutOfMemory", "ENOMEM");
  expectTagged(Object.assign(new Error("workspace initialization failed"), { causeCode: "ENOMEM" }), "engineOutOfMemory", "ENOMEM");
});

test("识别明确的 V8、Bun 与系统内存分配失败诊断", () => {
  expectTagged(new Error("FATAL ERROR: Reached heap limit"), "engineOutOfMemory", "OUT_OF_MEMORY");
  expectTagged(new Error("JavaScript heap out of memory"), "engineOutOfMemory", "OUT_OF_MEMORY");
  expectTagged(new Error("Bun failed\npanic: Out of memory"), "engineOutOfMemory", "OUT_OF_MEMORY");
  expectTagged(new Error("Bun failed\nerror.OutOfMemory"), "engineOutOfMemory", "OUT_OF_MEMORY");
  expectTagged(new Error("Cannot allocate memory"), "engineOutOfMemory", "OUT_OF_MEMORY");
  expectTagged(new Error("error: ENOMEM: not enough memory, uv_spawn"), "engineOutOfMemory", "OUT_OF_MEMORY");
});

test("仅在 Windows 识别 STATUS_NO_MEMORY 退出码", () => {
  expectTagged(new Error("exited with code -1073741801"), "engineOutOfMemory", "STATUS_NO_MEMORY", "win32");
  expectTagged(new Error("exited with code 3221225495"), "engineOutOfMemory", "STATUS_NO_MEMORY", "win32");
  expectTagged(new Error("fatal 0xC0000017"), "engineOutOfMemory", "STATUS_NO_MEMORY", "win32");
  assert.equal(Reflect.get(tagMobileWorkRuntimeError(new Error("exited with code -1073741801"), { platform: "linux" }), "errorId"), undefined);
});

test("识别权限不足的结构化错误码与中英文诊断", () => {
  expectTagged(Object.assign(new Error("spawn failed"), { code: "EACCES" }), "enginePermissionDenied", "EACCES");
  expectTagged(new Error("spawn failed", { cause: Object.assign(new Error(" denied"), { code: "EPERM" }) }), "enginePermissionDenied", "EPERM");
  expectTagged(new Error("Permission denied"), "enginePermissionDenied", "PERMISSION_DENIED");
  expectTagged(new Error("Access is denied"), "enginePermissionDenied", "PERMISSION_DENIED");
});

test("启动预算超时只由结构化超时事实分类", () => {
  expectTagged(Object.assign(new Error("startup budget exhausted"), { startupTimeout: true }), "engineStartTimeout", "STARTUP_TIMEOUT");
  assert.equal(Reflect.get(tagMobileWorkRuntimeError(new Error("Timeout waiting for OpenCode server after 120000ms")), "errorId"), undefined);
});

test("退出码 137 严格依据退出元数据，其他非零退出单独分类", () => {
  expectTagged(Object.assign(new Error("process exited"), { exitCode: 137 }), "engineStartTerminated", "PROCESS_EXIT_137");
  expectTagged(Object.assign(new Error("process exited"), { exitCode: 134 }), "engineProcessExited", "PROCESS_EXIT");
  assert.equal(Reflect.get(tagMobileWorkRuntimeError(new Error("OpenCode server exited with code 137, signal SIGKILL")), "errorId"), undefined);
  assert.equal(Reflect.get(tagMobileWorkRuntimeError(Object.assign(new Error("killed"), { exitCode: null, signal: "SIGKILL" })), "errorId"), undefined);
});

test("已有细分错误身份不被重复分类覆盖", () => {
  const error = Object.assign(new Error("JavaScript heap out of memory"), {
    errorId: "engineStartFailed",
  });
  tagMobileWorkRuntimeError(error);
  assert.equal(error.errorId, "engineStartFailed");
  assert.equal(error.errorCode, undefined);
});

test("普通启动错误不猜测为内存不足或权限不足", () => {
  for (const diagnostic of ["spawn mobile-coder-host ENOENT", "the configured memory limit is out of range", "unknown ENOMEMORY setting"]) {
    const error = new Error(diagnostic);
    assert.equal(tagMobileWorkRuntimeError(error), error);
    assert.equal(Reflect.get(error, "errorId"), undefined, diagnostic);
  }
});
