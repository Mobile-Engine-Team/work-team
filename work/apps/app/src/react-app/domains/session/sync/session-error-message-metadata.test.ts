import { describe, expect, test } from "bun:test";

import { resolveMobileWorkError } from "../../shared/errors/mobilework-error";
import {
  createSessionErrorUIMessage,
  parseSessionFailureMetadata,
} from "./usechat-adapter";

function failureOf(message: ReturnType<typeof createSessionErrorUIMessage>) {
  for (const part of message.parts) {
    if (part.type === "text") {
      return parseSessionFailureMetadata(part.providerMetadata?.sessionFailure);
    }
  }
  return null;
}

describe("合成错误消息的卡片元数据", () => {
  test("没有错误身份的纯文本错误不挂卡片元数据（继续走原有红卡）", () => {
    expect(failureOf(createSessionErrorUIMessage("turn-1", "Session failed"))).toBeNull();
  });

  test("注册表身份按目录定态，并固化追踪编号", () => {
    const failure = failureOf(createSessionErrorUIMessage(
      "turn-2",
      resolveMobileWorkError("sessionNetworkTimeout"),
    ));
    expect(failure?.identity).toBe("sessionNetworkTimeout");
    expect(failure?.state).toBe("timeout");
    expect(failure?.traceId).toBeTruthy();
  });

  test("没有原因的中止按 A4 兜底，不误报成用户停止", () => {
    const failure = failureOf(createSessionErrorUIMessage("turn-3", "已中止", { aborted: true }));
    expect(failure?.identity).toBe("sessionInterrupted");
    expect(failure?.state).toBe("abort");
    expect(failure?.abortReason).toBe("app-exit-or-engine-restart");
  });

  test("显式中止原因覆盖默认值", () => {
    const failure = failureOf(createSessionErrorUIMessage("turn-4", "已中止", {
      aborted: true,
      failure: { abortReason: "user-stop" },
    }));
    expect(failure?.identity).toBe("sessionUserStopped");
    expect(failure?.abortReason).toBe("user-stop");
  });

  test("重试期间的瞬态诊断保留 transient 标记", () => {
    const failure = failureOf(createSessionErrorUIMessage(
      "turn-5",
      resolveMobileWorkError("sessionRetryNetworkOk"),
      { failure: { transient: true } },
    ));
    expect(failure?.transient).toBe(true);
  });

  test("上报事实随消息固化：HTTP 状态、重试次数与发生时间", () => {
    const presentation = {
      ...resolveMobileWorkError("modelApiStatusFailed"),
      httpStatus: 503,
    };
    const failure = failureOf(createSessionErrorUIMessage("turn-6", presentation, {
      created: 1761600000000,
      failure: { retryAttempt: 4 },
    }));
    expect(failure?.httpStatus).toBe(503);
    expect(failure?.retryAttempt).toBe(4);
    expect(failure?.occurredAt).toBe(1761600000000);
  });
});
