import { describe, expect, test } from "bun:test";

import { OpenworkServerError } from "./openwork-server";
import { OpencodeRequestError } from "./opencode";
import {
  engineEndpointKey,
  isTransientRequestFailure,
  recordRuntimeRequestOutcome,
  runtimePhaseForHttpStatus,
  serverEndpointKey,
  setRuntimeAvailabilityRecorder,
} from "./runtime-availability";

describe("isTransientRequestFailure（瞬态/业务判定 SSOT）", () => {
  test("openwork-server 传输类状态码判瞬态", () => {
    for (const status of [408, 502, 503, 504]) {
      expect(isTransientRequestFailure(new OpenworkServerError(status, "x", "boom"))).toBe(true);
    }
  });

  test("openwork-server 业务类状态码不判瞬态", () => {
    for (const status of [400, 401, 403, 404, 409, 500]) {
      expect(isTransientRequestFailure(new OpenworkServerError(status, "x", "boom"))).toBe(false);
    }
  });

  test("稳定的超时错误 name 判瞬态（与 openwork-server 契约钉死）", () => {
    const error = new OpenworkServerError(504, "request_timeout", "请求超时");
    error.name = "OpenworkRequestTimeoutError";
    expect(isTransientRequestFailure(error)).toBe(true);
    const timeout = new Error("请求超时，请稍后重试");
    timeout.name = "TimeoutError";
    expect(isTransientRequestFailure(timeout)).toBe(true);
  });

  test("本地化文案的超时错误不靠子串识别（语言无关）", () => {
    expect(isTransientRequestFailure(new Error("请求超时，请稍后重试"))).toBe(false);
    expect(isTransientRequestFailure(new Error("Request timed out"))).toBe(false);
  });

  test("opencode 引擎错误：无 HTTP 应答（status 0）与瞬态状态码判瞬态", () => {
    expect(isTransientRequestFailure(new OpencodeRequestError("fetch failed", 0, {}))).toBe(true);
    expect(isTransientRequestFailure(new OpencodeRequestError("bad gateway", 502, {}))).toBe(true);
    expect(isTransientRequestFailure(new OpencodeRequestError("not found", 404, {}))).toBe(false);
    expect(isTransientRequestFailure(new OpencodeRequestError("internal", 500, {}))).toBe(false);
  });

  test("非对象与普通错误判非瞬态", () => {
    expect(isTransientRequestFailure(undefined)).toBe(false);
    expect(isTransientRequestFailure(null)).toBe(false);
    expect(isTransientRequestFailure("failed to fetch")).toBe(false);
    expect(isTransientRequestFailure(new Error("anything"))).toBe(false);
  });
});

describe("runtimePhaseForHttpStatus（HTTP 状态 → 可用性证据）", () => {
  test("2xx/3xx → success", () => {
    expect(runtimePhaseForHttpStatus(200)).toBe("success");
    expect(runtimePhaseForHttpStatus(204)).toBe("success");
    expect(runtimePhaseForHttpStatus(302)).toBe("success");
  });

  test("瞬态状态码 → transient-failure", () => {
    for (const status of [408, 502, 503, 504]) {
      expect(runtimePhaseForHttpStatus(status)).toBe("transient-failure");
    }
  });

  test("业务状态码 → business-failure（运行时应答即存活证据）", () => {
    expect(runtimePhaseForHttpStatus(401)).toBe("business-failure");
    expect(runtimePhaseForHttpStatus(404)).toBe("business-failure");
    expect(runtimePhaseForHttpStatus(500)).toBe("business-failure");
  });
});

describe("端点键", () => {
  test("引擎键含 directory，区分同端口的工作区实例", () => {
    expect(
      engineEndpointKey({ baseUrl: "http://127.0.0.1:1/", directory: "/ws/a/opencode" }),
    ).toBe("http://127.0.0.1:1|/ws/a/opencode");
    expect(
      engineEndpointKey({ baseUrl: "http://127.0.0.1:1", directory: "/ws/b/opencode" }),
    ).not.toBe(
      engineEndpointKey({ baseUrl: "http://127.0.0.1:1", directory: "/ws/a/opencode" }),
    );
    expect(engineEndpointKey({ baseUrl: "http://127.0.0.1:1", directory: null })).toBe(
      engineEndpointKey({ baseUrl: "http://127.0.0.1:1" }),
    );
  });

  test("服务端键取 origin（完整 URL 与裸 origin 同键）", () => {
    expect(serverEndpointKey("http://127.0.0.1:2/")).toBe("http://127.0.0.1:2");
    expect(serverEndpointKey("http://127.0.0.1:2/workspace/ws-1/sessions?x=1")).toBe(
      "http://127.0.0.1:2",
    );
  });
});

describe("记录器", () => {
  test("默认 no-op；安装后收到带时间戳的上报；卸载后停止", () => {
    const outcomes: unknown[] = [];
    setRuntimeAvailabilityRecorder((outcome) => outcomes.push(outcome));
    recordRuntimeRequestOutcome("key", "success");
    setRuntimeAvailabilityRecorder(undefined);
    recordRuntimeRequestOutcome("key", "transient-failure");

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ endpointKey: "key", phase: "success" });
    expect((outcomes[0] as { at: number }).at).toBeGreaterThan(0);
  });
});
