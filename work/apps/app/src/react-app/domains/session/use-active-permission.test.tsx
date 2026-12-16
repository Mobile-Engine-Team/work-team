/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { PendingPermission } from "@/app/types";
import { deferred } from "@/test/helpers/deferred";
import { installWindowMock } from "@/test/helpers/mock-window";
import { getReactQueryClient } from "../../infra/query-client";
import { createPermissionController } from "./permission-controller";
import { __clearPermissionAutoResolveStateForTest, runPermissionAutoResolveForSession } from "./permission-auto-resolver";
import { __resetPermissionPolicyForTest, setSessionPermissionMode } from "./permission-policy";
import { __resetConfirmationQueueForTest } from "./confirmation-queue";
import { disposeWorkspaceSync, makeSyncEntry, syncKey, syncs } from "./sync/sync-registry";
import { permissionKey } from "./sync/sync-types";
import { useActivePermission } from "./use-active-permission";
import { replyPermissionSessionless } from "../../shell/hitl-reply";
import { grantSessionCategory } from "./permission-policy";
import { classifyPendingPermission } from "./permission-decision-context";
import { __resetPermissionObservationForTest, noteToolInput } from "./permission-observation";
import { __resetSessionRulesetCacheForTest, setCachedSessionRuleset } from "./permission-session-rules";
import { useSessionActivityStore } from "./status/session-activity-store";
import { presentSessionActivity, useSessionActivityPresentation } from "./status/session-activity-presentation";
import { applyEvent } from "./sync/event-router";
import { seedPermissionState, seedQuestionState } from "./sync/hitl-snapshot";
import { registerSessionParent, resetSessionParentRegistry } from "@/app/lib/session-parent-registry";

const workspaceId = "approval-visible-workspace";
const sessionId = "approval-visible-session";
const controller = createPermissionController({ current: {
  clients: { opencodeClient: null, opencodeBaseUrl: "", selectedWorkspaceOpencodeAuth: undefined },
  selection: { selectedWorkspaceId: workspaceId, selectedSessionId: sessionId },
  actions: { replyPermissionSessionless },
  setters: { setPermissionReplyBusy: () => {} },
  refs: { workspaceOpencodeClientRef: { current: null }, permissionReplyBusyRef: { current: false } },
} });
let dom: Window;
let restoreWindow: () => void;
let createRoot: typeof import("react-dom/client").createRoot;
let root: Root;
let host: HTMLDivElement;
const descriptors = new Map<string, PropertyDescriptor | undefined>();

beforeAll(async () => {
  dom = new Window({ url: "http://localhost/" });
  restoreWindow = installWindowMock({ addEventListener: dom.addEventListener.bind(dom),
    removeEventListener: dom.removeEventListener.bind(dom), document: dom.document }).restore;
  for (const [key, value] of Object.entries({ document: dom.document, navigator: dom.navigator,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, IS_REACT_ACT_ENVIRONMENT: true })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
});
beforeEach(() => {
  __clearPermissionAutoResolveStateForTest();
  __resetPermissionPolicyForTest();
  __resetConfirmationQueueForTest();
  __resetPermissionObservationForTest();
  __resetSessionRulesetCacheForTest();
  resetSessionParentRegistry();
  useSessionActivityStore.setState({ recordsByWorkspaceId: {}, statusesByWorkspaceId: {} });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  for (const [key, entry] of syncs) disposeWorkspaceSync(key, entry, true);
  getReactQueryClient().clear();
  __clearPermissionAutoResolveStateForTest();
});
afterAll(async () => {
  restoreWindow();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  await dom.happyDOM.close();
});

function View({ pendingList }: { pendingList: PendingPermission[] }) {
  const active = useActivePermission(controller, { pendingList, workspaceId, sessionId });
  const statuses = useSessionActivityPresentation();
  return <><span data-status={statuses[workspaceId]?.[sessionId]} />
    {active ? <div role="dialog">确认操作 {active.id}</div> : <div>等待执行</div>}</>;
}
function pending(command: string): PendingPermission[] {
  return [{ id: "approval-visible-request", sessionID: sessionId, permission: "bash",
    patterns: [], always: [], metadata: { command }, receivedAt: 1 }];
}

test("后台应答失败后，留在同一会话且 pending 列表不变，也立即出现确认框", async () => {
  const pendingList = pending("ls -la");
  const key = permissionKey(workspaceId, sessionId);
  getReactQueryClient().setQueryData(key, pendingList);
  const before = getReactQueryClient().getQueryData(key);
  const input = { workspaceId, baseUrl: "http://127.0.0.1:9" };
  syncs.set(syncKey(input), makeSyncEntry(input));
  const reply = deferred<void>();
  await act(async () => root.render(<View pendingList={pendingList} />));
  expect(host.querySelector('[role="dialog"]') === null).toBe(true);
  runPermissionAutoResolveForSession(workspaceId, sessionId, () => reply.promise);
  await act(async () => { reply.reject(new Error("HTTP 403")); });
  expect(getReactQueryClient().getQueryData(key) === before).toBe(true);
  expect(host.textContent).toBe(`确认操作 ${pendingList[0].id}`);
});

test("同一会话切换权限档位时，确认框随策略更新，不等待请求列表变化", async () => {
  const pendingList = pending("node generate.js");
  await act(async () => root.render(<View pendingList={pendingList} />));
  expect(host.querySelector('[role="dialog"]') !== null).toBe(true);
  await act(async () => setSessionPermissionMode(workspaceId, sessionId, "full"));
  expect(host.querySelector('[role="dialog"]') === null).toBe(true);
  await act(async () => setSessionPermissionMode(workspaceId, sessionId, "default"));
  expect(host.querySelector('[role="dialog"]') !== null).toBe(true);
});

test("会话授权立即清掉卡片和待确认展示，后台应答前仍保持真实忙碌", async () => {
  const list = pending("node generate.js");
  const permission = list[0];
  seedPermissionState(workspaceId, sessionId, list);
  await act(async () => root.render(<View pendingList={list} />));
  expect(host.querySelector('[role="dialog"]') !== null).toBe(true);
  expect(host.querySelector('[data-status]')?.getAttribute("data-status")).toBe("waiting");
  const decision = classifyPendingPermission(workspaceId, sessionId, permission);
  await act(async () => { grantSessionCategory(workspaceId, sessionId, decision); });
  expect(host.querySelector('[role="dialog"]') === null).toBe(true);
  expect(host.querySelector('[data-status]')?.getAttribute("data-status")).toBe("thinking");
  expect(useSessionActivityStore.getState().getStatus(workspaceId, sessionId)).toBe("waiting");
  expect(getReactQueryClient().getQueryData<PendingPermission[]>(permissionKey(workspaceId, sessionId))?.length).toBe(1);

  const next = { ...permission, id: "next-request", metadata: { command: "node another.js" } };
  const input = { workspaceId, baseUrl: "http://127.0.0.1:9" };
  const entry = makeSyncEntry(input);
  syncs.set(syncKey(input), entry);
  const transitions: string[] = [];
  const unsubscribe = useSessionActivityStore.subscribe(state => {
    transitions.push(presentSessionActivity(workspaceId, sessionId, state.getStatus(workspaceId, sessionId)));
  });
  await act(async () => {
    applyEvent(entry, workspaceId, { type: "permission.asked", properties: next });
    root.render(<View pendingList={[permission, next]} />);
  });
  unsubscribe();
  expect(transitions.length).toBeGreaterThan(0);
  expect(transitions).not.toContain("waiting");
  expect(host.querySelector('[role="dialog"]') === null).toBe(true);
  expect(host.querySelector('[data-status]')?.getAttribute("data-status")).toBe("thinking");
  const reply = deferred<void>();
  runPermissionAutoResolveForSession(workspaceId, sessionId, () => reply.promise);
  await act(async () => { reply.reject(new Error("reply failed")); });
  expect(host.querySelector('[role="dialog"]') !== null).toBe(true);
  expect(host.querySelector('[data-status]')?.getAttribute("data-status")).toBe("waiting");
});

test("工具完整入参晚到时，卡片重新判定；显式拒绝规则仍优先于授权", async () => {
  const list = pending("node generate.js");
  const granted = classifyPendingPermission(workspaceId, sessionId, list[0]);
  grantSessionCategory(workspaceId, sessionId, granted);
  list[0] = { ...list[0], metadata: {}, tool: { callID: "late-input", messageID: "message" } };
  seedPermissionState(workspaceId, sessionId, list);
  await act(async () => root.render(<View pendingList={list} />));
  expect(host.querySelector('[role="dialog"]') !== null).toBe(true);
  await act(async () => noteToolInput(workspaceId, "late-input", { command: "node generate.js" }));
  expect(host.querySelector('[role="dialog"]') === null).toBe(true);
  await act(async () => setCachedSessionRuleset(workspaceId, sessionId, [{ permission: "bash", pattern: "*", action: "deny" }]));
  expect(host.querySelector('[role="dialog"]') !== null).toBe(true);
  expect(host.querySelector('[data-status]')?.getAttribute("data-status")).toBe("waiting");
});

test("父任务授权不隐藏子任务权限，真实追问仍显示待确认", async () => {
  const list = pending("node generate.js");
  grantSessionCategory(workspaceId, sessionId, classifyPendingPermission(workspaceId, sessionId, list[0]));
  registerSessionParent(workspaceId, "child", sessionId);
  const child = [{ ...list[0], sessionID: "child" }];
  seedPermissionState(workspaceId, sessionId, child);
  await act(async () => root.render(<View pendingList={child} />));
  expect(host.querySelector('[role="dialog"]') !== null).toBe(true);
  expect(host.querySelector('[data-status]')?.getAttribute("data-status")).toBe("waiting");
  await act(async () => {
    seedPermissionState(workspaceId, sessionId, list);
    seedQuestionState(workspaceId, sessionId, [{ id: "question", sessionID: sessionId, questions: [] }]);
    root.render(<View pendingList={list} />);
  });
  expect(host.querySelector('[role="dialog"]') === null).toBe(true);
  expect(host.querySelector('[data-status]')?.getAttribute("data-status")).toBe("waiting");
});

test("慢快照保留期间新到的审批和追问时，等待标记与最终缓存一致", () => {
  const permission = { ...pending("node generate.js")[0], receivedAt: 20 };
  getReactQueryClient().setQueryData(permissionKey(workspaceId, sessionId), [permission]);
  seedPermissionState(workspaceId, sessionId, [], { snapshotStartedAt: 10 });
  expect(useSessionActivityStore.getState().recordsByWorkspaceId[workspaceId]?.[sessionId]?.waitingPermissionIds).toEqual([permission.id]);
  const question = { id: "late-question", sessionID: sessionId, questions: [], receivedAt: 20 };
  getReactQueryClient().setQueryData(["react-session-questions", workspaceId, sessionId], [question]);
  seedQuestionState(workspaceId, sessionId, [], { snapshotStartedAt: 10 });
  expect(useSessionActivityStore.getState().recordsByWorkspaceId[workspaceId]?.[sessionId]?.waitingQuestionIds).toEqual([question.id]);
});
