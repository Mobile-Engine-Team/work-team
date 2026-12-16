import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_MODEL } from "../../app/constants";
import { acceptIdentitySnapshot, getIdentitySnapshot } from "../../app/lib/execution-identity";
import { prefsStorageKeyFor } from "../../app/lib/preferences-storage";
import { clearWebSession, readWebSession } from "../../app/lib/web-session";
import { installLocalStorageMock, installWindowMock } from "../../test/helpers/mock-window";
import { readAutomationModelPreferences, readStoredWorkspaceModel, readStoredWorkspaceOrDefaultModel } from "./model-config";

const workspaceModel = { providerID: "current-provider", modelID: "workspace-model" };
const defaultModel = { providerID: "current-provider", modelID: "default-model" };
let restore = () => {};
afterEach(() => {
  restore();
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1,
    identity: null, phase: "idle", operationId: null, error: null });
});
function setIdentity(accountId: string | null, phase: "idle" | "cleaning" | "failed" = "idle") {
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1,
    identity: accountId ? { accountId, authSessionId: accountId,
      identityGeneration: getIdentitySnapshot().snapshotVersion + 1 } : null,
    phase, operationId: null, error: null });
}
function setup(desktop = true) {
  const mock = installLocalStorageMock(desktop ? { __MOBILEWORK_ELECTRON__: { invokeDesktop: async () => ({}) } } : {});
  restore = mock.restore;
  return mock.storage;
}
function writePrefs(storage: Storage, id: string, value: unknown = { workspaceModelById: { ws_1: workspaceModel }, defaultModel }) {
  storage.setItem(prefsStorageKeyFor(id), JSON.stringify(value));
}

describe("当前账号的公共模型偏好读取", () => {
  test("全新安装无需 lastAccount；全部公共入口读取当前账号选择", () => {
    const storage = setup(); setIdentity("A"); writePrefs(storage, "A");
    expect(storage.getItem("openwork.prefs.lastAccount")).toBeNull();
    expect(readAutomationModelPreferences("ws_1")).toEqual({ workspaceModel, defaultModel });
    expect(readStoredWorkspaceModel("ws_1")).toEqual(workspaceModel);
    expect(readStoredWorkspaceOrDefaultModel("ws_1")).toEqual(workspaceModel);
    expect(readStoredWorkspaceOrDefaultModel("missing")).toEqual(defaultModel);
  });

  test("换号立即读取新身份；陈旧 marker、legacy 和上一账号均不参与回退", () => {
    const storage = setup(); setIdentity("A"); writePrefs(storage, "A");
    storage.setItem("openwork.prefs.lastAccount", "A");
    storage.setItem("openwork.preferences", JSON.stringify({ workspaceModelById: { ws_1: workspaceModel }, defaultModel }));
    setIdentity("B");
    expect(readAutomationModelPreferences("ws_1")).toEqual({ workspaceModel: null, defaultModel: DEFAULT_MODEL });
    const next = { providerID: "B", modelID: "new" };
    writePrefs(storage, "B", { workspaceModelById: { ws_1: next }, defaultModel: next });
    expect(readStoredWorkspaceOrDefaultModel("ws_1")).toEqual(next);
  });

  test("cleaning、failed 和无身份均不能读取旧账号", () => {
    const storage = setup(); writePrefs(storage, "A");
    for (const phase of ["cleaning", "failed"] as const) {
      setIdentity("A", phase);
      expect(readStoredWorkspaceModel("ws_1")).toBeNull();
      expect(readStoredWorkspaceOrDefaultModel("ws_1")).toEqual(DEFAULT_MODEL);
    }
    setIdentity(null);
    expect(readStoredWorkspaceModel("ws_1")).toBeNull();
  });

  test("登出态键仍独立，缺省模型继续使用既有产品预置", () => {
    const storage = setup(); setIdentity(null);
    writePrefs(storage, "default", { workspaceModelById: { ws_1: workspaceModel } });
    storage.setItem("openwork.defaultModel", "preset/model");
    expect(readAutomationModelPreferences("ws_1")).toEqual({ workspaceModel, defaultModel: { providerID: "preset", modelID: "model" } });
  });

  test("损坏 JSON 不跨账号补值；坏条目逐条丢弃", () => {
    const storage = setup(); setIdentity("A");
    storage.setItem(prefsStorageKeyFor("A"), "{not-json");
    expect(readAutomationModelPreferences("ws_1")).toEqual({ workspaceModel: null, defaultModel: DEFAULT_MODEL });
    writePrefs(storage, "A", { workspaceModelById: { ws_1: workspaceModel, ws_2: { providerID: " ", modelID: "bad" } }, defaultModel });
    expect(readStoredWorkspaceModel("ws_1")).toEqual(workspaceModel);
    expect(readStoredWorkspaceModel("ws_2")).toBeNull();
    expect(readStoredWorkspaceOrDefaultModel("ws_2")).toEqual(defaultModel);
  });

  test("已下线服务商仍沿原规则排除，工作区优先级保持不变", () => {
    const storage = setup(); setIdentity("A");
    writePrefs(storage, "A", { workspaceModelById: { ws_1: { providerID: "opencode", modelID: "old" } }, defaultModel });
    expect(readStoredWorkspaceOrDefaultModel("ws_1")).toEqual(defaultModel);
  });

  test("网页偏好与 auth:current 同读会话，登出删除同一事实", () => {
    const storage = setup(false); setIdentity("desktop-stale");
    storage.setItem("mobilework.session", JSON.stringify({ account: { id: "web-A" } }));
    writePrefs(storage, "web-A");
    expect(readWebSession()).toEqual({ account: { id: "web-A" } });
    expect(readAutomationModelPreferences("ws_1")).toEqual({ workspaceModel, defaultModel });
    clearWebSession();
    expect(readWebSession()).toEqual({ account: null });
    expect(readStoredWorkspaceModel("ws_1")).toBeNull();
  });

  test("网页会话损坏或没有 window 时不抛错", () => {
    const storage = setup(false);
    storage.setItem("mobilework.session", "{not-json");
    expect(readStoredWorkspaceModel("ws_1")).toBeNull();
    restore();
    restore = installWindowMock({}).restore;
    Reflect.deleteProperty(globalThis, "window");
    expect(readAutomationModelPreferences("ws_1")).toEqual({ workspaceModel: null, defaultModel: null });
  });
});
