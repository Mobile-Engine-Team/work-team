import { describe, expect, test } from "bun:test";

import { resolveMobileWorkError } from "../../shared/errors/mobilework-error";
import {
  abortFailureRecord,
  presentationFailureRecord,
  sessionFailureExceptionContext,
} from "./session-failure";

const session = { workspaceId: "ws-001", sessionId: "ses_abc123" };

describe("一键上报的异常现场片段", () => {
  test("失败卡带出码、HTTP 状态、重试次数、追踪编号与轮次", () => {
    const presentation = {
      ...resolveMobileWorkError("modelApiStatusFailed"),
      httpStatus: 502,
      traceId: "trace-1",
    };
    const record = presentationFailureRecord(presentation, "trace-1", {
      retryAttempt: 3,
      occurredAt: 1761600000000,
    });
    expect(sessionFailureExceptionContext({ record, session, turnKey: "msg_009" })).toEqual({
      schema: "mobilework-feedback-exception/v1",
      sessionId: "ses_abc123",
      workspaceId: "ws-001",
      turnKey: "msg_009",
      state: "failure",
      identity: "modelApiStatusFailed",
      code: "MW104050006",
      traceId: "trace-1",
      httpStatus: 502,
      retryAttempt: 3,
      origin: "upstream",
      occurredAt: 1761600000000,
    });
  });

  test("中止卡没有码与 HTTP 状态，归 client，轮次缺省退回会话 id", () => {
    const record = abortFailureRecord("user-stop", "trace-2", { occurredAt: 1761600000001 });
    const context = sessionFailureExceptionContext({ record, session });
    expect(context?.code).toBeNull();
    expect(context?.httpStatus).toBeNull();
    expect(context?.retryAttempt).toBeNull();
    expect(context?.origin).toBe("client");
    expect(context?.turnKey).toBe("ses_abc123");
  });

  test("没有会话上下文时不带片段", () => {
    const record = abortFailureRecord("user-stop");
    expect(sessionFailureExceptionContext({ record, session: null })).toBeNull();
  });

  test("片段字段不合法时返回 null，不静默伪造", () => {
    const record = presentationFailureRecord(resolveMobileWorkError("networkDns"), "trace with space");
    expect(sessionFailureExceptionContext({ record, session, turnKey: "msg_001" })).toBeNull();
  });
});
