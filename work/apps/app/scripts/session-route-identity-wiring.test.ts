import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { deferred } from "../src/test/helpers/deferred";
import { installLocalStorageMock } from "../src/test/helpers/mock-window";
import * as identityRuntime from "../src/app/lib/execution-identity";
import * as mobilework from "../src/react-app/domains/auth/mobilework-client";
import { finalizeExpertManagerTransaction } from "../src/react-app/domains/experts/expert-manager-session";
import { expertManagerSourceMatches } from "../src/react-app/shell/session-route-expert-runs";

/**
 * 接线回归直接抽取当前 SessionRoute 的真实 useCallback 参数，不复制生产编排。
 * 仅替换模块边界依赖；不覆盖 React 挂载、DOM 和真实主进程，后者由各自测试承担。
 * 私有回调改名或移出组件时必须同步测试入口，不能把旧实现复制到这里保持绿灯。
 */
function routeCallback(name: string, bindings: Record<string, unknown>): (...args: unknown[]) => Promise<unknown> {
  const text = readFileSync(new URL("../src/react-app/shell/session-route.tsx", import.meta.url), "utf8");
  const source = ts.createSourceFile("session-route.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name
      && node.initializer && ts.isCallExpression(node.initializer)) {
      expression = node.initializer.arguments[0];
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!expression) throw new Error(`未找到真实回调 ${name}`);
  const compiled = ts.transpileModule(`const callback = ${expression.getText(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
  }).outputText;
  const result: unknown = Function(...Object.keys(bindings), `${compiled}\nreturn callback;`)(...Object.values(bindings));
  if (typeof result !== "function") throw new Error(`回调 ${name} 不可执行`);
  // AST 动态执行边界：真实参数签名仍由生产文件的 TypeScript 检查负责。
  return result as (...args: unknown[]) => Promise<unknown>;
}

function login(accountId: string): void {
  identityRuntime.acceptIdentitySnapshot({ snapshotVersion: identityRuntime.getIdentitySnapshot().snapshotVersion + 1,
    identity: { accountId, authSessionId: accountId, identityGeneration: identityRuntime.getIdentitySnapshot().snapshotVersion + 1 },
    phase: "idle", operationId: null, error: null });
}
const binding = { workspaceId: "A-workspace", sessionId: "A-session", packageSource: "my-experts", kind: "expert",
  slug: "A-expert", primaryAgentId: "A-agent", revision: "before", displayName: "A 专家" };
const inspected = { ok: true, slug: "A-expert", kind: "expert", primaryAgentId: "A-agent",
  revision: "after", name: "A 专家", packageDir: "/A/package" };
const described = { ok: true, slug: "A-expert", kind: "expert", primaryAgentId: "A-agent", proposalId: "A-proposal",
  expectedRevision: "before", proposedRevision: "after", summary: "A 修改", diff: "A 差异", expiresAt: 999999 };
const endpoint = { workspaceId: "A-workspace", localWorkspaceId: "A-workspace", opencodeBaseUrl: "https://A.invalid/opencode",
  token: "A-token", isRemote: false, assertCurrent: () => {}, client: { listSkills: async () => ({ items: [] }) } };

function bindings(writes: string[], overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const write = (name: string) => () => { writes.push(name); };
  return {
    ...identityRuntime, ...mobilework, finalizeExpertManagerTransaction, expertManagerSourceMatches,
    selectedWorkspaceEndpoint: endpoint, selectedWorkspaceId: "A-workspace", selectedSessionId: "A-session", selectedWorkspaceRoot: "/A/workspace",
    accountId: "A", selfReloadSuppressionRef: { current: {} },
    getSessionExpertBinding: () => binding,
    getEffectiveExpertRevision: () => "before",
    setEffectiveExpertRevision: write("effective"),
    updateSessionExpertBindingRevision: write("binding"),
    updateSessionActiveLeadAgent: write("lead"),
    markExpertPendingConfigItems: write("pending"),
    suppressSelfReloadEvents: write("suppress"),
    shouldReloadExpertProjection: () => false,
    notifySkillRegistryChanged: async () => { writes.push("notify"); },
    assertExpertReloadWouldNotInterrupt: async () => {},
    requestEngineReload: async () => { writes.push("reload"); return { reloaded: true }; },
    createClient: () => { writes.push("client"); return { app: { agents: async () => ({ data: [{ name: "A-agent" }] }) } }; },
    unwrap: (value: { data: unknown }) => value.data,
    finalizeExpertManagerCommit: async () => { writes.push("finalize"); },
    toast: { error: write("toast-error"), success: write("toast-success"), info: write("toast-info") },
    ...overrides,
  };
}

afterEach(() => {
  identityRuntime.acceptIdentitySnapshot({ snapshotVersion: identityRuntime.getIdentitySnapshot().snapshotVersion + 1,
    identity: null, phase: "idle", operationId: null, error: null });
});

for (const blockedAction of ["engine:inspectMyExpert", "engine:syncMyExpertPackage"] as const) {
  test(`ensureSessionExpertRevision 的 ${blockedAction} 迟到成功不能继续写新账号`, async () => {
    login("A");
    const began = deferred<void>();
    const gate = deferred<unknown>();
    const calls: Array<{ action: string; account: string | undefined }> = [];
    const writes: string[] = [];
    const mock = installLocalStorageMock({ __MOBILEWORK__: {
      invoke: async (action: string) => {
        calls.push({ action, account: identityRuntime.getIdentitySnapshot().identity?.accountId });
        if (action === blockedAction) { began.resolve(); return gate.promise; }
        if (action === "engine:inspectMyExpert") return inspected;
        return { ok: true, action: "updated" };
      },
    } });
    try {
      const callback = routeCallback("ensureSessionExpertRevision", bindings(writes));
      const pending = callback("A-workspace", "A-session", "/A/workspace", endpoint).catch(() => undefined);
      await began.promise;
      const issued = calls.length;
      login("B");
      gate.resolve(blockedAction === "engine:inspectMyExpert" ? inspected : { ok: true, action: "updated" });
      await pending;
      expect(calls).toHaveLength(issued);
      expect(calls.every(call => call.account === "A")).toBe(true);
      expect(writes).toEqual([]);
    } finally { gate.resolve({ ok: false }); mock.restore(); }
  });
}

for (const action of ["expertManager:commit", "expertManager:cancel"] as const) {
  test(`${action} 在换号后失败不能把 A 提案交给 B 的补偿读取`, async () => {
    login("A");
    const began = deferred<void>();
    const gate = deferred<unknown>();
    const calls: Array<{ action: string; account: string | undefined }> = [];
    const writes: string[] = [];
    const mock = installLocalStorageMock({ __MOBILEWORK__: {
      invoke: async (name: string) => {
        calls.push({ action: name, account: identityRuntime.getIdentitySnapshot().identity?.accountId });
        if (name === "expertManager:describe") return described;
        if (name === action) { began.resolve(); return gate.promise; }
        return { ok: false };
      },
    } });
    try {
      const callback = routeCallback(action === "expertManager:commit" ? "confirmExpertManagerProposal" : "cancelExpertManagerRunProposal", bindings(writes));
      const pending = callback("A-proposal").catch(() => undefined);
      await began.promise;
      login("B");
      gate.reject(new Error("旧请求资格已失效"));
      await pending;
      expect(calls.map(call => call.action)).toEqual(["expertManager:describe", action]);
      expect(calls.every(call => call.account === "A")).toBe(true);
      expect(writes).toEqual([]);
    } finally { gate.resolve({ ok: false }); mock.restore(); }
  });
}

test("finalize 专家事务的通知等待跨账号后不能写回旧 revision 和会话绑定", async () => {
  login("A");
  const began = deferred<void>();
  const notice = deferred<void>();
  const writes: string[] = [];
  const mock = installLocalStorageMock({ __MOBILEWORK__: { invoke: async (action: string) =>
    action === "engine:inspectMyExpert" ? inspected : { ok: true, action: "updated", skillIds: [] } } });
  try {
    const callback = routeCallback("finalizeExpertManagerCommit", bindings(writes, {
      notifySkillRegistryChanged: () => { began.resolve(); return notice.promise; },
    }));
    const pending = callback({ slug: "A-expert", kind: "expert", primaryAgentId: "A-agent", previousRevision: "before",
      workspaceId: "A-workspace", runtimeWorkspaceId: "A-workspace", workspaceRoot: "/A/workspace", sessionId: "A-session", endpoint }).catch(() => undefined);
    await began.promise;
    writes.length = 0;
    login("B");
    notice.resolve();
    await pending;
    expect(writes).toEqual([]);
  } finally { notice.resolve(); mock.restore(); }
});
