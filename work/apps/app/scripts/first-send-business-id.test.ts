import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { createFirstSendSessionRegistry } from "../src/react-app/domains/session/chat/first-send-session-registry";
import { runFirstSendFlow } from "../src/react-app/domains/session/chat/first-send-flow";
import * as identityRuntime from "../src/app/lib/execution-identity";

/** 执行当前控制器的真实私有函数，初始化和收尾均不复制生产实现。 */
function controllerCallback(name: string, bindings: Record<string, unknown>): (...args: unknown[]) => Promise<unknown> {
  const text = readFileSync(new URL("../src/react-app/domains/session/chat/session-send-controller.ts", import.meta.url), "utf8");
  const source = ts.createSourceFile("controller.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let expression: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer) expression = node.initializer;
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!expression) throw new Error(`未找到真实函数 ${name}`);
  const compiled = ts.transpileModule(`const callback = ${expression.getText(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
  }).outputText;
  const result: unknown = Function(...Object.keys(bindings), `${compiled}\nreturn callback;`)(...Object.values(bindings));
  if (typeof result !== "function") throw new Error(`函数 ${name} 不可执行`);
  return result as (...args: unknown[]) => Promise<unknown>;
}

afterEach(() => identityRuntime.acceptIdentitySnapshot({ snapshotVersion: identityRuntime.getIdentitySnapshot().snapshotVersion + 1,
  identity: null, phase: "idle", operationId: null, error: null }));

function fixture(earlyFailure: boolean, disconnectBeforeSettle = false) {
  identityRuntime.acceptIdentitySnapshot({ snapshotVersion: identityRuntime.getIdentitySnapshot().snapshotVersion + 1,
    identity: { accountId: "A", authSessionId: "login-A", identityGeneration: identityRuntime.getIdentitySnapshot().snapshotVersion + 2 },
    phase: "idle", operationId: null, error: null });
  const target = { id: "local-remote-registration", workspaceType: "remote" };
  const endpoint = { localWorkspaceId: target.id, workspaceId: "remote-api-workspace", assertCurrent: () => {}, opencodeBaseUrl: "https://remote.invalid/opencode" };
  const session = { id: "session", title: "创建时标题" };
  const model = { modelID: "model", providerID: "provider" };
  const prepared = { target, endpoint, model };
  let connectionAvailable = true;
  const registry = createFirstSendSessionRegistry<typeof session>();
  const released: string[] = [];
  const registered: Array<typeof session> = [];
  const writes: Array<{ operation: string; workspaceId: string }> = [];
  const noOp = () => {};
  const bindings: Record<string, unknown> = {
    ...identityRuntime, runFirstSendFlow,
    depsRef: { current: {
      actions: { endpointForWorkspace: () => connectionAvailable ? endpoint : null, navigateToWorkspaceSession: noOp,
        refreshRouteState: async () => {}, setSessionModel: noOp, handleRuntimeSessionUpdated: noOp },
      setters: { setFirstSendOverlay: noOp },
      refs: { firstSendResumeRef: { current: null }, firstSendSessionRegistryRef: { current: registry } },
    } },
    ensureWorkspaceSessionSync: () => () => { released.push("workspace"); },
    trackWorkspaceSessionSync: () => () => { released.push("session"); },
    resolveFirstSendTarget: async () => target,
    resolveFirstSendEndpoint: () => endpoint,
    prepareFirstSend: async () => prepared,
    runFirstSendPrepareWithRetry: (operation: () => Promise<unknown>) => operation(),
    createFirstSendSession: async () => session,
    getComposerSelectedKnowledgeBaseIds: () => earlyFailure ? ["lingxi"] : [],
    shouldEnterConversationBeforeLingxiRetrieve: () => earlyFailure,
    NEW_TASK_DRAFT_SCOPE: "draft",
    useComposerStateStore: { getState: () => ({ transferToolSelection: noOp, transferKnowledgeBaseSelection: noOp, setDraft: noOp }) },
    perfSendBegin: noOp, perfSendPhase: noOp, focusPromptSoon: noOp,
    registerFirstSendSession: (_target: unknown, value: typeof session) => { registered.push(value); },
    describeTaskCreateError: () => "发送失败",
    MyExpertSourceNotFoundError: class extends Error {},
    clearOptimisticUserMessage: (workspaceId: string) => { writes.push({ operation: "clearOptimistic", workspaceId }); },
    useSessionActivityStore: { getState: () => ({
      completeRun: (workspaceId: string) => { writes.push({ operation: "completeRun", workspaceId }); },
      setError: (workspaceId: string) => { writes.push({ operation: "setError", workspaceId }); },
    }) },
    submitFirstSend: async (_prepared: unknown, _session: unknown, _draft: unknown, _timing: unknown, options: { onBeforePromptPrepare?: () => void }) => {
      registry.merge(target.id, session.id, previous => ({ ...previous, title: "服务端已更新标题" }));
      options.onBeforePromptPrepare?.();
      if (disconnectBeforeSettle) connectionAvailable = false;
      if (earlyFailure) throw new Error("灵犀检索失败");
    },
  };
  bindings.initializeFirstSendSession = controllerCallback("initializeFirstSendSession", bindings);
  const invoke = controllerCallback("runFirstSendRequest", bindings);
  return { invoke: () => invoke({ target, session: null, model, draft: { text: "测试", promptMessageId: "generation" } }, null),
    target, registry, released, registered, writes };
}

test("远程首发成功按本地登记 ID 消费最新会话并释放两条租约", async () => {
  const state = fixture(false);
  await state.invoke();
  expect(state.registry.has(state.target.id, "session")).toBe(false);
  expect(state.released.sort()).toEqual(["session", "workspace"]);
  expect(state.registered.at(-1)?.title).toBe("服务端已更新标题");
});

test("远程灵犀首发提前进会话后失败，只更新本地业务 ID 的状态", async () => {
  const state = fixture(true);
  await expect(state.invoke()).rejects.toThrow("灵犀检索失败");
  expect(state.writes).toEqual([
    { operation: "clearOptimistic", workspaceId: state.target.id },
    { operation: "completeRun", workspaceId: state.target.id },
    { operation: "setError", workspaceId: state.target.id },
  ]);
});

test("首发收尾时连接已撤销，仍按原登记释放业务租约", async () => {
  const state = fixture(false, true);
  await state.invoke();
  expect(state.registry.has(state.target.id, "session")).toBe(false);
  expect(state.released.sort()).toEqual(["session", "workspace"]);
  expect(state.registered.at(-1)?.title).toBe("服务端已更新标题");
});
