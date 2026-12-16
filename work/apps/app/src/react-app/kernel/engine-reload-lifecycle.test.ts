import { afterEach, expect, test } from "bun:test";
import type { OpenworkWorkspaceInfo } from "@/app/lib/openwork-server";
import { useSessionActivityStore } from "../domains/session/status/session-activity-store";
import { markPendingConfigItem, usePendingConfigItemsStore, resetPendingConfigItemsForTests } from "../domains/shared/pending-config-items-store";
import {
  activateWorkspaceById, reloadWorkspaceEngineById, requestWorkspaceActivate,
  setEngineReloadClientResolverForTests, startDeferredReloadRunner,
  useEngineReloadStore, waitForWorkspaceEngineReload,
} from "./engine-reload";

afterEach(() => {
  setEngineReloadClientResolverForTests(null);
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  useEngineReloadStore.setState({ deferredReloads: {} });
  resetPendingConfigItemsForTests();
});

const workspace: OpenworkWorkspaceInfo = { id: "ws", name: "测试", path: "/workspace", preset: "starter", workspaceType: "local" };
const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const begin = (session: string, generation = session) => {
  const store = useSessionActivityStore.getState();
  store.beginRun("ws", session, generation);
  store.markRunSubmitted("ws", session, generation);
};

test("配置已确认但未释放实例时，保留运行中的本地状态", async () => {
  setEngineReloadClientResolverForTests(async () => ({
    reloadEngine: async () => ({ ok: true, reloaded: true, unchanged: true }),
  }));
  begin("live");
  markPendingConfigItem("agent", "current", "ws");
  const result = await reloadWorkspaceEngineById("ws", { ifChanged: true });
  expect(result.reloaded).toBe(true);
  expect(useSessionActivityStore.getState().getStatus("ws", "live")).toBe("thinking");
  expect(usePendingConfigItemsStore.getState().items).not.toContain("agent:current");
});

test("激活与普通重载共享在途等待和成功收尾，保留其他工作区配置", async () => {
  let release = () => {};
  const barrier = new Promise<void>(resolve => { release = resolve; });
  setEngineReloadClientResolverForTests(async () => ({
    reloadEngine: async () => ({ ok: true, reloaded: true }),
    activateWorkspace: async () => { await barrier; return { activeId: "ws", workspace, persisted: false, reloaded: true }; },
  }));
  begin("old");
  markPendingConfigItem("agent", "other", "other");
  const activation = activateWorkspaceById("ws");
  let ready = false;
  const waiting = waitForWorkspaceEngineReload("ws").then(() => { ready = true; });
  try {
    await flush();
    expect(ready).toBe(false);
  } finally { release(); }
  expect(await activation).toMatchObject({ reloaded: true });
  await waiting;
  expect(useSessionActivityStore.getState().getStatus("ws", "old")).toBe("idle");
  expect(usePendingConfigItemsStore.getState().items).toContain("agent:other");
});

test("重载事务仅结束开始时的运行，不清除同会话后来开始的新轮次", async () => {
  let release = () => {};
  const barrier = new Promise<void>(resolve => { release = resolve; });
  setEngineReloadClientResolverForTests(async () => ({
    reloadEngine: async () => { await barrier; return { ok: true, reloaded: true }; },
  }));
  begin("session", "old-generation");
  const reload = reloadWorkspaceEngineById("ws");
  await flush();
  begin("session", "new-generation");
  begin("new-session");
  release();
  await reload;
  expect(useSessionActivityStore.getState().getRun("ws", "session").generation).toBe("new-generation");
  expect(useSessionActivityStore.getState().getStatus("ws", "session")).toBe("thinking");
  expect(useSessionActivityStore.getState().getStatus("ws", "new-session")).toBe("thinking");
});

test.each(["failure", "deferred", "remote"])("激活 %s 不结算本地运行或清除配置，且释放在途等待", async outcome => {
  setEngineReloadClientResolverForTests(async () => ({
    reloadEngine: async () => ({ ok: true, reloaded: true }),
    activateWorkspace: async () => {
      if (outcome === "failure") throw new Error("激活失败");
      return { activeId: "ws", workspace, persisted: false, reloaded: false, deferred: outcome === "deferred" };
    },
  }));
  begin("live");
  markPendingConfigItem("agent", "current", "ws");
  await activateWorkspaceById("ws");
  await waitForWorkspaceEngineReload("ws");
  expect(useSessionActivityStore.getState().getStatus("ws", "live")).toBe("thinking");
  expect(usePendingConfigItemsStore.getState().items).toContain("agent:current");
});

test("激活被推迟后只补做非强制重载，服务端再次忙时保留排队", async () => {
  const calls: Array<{ operation: string; force?: boolean }> = [];
  setEngineReloadClientResolverForTests(async () => ({
    reloadEngine: async (_id, options) => {
      calls.push({ operation: "reload", force: options?.force });
      return { ok: true, reloaded: false, deferred: true };
    },
    activateWorkspace: async (_id, options) => {
      calls.push({ operation: "activate", force: options?.force });
      return { activeId: "ws", workspace, persisted: false, reloaded: false, deferred: true };
    },
  }));
  await requestWorkspaceActivate("ws", { mode: "defer" });
  const stop = startDeferredReloadRunner();
  try {
    useSessionActivityStore.getState().setRunStatus("ws", "s", { type: "idle" });
    await flush();
    expect(calls.map(call => call.operation)).toEqual(["activate", "reload"]);
    expect(calls.every(call => call.force !== true)).toBe(true);
    expect(useEngineReloadStore.getState().deferredReloads.ws).toBeDefined();
  } finally { stop(); }
});
