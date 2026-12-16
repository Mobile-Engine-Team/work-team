// 钉住沙箱「不再询问」授权与并发批次的登记(sandbox-trust)的契约:
//
// 1. 点一次「信任目录」= 本任务内不再询问(2026-10-22 产品口径)：登记后本任务内到达的审批
//    一律视为已授权 —— 含工作区之外的路径(引擎把工具装到家目录、应用缓存)。本模块只记
//    「用户已授权」这一件事；黑名单例外由 sandbox-auto-settle 判定。
// 2. 授权只来自用户显式点击：没点过就是未授权，不按路径形态自动产生。
// 3. 并发批次：登记那一刻已待批的审批键；结算成功后消费，同一审批不再重复计入。
// 4. 授权只在本会话内有效，会话与工作区之间互不串(新建任务 / 重启应用即失效)。

import { afterEach, describe, expect, test } from "bun:test";

import {
  __clearSandboxTrustForTest,
  forgetSandboxTrustApproval,
  isSandboxApprovalInTrustBatch,
  isSandboxSessionTrusted,
  noteSandboxSessionTrust,
  noteSandboxTrustBatch,
} from "./sandbox-trust";

afterEach(() => {
  __clearSandboxTrustForTest();
});

describe("信任目录的会话级授权登记", () => {
  test("没点过「信任目录」就是未授权", () => {
    expect(isSandboxSessionTrusted("ws_trust_a", "ses_a")).toBe(false);
  });

  test("点过之后本任务内一律已授权：工作区内的路径也在内（范围不按路径判定）", () => {
    noteSandboxSessionTrust({ workspaceId: "ws_trust_b", rootSessionId: "ses_b" });
    expect(isSandboxSessionTrusted("ws_trust_b", "ses_b")).toBe(true);
    // 重复点击幂等。
    noteSandboxSessionTrust({ workspaceId: "ws_trust_b", rootSessionId: "ses_b" });
    expect(isSandboxSessionTrusted("ws_trust_b", "ses_b")).toBe(true);
  });

  test("空标识不登记：不给空键留下会被误读为已授权的状态", () => {
    noteSandboxSessionTrust({ workspaceId: "", rootSessionId: "ses_c" });
    noteSandboxSessionTrust({ workspaceId: "ws_trust_c", rootSessionId: "" });
    expect(isSandboxSessionTrusted("", "ses_c")).toBe(false);
    expect(isSandboxSessionTrusted("ws_trust_c", "")).toBe(false);
  });

  test("并发批次：登记后命中，结算成功后消费", () => {
    noteSandboxTrustBatch({
      workspaceId: "ws_trust_e",
      rootSessionId: "ses_e",
      approvals: [
        { approvalId: "ap_1", token: "tok_1" },
        { approvalId: "ap_2", token: "tok_2" },
      ],
    });
    expect(isSandboxApprovalInTrustBatch("ws_trust_e", "ses_e", "ap_1", "tok_1")).toBe(true);
    expect(isSandboxApprovalInTrustBatch("ws_trust_e", "ses_e", "ap_3", "tok_3")).toBe(false);
    forgetSandboxTrustApproval("ws_trust_e", "ses_e", "ap_1", "tok_1");
    expect(isSandboxApprovalInTrustBatch("ws_trust_e", "ses_e", "ap_1", "tok_1")).toBe(false);
    expect(isSandboxApprovalInTrustBatch("ws_trust_e", "ses_e", "ap_2", "tok_2")).toBe(true);
  });

  test("会话之间与工作区之间互不串授权", () => {
    noteSandboxSessionTrust({ workspaceId: "ws_trust_d", rootSessionId: "ses_d1" });
    expect(isSandboxSessionTrusted("ws_trust_d", "ses_d1")).toBe(true);
    expect(isSandboxSessionTrusted("ws_trust_d", "ses_d2")).toBe(false);
    expect(isSandboxSessionTrusted("ws_trust_e", "ses_d1")).toBe(false);
  });
});
