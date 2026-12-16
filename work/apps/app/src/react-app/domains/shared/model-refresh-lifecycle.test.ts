import { expect, test } from "bun:test";
import { installBridgeMock } from "@/test/helpers/mock-window";
import { workspaceModelsInvalidatedEvent } from "@/app/lib/provider-events";
import { useSessionActivityStore } from "../session/status/session-activity-store";
import { setEngineBusyReaderForTests, setEngineReloadClientResolverForTests, startDeferredReloadRunner, useEngineReloadStore } from "../../kernel/engine-reload";
import { refreshWorkspaceModels, refreshWorkspaceModelsIfStale } from "./refresh-workspace-models";

test("忙时刷新官方模型与并发新工作区读取均不排队重载，变空闲后也不补重载", async () => {
  let release: (result: { ok: boolean; changed: boolean }) => void = () => {};
  const response = new Promise<{ ok: boolean; changed: boolean }>(resolve => { release = resolve; });
  let refreshes = 0;
  let reloads = 0;
  const events: Event[] = [];
  const bridge = installBridgeMock(async action => {
    expect(action).toBe("models:refreshOfficial");
    refreshes++;
    return response;
  }, { dispatchEvent: (event: Event) => { events.push(event); return true; } });
  setEngineBusyReaderForTests(async () => new Set(["running"]));
  setEngineReloadClientResolverForTests(async () => ({
    reloadEngine: async () => { reloads++; return { ok: true, reloaded: true }; },
  }));
  const activity = useSessionActivityStore.getState();
  activity.beginRun("workspace", "running", "generation");
  activity.markRunSubmitted("workspace", "running", "generation");
  const stop = startDeferredReloadRunner();
  try {
    const refreshing = refreshWorkspaceModels("workspace");
    const concurrent = refreshWorkspaceModelsIfStale("new-workspace");
    release({ ok: true, changed: true });
    expect(await refreshing).toMatchObject({ ok: true, changed: true });
    expect(await concurrent).toMatchObject({ ok: true, changed: true });
    expect(refreshes).toBe(1);
    expect(events.filter(event => event.type === workspaceModelsInvalidatedEvent)).toHaveLength(1);
    expect(activity.getStatus("workspace", "running")).toBe("thinking");
    expect(useEngineReloadStore.getState().deferredReloads).toEqual({});
    activity.setRunStatus("workspace", "running", { type: "idle" });
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    expect(reloads).toBe(0);
  } finally {
    release({ ok: false, changed: false });
    stop();
    bridge.restore();
    setEngineBusyReaderForTests(null);
    setEngineReloadClientResolverForTests(null);
    useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
    useEngineReloadStore.setState({ deferredReloads: {} });
  }
});
