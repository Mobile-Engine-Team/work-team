import { deferred } from "@/test/helpers/deferred";
import { afterEach, expect, test } from "bun:test";
import type { ComposerDraft } from "@/app/types";
import {
  acceptIdentitySnapshot, acceptRuntimeConnectionSnapshot, accountStorageKey,
  getIdentitySnapshot, getRuntimeConnectionSnapshot, subscribeIdentityRevocation,
} from "./execution-identity";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { useComposerStateStore } from "@/react-app/domains/session/surface/composer-state-store";
import { claimComposerPayload, restoreComposerPayload } from "@/react-app/domains/session/surface/composer/claim-composer-payload";
import { getSessionQueue, takeQueueHead, useSessionQueueStore } from "@/react-app/domains/session/surface/session-queue-store";
import { getSessionGrants, grantSessionCategory, setSessionPermissionMode, subscribePermissionPolicy } from "@/react-app/domains/session/permission-policy";
import { loadUserModelProviderIds } from "@/react-app/domains/session/status/token-quota-scope";
import { isConversationMemoryRunning, withConversationMemoryRun } from "@/react-app/domains/shared/conversation-memory-runs";
import { enqueueMemoryGeneration } from "@/react-app/domains/settings/mobilework/lib/memory-generation-queue";
import { awaitMemorySummary } from "@/react-app/domains/settings/mobilework/lib/conversation-memory";
import { preparePromptRequest } from "@/react-app/shell/session-route-prompt";
import { getSessionRecovery } from "@/react-app/domains/session/status/session-recovery-store";
import { checkPresetUpdates } from "@/react-app/domains/shared/preset-update-check";
import { getDraftActiveLeadAgent, getRecentExperts, peekPendingExpertPreset, setDraftActiveLeadAgent, setPendingExpertPreset } from "@/react-app/domains/experts/expert-handoff";
import { installLocalStorageMock } from "@/test/helpers/mock-window";
import { prepareAssetExpertSummon } from "@/react-app/domains/experts/asset-expert-summon";

function login(accountId: string, authSessionId: string) {
  const identity = { accountId, authSessionId, identityGeneration: getIdentitySnapshot().snapshotVersion + 2 };
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1, identity, phase: "idle", operationId: null, error: null });
  return identity;
}
afterEach(() => acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1,
  identity: null, phase: "idle", operationId: null, error: null }));
const draft = (text: string): ComposerDraft => ({ mode: "prompt", text, parts: [{ type: "text", text }], attachments: [] });

test("先关闭旧写入者再清缓存，订阅本身仍能服务新登录", () => {
  login("A", "first");
  const order: string[] = [];
  const releaseState = subscribeIdentityRevocation(() => order.push("state"));
  const releaseOwner = subscribeIdentityRevocation(() => order.push("owner"), "owners");
  let notifications = 0;
  const unsubscribe = subscribePermissionPolicy(() => notifications++);
  const query = getReactQueryClient();
  query.setQueryData(["old-account"], "private");
  grantSessionCategory("w", "s", { level: "L2", categoryKey: "files" });
  login("B", "second");
  expect(order).toEqual(["owner", "state"]);
  expect(getReactQueryClient()).toBe(query);
  expect(query.getQueryData(["old-account"])).toBeUndefined();
  expect(getSessionGrants("w", "s").size).toBe(0);
  const afterReset = notifications;
  setSessionPermissionMode("w", "s", "full");
  expect(notifications).toBe(afterReset + 1);
  unsubscribe(); releaseOwner(); releaseState();
});

test("同号重登后，旧失败不能回填草稿、放回队列或结束新发送", () => {
  login("A", "first");
  const store = () => useComposerStateStore.getState();
  store().setDraft("s", "旧输入");
  const oldClaim = claimComposerPayload("s", draft("旧输入"));
  const oldAttempt = store().beginSendAttempt({ scope: "s", kind: "session-send", draft: oldClaim.draft });
  if (!oldAttempt) throw new Error("未创建发送尝试");
  useSessionQueueStore.getState().enqueue("w", "s", { id: "old", draft: draft("旧队列") });
  const oldEntry = takeQueueHead("w", "s");
  if (!oldEntry) throw new Error("未创建队列项");
  const oldHistoryKey = accountStorageKey("history");
  login("A", "second");
  store().setDraft("s", "新输入");
  // 故意让两个登录的草稿版本一致，验证不能仅靠版本号隔离。
  const newClaim = claimComposerPayload("s", draft("新输入"));
  const current = store().beginSendAttempt({ scope: "s", kind: "session-send", draft: newClaim.draft });
  if (!current) throw new Error("未创建新身份的发送尝试");
  expect(newClaim.clearedDraftRevision).toBe(oldClaim.clearedDraftRevision);
  expect(restoreComposerPayload("s", oldClaim)).toBe(false);
  useSessionQueueStore.getState().unshift("w", "s", oldEntry);
  store().failSendAttempt("s", new Error("旧失败"), oldAttempt.id);
  expect(getSessionQueue("w", "s")).toEqual([]);
  expect(store().attempts.s?.id).toBe(current.id);
  expect(store().attempts.s?.status).toBe("active");
  expect(accountStorageKey("history")).toBe(oldHistoryKey);
  login("B", "third");
  expect(accountStorageKey("history")).not.toBe(oldHistoryKey);
});

test("同身份连接换代保留草稿、队列和会话授权", () => {
  const identity = login("A", "stable");
  useComposerStateStore.getState().setDraft("s", "未发送");
  useSessionQueueStore.getState().enqueue("w", "s", { id: "queued", draft: draft("排队") });
  grantSessionCategory("w", "s", { level: "L2", categoryKey: "files" });
  acceptRuntimeConnectionSnapshot({ snapshotVersion: getRuntimeConnectionSnapshot().snapshotVersion + 1,
    serverConnectionRevision: 91, engineConnectionRevision: 92, identity, serverInstanceId: "replacement",
    engineAvailability: "ready", openworkServer: { running: true, baseUrl: "http://localhost:3456", clientToken: "replacement" } });
  expect(useComposerStateStore.getState().sessions.s?.draft).toBe("未发送");
  expect(getSessionQueue("w", "s")).toHaveLength(1);
  expect(getSessionGrants("w", "s").has("files")).toBe(true);
});

test("旧模型读取晚完成不能补回新账号缓存", async () => {
  login("A", "first");
  const response = deferred<{ models: { id: string }[] }>();
  const old = loadUserModelProviderIds({ listModels: () => response.promise }).catch((error: unknown) => error);
  login("B", "second");
  response.resolve({ models: [{ id: "A-private" }] });
  expect(await old).toMatchObject({ causeCode: "execution_identity_stale" });
  expect([...await loadUserModelProviderIds({ listModels: async () => ({ models: [{ id: "B-own" }] }) })]).toEqual(["B-own"]);
});

test("旧记忆作业收尾不能扣掉新作业计数，旧排队任务不能执行", async () => {
  login("A", "first");
  const oldGate = deferred<void>();
  const oldRun = withConversationMemoryRun("w", () => oldGate.promise);
  const queueGate = deferred<void>();
  const queuedOwner = enqueueMemoryGeneration(() => queueGate.promise).catch(() => {});
  let oldQueuedRan = false;
  const queuedOld = enqueueMemoryGeneration(async () => { oldQueuedRan = true; }).catch(() => {});
  login("A", "second");
  const newGate = deferred<void>();
  const newRun = withConversationMemoryRun("w", () => newGate.promise);
  oldGate.resolve();
  await oldRun;
  expect(isConversationMemoryRunning("w")).toBe(true);
  queueGate.resolve();
  await Promise.all([queuedOwner, queuedOld]);
  expect(oldQueuedRan).toBe(false);
  newGate.resolve();
  await newRun;
  expect(isConversationMemoryRunning("w")).toBe(false);
});

test("提示词准备在换号后结束，不能重新登记旧会话的恢复状态", async () => {
  login("A", "first");
  const gate = deferred<void>();
  const pending = preparePromptRequest({ workspaceId: "w", sessionId: "old-prompt", draft: draft("旧提示"), workspaceRoot: "",
    extraParallel: () => gate.promise,
    systemPrompt: { client: null, hostInfo: null, agentForSend: null, prefs: { agentTone: "concise", customInstruction: "", tradingConcurrencyCap: 1 } },
  }).catch((error: unknown) => error);
  login("B", "second");
  gate.resolve();
  expect(await pending).toMatchObject({ causeCode: "execution_identity_stale" });
  expect(getSessionRecovery("w", "old-prompt")).toBeNull();
});

test("旧资源检查的失败不能在新账号写退避记录", async () => {
  login("A", "first");
  const started = deferred<void>();
  const response = deferred<string>();
  let writes = 0;
  const pending = checkPresetUpdates({ assets: [{ assetId: "A-private", manifestVersion: "1" }] }, {
    readRecords: async () => ({}), writeRecord: async () => { writes++; },
    fetchRemoteVersion: () => { started.resolve(); return response.promise; },
  }).catch((error: unknown) => error);
  await started.promise;
  login("B", "second");
  response.reject(new Error("旧连接失败"));
  expect(await pending).toMatchObject({ causeCode: "execution_identity_stale" });
  expect(writes).toBe(0);
});

test("身份撤销后旧记忆等待器下一轮即退出，新账号队列继续推进", async () => {
  login("A", "first");
  const sleeping = deferred<void>();
  const wake = deferred<void>();
  let sleeps = 0;
  const old = enqueueMemoryGeneration(() => awaitMemorySummary({
    client: { session: { promptAsync: async () => ({}), messages: async () => ({ data: [] }), status: async () => ({ data: {} }) } },
    sessionID: "memory", directory: "/A", model: { providerID: "p", modelID: "m" }, userText: "旧记录",
    stopSession: async () => {}, sleep: async () => { sleeps++; sleeping.resolve(); await wake.promise; },
  })).catch((error: unknown) => error);
  await sleeping.promise;
  login("B", "second");
  const next = enqueueMemoryGeneration(async () => "新账号作业完成");
  wake.resolve();
  expect(await old).toMatchObject({ causeCode: "execution_identity_stale" });
  expect(await next).toBe("新账号作业完成");
  expect(sleeps).toBe(1);
});

test("专家草稿随登录撤销，最近召唤历史只在原账号可见", () => {
  const storage = installLocalStorageMock({ dispatchEvent: () => true });
  try {
    login("A", "first");
    setPendingExpertPreset({ kind: "expert", id: "A-expert", name: "A专家", agentId: "A-agent", prompt: "A私有提示", scope: { kind: "draft" } });
    setDraftActiveLeadAgent({ kind: "expert", name: "A专家", agentId: "A-agent" });
    login("B", "second");
    expect(peekPendingExpertPreset()).toBeNull();
    expect(getDraftActiveLeadAgent()).toBeNull();
    expect(getRecentExperts()).toEqual([]);
    login("A", "third");
    expect(peekPendingExpertPreset()).toBeNull();
    expect(getRecentExperts()[0]?.id).toBe("A-expert");
  } finally { storage.restore(); }
});

test("旧专家检查结果不能在换号后继续安装", async () => {
  login("A", "first");
  const inspect = deferred<{ ok: true; installed: false }>();
  let installs = 0;
  const pending = prepareAssetExpertSummon({ assetId: "A-private", packageVersion: "1", workspaceRoot: "/A" }, {
    inspect: () => inspect.promise,
    install: async () => { installs++; return { primaryAgentId: "A-agent" }; },
    verifyRuntime: async () => ({ reloaded: false, deferred: false }), finalize: async () => ({ ok: true, installed: true }),
  }).catch((error: unknown) => error);
  login("B", "second");
  inspect.resolve({ ok: true, installed: false });
  expect(await pending).toMatchObject({ causeCode: "execution_identity_stale" });
  expect(installs).toBe(0);
});
