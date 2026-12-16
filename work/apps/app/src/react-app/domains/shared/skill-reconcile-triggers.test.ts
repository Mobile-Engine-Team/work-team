import { afterEach, describe, expect, test } from "bun:test";

import {
  createSelfReloadSuppression,
  isSelfReloadEventSuppressed,
  suppressSelfReloadEvents,
} from "./session-skill-reconciliation";
import {
  notifySkillRegistryChanged,
  resetSkillRegistryChangedListenersForTests,
  subscribeSkillRegistryChanged,
} from "./skill-registry-events";
import {
  handleWorkspaceReloadEvents,
  reloadWorkspaceAndReconcile,
  runSkillMutationAndNotify,
  startSkillReconcileLifecycle,
} from "./skill-reconcile-triggers";

type Listener = () => void;

function visibilityDocument() {
  const listeners = new Set<Listener>();
  return {
    visibilityState: "hidden",
    addEventListener: (_type: "visibilitychange", listener: Listener) => listeners.add(listener),
    removeEventListener: (_type: "visibilitychange", listener: Listener) => listeners.delete(listener),
    show() {
      this.visibilityState = "visible";
      for (const listener of listeners) listener();
    },
    listenerCount: () => listeners.size,
  };
}

afterEach(() => {
  resetSkillRegistryChangedListenersForTests();
});

describe("workspace skill reconcile lifecycle", () => {
  test("covers initial mount, account/workspace changes, visible, registry events, and cleanup", async () => {
    const documentTarget = visibilityDocument();
    const calls: string[] = [];
    const start = (accountId: string, workspaceId: string) => startSkillReconcileLifecycle({
      accountId,
      workspaceId,
      documentTarget,
      reconcile: async () => { calls.push(`${accountId}:${workspaceId}`); },
    });

    const stopA = start("A", "workspace-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    documentTarget.show();
    await notifySkillRegistryChanged({ accountId: "B" });
    await notifySkillRegistryChanged({ accountId: "A" });
    stopA();

    const stopB = start("B", "workspace-2");
    await new Promise((resolve) => setTimeout(resolve, 0));
    stopB();
    documentTarget.show();
    await notifySkillRegistryChanged({ accountId: "B" });

    expect(calls).toEqual([
      "A:workspace-1",
      "A:workspace-1",
      "A:workspace-1",
      "B:workspace-2",
    ]);
    expect(documentTarget.listenerCount()).toBe(0);
  });

  test("配置事件只处理重载提示，不再次发布技能", async () => {
    const order: string[] = [];
    const suppression = createSelfReloadSuppression();
    suppressSelfReloadEvents(suppression, "workspace-A", 10);

    await handleWorkspaceReloadEvents({
      workspaceId: "workspace-B",
      events: [{ reason: "config", trigger: { type: "config", action: "updated" }, seq: 10 }],
      suppression,
      markReloadRequired: () => { order.push("toast"); },
    });

    expect(order).toEqual(["toast"]);
    expect(isSelfReloadEventSuppressed(suppression, "workspace-A", 10)).toBe(true);
    expect(isSelfReloadEventSuppressed(suppression, "workspace-B", 10)).toBe(false);
  });

  test("suppresses only the originating workspace config event", async () => {
    const suppression = createSelfReloadSuppression();
    const marked: string[] = [];
    suppressSelfReloadEvents(suppression, "workspace-A", 10);

    for (const workspaceId of ["workspace-A", "workspace-B"]) {
      await handleWorkspaceReloadEvents({
        workspaceId,
        events: [{ reason: "config", seq: 10 }],
        suppression,
        markReloadRequired: () => { marked.push(workspaceId); },
      });
    }

    expect(marked).toEqual(["workspace-B"]);
  });

  test("同批次内按 seq 逐个 ack:自写入事件跳过,更新鲜的真实变更仍上抛", async () => {
    const suppression = createSelfReloadSuppression();
    const marked: string[] = [];
    suppressSelfReloadEvents(suppression, "workspace-A", 10);

    await handleWorkspaceReloadEvents({
      workspaceId: "workspace-A",
      events: [
        { reason: "agents", seq: 9 },
        { reason: "config", seq: 11 },
      ],
      suppression,
      markReloadRequired: (reason) => { marked.push(reason); },
    });

    expect(marked).toEqual(["config"]);
  });
});

describe("skill mutation triggers", () => {
  test("notifies after a successful mutation but never after a failure", async () => {
    const order: string[] = [];
    const unsubscribe = subscribeSkillRegistryChanged(() => { order.push("notify"); });

    await runSkillMutationAndNotify("account", async () => {
      order.push("success");
      return "installed";
    });
    await expect(runSkillMutationAndNotify("account", async () => {
      order.push("failure");
      throw new Error("install failed");
    })).rejects.toThrow("install failed");
    unsubscribe();

    expect(order).toEqual(["success", "notify", "failure"]);
  });

  test("surfaces reconciliation failures after a successful mutation", async () => {
    const unsubscribe = subscribeSkillRegistryChanged(() => {
      throw new Error("registry reconcile failed");
    });

    await expect(runSkillMutationAndNotify("account", async () => "installed"))
      .rejects.toThrow("registry reconcile failed");
    unsubscribe();
  });

  test("reconciles after a user-initiated workspace reload", async () => {
    const order: string[] = [];
    const result = await reloadWorkspaceAndReconcile(
      async () => { order.push("reload"); return { reloaded: true, deferred: false, cancelled: false }; },
      async () => { order.push("reconcile"); },
    );

    expect(result).toEqual({ reloaded: true, deferred: false, cancelled: false });
    expect(order).toEqual(["reload", "reconcile"]);
  });
});
