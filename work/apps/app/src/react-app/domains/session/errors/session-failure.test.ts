import { describe, expect, test } from "bun:test";

import { FEEDBACK_CONTENT_MAX_LENGTH } from "@/react-app/domains/settings/mobilework/lib/feedback-report-client";

import { buildReportPrefill } from "../../shared/errors/mobilework-error-diagnostics";
import { resolveMobileWorkError } from "../../shared/errors/mobilework-error";
import {
  abortFailureRecord,
  failurePrimaryAction,
  failureSecondaryActions,
  dismissesFailureCardOnClick,
  planSessionFailureSlot,
  presentationFailureRecord,
  resolveSessionFailure,
} from "./session-failure";

describe("会话异常记录", () => {
  test("注册表身份直接带出码、标题、说明与动作", () => {
    const record = presentationFailureRecord(resolveMobileWorkError("networkDns"));
    expect(record.identity).toBe("networkDns");
    expect(record.state).toBe("failure");
    expect(record.code).toBe("MW104050002");
    expect(record.actions).toContain("resend");
    expect(record.traceId).toBeNull();
  });

  test("超时身份归入 timeout 态，检测网络是主按钮，其余动作含上报", () => {
    const record = presentationFailureRecord(resolveMobileWorkError("sessionNetworkTimeout"));
    expect(record.state).toBe("timeout");
    expect(record.actions).toEqual(["network-check", "resend", "report"]);
    expect(failurePrimaryAction(record)).toBe("network-check");
    expect(failureSecondaryActions(record)).toEqual(["resend", "report"]);
  });

  test("主按钮不抢上报/反馈；只有求助入口的卡没有主按钮", () => {
    const rateLimit = presentationFailureRecord(resolveMobileWorkError("rateLimit"));
    expect(failurePrimaryAction(rateLimit)).toBe("resend");
    expect(failureSecondaryActions(rateLimit)).toEqual(["report", "change-model"]);

    const contentRejected = presentationFailureRecord(resolveMobileWorkError("contentRejected"));
    expect(failurePrimaryAction(contentRejected)).toBeNull();
    expect(failureSecondaryActions(contentRejected)).toEqual(["report"]);
  });

  test("打包屏蔽检测网络后卡片不再出现该动作，主按钮顺延到重新发送", () => {
    const previous = process.env.VITE_MOBILEWORK_NETWORK_DIAGNOSTICS_ENABLED;
    process.env.VITE_MOBILEWORK_NETWORK_DIAGNOSTICS_ENABLED = "0";
    try {
      const record = presentationFailureRecord(resolveMobileWorkError("sessionNetworkTimeout"));
      expect(record.actions).toEqual(["resend", "report"]);
      expect(failurePrimaryAction(record)).toBe("resend");
    } finally {
      if (previous === undefined) delete process.env.VITE_MOBILEWORK_NETWORK_DIAGNOSTICS_ENABLED;
      else process.env.VITE_MOBILEWORK_NETWORK_DIAGNOSTICS_ENABLED = previous;
    }
  });

  test("中止卡没有错误码，按原因区分 A1/A2/A3/A4", () => {
    const userStopped = abortFailureRecord("user-stop");
    expect(userStopped.title).toBe("用户已取消");
    // 用户主动取消不解释、不提供后续动作（产品 20261104）。
    expect(userStopped.description).toBe("");
    expect(userStopped.actions).toEqual([]);
    expect(abortFailureRecord("repeated-output").title).toContain("重复输出");
    expect(abortFailureRecord("repeated-output").actions).toEqual(["continue"]);
    expect(abortFailureRecord("permission-timeout").actions).toEqual(["continue", "enable-full-access"]);
    expect(abortFailureRecord("app-exit-or-engine-restart").title).toBe("执行已中断");
    // 没有原因（快照/历史轮次）按 A4 呈现，不能误说成用户主动停止。
    expect(abortFailureRecord(null).title).toBe("执行已中断");
    expect(abortFailureRecord(undefined).identity).toBe("sessionInterrupted");
    expect(userStopped.code).toBeNull();
    expect(userStopped.traceId).toBeNull();
  });

  test("同时有展示身份与中止事实时按展示身份定态（失败 > 中止）", () => {
    const record = resolveSessionFailure({
      presentation: resolveMobileWorkError("networkDns"),
      aborted: true,
      abortReason: "user-stop",
    });
    expect(record?.identity).toBe("networkDns");
    expect(record?.state).toBe("failure");
  });

  test("只有中止事实时才建中止卡；普通纯文本不建卡", () => {
    expect(resolveSessionFailure({ aborted: true })).not.toBeNull();
    expect(resolveSessionFailure({})).toBeNull();
  });

  test("traceId 优先用消息元数据固化值", () => {
    const record = resolveSessionFailure({
      presentation: resolveMobileWorkError("networkDns"),
      traceId: "trace-123",
    });
    expect(record?.traceId).toBe("trace-123");
  });

  test("一键上报的预填正文可直接用记录构造，且不超意见箱上限、不被截成半截 JSON", () => {
    const record = presentationFailureRecord(
      resolveMobileWorkError("sessionNetworkTimeout", { seconds: 180 }),
      "2517fef7-2a00-4a56-8482-c3199775cb6d",
    );
    const text = buildReportPrefill(record);

    expect(text.length).toBeLessThanOrEqual(FEEDBACK_CONTENT_MAX_LENGTH);
    expect(text.startsWith(record.title)).toBe(true);
    expect(text).toContain("MW103032001");
    expect(text.endsWith("2517fef7-2a00-4a56-8482-c3199775cb6d")).toBe(true);
  });
});

describe("会话异常单卡槽", () => {
  test("历史轮次只留一行文字，不占卡位", () => {
    expect(planSessionFailureSlot({
      isCurrentTurn: false,
      hasGroupError: true,
      hasSessionError: false,
      groupIdentity: "networkDns",
    })).toEqual({ group: "text", session: "hidden" });
  });

  test("当前轮只有本组错误时由它出卡", () => {
    expect(planSessionFailureSlot({
      isCurrentTurn: true,
      hasGroupError: true,
      hasSessionError: false,
      groupIdentity: "networkDns",
    })).toEqual({ group: "card", session: "hidden" });
  });

  test("当前轮只有会话级错误时由它出卡", () => {
    expect(planSessionFailureSlot({
      isCurrentTurn: true,
      hasGroupError: false,
      hasSessionError: true,
      sessionIdentity: "modelStreamIdleTimeout",
    })).toEqual({ group: "text", session: "card" });
  });

  test("同一个失败写了两条记录：只出本组的一张卡，会话错误不重复", () => {
    expect(planSessionFailureSlot({
      isCurrentTurn: true,
      hasGroupError: true,
      hasSessionError: true,
      groupIdentity: "modelStreamIdleTimeout",
      sessionIdentity: "modelStreamIdleTimeout",
    })).toEqual({ group: "card", session: "hidden" });
  });

  test("会话级错误更新（后续发送失败）：它出卡，本组旧错误降为文字", () => {
    expect(planSessionFailureSlot({
      isCurrentTurn: true,
      hasGroupError: true,
      hasSessionError: true,
      groupIdentity: "networkDns",
      sessionIdentity: "sessionFailed",
    })).toEqual({ group: "text", session: "card" });
  });

  test("判不出身份时不做同一失败去重，按更新的一侧出卡", () => {
    expect(planSessionFailureSlot({
      isCurrentTurn: true,
      hasGroupError: true,
      hasSessionError: true,
      groupIdentity: null,
      sessionIdentity: null,
    })).toEqual({ group: "text", session: "card" });
  });

  test("用户处理过之后不再出卡：本组与会话级错误都转成文字", () => {
    expect(planSessionFailureSlot({
      isCurrentTurn: true,
      hasGroupError: true,
      hasSessionError: false,
      groupIdentity: "networkDns",
      dismissed: true,
    })).toEqual({ group: "text", session: "hidden" });
    expect(planSessionFailureSlot({
      isCurrentTurn: true,
      hasGroupError: false,
      hasSessionError: true,
      sessionIdentity: "sessionFailed",
      dismissed: true,
    })).toEqual({ group: "text", session: "text" });
  });

  test("已处理时同一次失败也去重：只留一行文字，不重复成两行", () => {
    expect(planSessionFailureSlot({
      isCurrentTurn: true,
      hasGroupError: true,
      hasSessionError: true,
      groupIdentity: "modelStreamIdleTimeout",
      sessionIdentity: "modelStreamIdleTimeout",
      dismissed: true,
    })).toEqual({ group: "text", session: "hidden" });
    // 不同失败各留一行，用户能分辨是新一次发送失败。
    expect(planSessionFailureSlot({
      isCurrentTurn: true,
      hasGroupError: true,
      hasSessionError: true,
      groupIdentity: "networkDns",
      sessionIdentity: "sessionFailed",
      dismissed: true,
    })).toEqual({ group: "text", session: "text" });
  });
});

describe("会话异常的处理动作", () => {
  test("重新发送、继续执行点下即收起；切换模型、上报、反馈、检测网络、开启权限不收起", () => {
    expect(dismissesFailureCardOnClick("resend")).toBe(true);
    expect(dismissesFailureCardOnClick("continue")).toBe(true);
    // 切换模型只是打开浮层：用户放弃选择时这次失败并没有被处理。
    expect(dismissesFailureCardOnClick("change-model")).toBe(false);
    expect(dismissesFailureCardOnClick("report")).toBe(false);
    expect(dismissesFailureCardOnClick("feedback")).toBe(false);
    expect(dismissesFailureCardOnClick("network-check")).toBe(false);
    expect(dismissesFailureCardOnClick("enable-full-access")).toBe(false);
  });
});
