import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";

const prepareFeedbackStaging = mock(async (_requestId: string) => undefined);
const addFeedbackImage = mock(async (_requestId: string, _name: string, _bytes: ArrayBuffer) => undefined);
const addPermissionDecisions = mock(async () => undefined);
const addExceptionContext = mock(async (_requestId: string, _context: unknown) => undefined);
const addFeedbackConversationLog = mock(async () => undefined);
const clearFeedbackRequestId = mock(() => undefined);
const submitFeedbackReportRequest = mock(async () => ({
  ok: true as const,
  mode: "upload" as const,
  fileName: "MobileWork-logs.zip",
}));

class FeedbackReportIpcError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "FeedbackReportIpcError";
    this.code = code;
  }
}

// 只替换 IPC 客户端；其余依赖用真实实现（本文件用不到它们的副作用），
// 避免 mock 泄漏到同一进程里的其他测试文件。
mock.module("./feedback-report-client", () => ({
  FeedbackReportIpcError,
  prepareFeedbackStaging,
  addFeedbackImage,
  addPermissionDecisions,
  addExceptionContext,
  addFeedbackConversationLog,
  clearFeedbackRequestId,
  submitFeedbackReportRequest,
}));

const { runIssueReportSubmit } = await import("./run-issue-report-submit");

afterAll(() => {
  mock.restore();
});

const exceptionContext = {
  schema: "mobilework-feedback-exception/v1" as const,
  sessionId: "ses_abc123",
  workspaceId: "ws-001",
  turnKey: "msg_009",
  state: "failure" as const,
  identity: "modelApiStatusFailed",
  code: "MW104050006",
  traceId: "trace-1",
  httpStatus: 502,
  retryAttempt: 2,
  origin: "upstream" as const,
  occurredAt: 1761600000000,
};

const baseInput = {
  requestId: "req-1",
  content: "异常上报",
  mode: "upload" as const,
  includeRuntimeLogs: false,
  includeConversationLogs: false,
  images: [],
  sessions: [],
};

describe("一键上报的异常现场投递", () => {
  beforeEach(() => {
    addExceptionContext.mockClear();
    submitFeedbackReportRequest.mockClear();
  });

  test("有片段时先投递现场再提交", async () => {
    await runIssueReportSubmit({ ...baseInput, exceptionContext });
    expect(addExceptionContext).toHaveBeenCalledWith("req-1", exceptionContext);
    expect(submitFeedbackReportRequest).toHaveBeenCalledTimes(1);
  });

  test("没有片段时不投递", async () => {
    await runIssueReportSubmit(baseInput);
    expect(addExceptionContext).not.toHaveBeenCalled();
    expect(submitFeedbackReportRequest).toHaveBeenCalledTimes(1);
  });

  test("片段被主进程拒绝时终止上传（BR-12）", async () => {
    addExceptionContext.mockImplementationOnce(async () => {
      throw new FeedbackReportIpcError("invalid_exception_context", "bad");
    });
    await expect(
      runIssueReportSubmit({ ...baseInput, exceptionContext }),
    ).rejects.toMatchObject({ code: "invalid_exception_context" });
    expect(submitFeedbackReportRequest).not.toHaveBeenCalled();
  });
});
