/**
 * 决策记录契约：上报片段只收 L2/L3，且不能被大量 L0/L1 挤出内存。
 */
import { beforeEach, describe, expect, test } from "bun:test";

import { classifyPermissionRequest } from "./permission-decision";
import {
  __resetPermissionDecisionLogForTest,
  collectReportablePermissionDecisions,
  findPermissionDecisionByCall,
  listPermissionDecisions,
  listReportablePermissionSessions,
  recordPermissionDecision,
} from "./permission-decision-log";

const WS = "ws_log";
const SES = "ses_log";
const ROOT = "/home/me/workspace";

function record(input: { callId: string; command: string }) {
  const decision = classifyPermissionRequest(
    {
      id: input.callId,
      sessionID: SES,
      permission: "bash",
      patterns: [input.command],
      metadata: {},
      always: [],
      receivedAt: 1,
      tool: { messageID: `msg_${input.callId}`, callID: input.callId },
    },
    { workspaceRoot: ROOT },
  );
  recordPermissionDecision({
    workspaceId: WS,
    sessionId: SES,
    callId: input.callId,
    permission: "bash",
    decision,
    disposition: "auto",
    mode: "default",
  });
}

beforeEach(() => {
  __resetPermissionDecisionLogForTest();
});

describe("权限决策记录", () => {
  test("上报片段只收 L2/L3，且 L0/L1 不把它们挤出内存", () => {
    for (let index = 0; index < 300; index += 1) {
      record({ callId: `l0_${index}`, command: "ls" });
    }
    record({ callId: "l2", command: "node scripts/gen.js" });
    record({ callId: "l3", command: "rm -rf /var/data" });

    expect(listPermissionDecisions(SES)).toHaveLength(200);
    expect(collectReportablePermissionDecisions(SES).map((item) => item.level)).toEqual([
      "L2",
      "L3",
    ]);
  });

  test("按工作区 + callID 查询，跨会话上浮也能取到", () => {
    record({ callId: "call_lookup", command: "ls" });
    expect(findPermissionDecisionByCall(WS, "call_lookup")?.level).toBe("L0");
    expect(findPermissionDecisionByCall("ws_other", "call_lookup")).toBeUndefined();
  });

  test("上报会话清单只列有 L2/L3 的会话", () => {
    record({ callId: "l0", command: "ls" });
    expect(listReportablePermissionSessions()).toEqual([]);
    record({ callId: "l2", command: "node scripts/gen.js" });
    expect(listReportablePermissionSessions()).toEqual([{ workspaceId: WS, sessionId: SES }]);
  });
});
