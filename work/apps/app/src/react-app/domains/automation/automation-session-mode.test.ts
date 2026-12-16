import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { AutomationJob } from "../auth/mobilework-client";
import { automationSessionMode, latestAutomationSessionId } from "./automation-session-mode";

function job(overrides: Partial<AutomationJob> = {}): AutomationJob {
  return {
    id: "automation-1",
    name: "任务",
    prompt: "p",
    cron: "0 9 * * *",
    mode: "ask",
    enabled: true,
    ...overrides,
  };
}

describe("执行方式（sessionMode）", () => {
  it("缺省与非法值都按隔离会话处理（存量任务静默兼容）", () => {
    expect(automationSessionMode(job())).toBe("isolated");
    expect(automationSessionMode(job({ sessionMode: "isolated" }))).toBe("isolated");
    expect(automationSessionMode(job({ sessionMode: "reuse" }))).toBe("reuse");
    expect(automationSessionMode(job({ sessionMode: "other" as never }))).toBe("isolated");
  });
});

describe("复用会话取最近一次会话", () => {
  it("取 sessionIds 里最后追加的那条", () => {
    const target = job({
      sessionIds: [
        { sessionId: "ses-a", workspaceId: "ws-1" },
        { sessionId: "ses-b", workspaceId: "ws-1" },
        { sessionId: "ses-c", workspaceId: "ws-1" },
      ],
    });
    expect(latestAutomationSessionId(target, "ws-1")).toBe("ses-c");
  });

  it("跳过其他工作区的映射，取当前工作区最近一条", () => {
    const target = job({
      sessionIds: [
        { sessionId: "ses-old", workspaceId: "ws-1" },
        { sessionId: "ses-other", workspaceId: "ws-2" },
        { sessionId: "ses-new", workspaceId: "ws-1" },
        { sessionId: "ses-latest-other", workspaceId: "ws-2" },
      ],
    });
    expect(latestAutomationSessionId(target, "ws-1")).toBe("ses-new");
  });

  it("没有工作区时不过滤，取最后一条", () => {
    const target = job({
      sessionIds: [
        { sessionId: "ses-a", workspaceId: "ws-1" },
        { sessionId: "ses-b", workspaceId: "ws-2" },
      ],
    });
    expect(latestAutomationSessionId(target, undefined)).toBe("ses-b");
  });

  it("没有历史会话时返回 undefined（runner 会新建并绑定）", () => {
    expect(latestAutomationSessionId(job(), "ws-1")).toBeUndefined();
    expect(latestAutomationSessionId(job({ sessionIds: [] }), "ws-1")).toBeUndefined();
  });
});

describe("复用会话的运行记录只有一条", () => {
  it("执行前清掉该任务的上一条记录，再按本次时间写一条", () => {
    const runner = readFileSync(resolve(import.meta.dir, "./automation-runner.ts"), "utf8");
    expect(runner).toContain('if (sessionMode === "reuse")');
    expect(runner).toContain("deleteAutomationRun(accountId, job.id, previous.ts)");
    expect(runner).toContain('recordedRunTs = Date.now()');
  });
});
