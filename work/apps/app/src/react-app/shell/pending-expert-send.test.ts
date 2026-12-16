import { describe, expect, test } from "bun:test";

import type { PendingExpert } from "@/react-app/domains/experts/expert-handoff";

import { preparePendingExpertForSend } from "./pending-expert-send";

const WORKSPACE_ROOT = "D:/workspace-test";
const PRIMARY_AGENT = "trading-team-lead";

function teamPending(extra?: Partial<PendingExpert>): PendingExpert {
  return {
    kind: "team",
    id: "trading-team",
    name: "Trading Agent Team",
    agentId: PRIMARY_AGENT,
    teamSlug: "trading-team",
    ...extra,
  };
}

function noopInstallers() {
  return {
    installTeam: async () => ({ ok: true, primaryAgentId: PRIMARY_AGENT }),
    installExpert: async () => ({ ok: true, primaryAgentId: PRIMARY_AGENT }),
  };
}

describe("preparePendingExpertForSend → 纯选择（零 reload / 零尾检）", () => {
  test("packageInstalled 分支：不调 install，直接返回主 agent", async () => {
    let installs = 0;
    const agentId = await preparePendingExpertForSend({
      pending: teamPending({ packageInstalled: true }),
      workspaceRoot: WORKSPACE_ROOT,
      installTeam: async () => {
        installs += 1;
        return { ok: true, primaryAgentId: PRIMARY_AGENT };
      },
      installExpert: async () => {
        installs += 1;
        return { ok: true, primaryAgentId: PRIMARY_AGENT };
      },
    });
    expect(agentId).toBe(PRIMARY_AGENT);
    expect(installs).toBe(0);
  });

  test("packageInstalled 分支：agentId 为空照样抛错（身份缺失不靠 reload 补）", async () => {
    await expect(
      preparePendingExpertForSend({
        pending: teamPending({ packageInstalled: true, agentId: "  " }),
        workspaceRoot: WORKSPACE_ROOT,
        ...noopInstallers(),
      }),
    ).rejects.toThrow("缺少主智能体 ID");
  });

  test("teamSlug 分支：只 install，不做任何引擎侧动作", async () => {
    const calls: string[] = [];
    const agentId = await preparePendingExpertForSend({
      pending: teamPending(),
      workspaceRoot: WORKSPACE_ROOT,
      installTeam: async (projectDir, slug) => {
        calls.push(`team:${projectDir}:${slug}`);
        return { ok: true, primaryAgentId: PRIMARY_AGENT };
      },
      installExpert: async () => {
        calls.push("expert");
        return { ok: true };
      },
    });
    expect(agentId).toBe(PRIMARY_AGENT);
    expect(calls).toEqual([`team:${WORKSPACE_ROOT}:trading-team`]);
  });

  test("install 失败抛错，且不会回退到 pending.agentId", async () => {
    await expect(
      preparePendingExpertForSend({
        pending: teamPending(),
        workspaceRoot: WORKSPACE_ROOT,
        installTeam: async () => ({ ok: false, error: "missing package" }),
        installExpert: async () => ({ ok: true }),
      }),
    ).rejects.toThrow("安装失败：missing package");
  });

  test("无 workspaceRoot 抛错", async () => {
    await expect(
      preparePendingExpertForSend({
        pending: teamPending({ packageInstalled: true }),
        workspaceRoot: "  ",
        ...noopInstallers(),
      }),
    ).rejects.toThrow("没有本地路径");
  });
});
