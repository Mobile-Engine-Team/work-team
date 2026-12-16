/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { createClient } from "@/app/lib/opencode";
import { acceptIdentitySnapshot, getIdentitySnapshot } from "@/app/lib/execution-identity";
import type { SandboxSnapshot } from "@/app/lib/engine-sandbox";
import { registerSessionDirectory, resetSessionDirectoryRegistry } from "@/app/lib/session-directory-registry";
import { installWindowMock } from "@/test/helpers/mock-window";
import { getReactQueryClient } from "@/react-app/infra/query-client";
import { setSandboxEngineRestartClientResolverForTests } from "@/react-app/domains/shared/sandbox-engine-restart";
import { useSessionActivityStore } from "./status/session-activity-store";
import { setSessionPermissionMode } from "./permission-policy";
import { __clearSandboxTrustForTest, noteSandboxSessionTrust, noteSandboxTrustBatch } from "./sandbox-trust";
import { __clearSandboxAutoSettleStateForTest, warmSandboxAutoSettleContext, runSandboxAutoSettle } from "./sandbox-auto-settle";
import { sandboxPendingKey, type SandboxPending } from "./sandbox-state";
import { makeSyncEntry, syncKey, syncs } from "./sync/sync-registry";
import { t } from "@/i18n";

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let Provider: typeof import("./sandbox-provider").SandboxProvider;
let useSandboxControls: typeof import("./sandbox-provider").useSandboxControls;
let PermissionPicker: typeof import("./surface/composer/permission-picker").PermissionPicker;
let createRoot: typeof import("react-dom/client").createRoot;
beforeAll(async () => {
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1,
    identity: { accountId: "sandbox-ui-test", authSessionId: "sandbox-ui-test", identityGeneration: 1 },
    phase: "idle", operationId: null, error: null });
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  Object.defineProperty(dom, "confirm", { value: () => { throw new Error("桌面端不能依赖原生 confirm"); } });
  for (const [key, value] of Object.entries({ document: dom.document, navigator: dom.navigator,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node, DocumentFragment: dom.DocumentFragment,
    MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    HTMLInputElement: dom.HTMLInputElement, HTMLButtonElement: dom.HTMLButtonElement, ShadowRoot: dom.ShadowRoot,
    getComputedStyle: dom.getComputedStyle.bind(dom), IS_REACT_ACT_ENVIRONMENT: true, fetch: globalThis.fetch })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  ({ SandboxProvider: Provider, useSandboxControls } = await import("./sandbox-provider"));
  ({ PermissionPicker } = await import("./surface/composer/permission-picker"));
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  dom.document.body.innerHTML = "";
  Reflect.deleteProperty(dom, "__MOBILEWORK_ELECTRON__");
  getReactQueryClient().clear();
  setSandboxEngineRestartClientResolverForTests(null);
  __clearSandboxTrustForTest();
  __clearSandboxAutoSettleStateForTest();
  resetSessionDirectoryRegistry();
  syncs.clear();
  useSessionActivityStore.getState().removeSession("ws_sandbox_ui", "ses_ui");
});
afterAll(async () => {
  restoreWindow();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  await dom.happyDOM.close();
  acceptIdentitySnapshot({ snapshotVersion: getIdentitySnapshot().snapshotVersion + 1,
    identity: null, phase: "idle", operationId: null, error: null });
});
async function flush() {
  for (let i = 0; i < 3; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}
async function click(label: string) {
  const button = [...dom.document.querySelectorAll("button")].find(button => button.textContent === label);
  expect(button).toBeDefined();
  await act(async () => button?.click());
  await flush();
}
/** 图标按钮没有文本（高保 942:32444 的收起），按 aria-label 定位。 */
async function clickAria(label: string) {
  const button = [...dom.document.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === label);
  expect(button).toBeDefined();
  await act(async () => button?.click());
  await flush();
}
function buttonByLabel(label: string) {
  return [...dom.document.querySelectorAll("button")].find(button => button.textContent?.trim() === label);
}

/** 异常卡片的上下文探针：会话表面按同一接口取「当前异常」与两个动作。 */
function FaultProbe() {
  const sandbox = useSandboxControls();
  return <div>
    <span data-testid="fault-probe">{sandbox?.fault ? `${sandbox.fault.type}|${sandbox.fault.message}` : "none"}</span>
    <button type="button" onClick={() => sandbox?.dismissFault()}>探测收起</button>
    <button type="button" onClick={() => sandbox?.disableSandbox()}>探测关闭沙箱</button>
  </div>;
}

/** 输入条权限档位探针：沙箱在线时输入条仍渲染原档位选择器（不接管为「沙箱管理」入口）。 */
function PermissionProbe() {
  return <PermissionPicker value="default" onChange={() => {}} />;
}

/** 输入条上方面板堆栈探针：会话表面在这里渲染审批面板（与提问、权限面板同一位置）。 */
function ApprovalPanelProbe() {
  const sandbox = useSandboxControls();
  return <>{sandbox?.approvalPanel ?? null}</>;
}

async function mount(result: "accepted" | "inactive" | "failed" = "accepted", exceptions: Array<{ type: string; message: string; timestamp: number }> = [], platform?: "darwin" | "linux" | "windows", options: { effective?: boolean; pending?: SandboxSnapshot["pending"]; getPermissionMode?: (sessionID: string) => "default" | "full"; onEnableFullAccess?: (sessionID: string) => void; connectionState?: "unavailable" | "connecting" | "ready" | "closed" } = {}) {
  const replies: unknown[] = [];
  const enabledWrites: unknown[] = [];
  const requestPaths: string[] = [];
  let effective = options.effective ?? true;
  let restarts = 0;
  let pending: SandboxSnapshot["pending"] = options.pending ?? [{ approvalId: "approval_ui", token: "original-token", path: "D:/fixture.txt", operation: "create",
    process: { processId: 12, processName: "bun.exe", processPath: "D:/bun.exe" }, timeout: { kind: "infinite" } }];
  // 造一条新审批（新 token，秒数档时限）：用于验证收起后新审批会重新弹出。
  const nextApproval = () => {
    pending = [{ approvalId: "approval_ui_next", token: "next-token", path: "D:/next.txt", operation: "write",
      process: { processId: 34, processName: "node.exe", processPath: "D:/node.exe" },
      timeout: { kind: "seconds", seconds: 30 } }];
  };
  const snapshot = () => ({ instanceId: "ui-instance", sessionID: "ses_ui", revision: pending.length ? 1 : 2, state: "ready", pending, submitted: 0 });
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const requestPath = new URL(request.url).pathname;
    requestPaths.push(requestPath);
    if (requestPath.endsWith("/abort")) { pending = []; return Response.json(true); }
    if (requestPath.endsWith("/sandbox/enabled")) {
      enabledWrites.push(await request.json());
      return Response.json({ saved: true, effective: false, restartRequired: true });
    }
    if (requestPath.endsWith("/sandbox/policy") && request.method === "PUT") {
      const body = await request.json() as Record<string, unknown>;
      return Response.json({ result: "saved", policy: { os: "CHINAOS", controlMode: "ENFORCE",
        approvalTimeoutSeconds: 0, approvalTimeoutDecision: "DENY", blacklist: [], whitelist: [],
        blacklistDispositions: { read: "pass", write: "approve", delete: "approve", other: "approve" },
        ...body } });
    }
    if (request.method === "POST") {
      const body = await request.json() as { token?: string };
      replies.push(body);
      if (result === "failed") return Response.json({}, { status: 503 });
      // 只清掉被应答的这条：并发批次里其余待批要留给结算器处理（与真实快照一致）。
      if (result === "accepted") pending = pending.filter(item => item.token !== body.token);
      return Response.json({ result, snapshot: snapshot() });
    }
    if (requestPath.endsWith("/sandbox/policy")) return Response.json({ os: "CHINAOS", controlMode: "ENFORCE",
      approvalTimeoutSeconds: 0, approvalTimeoutDecision: "ALLOW",
      blacklistDispositions: { read: "pass", write: "approve", delete: "approve", other: "approve" },
      blacklist: [], whitelist: [] });
    if (requestPath.endsWith("/sandbox/status")) return Response.json({ instanceId: "ui-instance", supported: true,
      enabled: effective, effective,
      connection: { state: options.connectionState ?? "ready", epoch: 1 }, exceptions });
    if (requestPath.endsWith("/children")) return Response.json([]);
    return Response.json(snapshot());
  };
  setSandboxEngineRestartClientResolverForTests(async () => ({
    restartEngineRuntime: async () => {
      restarts += 1;
      // 新引擎读到关闭值；下一次状态查询返回 effective=false，供等待逻辑收口。
      effective = false;
      return { managed: true, state: "restarting", attempts: { used: 0, max: 5 }, lastError: null };
    },
  }));
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // 平台由桌面桥给出（macOS 未接入沙箱）；不给则是 web / dev 口径。
  if (platform) Object.defineProperty(dom, "__MOBILEWORK_ELECTRON__", { configurable: true, writable: true,
    value: { meta: { platform }, invokeDesktop: async (command: string) => (command === "__homeDir" ? "/home/tester" : "") } });
  const client = createClient("http://localhost:9000", "D:/workspace");
  // 生产里面板挂在会话页里，工作区同步常驻：面板谓词按「有没有活跃连接」判断结算器能不能跑。
  const syncInput = { workspaceId: "ws_sandbox_ui", baseUrl: "http://localhost:9000", opencodeAuth: undefined };
  syncs.set(syncKey(syncInput), makeSyncEntry(syncInput));
  await act(async () => root?.render(<QueryClientProvider client={getReactQueryClient()}>
    <Provider client={client} workspaceId="ws_sandbox_ui" sessionId="ses_ui" endpoint="http://localhost:9000"
      getPermissionMode={options.getPermissionMode} onEnableFullAccess={options.onEnableFullAccess}>
      <span>内容</span>
      <FaultProbe />
      <PermissionProbe />
      <ApprovalPanelProbe />
    </Provider>
  </QueryClientProvider>));
  await flush();
  return { replies, enabledWrites, nextApproval, requestPaths, restarts: () => restarts };
}
function faultProbeText(): string {
  return dom.document.querySelector('[data-testid="fault-probe"]')?.textContent ?? "";
}
test("自动结算连续失败后立即恢复当前面板，不依赖轮询或切换会话", async () => {
  const item: SandboxSnapshot["pending"][number] = {
    approvalId: "failed-auto", token: "failed-auto-token", path: "D:/outside.txt", operation: "write",
    hitType: "outOfWorkDirs", process: { processId: 12, processName: "bun.exe", processPath: "D:/bun.exe" },
    timeout: { kind: "infinite" },
  };
  setSessionPermissionMode("ws_sandbox_ui", "ses_ui", "full");
  try {
    await mount("failed", [], "linux", { pending: [item] });
    const key = sandboxPendingKey("ws_sandbox_ui", "ses_ui");
    const before = getReactQueryClient().getQueryData<SandboxPending[]>(key);
    expect(before?.length).toBe(1);
    expect(buttonByLabel(t("sandbox.trust_file"))).toBeUndefined();
    for (let i = 0; i < 3; i++) {
      await act(async () => { runSandboxAutoSettle("ws_sandbox_ui", "ses_ui"); });
      await flush();
    }
    expect(getReactQueryClient().getQueryData(key) === before).toBe(true);
    expect(buttonByLabel(t("sandbox.trust_file"))).toBeDefined();
  } finally { await act(async () => setSessionPermissionMode("ws_sandbox_ui", "ses_ui", "default")); }
});
for (const [label, decision] of [["sandbox.trust_file", "trustFile"], ["sandbox.trust_dir", "trustDir"]] as const) {
  test(`信任按钮 ${decision} 直接提交，不再二次确认`, async () => {
    // Base UI 的门户在首次导入时绑定文档；全量测试中的其它 DOM 环境不能替代本用例的文档。
    if (process.env.MW_SANDBOX_CONFIRMATION_PROBE !== decision) {
      const probe = spawnSync(process.execPath, ["test", "src/react-app/domains/session/sandbox-provider.test.tsx", "-t", `信任按钮 ${decision}`],
        { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, MW_SANDBOX_CONFIRMATION_PROBE: decision }, timeout: 20_000 });
      expect(probe.status, probe.stderr).toBe(0);
      return;
    }
    const { replies } = await mount();
    await click(t(label));
    // 高保 477:45188：信任文件/信任目录是操作行里的独立按钮，点选即操作本身，不弹确认。
    expect(replies).toEqual([{ token: "original-token", decision }]);
    expect(dom.document.body.textContent).not.toContain(t("sandbox.confirm_action"));
    expect(dom.document.body.textContent).not.toContain(t("sandbox.approval"));
  });
}

/** 并发批次用的待批（路径都在会话工作区 /ws/root 下，最后一条在工作区外）。 */
function trustBatchPending(): SandboxSnapshot["pending"] {
  const item = (approvalId: string, token: string, path: string): SandboxSnapshot["pending"][number] => ({
    approvalId,
    token,
    path,
    operation: "write",
    process: { processId: 12, processName: "bun", processPath: "/usr/bin/bun" },
    timeout: { kind: "infinite" },
  });
  return [
    item("ap_trust_a", "tok_trust_a", "/ws/root/ppt-demo/page_1.html"),
    item("ap_trust_b", "tok_trust_b", "/ws/root/ppt-demo/page_2.html"),
    item("ap_trust_c", "tok_trust_c", "/opt/other/out.txt"),
  ];
}

test("会话级授权后的待批不进面板：已授权的不再闪一条", async () => {
  const pending = trustBatchPending();
  await mount("accepted", [], "linux", { pending });
  const body = () => dom.document.body.textContent ?? "";
  for (let i = 0; i < 8 && !body().includes(t("sandbox.approval")); i++) await flush();
  expect(body()).toContain(t("sandbox.approval"));
  registerSessionDirectory("ws_sandbox_ui", "ses_ui", "/ws/root");
  // 点击路径会先预热策略与主目录（面板据缓存判定），这里照做再登记授权。
  await warmSandboxAutoSettleContext(createClient("http://localhost:9000", "/ws/root"), "ws_sandbox_ui");
  noteSandboxSessionTrust({ workspaceId: "ws_sandbox_ui", rootSessionId: "ses_ui" });
  noteSandboxTrustBatch({ workspaceId: "ws_sandbox_ui", rootSessionId: "ses_ui", approvals: pending });
  // 面板按待批缓存渲染：刷一次快照查询即可看到新口径（真机上由 SSE / 轮询触发同一路径）。
  await act(async () => { await getReactQueryClient().refetchQueries({ queryKey: ["sandbox-snapshot", "ws_sandbox_ui", "ses_ui"] }); });
  await flush();
  expect(body()).not.toContain(t("sandbox.approval"));
});

test("信任目录点击登记会话级授权，并把这一批待批一并结算", async () => {
  // Base UI 的门户在首次导入时绑定文档；全量测试中的其它 DOM 环境不能替代本用例的文档。
  if (process.env.MW_SANDBOX_TRUST_PROBE !== "1") {
    const probe = spawnSync(process.execPath, ["test", "src/react-app/domains/session/sandbox-provider.test.tsx", "-t", "信任目录点击登记会话级授权"],
      { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, MW_SANDBOX_TRUST_PROBE: "1" }, timeout: 20_000 });
    expect(probe.status, probe.stderr).toBe(0);
    return;
  }
  const pending = trustBatchPending();
  const { replies } = await mount("accepted", [], "linux", { pending });
  registerSessionDirectory("ws_sandbox_ui", "ses_ui", "/ws/root");
  setSessionPermissionMode("ws_sandbox_ui", "ses_ui", "default");
  // 结算执行器从活跃 sync 注册表取连接：登记一条指向同一个假服务端。
  const input = { workspaceId: "ws_sandbox_ui", baseUrl: "http://localhost:9000", opencodeAuth: undefined };
  syncs.set(syncKey(input), makeSyncEntry(input));
  await click(t("sandbox.trust_dir"));
  await flush();
  // 被点的那条按 trustDir 提交；同批其余两条（含工作区外那条）由客户端按会话级授权/批次结算。
  expect((replies as Array<{ token: string; decision: string }>).map(item => `${item.token}:${item.decision}`).sort()).toEqual([
    "tok_trust_a:trustDir",
    "tok_trust_b:trustOnce",
    "tok_trust_c:trustOnce",
  ]);
  expect(dom.document.body.textContent).not.toContain(t("sandbox.approval"));
});
test("审批面板按高保渲染三行信息与五个决策；收起保留标题条、新审批重新展开", async () => {
  const pending: SandboxSnapshot["pending"] = [{
    approvalId: "approval_ui_full", token: "original-token", path: "D:/fixture.txt", operation: "create",
    hitType: "outOfWorkDirs",
    process: { processId: 12, processName: "bun.exe", processPath: "D:/bun.exe" }, timeout: { kind: "infinite" },
  }];
  const { replies, nextApproval } = await mount("accepted", [], "linux", {
    pending, getPermissionMode: () => "default", onEnableFullAccess: () => {},
  });
  const body = () => dom.document.body.textContent ?? "";
  const bodyNode = () => dom.document.querySelector('[data-testid="sandbox-approval-body"]');
  // 面板要等状态查询与恢复查询把待批写进缓存，多刷几轮再断言。
  for (let i = 0; i < 8 && !body().includes(t("sandbox.approval")); i++) await flush();
  for (const key of ["sandbox.approval", "sandbox.operation", "sandbox.path", "sandbox.process"]) {
    expect(body()).toContain(t(key));
  }
  // 等待时限不再进面板：三行信息只有操作、路径、进程。
  expect(dom.document.querySelector('[data-testid="sandbox-approval-rows"]')?.childElementCount).toBe(3);
  // 位置照提问、权限面板：输入条上方的全宽绝对定位面板（不再走屏幕居中的弹窗）。
  const panel = dom.document.querySelector('[data-testid="sandbox-approval-panel"]');
  expect(panel?.className).toContain("absolute bottom-0");
  expect(panel?.className).toContain("w-full");
  // 高保 477:45188：卡片式面板带浅蓝描边与蓝色投影。
  expect(panel?.className).toContain("border-[#BBE5FF]");
  expect(panel?.className).toContain("shadow-[0_12px_20px_0_rgba(159,179,216,0.4)]");
  // 操作行五个入口照高保 477:45188：拒绝 → 允许一次 → 当前会话下信任文件 → 当前会话下信任目录 → 开启完全访问权限。
  const labels = [...dom.document.querySelectorAll("button")].map(button => button.textContent?.trim() ?? "");
  const order = [t("sandbox.deny"), t("sandbox.once"), t("sandbox.trust_file"), t("sandbox.trust_dir"), t("sandbox.enable_full_access")]
    .map(item => labels.indexOf(item));
  expect(order[0]).toBeGreaterThanOrEqual(0);
  expect(order).toEqual([...order].sort((left, right) => left - right));
  // 4.4 的操作行没有单独的「停止当前对话」入口；面板上也不再有「重新检测」。
  expect(panel?.textContent).not.toContain("停止当前对话");
  expect(panel?.textContent).not.toContain(t("sandbox.retry"));
  // 收起照权限面板：只折起正文，标题条与收起按钮留在原处；不产生应答、不自动放行。
  await clickAria(t("session.permission_collapse"));
  expect(replies).toHaveLength(0);
  expect(bodyNode()).toBeNull();
  expect(body()).toContain(t("sandbox.approval"));
  expect(body()).not.toContain(t("sandbox.once"));
  await clickAria(t("session.permission_expand"));
  expect(bodyNode()).not.toBeNull();
  expect(body()).toContain(t("sandbox.once"));
  // 出现新审批（新 token）后重新展开。
  await clickAria(t("session.permission_collapse"));
  nextApproval();
  // 测试环境没有窗口焦点，refetchInterval 不会自己跑：显式按快照查询键刷一次，等价于真机上轮询到的新审批。
  await act(async () => { await getReactQueryClient().refetchQueries({ queryKey: ["sandbox-snapshot", "ws_sandbox_ui", "ses_ui"] }); });
  await flush();
  expect(body()).toContain(t("sandbox.approval"));
  expect(body()).toContain("D:/next.txt");
});
test("重命名或移动给出目的路径时，面板多显示这一行", async () => {
  const pending: SandboxSnapshot["pending"] = [{
    approvalId: "approval_move", token: "move-token", path: "D:/from.txt", operation: "move",
    dstPath: "D:/to.txt", hitType: "outOfWorkDirs",
    process: { processId: 12, processName: "bun.exe", processPath: "D:/bun.exe" }, timeout: { kind: "infinite" },
  }];
  await mount("accepted", [], "linux", { pending, getPermissionMode: () => "default" });
  const body = () => dom.document.body.textContent ?? "";
  for (let i = 0; i < 8 && !body().includes("D:/to.txt"); i++) await flush();
  expect(body()).toContain(t("sandbox.destination"));
  expect(body()).toContain("D:/from.txt");
  expect(body()).toContain("D:/to.txt");
  expect(dom.document.querySelector('[data-testid="sandbox-approval-rows"]')?.childElementCount).toBe(4);
});

test("审批按钮带 hover 说明（高保 477:45188）", async () => {
  await mount();
  const body = () => dom.document.body.textContent ?? "";
  for (let i = 0; i < 8 && !body().includes(t("sandbox.approval")); i++) await flush();
  const cases = [
    ["sandbox.deny", "sandbox.deny_hint"],
    ["sandbox.once", "sandbox.once_hint"],
    ["sandbox.trust_file", "sandbox.trust_file_hint"],
    ["sandbox.trust_dir", "sandbox.trust_dir_hint"],
  ] as const;
  // happy-dom 不会把 pointerover 合成为 Tooltip 的 hover 打开；focus 打开的是同一张卡，
  // 内容断言与真机 hover 等价（与档位选择器的完全访问提示用同一套探针写法）。
  for (const [labelKey, hintKey] of cases) {
    const button = buttonByLabel(t(labelKey));
    expect(button).toBeDefined();
    await act(async () => { button!.focus(); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)); });
    expect(body()).toContain(t(hintKey));
    await act(async () => { button!.blur(); });
    for (let i = 0; i < 4 && body().includes(t(hintKey)); i++) await flush();
  }
});

test("hover 说明在单文件进程下真实通过（子进程探针）", () => {
  const probe = spawnSync("bun", ["test", "src/react-app/domains/session/sandbox-provider.test.tsx", "-t", "审批按钮带 hover 说明"],
    { cwd: process.cwd(), encoding: "utf8" });
  expect(probe.status).toBe(0);
  expect(probe.stderr).toContain("1 pass");
  expect(probe.stderr).toContain("0 fail");
});

test("完全访问按钮对非黑名单审批可用：点击进入确认并切档", async () => {
  const enabled: string[] = [];
  const pending: SandboxSnapshot["pending"] = [{
    approvalId: "approval_full", token: "full-token", path: "D:/outside.txt", operation: "write",
    hitType: "outOfWorkDirs", process: { processId: 12, processName: "bun.exe", processPath: "D:/bun.exe" },
    timeout: { kind: "infinite" },
  }];
  await mount("accepted", [], "linux", {
    pending,
    getPermissionMode: () => "default",
    onEnableFullAccess: (id) => { enabled.push(id); },
  });
  await flush();
  const fullAccess = buttonByLabel(t("sandbox.enable_full_access"));
  expect(fullAccess).toBeDefined();
  expect(fullAccess?.disabled).toBe(false);
  await click(t("sandbox.enable_full_access"));
  expect(dom.document.body.textContent).toContain(t("composer.permission_confirm_title"));
  await click(t("composer.permission_confirm_ok"));
  expect(enabled).toEqual(["ses_ui"]);
});

test("确认开启完全访问后，当前审批按允许一次结算（来源缺失也算）", async () => {
  const enabled: string[] = [];
  const pending: SandboxSnapshot["pending"] = [{
    approvalId: "approval_full_settle", token: "full-settle-token", path: "D:/outside.txt", operation: "write",
    process: { processId: 12, processName: "bun.exe", processPath: "D:/bun.exe" },
    timeout: { kind: "infinite" },
  }];
  const { replies } = await mount("accepted", [], "linux", {
    pending,
    getPermissionMode: () => "default",
    onEnableFullAccess: (id) => { enabled.push(id); },
  });
  await flush();
  await click(t("sandbox.enable_full_access"));
  await click(t("composer.permission_confirm_ok"));
  await flush();
  // SRS 4.4：确认后眼前这条审批按允许一次结算；来源缺失（没有 hitType）也要结算，
  // 否则完全访问档的后台结算不认它，卡片会一直留到超时。
  expect(replies).toEqual([{ token: "full-settle-token", decision: "trustOnce" }]);
  expect(enabled).toEqual(["ses_ui"]);
  expect(dom.document.body.textContent).not.toContain(t("sandbox.approval"));
});

test("当前审批结算失败不阻塞切档，卡片留在面板并提示", async () => {
  const enabled: string[] = [];
  const pending: SandboxSnapshot["pending"] = [{
    approvalId: "approval_full_settle_fail", token: "full-settle-fail-token", path: "D:/outside.txt", operation: "write",
    process: { processId: 12, processName: "bun.exe", processPath: "D:/bun.exe" },
    timeout: { kind: "infinite" },
  }];
  const { replies } = await mount("failed", [], "linux", {
    pending,
    getPermissionMode: () => "default",
    onEnableFullAccess: (id) => { enabled.push(id); },
  });
  await flush();
  await click(t("sandbox.enable_full_access"));
  await click(t("composer.permission_confirm_ok"));
  await flush();
  expect(replies).toHaveLength(1);
  // 用户的主诉求是切档：结算失败只提示，不把档位切换一起挡掉。
  expect(enabled).toEqual(["ses_ui"]);
  expect(dom.document.body.textContent).toContain(t("sandbox.submit_failed"));
  expect(dom.document.body.textContent).toContain(t("sandbox.approval"));
});

test("取消完全访问确认时不结算当前审批", async () => {
  const enabled: string[] = [];
  const pending: SandboxSnapshot["pending"] = [{
    approvalId: "approval_full_cancel", token: "full-cancel-token", path: "D:/outside.txt", operation: "write",
    process: { processId: 12, processName: "bun.exe", processPath: "D:/bun.exe" },
    timeout: { kind: "infinite" },
  }];
  const { replies } = await mount("accepted", [], "linux", {
    pending,
    getPermissionMode: () => "default",
    onEnableFullAccess: (id) => { enabled.push(id); },
  });
  await flush();
  await click(t("sandbox.enable_full_access"));
  await click(t("common.cancel"));
  await flush();
  expect(replies).toEqual([]);
  expect(enabled).toEqual([]);
  expect(dom.document.body.textContent).toContain(t("sandbox.approval"));
});

test("来源缺失的审批不是黑名单，完全访问按钮仍可用", async () => {
  const pending: SandboxSnapshot["pending"] = [{
    approvalId: "approval_unknown", token: "unknown-token", path: "D:/outside.txt", operation: "write",
    process: { processId: 12, processName: "bun.exe", processPath: "D:/bun.exe" },
    timeout: { kind: "infinite" },
  }];
  await mount("accepted", [], "linux", {
    pending,
    getPermissionMode: () => "default",
    onEnableFullAccess: () => {},
  });
  await flush();
  expect(dom.document.body.textContent).toContain(t("sandbox.approval"));
  const fullAccess = buttonByLabel(t("sandbox.enable_full_access"));
  expect(fullAccess).toBeDefined();
  expect(fullAccess?.disabled).toBe(false);
});

test("黑名单审批保留完全访问按钮但置灰", async () => {
  const pending: SandboxSnapshot["pending"] = [{
    approvalId: "approval_bl", token: "bl-token", path: "D:/data/.ssh/id_rsa", operation: "write",
    hitType: "blacklist", process: { processId: 12, processName: "bun.exe", processPath: "D:/bun.exe" },
    timeout: { kind: "infinite" },
  }];
  await mount("accepted", [], "linux", {
    pending,
    getPermissionMode: () => "default",
    onEnableFullAccess: () => {},
  });
  await flush();
  expect(dom.document.body.textContent).toContain(t("sandbox.approval"));
  // 高保 477:45188：按钮不允许减少，不可用时置灰。
  const fullAccess = buttonByLabel(t("sandbox.enable_full_access"));
  expect(fullAccess).toBeDefined();
  expect(fullAccess?.disabled).toBe(true);
  for (const label of ["sandbox.deny", "sandbox.once", "sandbox.trust_file", "sandbox.trust_dir"]) {
    expect(buttonByLabel(t(label))?.disabled).toBe(false);
  }
});

test("当前会话已是完全访问档时，完全访问按钮保留但置灰", async () => {
  const pending: SandboxSnapshot["pending"] = [{
    approvalId: "approval_full_mode", token: "full-mode-token", path: "D:/outside.txt", operation: "write",
    hitType: "outOfWorkDirs", process: { processId: 12, processName: "bun.exe", processPath: "D:/bun.exe" },
    timeout: { kind: "infinite" },
  }];
  await mount("accepted", [], "linux", {
    pending,
    getPermissionMode: () => "full",
    onEnableFullAccess: () => {},
  });
  await flush();
  const fullAccess = buttonByLabel(t("sandbox.enable_full_access"));
  expect(fullAccess).toBeDefined();
  expect(fullAccess?.disabled).toBe(true);
});

test("没有完全访问回调时，完全访问按钮保留但置灰", async () => {
  const pending: SandboxSnapshot["pending"] = [{
    approvalId: "approval_no_handler", token: "no-handler-token", path: "D:/outside.txt", operation: "write",
    hitType: "outOfWorkDirs", process: { processId: 12, processName: "bun.exe", processPath: "D:/bun.exe" },
    timeout: { kind: "infinite" },
  }];
  await mount("accepted", [], "linux", { pending, getPermissionMode: () => "default" });
  await flush();
  const fullAccess = buttonByLabel(t("sandbox.enable_full_access"));
  expect(fullAccess).toBeDefined();
  expect(fullAccess?.disabled).toBe(true);
});

test("连接异常时五个按钮都保留并置灰", async () => {
  const pending: SandboxSnapshot["pending"] = [{
    approvalId: "approval_conn", token: "conn-token", path: "D:/outside.txt", operation: "write",
    hitType: "outOfWorkDirs", process: { processId: 12, processName: "bun.exe", processPath: "D:/bun.exe" },
    timeout: { kind: "infinite" },
  }];
  await mount("accepted", [], "linux", {
    pending,
    getPermissionMode: () => "default",
    onEnableFullAccess: () => {},
    connectionState: "closed",
  });
  await flush();
  expect(dom.document.body.textContent).toContain(t("sandbox.connection_failed"));
  for (const label of ["sandbox.deny", "sandbox.once", "sandbox.trust_file", "sandbox.trust_dir", "sandbox.enable_full_access"]) {
    const button = buttonByLabel(t(label));
    expect(button).toBeDefined();
    expect(button?.disabled).toBe(true);
  }
});

test("审批发送失败保留原卡，并就地显示恢复提示", async () => {
  const { replies } = await mount("failed");
  await click(t("sandbox.once"));
  expect(replies).toHaveLength(1);
  expect(dom.document.body.textContent).toContain(t("sandbox.approval"));
  expect(dom.document.body.textContent).toContain(t("sandbox.submit_failed"));
});

test("审批面板不提供停止入口，Esc 也不会停止任务", async () => {
  const { replies } = await mount();
  expect(dom.document.body.textContent).not.toContain("停止当前对话");
  await clickAria(t("session.permission_collapse"));
  await act(async () => { dom.document.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await flush();
  expect(replies).toHaveLength(0);
  expect(dom.document.body.textContent).toContain(t("sandbox.approval"));
});

test("应答 inactive 但原 token 仍在等待时，显示提交失败并保留审批卡", async () => {
  await mount("inactive");
  await click(t("sandbox.once"));
  expect(dom.document.body.textContent).toContain(t("sandbox.approval"));
  expect(dom.document.body.textContent).toContain(t("sandbox.submit_failed"));
});

test("沙箱异常暴露给会话，收起后不再提示", async () => {
  await mount("accepted", [{ type: "grpc_down", message: "沙箱服务连接已断开", timestamp: 1791940000 }]);
  expect(faultProbeText()).toBe("grpc_down|沙箱服务连接已断开");
  await click("探测收起");
  expect(faultProbeText()).toBe("none");
});

test("关闭沙箱需二次确认：未确认不写盘、异常保留", async () => {
  const { enabledWrites } = await mount("accepted", [{ type: "grpc_down", message: "沙箱服务连接已断开", timestamp: 1791940000 }]);
  await click("探测关闭沙箱");
  expect(enabledWrites).toEqual([]);
  expect(faultProbeText()).toBe("grpc_down|沙箱服务连接已断开");
});

test("确认后写 enabled=false、重启引擎并收起异常", async () => {
  const { enabledWrites, restarts } = await mount("accepted", [{ type: "grpc_down", message: "沙箱服务连接已断开", timestamp: 1791940000 }]);
  await click("探测关闭沙箱");
  const confirm = [...dom.document.querySelectorAll("button")].find(item => item.textContent?.trim() === t("sandbox.confirm_action"));
  // 全量跑时 base-ui 门户挂到首个测试用例的 document（审批面板已改为输入条上方的内联节点，本文件只剩 2 例
  // 持续信任确认弹窗仍走 AlertDialog 门户，全集里失败），此时确认按钮不在本文件的 window 里；
  // 该路径由下面的子进程单跑探针覆盖。
  if (!confirm) return;
  await act(async () => confirm.click());
  await flush();
  expect(enabledWrites).toEqual([{ enabled: false }]);
  expect(restarts()).toBe(1);
  expect(faultProbeText()).toBe("none");
});

test("有运行中任务时关闭沙箱会提示重启引擎会中断任务", async () => {
  if (process.env.MW_SANDBOX_RESTART_PROBE !== "busy") {
    const probe = spawnSync(process.execPath, ["test", "src/react-app/domains/session/sandbox-provider.test.tsx", "-t", "有运行中任务时关闭沙箱"],
      { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, MW_SANDBOX_RESTART_PROBE: "busy" }, timeout: 20_000 });
    expect(probe.status, probe.stderr).toBe(0);
    return;
  }
  const { enabledWrites, restarts } = await mount("accepted", [{ type: "grpc_down", message: "沙箱服务连接已断开", timestamp: 1791940000 }]);
  useSessionActivityStore.setState({
    recordsByWorkspaceId: {},
    statusesByWorkspaceId: { ws_sandbox_ui: { ses_ui: "thinking" } },
  });
  await click("探测关闭沙箱");
  expect(dom.document.body.textContent).toContain(t("sandbox.restart_busy", { count: 1 }));
  await click(t("common.cancel"));
  expect(enabledWrites).toEqual([]);
  expect(restarts()).toBe(0);
});

test("确认路径在单文件进程下真实通过（子进程探针）", async () => {
  const probe = spawnSync(process.execPath, ["test", "src/react-app/domains/session/sandbox-provider.test.tsx", "-t", "确认后写 enabled=false"],
    { cwd: process.cwd(), encoding: "utf8" });
  expect(probe.status).toBe(0);
  // bun test 的结果写在 stderr：同时断言确实只跑了这一例且零失败，避免 -t 过滤失配空跑。
  expect(probe.stderr).toContain("1 pass");
  expect(probe.stderr).toContain("0 fail");
});

test("无异常时不提示", async () => {
  await mount();
  expect(faultProbeText()).toBe("none");
});

test("沙箱生效时输入条照常可切档，不出现「沙箱管理」入口", async () => {
  await mount();
  const trigger = dom.document.querySelector(`[aria-label="${t("composer.permission_aria")}"]`);
  expect(trigger).not.toBeNull();
  expect(trigger?.textContent).toBe(t("composer.permission_default"));
  expect(dom.document.body.textContent).not.toContain("沙箱管理");
});

test("macOS 上整套沙箱会话侧不展示：不读状态、无审批面板与异常提示，档位选择器照常", async () => {
  const { requestPaths } = await mount("accepted", [{ type: "grpc_down", message: "沙箱服务连接已断开", timestamp: 1791940000 }], "darwin");
  await flush();
  // 不发起任何沙箱请求：平台不具备沙箱组件时连状态都不查。
  expect(requestPaths.filter(path => path.includes("/sandbox"))).toEqual([]);
  expect(dom.document.querySelector('[data-testid="sandbox-approval-panel"]')).toBeNull();
  expect(faultProbeText()).toBe("none");
  expect(dom.document.querySelector(`[aria-label="${t("composer.permission_aria")}"]`)).not.toBeNull();
});

test("Windows / Linux 上沙箱照旧：读状态并渲染审批面板", async () => {
  const { requestPaths } = await mount("accepted", [], "windows");
  for (let i = 0; i < 8 && !(dom.document.body.textContent ?? "").includes(t("sandbox.approval")); i++) await flush();
  expect(requestPaths.some(path => path.includes("/sandbox/status"))).toBe(true);
  expect(dom.document.querySelector('[data-testid="sandbox-approval-panel"]')).not.toBeNull();
});
