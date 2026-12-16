import { beforeEach, describe, expect, it, spyOn } from "bun:test";
import { deferred } from "../src/test/helpers/deferred";
import { getReactQueryClient } from "../src/react-app/infra/query-client";
import { permissionKey } from "../src/react-app/domains/session/sync/sync-types";

import { createClient } from "../src/app/lib/opencode";
import {
  registerSessionDirectory,
  forgetSessionDirectory,
  resetSessionDirectoryRegistry,
} from "../src/app/lib/session-directory-registry";
import { refreshPendingHitlRequests } from "../src/react-app/domains/session/sync/session-sync";

/** 记录是否触碰过 permission/question 端点（Proxy 保型，无需类型断言）。 */
function trackingClient() {
  const touched = { permission: false, question: false };
  const client = new Proxy(createClient("http://127.0.0.1:1"), {
    get(target, prop, receiver) {
      if (prop === "permission") touched.permission = true;
      if (prop === "question") touched.question = true;
      return Reflect.get(target, prop, receiver);
    },
  });
  return { client, touched };
}

describe("refreshPendingHitlRequests", () => {
  beforeEach(() => {
    resetSessionDirectoryRegistry();
    getReactQueryClient().clear();
  });

  for (const reason of ["删除会话", "更换连接"]) {
    it(`${reason}后旧审批响应不能写回，即使请求使用显式目录`, async () => {
      const entered = deferred<void>();
      const response = deferred<void>();
      let current = true;
      const fetch = spyOn(globalThis, "fetch").mockImplementation(async input => {
        const url = input instanceof Request ? input.url : String(input);
        entered.resolve();
        await response.promise;
        return Response.json(url.includes("/permission") ? [{ id: "old", sessionID: "ses1", permission: "read", patterns: ["*"], metadata: {}, always: [] }] : []);
      });
      try {
        const pending = refreshPendingHitlRequests({ client: createClient("http://fixture.test"), workspaceId: "ws1", sessionId: "ses1", directory: "/explicit-directory", isCurrent: () => current });
        await entered.promise;
        if (reason === "删除会话") forgetSessionDirectory("ws1", "ses1");
        else current = false;
        response.resolve();
        expect(await pending).toBe("stale");
        expect(getReactQueryClient().getQueryData(permissionKey("ws1", "ses1"))).toBeUndefined();
      } finally { response.resolve(); fetch.mockRestore(); }
    });
  }

  it("首次登记真实目录后，旧显式目录的空快照不能清掉审批", async () => {
    const entered = deferred<void>();
    const response = deferred<void>();
    const cards = [{ id: "real", sessionID: "ses1", permission: "read", patterns: ["*"], metadata: {}, always: [] }];
    getReactQueryClient().setQueryData(permissionKey("ws1", "ses1"), cards);
    const fetch = spyOn(globalThis, "fetch").mockImplementation(async () => {
      entered.resolve();
      await response.promise;
      return Response.json([]);
    });
    try {
      const pending = refreshPendingHitlRequests({ client: createClient("http://fixture.test"), workspaceId: "ws1", sessionId: "ses1", directory: "/workspace-root", isCurrent: () => true });
      await entered.promise;
      registerSessionDirectory("ws1", "ses1", "/real/session");
      response.resolve();
      expect(await pending).toBe("stale");
      expect(getReactQueryClient().getQueryData<typeof cards>(permissionKey("ws1", "ses1"))).toEqual(cards);
    } finally { response.resolve(); fetch.mockRestore(); }
  });

  it("skips entirely (no read, no write) when the directory is unknown", async () => {
    const { client, touched } = trackingClient();
    await expect(
      refreshPendingHitlRequests({ isCurrent: () => true, client, workspaceId: "ws1", sessionId: "unknown" }),
    ).resolves.toBe("skipped");
    expect(touched.permission).toBe(false);
    expect(touched.question).toBe(false);
  });

  it("reads with the registered directory and fails silently on request errors", async () => {
    registerSessionDirectory("ws1", "ses1", "/root/dir_abc");
    const { client, touched } = trackingClient();
    // 端口不可达：验证请求失败时静默（保留事件流已有状态），不抛错。
    await expect(
      refreshPendingHitlRequests({ isCurrent: () => true, client, workspaceId: "ws1", sessionId: "ses1" }),
    ).resolves.toBe("unavailable");
    expect(touched.permission).toBe(true);
    expect(touched.question).toBe(true);
  });

  it("prefers the explicit directory argument over the registry", async () => {
    const { client, touched } = trackingClient();
    await expect(
      refreshPendingHitlRequests({ isCurrent: () => true,
        client,
        workspaceId: "ws1",
        sessionId: "unknown",
        directory: "/root/dir_abc",
      }),
    ).resolves.toBe("unavailable");
    expect(touched.permission).toBe(true);
    expect(touched.question).toBe(true);
  });
});
