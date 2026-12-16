import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  createMobileWorkIpcErrorBody,
  isMobileWorkIpcErrorBody,
  MOBILEWORK_IPC_ERROR_DEFINITIONS,
} from "@openwork/types/ipc-errors";
import {
  canHandle,
  createDigitalEmployeeDispatch,
  DIGITAL_EMPLOYEE_IPC_ENDPOINT_PREFIX,
  handle,
} from "./dispatch.mjs";
import { DigitalEmployeeError } from "./errors.mjs";
import { getCurrentDigitalEmployeeTraceId } from "./trace-context.mjs";
import {
  failure as createDigitalEmployeeIpcFailure,
  success as createDigitalEmployeeIpcSuccess,
} from "./transport-contract.mjs";

describe("digital employee dispatch", () => {
  // 场景：全局 IPC 只按命名空间把具体数智员工 action 交给本模块，空 action 和相似前缀不接管。
  it("identifies digital employee IPC endpoints by namespace", () => {
    assert.equal(DIGITAL_EMPLOYEE_IPC_ENDPOINT_PREFIX, "digitalEmployee:");
    assert.equal(canHandle("digitalEmployee:list"), true);
    assert.equal(canHandle("digitalEmployee:"), false);
    assert.equal(canHandle("digitalEmployees:list"), false);
    assert.equal(canHandle(null), false);
  });

  // 场景：handle 直接进入统一 dispatch；路由只有 default 时返回带请求 trace 的标准错误体。
  it("routes unmatched endpoints through the default action", async () => {
    const result = await handle(
      "digitalEmployee:list",
      { page: 1 },
      null,
      { traceId: "trace-default-route" },
    );

    assert.equal(result.ok, false);
    assert.ok(isMobileWorkIpcErrorBody(result.error));
    assert.equal(result.error.traceId, "trace-default-route");
    assert.match(result.error.diagnosticMessage, /Unknown mobilework action/);
  });

  // 场景：路由成功返回时，dispatch 原样转发 action/payload，并在调用期间绑定和结束后清理请求 trace。
  it("forwards action and payload and preserves the request trace", async () => {
    const success = createDigitalEmployeeIpcSuccess({ value: 42 });
    let observedTraceId;
    const dispatch = createDigitalEmployeeDispatch({
      routeAction: async (action, payload) => {
        assert.equal(action, "employee:list");
        assert.deepEqual(payload, { page: 1 });
        observedTraceId = getCurrentDigitalEmployeeTraceId();
        return success;
      },
    });

    const result = await dispatch("employee:list", { page: 1 }, null, { traceId: "trace-success" });

    assert.equal(result, success);
    assert.equal(observedTraceId, "trace-success");
    assert.equal(getCurrentDigitalEmployeeTraceId(), null);
  });

  // 场景：routeAction 返回裸值或未声明字段时，dispatch 将其视为契约错误并返回标准 IPC 失败。
  it("rejects route results outside the response envelope", async () => {
    let callCount = 0;
    const dispatch = createDigitalEmployeeDispatch({
      routeAction: async () => callCount++ === 0 ? undefined : { ok: true, value: 42 },
    });

    for (const traceId of ["trace-undefined", "trace-extra-field"]) {
      const result = await dispatch("employee:list", {}, null, { traceId });
      assert.equal(result.ok, false);
      assert.equal(isMobileWorkIpcErrorBody(result.error), true);
      assert.equal(result.error.traceId, traceId);
      assert.match(result.error.diagnosticMessage, /must return a valid IPC response/);
    }
  });

  // 场景：路由分别抛出底层异常和返回失败结果时，两条失败路径都转换为携带当前 trace 的标准 IPC 错误体。
  it("normalizes thrown and returned failures with the request trace", async () => {
    const networkError = Object.assign(new Error("offline"), { code: "ECONNRESET" });
    let callCount = 0;
    const dispatch = createDigitalEmployeeDispatch({
      routeAction: async () => {
        if (callCount++ === 0) throw networkError;
        return {
          ok: false,
          error: "platform timed out",
        };
      },
    });

    const thrown = await dispatch("employee:sync", { value: 1n }, null, { traceId: "trace-thrown" });
    const returned = await dispatch("employee:sync", {}, null, { traceId: "trace-returned" });

    assert.equal(thrown.ok, false);
    assert.equal(isMobileWorkIpcErrorBody(thrown.error), true);
    assert.equal(thrown.error.id, "ipcDesktopFailed");
    assert.equal(thrown.error.causeCode, "ipcDesktopFailed");
    assert.equal(thrown.error.diagnosticMessage, "offline");
    assert.equal(thrown.error.traceId, "trace-thrown");
    assert.equal(returned.ok, false);
    assert.equal(isMobileWorkIpcErrorBody(returned.error), true);
    assert.equal(returned.error.id, "ipcDesktopFailed");
    assert.equal(returned.error.code, MOBILEWORK_IPC_ERROR_DEFINITIONS.ipcDesktopFailed.code);
    assert.equal(returned.error.causeCode, "ipcDesktopFailed");
    assert.equal(returned.error.diagnosticMessage, "platform timed out");
    assert.equal(returned.error.retryable, "conditional");
    assert.equal(returned.error.action, "CONTACT_SUPPORT");
    assert.equal(returned.error.traceId, "trace-returned");
  });

  // 场景：routeAction 返回标准失败响应时，同 trace 原样保留，旧 trace 保留诊断并重绑当前请求。
  it("preserves current standard failures and rebinds stale traces", async () => {
    let currentError;
    const staleError = createMobileWorkIpcErrorBody(new Error("stale failure"), {
      traceId: "trace-stale",
    });
    let callCount = 0;
    const dispatch = createDigitalEmployeeDispatch({
      routeAction: async () => {
        if (callCount++ === 0) {
          currentError = createMobileWorkIpcErrorBody(new Error("current failure"), {
            traceId: getCurrentDigitalEmployeeTraceId(),
          });
          return createDigitalEmployeeIpcFailure(currentError);
        }
        return createDigitalEmployeeIpcFailure(staleError);
      },
    });

    const current = await dispatch("employee:sync", {}, null, { traceId: "trace-current" });
    const rebound = await dispatch("employee:sync", {}, null, { traceId: "trace-rebound" });

    assert.equal(current.error, currentError);
    assert.equal(rebound.error.traceId, "trace-rebound");
    assert.equal(rebound.error.diagnosticMessage, "stale failure");
  });

  // 场景：两个并发请求共享同一个预构造领域错误时，各自输出本请求的 trace，且不污染原错误对象。
  it("isolates concurrent request traces for a shared domain error", async () => {
    const prebuilt = new DigitalEmployeeError("shared timeout");
    const dispatch = createDigitalEmployeeDispatch({
      routeAction: async () => {
        await Promise.resolve();
        throw prebuilt;
      },
    });

    const [first, second] = await Promise.all([
      dispatch("employee:sync", {}, null, { traceId: "trace-first" }),
      dispatch("employee:sync", {}, null, { traceId: "trace-second" }),
    ]);

    assert.equal(prebuilt.traceId, null);
    assert.equal(first.error.traceId, "trace-first");
    assert.equal(second.error.traceId, "trace-second");
  });
});
