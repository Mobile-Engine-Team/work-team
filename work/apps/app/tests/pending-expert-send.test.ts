import { describe, expect, test } from "bun:test";

import {
  preparePendingExpertForSend,
  type PendingExpertInstallResult,
} from "../src/react-app/shell/pending-expert-send";
import type { PendingExpert } from "../src/react-app/domains/experts/expert-handoff";

const unusedInstall = async (): Promise<PendingExpertInstallResult | null> => null;

describe("preparePendingExpertForSend", () => {
  test("installs a team and returns the primary lead agent", async () => {
    const calls: string[] = [];
    const pending: PendingExpert = {
      kind: "team",
      id: "a-share-analysis",
      name: "A股研究团队",
      agentId: "a-share-advisor",
      teamSlug: "a-share-analysis",
    };

    const agent = await preparePendingExpertForSend({
      pending,
      workspaceRoot: " /tmp/mobilework-demo ",
      installTeam: async (projectDir, slug) => {
        calls.push(`team:${projectDir}:${slug}`);
        return { ok: true, primaryAgentId: "lead-agent" };
      },
      installExpert: unusedInstall,
    });

    expect(agent).toBe("lead-agent");
    expect(calls).toEqual(["team:/tmp/mobilework-demo:a-share-analysis"]);
  });

  test("falls back to the pending agent id when an expert package omits primaryAgentId", async () => {
    const pending: PendingExpert = {
      kind: "expert",
      id: "accessibility-auditor",
      name: "无障碍审计师",
      agentId: "accessibility-auditor",
      expertSlug: "accessibility-auditor",
    };

    const agent = await preparePendingExpertForSend({
      pending,
      workspaceRoot: "/tmp/mobilework-demo",
      installTeam: unusedInstall,
      installExpert: async () => ({ ok: true }),
    });

    expect(agent).toBe("accessibility-auditor");
  });

  test("passes the my-experts source when installing a user team package", async () => {
    const calls: string[] = [];
    const pending: PendingExpert = {
      kind: "team",
      id: "local-research-team",
      name: "本地研究专家团",
      agentId: "local-research-lead",
      teamSlug: "local-research-team",
      packageSource: "my-experts",
    };

    const agent = await preparePendingExpertForSend({
      pending,
      workspaceRoot: "/tmp/mobilework-demo",
      installTeam: async (projectDir, slug, source) => {
        calls.push(`team:${projectDir}:${slug}:${source}`);
        return { ok: true };
      },
      installExpert: unusedInstall,
    });

    expect(agent).toBe("local-research-lead");
    expect(calls).toEqual(["team:/tmp/mobilework-demo:local-research-team:my-experts"]);
  });

  test("passes the my-experts source when installing a user expert package", async () => {
    const calls: string[] = [];
    const pending: PendingExpert = {
      kind: "expert",
      id: "local-contract-review",
      name: "本地合同专家",
      agentId: "local-contract-reviewer",
      expertSlug: "local-contract-review",
      packageSource: "my-experts",
    };

    const agent = await preparePendingExpertForSend({
      pending,
      workspaceRoot: "/tmp/mobilework-demo",
      installTeam: unusedInstall,
      installExpert: async (projectDir, slug, source) => {
        calls.push(`expert:${projectDir}:${slug}:${source}`);
        return { ok: true };
      },
    });

    expect(agent).toBe("local-contract-reviewer");
    expect(calls).toEqual(["expert:/tmp/mobilework-demo:local-contract-review:my-experts"]);
  });

  test("does not return an agent when install fails", async () => {
    const calls: string[] = [];
    const pending: PendingExpert = {
      kind: "team",
      id: "broken-team",
      name: "坏团队",
      agentId: "broken-lead",
      teamSlug: "broken-team",
    };

    await expect(
      preparePendingExpertForSend({
        pending,
        workspaceRoot: "/tmp/mobilework-demo",
        installTeam: async () => {
          calls.push("team");
          return { ok: false, error: "missing package" };
        },
        installExpert: unusedInstall,
      }),
    ).rejects.toThrow("专家团「坏团队」安装失败：missing package");
    expect(calls).toEqual(["team"]);
  });

  test("skips local package install entirely when asset package was already installed", async () => {
    const calls: string[] = [];
    const pending: PendingExpert = {
      kind: "expert",
      id: "asset-expert",
      name: "资产专家",
      agentId: "asset-expert-lead",
      expertSlug: "asset-expert",
      assetId: "asset-123",
      packageInstalled: true,
    };

    const agent = await preparePendingExpertForSend({
      pending,
      workspaceRoot: "/tmp/mobilework-demo",
      installTeam: async () => {
        calls.push("team");
        return { ok: true };
      },
      installExpert: async () => {
        calls.push("expert");
        return { ok: true };
      },
    });

    expect(agent).toBe("asset-expert-lead");
    expect(calls).toEqual([]);
  });
});
