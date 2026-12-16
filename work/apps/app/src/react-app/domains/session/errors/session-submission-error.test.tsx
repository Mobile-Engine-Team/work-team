/** @jsxImportSource react */
import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { OpenworkServerError } from "@/app/lib/openwork-server";
import { t } from "@/i18n";
import { MobileWorkErrorDisplay } from "../../shared/errors/mobilework-error-display";
import { MobileWorkPresentationError, resolveMobileWorkError, withDiagnosticMetadata } from "../../shared/errors/mobilework-error";
import { useSessionActivityStore } from "../status/session-activity-store";
import { describeSessionError, resolveSessionSubmissionError } from "./session-error-classifier";

afterEach(() => useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} }));

test("提交失败卡显示服务端错误身份、描述和脱敏诊断", () => {
  const failure = new OpenworkServerError(502, "skills_verification_failed", "cannot load skill for person@example.test", undefined, {
    causeCode: "skills_verification_failed", traceId: "trace-submit-1",
  });
  const error = resolveSessionSubmissionError(failure);
  expect(error.code).toBe(failure.code);
  expect(error.causeCode).toBe("skills_verification_failed");
  expect(error.traceId).toBe("trace-submit-1");
  const html = renderToStaticMarkup(<MobileWorkErrorDisplay error={error} variant="standard" showDiagnosticDetails />);
  expect(html).toContain(error.code);
  expect(html).toContain(error.description);
  expect(html).toContain(t("errors.diagnostics.details"));
  expect(html).toContain("trace-submit-1");
  expect(html).toContain("cannot load skill");
  expect(html).not.toContain("person@example.test");
  expect(html).not.toContain(t("session.run_aborted"));
});

test("SDK 序列化错误与已有展示错误均保留可诊断信息", () => {
  const serialized = new Error(JSON.stringify({ name: "APICallError", data: { message: "connect ECONNREFUSED", causeCode: "ECONNREFUSED", traceId: "trace-sdk" } }));
  const error = resolveSessionSubmissionError(serialized);
  expect(error.id).toBe("networkRefused");
  expect(error.traceId).toBe("trace-sdk");
  expect(error.diagnosticMessage).toContain("ECONNREFUSED");
  const presentation = withDiagnosticMetadata(resolveMobileWorkError("sessionFailed"), { message: "unknown failure", causeCode: "unknown_case" });
  expect(resolveSessionSubmissionError(new MobileWorkPresentationError(presentation))).toBe(presentation);
  expect(resolveSessionSubmissionError(new Error("unknown failure")).diagnosticMessage).toBe("unknown failure");
  expect(describeSessionError({ name: "MessageAbortedError", data: { message: "Aborted" } })).toBe(t("session.run_aborted"));
});

test("提交诊断在空闲轮询与页面重挂载后保留，新一轮或清除错误时消失", () => {
  const store = useSessionActivityStore.getState();
  const error = resolveSessionSubmissionError(new Error("submission failed"));
  store.setError("ws", "ses", error.title, error);
  store.applyPolledActivity("ws", new Set(), new Set());
  expect(useSessionActivityStore.getState().recordsByWorkspaceId.ws?.ses?.errorPresentation).toEqual(error);
  store.beginRun("ws", "ses", "next-message");
  expect(useSessionActivityStore.getState().recordsByWorkspaceId.ws?.ses?.errorPresentation).toBeNull();
  store.setError("ws", "ses", error.title, error);
  store.clearError("ws", "ses");
  expect(useSessionActivityStore.getState().recordsByWorkspaceId.ws?.ses?.errorPresentation).toBeNull();
});
