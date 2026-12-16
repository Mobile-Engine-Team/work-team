import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";

import { engineEndpointKey } from "@/app/lib/runtime-availability";
import { SESSION_SKILL_DISPLAY_STATE_QUERY_KEY } from "@/react-app/domains/shared/skill-display-query";
import { SERVER_CAPABILITIES_QUERY_ROOT } from "@/react-app/domains/session/surface/server-capabilities-query";

import { refetchErroredWorkspaceRuntimeQueries } from "./refetch-errored-queries";

const ENGINE_BASE = "http://127.0.0.1:1/workspace/ws-1/opencode";
const DIRECTORY = "/ws-1/opencode";
const ENGINE_KEY = engineEndpointKey({ baseUrl: ENGINE_BASE, directory: DIRECTORY });

async function makeErrorQuery(
  queryClient: QueryClient,
  key: readonly unknown[],
  calls: string[],
): Promise<void> {
  await queryClient
    .fetchQuery({
      queryKey: key,
      retry: false,
      queryFn: async () => {
        calls.push(JSON.stringify(key));
        throw new Error("transient");
      },
    })
    .catch(() => undefined);
}

describe("refetchErroredWorkspaceRuntimeQueries", () => {
  test("只重拉：本工作区 error 态的 capabilities/skill/provider-list；不动成功态、他区、无关键", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const calls: string[] = [];

    await makeErrorQuery(
      queryClient,
      [SERVER_CAPABILITIES_QUERY_ROOT, "ws-1"],
      calls,
    );
    await makeErrorQuery(
      queryClient,
      [SESSION_SKILL_DISPLAY_STATE_QUERY_KEY, "ws-1", "acct-1"],
      calls,
    );
    await makeErrorQuery(
      queryClient,
      ["opencode-provider-list", ENGINE_BASE, DIRECTORY],
      calls,
    );
    // 不应重拉：其他工作区的 error
    await makeErrorQuery(
      queryClient,
      [SESSION_SKILL_DISPLAY_STATE_QUERY_KEY, "ws-2", "acct-1"],
      calls,
    );
    // 不应重拉：无关键的 error
    await makeErrorQuery(queryClient, ["unrelated", "ws-1"], calls);
    // 不应重拉：成功态
    await queryClient.fetchQuery({
      queryKey: [SERVER_CAPABILITIES_QUERY_ROOT, "ws-1-ok"],
      queryFn: async () => ({ ok: true }),
    });
    await queryClient.fetchQuery({
      queryKey: ["opencode-provider-list", "http://127.0.0.1:9/workspace/ws-9/opencode", "/ws-9/opencode"],
      queryFn: async () => {
        calls.push("provider-list-success");
        return { all: [], connected: [], default: {} };
      },
    });

    const before = calls.length;
    expect(queryClient.getQueryCache().find({ queryKey: [SERVER_CAPABILITIES_QUERY_ROOT, "ws-1"] })?.state.status).toBe("error");
    expect(queryClient.getQueryCache().find({ queryKey: ["opencode-provider-list", ENGINE_BASE, DIRECTORY] })?.state.status).toBe("error");

    await refetchErroredWorkspaceRuntimeQueries({
      queryClient,
      workspaceId: "ws-1",
      engineEndpointKey: ENGINE_KEY,
    });

    // 三条本区 error 各重拉一次；provider-list 此时 queryFn 仍抛错（makeErrorQuery 的 fn）
    // —— 等待中的 refetch 已发出即可，用 calls 增量断言。
    await new Promise((resolve) => setTimeout(resolve, 0));
    const refetched = calls.slice(before);
    expect(refetched).toContain(JSON.stringify([SERVER_CAPABILITIES_QUERY_ROOT, "ws-1"]));
    expect(refetched).toContain(JSON.stringify([SESSION_SKILL_DISPLAY_STATE_QUERY_KEY, "ws-1", "acct-1"]));
    expect(refetched).toContain(JSON.stringify(["opencode-provider-list", ENGINE_BASE, DIRECTORY]));
    expect(refetched).not.toContain(JSON.stringify([SESSION_SKILL_DISPLAY_STATE_QUERY_KEY, "ws-2", "acct-1"]));
    expect(refetched).not.toContain(JSON.stringify(["unrelated", "ws-1"]));
    expect(refetched).not.toContain("provider-list-success");
  });
});
